// Rubik's Cube solver — Kociemba two-phase, written from the algorithm.
//
// A scrambled cube is split into coordinates (corner twist, edge flip,
// slice-edge placement, two partial permutations, corner parity). Each
// coordinate has a move table and a pruning table built once at start-up.
// Phase 1 walks the cube into the subgroup <U, D, R2, F2, L2, B2> by
// iterative deepening; phase 2 finishes inside that subgroup. Phase 1 is
// pruned by three tables at once — (flip, slice), (twist, slice) and
// (twist, flip) — the third one catching the twist/flip interaction the
// slice tables miss, which is what lets the search reach phase-1 depth 13
// inside a node budget. Every cube is solved from six views (three axes,
// each forward and as its inverse cube) and the shortest solution kept.
// All budgets are node counts, never the clock, so two runs are
// byte-identical. Node 22, no dependencies, no network.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// Corner slots URF UFL ULB UBR DFR DLF DBL DRB; edge slots UR UF UL UB DR DF
// DL DB FR FL BL BR. A face turn is the cubie that ends up at each slot and
// the orientation added there: newCp[to] = oldCp[cp[to]], and likewise for
// the edges. (The six turns below are the kit's published BASIC moves.)
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7, FR = 8, FL = 9, BL = 10, BR = 11;
const TURNS = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// A cube in cubie form. A move number is face * 3 + power: power 0 a quarter
// turn, 1 a half turn, 2 a counter-quarter turn (half-turn metric).
class Cubie {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7]; this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  copy() {
    const c = new Cubie();
    c.cp = this.cp.slice(); c.co = this.co.slice(); c.ep = this.ep.slice(); c.eo = this.eo.slice();
    return c;
  }
  quarter(face) {
    const t = TURNS[face];
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let s = 0; s < 8; s++) { cp[s] = this.cp[t.cp[s]]; co[s] = (this.co[t.cp[s]] + t.co[s]) % 3; }
    for (let s = 0; s < 12; s++) { ep[s] = this.ep[t.ep[s]]; eo[s] = (this.eo[t.ep[s]] + t.eo[s]) % 2; }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  turn(m) { const f = (m / 3) | 0; for (let k = 0; k <= m % 3; k++) this.quarter(f); return this; }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  solved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  // The inverse cube: undoing this cube. A cubie that sits at slot i with
  // twist o in this cube sits at its home slot in the inverse with twist -o;
  // edge flips are their own inverse.
  inverse() {
    const c = new Cubie();
    for (let i = 0; i < 8; i++) { c.cp[this.cp[i]] = i; c.co[this.cp[i]] = (3 - this.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { c.ep[this.ep[i]] = i; c.eo[this.ep[i]] = this.eo[i]; }
    return c;
  }
}

// ---------- facelet strings ----------
// 54 letters, faces U R F D L B, nine facelets each read row by row as the
// face is seen from outside, U up, F at the bottom of U's picture and at the
// top of D's. Each letter names the face whose centre colour the facelet has.
const at = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FL = [
  [at('U', 9), at('R', 1), at('F', 3)], [at('U', 7), at('F', 1), at('L', 3)],
  [at('U', 1), at('L', 1), at('B', 3)], [at('U', 3), at('B', 1), at('R', 3)],
  [at('D', 3), at('F', 9), at('R', 7)], [at('D', 1), at('L', 9), at('F', 7)],
  [at('D', 7), at('B', 9), at('L', 7)], [at('D', 9), at('R', 9), at('B', 7)],
];
const EDGE_FL = [
  [at('U', 6), at('R', 2)], [at('U', 8), at('F', 2)], [at('U', 4), at('L', 2)], [at('U', 2), at('B', 2)],
  [at('D', 6), at('R', 8)], [at('D', 2), at('F', 8)], [at('D', 4), at('L', 8)], [at('D', 8), at('B', 8)],
  [at('F', 6), at('R', 4)], [at('F', 4), at('L', 6)], [at('B', 6), at('L', 4)], [at('B', 4), at('R', 6)],
];
const CORNER_COL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
Cubie.prototype.toFacelets = function () {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++)
    out[CORNER_FL[i][(n + this.co[i]) % 3]] = CORNER_COL[this.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++)
    out[EDGE_FL[i][(n + this.eo[i]) % 2]] = EDGE_COL[this.ep[i]][n];
  return out.join('');
};
Cubie.fromFacelets = function (s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cubie();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FL[i][ori]] !== 'U' && s[CORNER_FL[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FL[i][(ori + 1) % 3]], b = s[CORNER_FL[i][(ori + 2) % 3]];
    const j = CORNER_COL.findIndex((cc) => cc[0] === s[CORNER_FL[i][ori]] && cc[1] === a && cc[2] === b);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FL[i][0]], b = s[EDGE_FL[i][1]];
    let j = EDGE_COL.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COL.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  if (c.toFacelets() !== s) return null;
  return c;
};
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Inverting one move: quarter <-> counter-quarter, half stays.
const moveInv = (m) => ((m / 3) | 0) * 3 + (m % 3 === 0 ? 2 : m % 3 === 2 ? 0 : 1);

