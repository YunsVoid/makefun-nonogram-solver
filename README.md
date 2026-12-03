# Nonogram solver — make.fun bounty (2 December 2026)

One program answers a whole set of nonogram instances in a single run.
Node 22 runs it as `node /bot/main.ts` (plain JavaScript in a `.ts` file:
only erasable syntax is used — in fact no TypeScript syntax at all),
standard library only, nothing installed.

## Layout

```
main.ts    the solver (repo root — see "Layout decision" below)
LICENSE    MIT
README.md  this file
```

No `bot/` directory: in the grading container the repository is mounted
read-only at `/bot`, so `main.ts` at the repo root **is** `/bot/main.ts` at
run time. A `bot/main.ts` inside the repo would land at `/bot/bot/main.ts`
and never run. This matches the sibling `tiny-spreadsheet` kit's rule
("main.ts at your repository's root … runs as `node /bot/main.ts`").

## Input / output

- Input: `$MAKEFUN_INPUT_DIR/<id>/puzzle.txt` (default `/input`).
- Output: `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (default `/output`),
  creating each `<id>/` directory itself.

### `puzzle.txt` (verified against the official kit)

```
<width> <height>
<row 0 block lengths, top to bottom>
...
<row H-1 block lengths>
<column 0 block lengths, left to right>
...
<column W-1 block lengths>
```

A row/column with no blocks is written `0`; numbers are separated by
single spaces. Verified against the kit's generator
(`program/generator/subject/generate.mjs`) and checker
(`program/scorer/checker/check.mjs`): kit bundle
`7838144a878a1eb16b2265564a8d7e559603eb0608b3f145675c353f860aed73`,
all 46 kit files matched `kit.json` hashes.

### `solution.txt`

`<height>` lines of `<width>` characters: `#` filled, `.` empty, one
trailing newline per line.

> Format verified against the official kit (see `puzzle.txt` above); the
> parser still tolerates an empty line for an empty clue and commas as
> separators, in case a future set writes them that way.

## Algorithm

1. **Line solving (DP).** For each row/column, a forward/backward dynamic
   program over its block lengths finds every placement consistent with
   the cells already known. A cell is fixed when every placement agrees
   on it. Lines are iterated to a fixpoint through an incremental work
   queue (a line that changes enqueues every line crossing it). A line
   that becomes fully determined is validated against its clue
   (`lineMatches`); a branch can complete a line with values that
   violate its clue, and that must count as a contradiction.
2. **Probing.** At every search node, after line solving stalls, each
   unknown cell is tried filled and empty (in index order, filled
   first), each trial propagated from the two lines crossing the cell.
   A value that contradicts is ruled out and the other trial's fully
   propagated grid is adopted; cells both trials agree on are fixed
   and propagation re-runs. Passes repeat until a full pass moves
   nothing. Probing alone finishes most medium puzzles; a trial that
   finishes the grid ends the search.
3. **Backtracking search.** When probing stalls, branch on the most
   constrained unsolved line — the one with the fewest remaining
   placements, counted by DP (ties: fewer unknown cells, then lowest
   id). While that line has few placements (≤ 48) try each in
   leftmost-first order; otherwise branch on that line's most balanced
   unknown cell (the one whose fill count is closest to half the
   placements), most likely value first. Placement counts are recomputed
   fresh at every node — never cached — so backtracking can never branch
   on a count from another grid. After every branch, propagation
   re-runs, seeded with the branched line and every line crossing it.
4. **Deterministic budgets.** Search is bounded by two counters that
   depend only on the puzzle's area, never by wall time, so two runs
   write identical bytes: a node counter (≤ 900 cells: 5000 nodes;
   ≤ 2600: 2000; larger: 500) and a DP-work counter (one work unit is
   one DP pass over one line; ≤ 900 cells: 50,000; ≤ 2600: 400,000;
   larger: 60,000). No clock, no randomness, no environment-dependent
   iteration anywhere in the solving path.
