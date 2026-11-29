# rubiks-cube-solver — a two-phase solver that beats the house baseline

[![competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/toirant/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/toirant/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver for the
[make.fun rubiks-cube-solver-01-run-20261129 bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
($175, top 50 share; deadline 2026-12-02T12:00:00Z, free entry). `main.ts`
reads `/input/<id>/cube.txt` for the ten instances and writes
`/output/<id>/solution.txt` — a space-separated move string in the
half-turn metric — for each one, in a single run of about 6 seconds.

## Practice-set score

**634,497 / 1,000,000** on the kit's practice set (house baseline
two-phase 1.0.0 scores 564,967 on the same set). All ten cubes solved:

| cube | moves | par | points |
|------|-------|-----|--------|
| i001 | 16 | 14 | 812.5 |
| i002 | 21 | 15 | 608.2 |
| i003 | 22 | 14 | 524.0 |
| i004 | 21 | 14 | 555.6 |
| i005 | 19 | 16 | 767.3 |
| i006 | 20 | 14 | 592.0 |
| i007 | 21 | 14 | 555.6 |
| i008 | 19 | 15 | 698.6 |
| i009 | 22 | 16 | 623.1 |
| i010 | 21 | 15 | 608.2 |

## How it solves

A Kociemba-style two-phase search, written from scratch (no copied
solver, no lookup tables shipped in the repo):

- **Phase 1** drives the cube into the subgroup where every corner and
  edge is oriented and the middle-slice edges sit in the middle slice,
  using coordinates for corner orientation (2,187), edge orientation
  (2,048) and slice-edge positions (495).
- **Phase 2** finishes the cube with quarter turns of U and D and half
  turns of the other faces, using corner permutation (40,320), U/D edge
  permutation (40,320) and slice permutation (24).
- All move tables and pruning tables are **built at startup by
  breadth-first search from the solved state** — nothing is shipped as a
  data file, so the repo stays far under the 1 MiB cap.
- The search is **branch and bound on the total move count**: one
  phase-1 depth-first search (moves ordered by successor heuristic, phase
  1 capped at 11 moves), and at every subgroup state that could beat the
  best total so far, a phase-2 search with iterative deepening finds that
  state's shortest finish.
- Work is budgeted by a **fixed node budget per cube** (10M nodes, with a
  smaller cap per phase-2 attempt) — never by the clock — so two runs
  write byte-identical output. Verified: two runs on the practice set
  produce identical files.

## Running it

Node 22+ (erasable TypeScript only, standard library only, no installs,
no network):

```sh
node main.ts   # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

## License

MIT — see [LICENSE](LICENSE).