// ---------- combinatorics: binomials, colex combinations, Lehmer permutations ----------
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) CNK[n][k] = k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720];
// Rank of an ascending slot list: sum of C(slot, position+1).
const colexRank = (slots) => {
  let r = 0;
  for (let i = 0; i < slots.length; i++) r += CNK[slots[i]][i + 1];
  return r;
};
const colexUnrank = (rank, k, n) => {
  const slots = new Array(k);
  let x = k;
  for (let j = n - 1; j >= 0 && x > 0; j--) {
    const c = CNK[j][x];
    if (rank >= c) { rank -= c; slots[--x] = j; }
  }
  return slots;
};
// Rank of an ordering of distinct values, factorial number system.
const lehmerRank = (seq, values) => {
  const rest = values.slice();
  let r = 0;
  for (let i = 0; i < seq.length; i++) {
    const j = rest.indexOf(seq[i]);
    r = r * (seq.length - i) + j;
    rest.splice(j, 1);
  }
  return r;
};
const lehmerUnrank = (rank, values, k) => {
  const rest = values.slice();
  const seq = new Array(k);
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const j = (rank / f) | 0;
    rank -= j * f;
    seq[i] = rest[j];
    rest.splice(j, 1);
  }
  return seq;
};

// ---------- coordinates ----------
// twist: co[0..6] base 3 (co[7] follows from the twist sum). flip: eo[0..10]
// base 2. slicePerm: which 4 of 12 edge slots hold the slice edges (FR FL BL
// BR = 8..11), ranked from the far end so the solved slice ranks 0, times 24
// plus the order of the four slice edges in slot order. corner6 / edge6:
// which 6 of 8 (12) slots hold cubies 0..5, times 720 plus their order.
const twistOf = (c) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
};
const twistSet = (c, v) => {
  let s = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; s += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (s % 3)) % 3;
  return c;
};
const flipOf = (c) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
};
const flipSet = (c, v) => {
  let s = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; s += c.eo[i]; v = (v / 2) | 0; }
  c.eo[11] = (2 - (s % 2)) % 2;
  return c;
};
const slicePermOf = (c) => {
  const slots = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) slots.push(11 - i);
  slots.sort((a, b) => a - b);
  const order = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) order.push(c.ep[i]);
  return colexRank(slots) * 24 + lehmerRank(order, [8, 9, 10, 11]);
};
const slicePermSet = (c, v) => {
  const combo = (v / 24) | 0, perm = v % 24;
  const rev = colexUnrank(combo, 4, 12);
  const slots = rev.map((q) => 11 - q).sort((a, b) => a - b);
  const order = lehmerUnrank(perm, [8, 9, 10, 11], 4);
  for (let i = 0; i < 12; i++) c.ep[i] = -1;
  for (let i = 0; i < 4; i++) c.ep[slots[i]] = order[i];
  let nxt = 0;
  for (let i = 0; i < 12; i++) if (c.ep[i] === -1) c.ep[i] = nxt++;
  return c;
};
const corner6Of = (c) => {
  const slots = [], order = [];
  for (let i = 0; i < 8; i++) if (c.cp[i] <= 5) { slots.push(i); order.push(c.cp[i]); }
  return colexRank(slots) * 720 + lehmerRank(order, [0, 1, 2, 3, 4, 5]);
};
const corner6Set = (c, v) => {
  const combo = (v / 720) | 0, perm = v % 720;
  const slots = colexUnrank(combo, 6, 8);
  const order = lehmerUnrank(perm, [0, 1, 2, 3, 4, 5], 6);
  for (let i = 0; i < 8; i++) c.cp[i] = -1;
  for (let i = 0; i < 6; i++) c.cp[slots[i]] = order[i];
  let nxt = 6;
  for (let i = 0; i < 8; i++) if (c.cp[i] === -1) c.cp[i] = nxt++;
  return c;
};
const edge6Of = (c) => {
  const slots = [], order = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] <= 5) { slots.push(i); order.push(c.ep[i]); }
  return colexRank(slots) * 720 + lehmerRank(order, [0, 1, 2, 3, 4, 5]);
};
const edge6Set = (c, v) => {
  const combo = (v / 720) | 0, perm = v % 720;
  const slots = colexUnrank(combo, 6, 12);
  const order = lehmerUnrank(perm, [0, 1, 2, 3, 4, 5], 6);
  for (let i = 0; i < 12; i++) c.ep[i] = -1;
  for (let i = 0; i < 6; i++) c.ep[slots[i]] = order[i];
  let nxt = 6;
  for (let i = 0; i < 12; i++) if (c.ep[i] === -1) c.ep[i] = nxt++;
  return c;
};
const parityOf = (c) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
};

