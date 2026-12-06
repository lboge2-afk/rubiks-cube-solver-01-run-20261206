[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/lboge2-afk/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/lboge2-afk/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun)

# Rubik's Cube solver — make.fun rubiks-cube-solver-01-run-20261206

Kociemba two-phase solver in TypeScript (Node 22, no dependencies). Phase 1
is pruned by three tables at once — (flip, slice), (twist, slice) and
(twist, flip) — and every cube is solved from six views (three axes, each
forward and as its inverse cube), keeping the shortest solution. All budgets
are node counts, never the clock, so two runs are byte-identical.

Practice grade-local: **716,323** (mean 18.8 moves; practice ceiling 838,982).
