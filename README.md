# rubiks-cube-solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Bounty-Hunter99/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Bounty-Hunter99/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Node 22 Rubik's Cube solver for make.fun's cube sprint: a Kociemba two-phase search with runtime-generated pruning tables (including a joint twist x flip table), a global phase-2 transposition table, total-length bounded improvement, and conjugates over all three axes plus inverse cubes. Search effort is budgeted by node count, never by the clock, so every run answers identically.

## Run it

```sh
node main.ts
```

It reads each `/input/<id>/cube.txt` facelet string and writes `/output/<id>/solution.txt` with a half-turn-metric move sequence that solves the cube.

---

<sub>Entered on [make.fun](https://make.fun/?ref=7053etrm&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