// ---------- move tables and pruning tables (built once at run time) ----------
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_SLICEPERM = 11880, N_C6 = 20160, N_E6 = 20160;
// For one coordinate: table[v * 18 + m] = the coordinate after move m.
function moveTable(size, set, get) {
  const t = new Int32Array(size * 18);
  const c = new Cubie();
  for (let i = 0; i < size; i++) {
    set(c, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        c.quarter(f);
        t[i * 18 + f * 3 + p] = get(c);
      }
      c.quarter(f);
    }
  }
  return t;
}
// 18-move cubie permutation tables, for replaying a phase-1 path on cp/ep.
const CP_MOVE = new Int8Array(18 * 8);
const EP_MOVE = new Int8Array(18 * 12);
for (let m = 0; m < 18; m++) {
  const c = new Cubie().turn(m);
  for (let i = 0; i < 8; i++) CP_MOVE[m * 8 + i] = c.cp[i];
  for (let i = 0; i < 12; i++) EP_MOVE[m * 12 + i] = c.ep[i];
}
// A quarter turn is an odd permutation of the corners (a 4-cycle), so it
// flips the corner parity; a half turn is two swaps, so it leaves it alone.
const flipsParity = (m) => (m % 3 !== 1) ? 1 : 0;

function bfsDist(size, moves, next) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  dist[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(s, moves[k]);
      if (j < size && dist[j] === 255) { dist[j] = d; queue[tail++] = j; }
    }
  }
  return dist;
}
const ALL18 = [];
for (let m = 0; m < 18; m++) ALL18.push(m);

const TB = {};
function buildTables() {
  if (TB.ready) return TB;
  TB.twist = moveTable(N_TWIST, twistSet, twistOf);
  TB.flip = moveTable(N_FLIP, flipSet, flipOf);
  TB.slicePerm = moveTable(N_SLICEPERM, slicePermSet, slicePermOf);
  TB.corner6 = moveTable(N_C6, corner6Set, corner6Of);
  TB.edge6 = moveTable(N_E6, edge6Set, edge6Of);
  // Slice-only move table, read off the slicePerm table (the slice after a
  // move depends only on the slice before it, not on the order inside it).
  TB.slice = new Int16Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++)
    for (let m = 0; m < 18; m++) TB.slice[s * 18 + m] = (TB.slicePerm[s * 24 * 18 + m] / 24) | 0;
  TB.prFlipSlice = bfsDist(N_FLIP * N_SLICE, ALL18, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return TB.flip[flip * 18 + m] * N_SLICE + TB.slice[slice * 18 + m];
  });
  TB.prTwistSlice = bfsDist(N_TWIST * N_SLICE, ALL18, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return TB.twist[twist * 18 + m] * N_SLICE + TB.slice[slice * 18 + m];
  });
  // Third phase-1 table: twist and flip together, ignoring the slice.
  // Reaching the subgroup needs twist and flip both zero, so this is a lower
  // bound on the phase-1 distance, and it catches twist/flip interaction
  // the two slice tables miss.
  TB.prTwistFlip = bfsDist(N_TWIST * N_FLIP, ALL18, (i, m) => {
    const flip = i % N_FLIP, twist = (i / N_FLIP) | 0;
    return TB.twist[twist * 18 + m] * N_FLIP + TB.flip[flip * 18 + m];
  });
  // Phase-2 tables: state (coord * 24 + slicePerm) * 2 + parity; inside the
  // subgroup the slice edges stay in the slice, so slicePerm stays under 24.
  const G1MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
  TB.prCorner2 = bfsDist(N_C6 * 24 * 2, G1MOVES, (i, m) => {
    const parity = i % 2, sp = ((i / 2) | 0) % 24, c = ((i / 48) | 0);
    return (TB.corner6[c * 18 + m] * 24 + TB.slicePerm[sp * 18 + m]) * 2 + (parity ^ flipsParity(m));
  });
  TB.prEdge2 = bfsDist(N_E6 * 24 * 2, G1MOVES, (i, m) => {
    const parity = i % 2, sp = ((i / 2) | 0) % 24, e = ((i / 48) | 0);
    return (TB.edge6[e * 18 + m] * 24 + TB.slicePerm[sp * 18 + m]) * 2 + (parity ^ flipsParity(m));
  });
  TB.ready = true;
  return TB;
}