5. **Best-effort finish.** If the budget runs out, the remaining unknown
   cells are filled by majority vote of their exact row/column
   marginals, computed in log space (placement counts overflow 64-bit
   integers on long lines) and combined as a sum of log-odds. This beats
   an all-empty guess by a wide margin on dense puzzles — but the
   checker scores an instance 1,000 only for a grid satisfying every
   clue and 0 otherwise, so a finished-but-wrong grid still earns 0;
   the vote only matters for keeping the answer in the stated format.

## Local run

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Testing (official kit, practice set + freshly drawn sets)

The official kit was fetched from
`https://make.fun/c/nonogram-solver-01-run-20261202/kit` and verified
file by file against `kit.json` (46/46 hashes and sizes match;
bundle `7838144a…`). The scorer is all-or-nothing per instance: a
grid satisfying every clue earns 1,000, any other grid 0, so the only
thing that matters is fully solving instances. The house baseline
(`baselines/line-guess`, line solving + 100 shallow guesses) solves
only small instances.

Verified with the kit's own scorer (`program/scorer/score.ts`) and
with `makefun grade-local --driver process`:

| set | solver score | house score | solved | wall time |
|-----|-------------|-------------|--------|-----------|
| practice (kit) | **600,000** | 200,000 | i001–i006 | ~8 s |
| fresh set 1 (drawn from a random seed) | **600,000** | 300,000 | i001–i006 | ~8 s |
| fresh set 2 | **600,000** | 300,000 | i001–i006 | ~7 s |
| fresh set 3 | **600,000** | 400,000 | i001–i006 | ~6 s |

`grade-local` on the practice set: status `finished`, valid, total
6000 (6 × 1000), two executions 7.62 s / 7.64 s of the 60 s budget,
`result_sha256 d2a2bd5cbf90dd3f27bb7b5903711453eb842cb0982626b9bee930011bb7579a`,
size 35,304 bytes (2 files counted), `prize_eligible: true`, no flags.
Two runs of the whole set write byte-identical output (`diff -r`
clean), and the solver never reads the clock.

Work profile (practice set): the four small puzzles solve in
80–651 DP work units; the two medium puzzles (40–50 a side) solve
with probing in 8,693 and 75,313 units (0.1 s / 1.1 s). The four
60–70 puzzles each burn their 60,000-unit work cap in ~1.5 s without
solving: after line solving they still have ~4,000 unknown cells and
thousands of placements a line, so their search trees are far beyond
any 60-second budget — the kit's own reference search (probing +
depth-first, 200,000 line solves, 7–12 s a puzzle) does not solve
them either. The entry therefore banks on the six smaller instances,
which it solves on every set drawn so far (4/4), while the house
solves 2–4 of the small ones and no medium one.

The solver's own line solver, placement counter/enumerator and fill
counts were also checked against brute force on 3000 + 2000 random
small lines (0 failures), including with one scratch object shared
across all cases.

## Known limits

- Random planted grids at these sizes are far harder than
  picture-like nonograms: line solving fixes almost nothing (often
  < 2% of cells) on the 40–70 puzzles, so they need search far beyond
  what fits in 60 s — the kit's own reference search does not solve
  them either. The solver still answers every instance in the stated
  format within the wall budget (6–8 s a set on this machine).
- The house baseline is a line solver with guessing ("line-guess
  1.0.0"). This entry beats it on every set drawn so far (600,000 vs
  200,000–400,000), because probing finishes the medium puzzles the
  house cannot. The scored set is drawn after the deadline from drand
  round 34527612, so the same margin is expected but not guaranteed:
  on the scored set the house could solve up to 4 small puzzles
  (400,000), still below this entry's 600,000 if it solves its usual
  six.
- The entry is self-contained (Node built-ins only). It does not copy
  the kit's solver module: the line DP, probing and search here are
  this entry's own implementation of the standard techniques.