// ---------- the search ----------
// Phase-2 moves: U U2 U' R2 F2 D D2 D' L2 B2.
const G1_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
// Moves allowed after a move of face `last` (6 = no previous move): never the
// same face twice running, and opposite faces only in the order U D, R L, F B
// (two moves of one face merge into one, and opposite faces commute, so one
// order covers both).
const AFTER1 = [];
for (let last = 0; last < 7; last++) {
  const out = [];
  for (let f = 0; f < 6; f++) if (last === 6 || (f !== last && f !== last - 3))
    for (let p = 0; p < 3; p++) out.push(f * 3 + p);
  AFTER1.push(out);
}
const AFTER2 = [];
for (let last = 0; last < 7; last++)
  AFTER2.push(G1_MOVES.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));

/**
 * Shortest solution for one cube view within a node budget.
 * counter = { used } is shared across the cube's views; the search stops
 * when counter.used reaches stopAt. Returns { moves, used }.
 */
function searchView(cube, stopAt, counter) {
  buildTables();
  const flip0 = flipOf(cube), twist0 = twistOf(cube);
  const slicePerm0 = slicePermOf(cube), slice0 = (slicePerm0 / 24) | 0;
  const cp0 = cube.cp.slice(), ep0 = cube.ep.slice();
  const path = new Int8Array(64);
  let best = null, bestLen = 23, over = false;
  const startUsed = counter.used;

  const h1 = (flip, twist, slice) =>
    Math.max(TB.prFlipSlice[flip * N_SLICE + slice], TB.prTwistSlice[twist * N_SLICE + slice],
      TB.prTwistFlip[twist * N_FLIP + flip]);
  const h2 = (e6, c6, sp, parity) =>
    Math.max(TB.prEdge2[(e6 * 24 + sp) * 2 + parity], TB.prCorner2[(c6 * 24 + sp) * 2 + parity]);

  function dfs2(depth, togo, e6, c6, sp, parity, last) {
    if (++counter.used >= stopAt) { over = true; return false; }
    if (togo === 0) return h2(e6, c6, sp, parity) === 0;
    if (h2(e6, c6, sp, parity) > togo) return false;
    const next = AFTER2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (dfs2(depth + 1, togo - 1, TB.edge6[e6 * 18 + m], TB.corner6[c6 * 18 + m],
        TB.slicePerm[sp * 18 + m], parity ^ flipsParity(m), (m / 3) | 0)) return true;
      if (over) return false;
    }
    return false;
  }

  function runPhase2(d1) {
    // Replay the phase-1 path on cp/ep to read the phase-2 coordinates.
    const cp = cp0.slice(), ep = ep0.slice();
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      const ncp = new Array(8), nep = new Array(12);
      for (let t = 0; t < 8; t++) ncp[t] = cp[CP_MOVE[m * 8 + t]];
      for (let t = 0; t < 12; t++) nep[t] = ep[EP_MOVE[m * 12 + t]];
      for (let t = 0; t < 8; t++) cp[t] = ncp[t];
      for (let t = 0; t < 12; t++) ep[t] = nep[t];
    }
    const probe = new Cubie();
    probe.cp = cp; probe.ep = ep;
    const e6 = edge6Of(probe), c6 = corner6Of(probe), sp = slicePermOf(probe);
    const parity = parityOf(probe);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = h2(e6, c6, sp, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (dfs2(d1, d2, e6, c6, sp, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (over) return;
    }
  }

  function dfs1(depth, togo, flip, twist, slice, last) {
    if (++counter.used >= stopAt) { over = true; return; }
    if (togo === 0) {
      if (h1(flip, twist, slice) === 0) runPhase2(depth);
      return;
    }
    if (h1(flip, twist, slice) > togo) return;
    const next = AFTER1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      dfs1(depth + 1, togo - 1, TB.flip[flip * 18 + m], TB.twist[twist * 18 + m],
        TB.slice[slice * 18 + m], (m / 3) | 0);
      if (over) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !over; d1++) dfs1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, used: counter.used - startUsed };
}

// ---------- whole-cube rotations: six views ----------
// A facelet is a position plus an outward normal, in a frame with x right,
// y up, z front. Rotating the cube moves every facelet; relabelling the
// colours so the centres are canonical again gives another view of the same
// cube, whose two-phase subgroup is a different one (the old F/B faces, or
// the old R/L faces, play the U/D role). A solution of the rotated view maps
// back move by move through the rotation.
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FL_POS = [], FL_NOR = [];
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
  let p;
  if (f === 0) p = [c - 1, 1, r - 1];
  else if (f === 1) p = [1, 1 - r, 1 - c];
  else if (f === 2) p = [c - 1, 1 - r, 1];
  else if (f === 3) p = [c - 1, -1, 1 - r];
  else if (f === 4) p = [-1, 1 - r, c - 1];
  else p = [1 - c, 1 - r, -1];
  FL_POS.push(p);
  FL_NOR.push(NORMALS[f]);
}
const FL_KEY = new Map(FL_POS.map((p, i) => [p.join(',') + '|' + FL_NOR[i].join(','), i]));
const faceOfNormal = (n) => {
  if (n[1] === 1) return 0; if (n[1] === -1) return 3;
  if (n[0] === 1) return 1; if (n[0] === -1) return 4;
  if (n[2] === 1) return 2; return 5;
};
// Each view: the inverse rotation (where a sticker now at a place came from)
// and the face map sending a move of the rotated view back to the original.
// FB-up turns F into U: (x,y,z) -> (x,z,-y); RL-up turns R into U: (x,y,z) -> (-y,x,z).
const VIEWS = [
  { inv: (p) => p, faceMap: [0, 1, 2, 3, 4, 5] },
  { inv: (p) => [p[0], -p[2], p[1]], faceMap: null },
  { inv: (p) => [p[1], -p[0], p[2]], faceMap: null },
];
for (const v of VIEWS) if (!v.faceMap) v.faceMap = NORMALS.map((n) => faceOfNormal(v.inv(n)));

function rotatedFacelets(s, view) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const q = view.inv(FL_POS[i]), m = view.inv(FL_NOR[i]);
    out[i] = s[FL_KEY.get(q.join(',') + '|' + m.join(','))];
  }
  const relabel = {};
  for (let f = 0; f < 6; f++) relabel[out[9 * f + 4]] = FACES[f];
  return out.map((ch) => relabel[ch]).join('');
}

// Node budget for the whole set; easy cubes donate their leftover to the
// hard ones through the pool. Per-cube budget = pool left / cubes left; each
// of the six views gets a sixth of it.
const TOTAL_POOL = 360000000;

/** Best solution over the six views. Returns the move list, or null. */
function solveCube(facelets, cubeBudget) {
  const orig = Cubie.fromFacelets(facelets);
  if (!orig) return null;
  let best = null;
  const counter = { used: 0 };
  const viewCap = Math.ceil(cubeBudget / 6);
  // Six views: each of the three rotations, forward and as its inverse cube.
  for (let vi = 0; vi < 6; vi++) {
    const view = VIEWS[(vi / 2) | 0];
    const fwd = vi % 2 === 0;
    const s = view === VIEWS[0] ? facelets : rotatedFacelets(facelets, view);
    const cube = view === VIEWS[0] ? orig : Cubie.fromFacelets(s);
    if (!cube) continue;
    // Inverse view: solve the inverse cube, then invert the solution.
    const target = fwd ? cube : cube.inverse();
    const remain = cubeBudget - counter.used;
    if (remain <= 0) break;
    const stopAt = counter.used + Math.min(viewCap, remain);
    const r = searchView(target, stopAt, counter);
    if (!r.moves) continue;
    let back = r.moves.map((m) => view.faceMap[(m / 3) | 0] * 3 + (m % 3));
    if (!fwd) back = back.reverse().map(moveInv);
    if (!orig.copy().apply(back).solved()) continue; // never trust an unverified map
    if (!best || back.length < best.length) best = back;
  }
  return { moves: best, used: counter.used };
}

// ---------- driver: one set of ten cubes ----------
// Reads /input/<id>/cube.txt, writes /output/<id>/solution.txt, creating the
// output directory. A cube that cannot be read or parsed still gets an answer
// file (an empty move list, valid format, worth no points) so one bad instance
// never takes the other nine down with it.
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
let poolLeft = TOTAL_POOL;
for (let idx = 0; idx < ids.length; idx++) {
  const id = ids[idx];
  let text = '\n';
  try {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cubeBudget = Math.floor(poolLeft / (ids.length - idx));
    const r = solveCube(facelets, cubeBudget);
    poolLeft -= r ? r.used : 0;
    if (r && r.moves) text = r.moves.map(moveName).join(' ') + '\n';
  } catch {
    text = '\n';
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text);
}
