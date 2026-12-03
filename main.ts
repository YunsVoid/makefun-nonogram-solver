// Nonogram solver for make.fun "Build the best nonogram solver" (2 December 2026).
//
// One program answers a whole set (10 instances) in a single run:
//   input : $MAKEFUN_INPUT_DIR/<id>/puzzle.txt  (default /input)
//   output: $MAKEFUN_OUTPUT_DIR/<id>/solution.txt (default /output)
//
// puzzle.txt (assumed format, see README.md):
//   first line: "<width> <height>"
//   next <height> lines: the block lengths of each row, top to bottom
//   next <width> lines: the block lengths of each column, left to right
//   a row/column with no blocks is an empty line (or "0"); numbers are
//   separated by spaces (commas are tolerated).
//
// solution.txt: <height> lines of <width> characters, '#' filled, '.' empty.
//
// Algorithm: exact line solving by dynamic programming (every placement of a
// line's blocks consistent with the cells already known; a cell is fixed when
// every placement agrees on it), iterated to a fixpoint over rows and columns
// with an incremental work queue, then probing (every unknown cell tried both
// ways with propagation; a value that contradicts is ruled out, and cells
// both trials agree on are fixed), then deterministic backtracking search.
// Search branches on the most constrained unsolved line (fewest remaining
// placements, counted by DP): it tries that line's placements in
// leftmost-first order while there are few, and otherwise branches on that
// line's most balanced unknown cell (the one whose fill count is closest to
// half the placements), most likely value first. Placement counts are
// recomputed fresh at every node (no cache), so backtracking can never
// branch on a count from another grid. Everything is a pure
// function of the input bytes: no clock, no randomness, so two runs write
// identical bytes. Search is bounded by deterministic counters (search
// nodes and DP work units, never wall time), so the bound cannot make two
// runs differ. If the budget runs out, the remaining unknown cells are
// filled by majority vote of their exact row/column marginals (computed in
// log space, since placement counts overflow), so an answer is still written.
//
// Node 22 runs this file directly (plain JavaScript in a .ts file: only
// erasable syntax is used, in fact no TypeScript syntax at all), standard
// library only, nothing installed.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Cell values in the working grid: 0 = empty, 1 = filled, 2 = unknown.
const EMPTY = 0;
const FILLED = 1;
const UNKNOWN = 2;

// Deterministic search budgets: counted nodes and DP work units, never wall
// time. The budget depends on the puzzle's area, because a search node costs
// roughly a propagation pass and grows with the grid: small grids get a
// generous budget (they usually solve in tens of nodes), large ones a small
// one, so the whole 10-puzzle set stays well inside its 60-second wall
// budget even when several large puzzles cannot be finished. One work unit
// is one dynamic-programming pass over one line (a line solve, a placement
// count, a fill-count pass or a placement enumeration); the work counter is
// the only clock the solver reads, and it is a pure function of the input.
function nodeLimitFor(area) {
  if (area <= 900) return 5000;
  if (area <= 2600) return 2000;
  return 500;
}
function workLimitFor(area) {
  if (area <= 900) return 50000;
  if (area <= 2600) return 400000;
  return 60000;
}
const PLACEMENT_CAP = 48; // branch on placements only while a line has few
const FILL_CAP = 1000000; // cap on per-cell fill counts (avoids overflow)

// ------------------------------------------------------------- line solver
//
// solveLine(clue, s, n, sc): s is a length-n array of EMPTY/FILLED/UNKNOWN.
// Fixes every cell whose value is the same in all placements of clue that
// agree with s. Returns -1 on contradiction, 0 if nothing changed, 1 if
// at least one cell was fixed. s is updated in place. sc is a scratch
// object from makeScratch (created on the fly when omitted).

function makeScratch(maxN, maxM) {
  const cells = (maxN + 1) * (maxM + 1);
  return {
    F: new Uint8Array(cells),
    B: new Uint8Array(cells),
    CF: new Uint32Array(cells),
    CB: new Uint32Array(cells),
    pref: new Uint16Array(maxN + 1),
    canEmpty: new Uint8Array(maxN),
    canFill: new Uint8Array(maxN),
    diff: new Int16Array(maxN + 1),
    fill: new Float64Array(maxN),
    diffF: new Float64Array(maxN + 1),
    tmp: new Uint8Array(maxN),
  };
}

function solveLine(clue, s, n, sc) {
  sc = sc ?? makeScratch(n, clue.length);
  const m = clue.length;
  const w = m + 1; // stride of the (n+1) x (m+1) DP tables
  const F = sc.F;
  const B = sc.B;
  const pref = sc.pref;
  // The tables are reused across calls: clear them, because the DP reads
  // boundary cells (F[0][j>0], B[n][j<m]) that its loops never write.
  F.fill(0);
  B.fill(0);
  for (let i = 0; i < n; i++) pref[i + 1] = pref[i] + (s[i] === EMPTY ? 1 : 0);

  // F[i][j]: the first j blocks fit inside cells [0, i).
  F[0] = 1;
  for (let i = 1; i <= n; i++) {
    const row = i * w;
    const prev = (i - 1) * w;
    const emptyOk = s[i - 1] !== FILLED;
    for (let j = 0; j <= m; j++) {
      let v = 0;
      if (emptyOk && F[prev + j]) v = 1; // cell i-1 empty
      if (!v && j > 0) {
        const b = clue[j - 1];
        if (i >= b && pref[i] - pref[i - b] === 0) {
          if (i - b === 0) {
            if (F[j - 1]) v = 1;
          } else if (s[i - b - 1] !== FILLED && F[(i - b - 1) * w + j - 1]) {
            v = 1; // block j-1 ends at i, separator cell i-b-1 empty
          }
        }
      }
      F[row + j] = v;
    }
  }
  if (!F[n * w + m]) return -1;

  // B[i][j]: blocks j..m-1 fit inside cells [i, n).
  B[n * w + m] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const row = i * w;
    const next = (i + 1) * w;
    const emptyOk = s[i] !== FILLED;
    for (let j = m; j >= 0; j--) {
      let v = 0;
      if (emptyOk && B[next + j]) v = 1; // cell i empty
      if (!v && j < m) {
        const b = clue[j];
        if (i + b <= n && pref[i + b] - pref[i] === 0) {
          if (i + b === n) {
            if (B[n * w + j + 1]) v = 1;
          } else if (s[i + b] !== FILLED && B[(i + b + 1) * w + j + 1]) {
            v = 1; // block j starts at i, separator cell i+b empty
          }
        }
      }
      B[row + j] = v;
    }
  }

  // A cell can be empty when some split of the blocks fits around it.
  const canEmpty = sc.canEmpty;
  for (let i = 0; i < n; i++) {
    let v = 0;
    const frow = i * w;
    const brow = (i + 1) * w;
    for (let j = 0; j <= m; j++) {
      if (F[frow + j] && B[brow + j]) { v = 1; break; }
    }
    canEmpty[i] = v;
  }
  // A cell can be filled when some block of some placement covers it.
  const canFill = sc.canFill;
  const diff = sc.diff;
  for (let i = 0; i <= n; i++) diff[i] = 0;
  for (let j = 0; j < m; j++) {
    const b = clue[j];
    for (let st = 0; st + b <= n; st++) {
      const okPre = st === 0 ? !!F[j] : (s[st - 1] !== FILLED && !!F[(st - 1) * w + j]);
      if (!okPre || pref[st + b] - pref[st] !== 0) continue;
      const okPost =
        st + b === n ? !!B[n * w + j + 1] : (s[st + b] !== FILLED && !!B[(st + b + 1) * w + j + 1]);
      if (!okPost) continue;
      diff[st]++;
      diff[st + b]--;
    }
  }
  let run = 0;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    run += diff[i];
    canFill[i] = run > 0 ? 1 : 0;
    if (s[i] === UNKNOWN) {
      if (!canFill[i] && !canEmpty[i]) return -1;
      if (canFill[i] && !canEmpty[i]) { s[i] = FILLED; changed = 1; }
      else if (!canFill[i] && canEmpty[i]) { s[i] = EMPTY; changed = 1; }
    }
  }
  return changed;
}

// Count the placements of clue consistent with s, capped at cap+1.
function countPlacements(clue, s, n, cap, sc) {
  sc = sc ?? makeScratch(n, clue.length);
  const m = clue.length;
  const w = m + 1;
  const C = sc.CF;
  const pref = sc.pref;
  C.fill(0); // reused table: the DP reads C[0][j>0], which its loops never write
  for (let i = 0; i < n; i++) pref[i + 1] = pref[i] + (s[i] === EMPTY ? 1 : 0);
  const LIM = cap + 1;
  C[0] = 1;
  for (let i = 1; i <= n; i++) {
    const row = i * w;
    const prev = (i - 1) * w;
    const emptyOk = s[i - 1] !== FILLED;
    for (let j = 0; j <= m; j++) {
      let v = 0;
      if (emptyOk) v += C[prev + j];
      if (j > 0) {
        const b = clue[j - 1];
        if (i >= b && pref[i] - pref[i - b] === 0) {
          if (i - b === 0) v += C[j - 1];
          else if (s[i - b - 1] !== FILLED) v += C[(i - b - 1) * w + j - 1];
        }
      }
      C[row + j] = v > LIM ? LIM : v;
    }
  }
  return C[n * w + m];
}

// Fill counts: total placements of clue consistent with s (capped at cap),
// and sc.fill[i] = the number of those placements (capped) in which cell i
// is filled. Returns the total.
function lineFillCounts(clue, s, n, cap, sc) {
  sc = sc ?? makeScratch(n, clue.length);
  const m = clue.length;
  const w = m + 1;
  const CF = sc.CF;
  const CB = sc.CB;
  const pref = sc.pref;
  CF.fill(0);
  CB.fill(0); // reused tables: the DPs read boundary cells their loops never write
  sc.fill.fill(0); // cleared up front: the total===0 early return below leaves it as is
  for (let i = 0; i < n; i++) pref[i + 1] = pref[i] + (s[i] === EMPTY ? 1 : 0);
  const LIM = cap + 1;
  CF[0] = 1;
  for (let i = 1; i <= n; i++) {
    const row = i * w;
    const prev = (i - 1) * w;
    const emptyOk = s[i - 1] !== FILLED;
    for (let j = 0; j <= m; j++) {
      let v = 0;
      if (emptyOk) v += CF[prev + j];
      if (j > 0) {
        const b = clue[j - 1];
        if (i >= b && pref[i] - pref[i - b] === 0) {
          if (i - b === 0) v += CF[j - 1];
          else if (s[i - b - 1] !== FILLED) v += CF[(i - b - 1) * w + j - 1];
        }
      }
      CF[row + j] = v > LIM ? LIM : v;
    }
  }
  const total = CF[n * w + m];
  if (total === 0) return 0;
  CB[n * w + m] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const row = i * w;
    const next = (i + 1) * w;
    const emptyOk = s[i] !== FILLED;
    for (let j = m; j >= 0; j--) {
      let v = 0;
      if (emptyOk) v += CB[next + j];
      if (j < m) {
        const b = clue[j];
        if (i + b <= n && pref[i + b] - pref[i] === 0) {
          if (i + b === n) v += CB[n * w + j + 1];
          else if (s[i + b] !== FILLED) v += CB[(i + b + 1) * w + j + 1];
        }
      }
      CB[row + j] = v > LIM ? LIM : v;
    }
  }
  const fill = sc.fill;
  const diffF = sc.diffF;
  for (let i = 0; i <= n; i++) diffF[i] = 0;
  for (let j = 0; j < m; j++) {
    const b = clue[j];
    for (let st = 0; st + b <= n; st++) {
      if (pref[st + b] - pref[st] !== 0) continue;
      let pre;
      if (st === 0) pre = CF[j];
      else if (s[st - 1] !== FILLED) pre = CF[(st - 1) * w + j];
      else continue;
      let post;
      if (st + b === n) post = CB[n * w + j + 1];
      else if (s[st + b] !== FILLED) post = CB[(st + b + 1) * w + j + 1];
      else continue;
      const ways = pre * post;
      if (ways <= 0) continue;
      const wv = ways > cap ? cap : ways;
      diffF[st] += wv;
      diffF[st + b] -= wv;
    }
  }
  let run = 0;
  for (let i = 0; i < n; i++) {
    run += diffF[i];
    fill[i] = run > cap ? cap : run;
  }
  return total;
}

// Enumerate every placement of clue consistent with s (at most cap of them),
// each as a length-n array of 0/1, in leftmost-first order.
function enumPlacements(clue, s, n, cap) {
  const out = [];
  const cur = new Uint8Array(n);
  const m = clue.length;
  const suf = new Uint16Array(m + 1); // suf[j] = sum of (clue[k]+1) for k >= j
  for (let j = m - 1; j >= 0; j--) suf[j] = suf[j + 1] + clue[j] + 1;
  const rec = (j, pos) => {
    if (out.length >= cap) return;
    if (j === m) {
      for (let i = pos; i < n; i++) if (s[i] === FILLED) return;
      out.push(cur.slice());
      return;
    }
    const b = clue[j];
    const last = n - (suf[j] - 1); // latest start of block j
    for (let st = pos; st <= last; st++) {
      let ok = true;
      for (let i = pos; i < st; i++) {
        if (s[i] === FILLED) { ok = false; break; } // forced cell left uncovered
      }
      if (!ok) break; // a later start leaves that cell uncovered too
      for (let i = st; i < st + b; i++) {
        if (s[i] === EMPTY) { ok = false; break; }
      }
      if (!ok) continue;
      if (st + b < n && s[st + b] === FILLED) continue; // separator must be empty
      for (let i = st; i < st + b; i++) cur[i] = 1;
      rec(j + 1, st + b + 1);
      for (let i = st; i < st + b; i++) cur[i] = 0;
      if (out.length >= cap) return;
    }
  };
  rec(0, 0);
  return out;
}

// ------------------------------------------------------------------ parsing

function parsePuzzle(text) {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
  let p = 0;
  while (p < lines.length && lines[p].trim() === '') p++;
  const head = (lines[p++] ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
  const W = head[0] | 0;
  const H = head[1] | 0;
  const readClue = () => {
    if (p >= lines.length) return [];
    const s = lines[p++].trim();
    if (s === '') return [];
    return s.split(/[\s,]+/).filter(Boolean).map(Number).filter((v) => v > 0);
  };
  const rows = [];
  const cols = [];
  for (let i = 0; i < H; i++) rows.push(readClue());
  for (let i = 0; i < W; i++) cols.push(readClue());
  return { W, H, rows, cols };
}

// ------------------------------------------------------------ solver state

function createSolver(W, H, rows, cols) {
  let maxM = 0;
  for (const cl of rows) if (cl.length > maxM) maxM = cl.length;
  for (const cl of cols) if (cl.length > maxM) maxM = cl.length;
  return {
    W, H, rows, cols,
    sc: makeScratch(Math.max(W, H), maxM),
    nodes: 0,
    nodeLimit: nodeLimitFor(W * H),
    work: 0,
    workLimit: workLimitFor(W * H),
  };
}

function lineOf(ctx, g, id, tmp) {
  // Copy line id's cells into tmp; return its unknown count. Line ids:
  // 0..H-1 are rows, H..H+W-1 are columns.
  const { W, H } = ctx;
  let unk = 0;
  if (id < H) {
    for (let i = 0; i < W; i++) { tmp[i] = g[id * W + i]; if (tmp[i] === UNKNOWN) unk++; }
  } else {
    const c = id - H;
    for (let i = 0; i < H; i++) { tmp[i] = g[i * W + c]; if (tmp[i] === UNKNOWN) unk++; }
  }
  return unk;
}

// Run the line solver to a fixpoint. seed lists the lines to start from
// (all lines when omitted); a line that changes enqueues every line
// crossing it. Returns false on contradiction.
// Check a fully determined line against its clue (run lengths must match
// exactly). Used by propagate for lines with no unknown cells: those are
// skipped by the DP solver, but a branch can complete a line with values
// that violate its clue, and that must be caught as a contradiction.
function lineMatches(clue, s, n) {
  let j = 0;
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (s[i] === FILLED) run++;
    else if (run > 0) {
      if (j >= clue.length || clue[j] !== run) return false;
      j++;
      run = 0;
    }
  }
  if (run > 0) {
    if (j >= clue.length || clue[j] !== run) return false;
    j++;
  }
  return j === clue.length;
}

function propagate(g, ctx, seed) {
  const { W, H, rows, cols, sc } = ctx;
  const total = H + W;
  const inQ = new Uint8Array(total);
  const q = [];
  const start = seed ?? Array.from({ length: total }, (_, i) => i);
  for (const id of start) {
    if (!inQ[id]) { inQ[id] = 1; q.push(id); }
  }
  const tmp = sc.tmp;
  for (let head = 0; head < q.length; head++) {
    const id = q[head];
    inQ[id] = 0;
    if (id < H) {
      const r = id;
      let unk = 0;
      for (let i = 0; i < W; i++) { tmp[i] = g[r * W + i]; if (tmp[i] === UNKNOWN) unk++; }
      if (unk === 0) {
        if (!lineMatches(rows[r], tmp, W)) return false;
        continue;
      }
      ctx.work++;
      if (solveLine(rows[r], tmp, W, sc) < 0) return false;
      for (let c = 0; c < W; c++) {
        if (g[r * W + c] !== tmp[c]) {
          g[r * W + c] = tmp[c];
          const cid = H + c;
          if (!inQ[cid]) { inQ[cid] = 1; q.push(cid); }
        }
      }
    } else {
      const c = id - H;
      let unk = 0;
      for (let i = 0; i < H; i++) { tmp[i] = g[i * W + c]; if (tmp[i] === UNKNOWN) unk++; }
      if (unk === 0) {
        if (!lineMatches(cols[c], tmp, H)) return false;
        continue;
      }
      ctx.work++;
      if (solveLine(cols[c], tmp, H, sc) < 0) return false;
      for (let r = 0; r < H; r++) {
        if (g[r * W + c] !== tmp[r]) {
          g[r * W + c] = tmp[r];
          if (!inQ[r]) { inQ[r] = 1; q.push(r); }
        }
      }
    }
  }
  return true;
}

function isSolved(g) {
  for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) return false;
  return true;
}

// Probing on `g` (changed in place; `g` is already propagated to a
// fixpoint). Every unknown cell is tried filled and empty, each trial
// propagated from the two lines crossing the cell. A value that
// contradicts is ruled out (the other trial's grid, fully propagated, is
// adopted); cells both trials agree on are fixed and propagation re-runs.
// Passes repeat until a full pass moves nothing. Returns 'solved' when a
// trial or a propagation finishes the grid, 'contradiction' when both
// values of some cell contradict (or a propagation contradicts), and
// 'stuck' otherwise — including when the deterministic work budget runs
// out mid-pass, in which case `g` is left in a valid propagated state.
// The trial order (cells in index order, FILLED first) is fixed, so the
// result is a pure function of the input.
function probe(g, ctx) {
  const { W, H } = ctx;
  for (let moved = true; moved;) {
    moved = false;
    for (let cell = 0; cell < g.length; cell++) {
      if (g[cell] !== UNKNOWN) continue;
      if (ctx.work >= ctx.workLimit) return 'stuck';
      const r = (cell / W) | 0;
      const c = cell % W;
      const seed = [r, H + c];
      const gF = g.slice();
      gF[cell] = FILLED;
      const okF = propagate(gF, ctx, seed);
      if (okF && isSolved(gF)) { g.set(gF); return 'solved'; }
      if (ctx.work >= ctx.workLimit) return 'stuck';
      const gE = g.slice();
      gE[cell] = EMPTY;
      const okE = propagate(gE, ctx, seed);
      if (okE && isSolved(gE)) { g.set(gE); return 'solved'; }
      if (!okF && !okE) return 'contradiction';
      if (!okF) { g.set(gE); moved = true; continue; }
      if (!okE) { g.set(gF); moved = true; continue; }
      let changed = false;
      for (let i = 0; i < g.length; i++) {
        if (g[i] === UNKNOWN && gF[i] !== UNKNOWN && gF[i] === gE[i]) {
          g[i] = gF[i];
          changed = true;
        }
      }
      if (changed) {
        if (!propagate(g, ctx)) return 'contradiction';
        if (isSolved(g)) return 'solved';
        moved = true;
      }
    }
  }
  return 'stuck';
}

// ------------------------------------------------------------------ search
//
// pickBranch: pick the unsolved line with the fewest remaining placements
// (counted by DP, capped; ties: fewer unknown cells, then lowest id —
// rows before columns). Returns null when solved, else:
//   { id, placements } — try each placement of the line, or
//   { id, cell, first } — set cell `cell` of the line to `first` first.
// Placement counts are recomputed fresh on every call: the search
// backtracks between grids, and a cached count would belong to another grid.
function pickBranch(g, ctx) {
  const { W, H, rows, cols, sc } = ctx;
  const tmp = sc.tmp;
  let bestId = -1;
  let bestCount = Infinity;
  let bestUnk = Infinity;
  for (let id = 0; id < H + W; id++) {
    const u = lineOf(ctx, g, id, tmp);
    if (u === 0) continue;
    const n = id < H ? W : H;
    const clue = id < H ? rows[id] : cols[id - H];
    ctx.work++;
    const c = countPlacements(clue, tmp, n, PLACEMENT_CAP, sc);
    if (c < bestCount || (c === bestCount && u < bestUnk)) {
      bestCount = c;
      bestUnk = u;
      bestId = id;
      if (c <= 1) break;
    }
  }
  if (bestId < 0) return null;
  const isRow = bestId < H;
  const n = isRow ? W : H;
  const clue = isRow ? rows[bestId] : cols[bestId - H];
  lineOf(ctx, g, bestId, tmp);
  if (bestCount <= PLACEMENT_CAP) {
    ctx.work++;
    return { id: bestId, placements: enumPlacements(clue, tmp, n, PLACEMENT_CAP + 1) };
  }
  // Too many placements: branch on the line's most balanced unknown cell.
  ctx.work++;
  const total = lineFillCounts(clue, tmp, n, FILL_CAP, sc);
  const fill = sc.fill;
  let bestCell = -1;
  let bestBal = Infinity;
  let bestFirst = FILLED;
  for (let i = 0; i < n; i++) {
    if (tmp[i] !== UNKNOWN) continue;
    const f = fill[i];
    const bal = Math.abs(f - (total - f));
    if (bal < bestBal) {
      bestBal = bal;
      bestCell = i;
      bestFirst = f * 2 >= total ? FILLED : EMPTY;
    }
  }
  return { id: bestId, cell: bestCell, first: bestFirst };
}

function applyPlacement(g, ctx, id, pl) {
  const { W, H } = ctx;
  if (id < H) {
    for (let i = 0; i < W; i++) g[id * W + i] = pl[i];
  } else {
    const c = id - H;
    for (let i = 0; i < H; i++) g[i * W + c] = pl[i];
  }
}

function dfs(g, ctx) {
  if (++ctx.nodes > ctx.nodeLimit) return false;
  if (ctx.work >= ctx.workLimit) return false;
  // Probe first: it settles cells no single line can, and often finishes
  // the puzzle outright; a contradiction here prunes this branch.
  const pr = probe(g, ctx);
  if (pr === 'solved') return true;
  if (pr === 'contradiction') return false;
  const br = pickBranch(g, ctx);
  if (!br) return true; // solved
  const { W, H } = ctx;
  if (br.placements) {
    // Seed propagation with the branched line AND every line crossing it:
    // the placement was written straight into the grid, so the crossed
    // lines must be re-solved even though the branched line itself has
    // nothing left to deduce.
    const seed = [br.id];
    if (br.id < H) for (let c = 0; c < W; c++) seed.push(H + c);
    else for (let r = 0; r < H; r++) seed.push(r);
    for (const pl of br.placements) {
      const g2 = g.slice();
      applyPlacement(g2, ctx, br.id, pl);
      if (!propagate(g2, ctx, seed)) continue;
      if (dfs(g2, ctx)) { g.set(g2); return true; }
      if (ctx.nodes > ctx.nodeLimit || ctx.work >= ctx.workLimit) return false;
    }
    return false;
  }
  // Single-cell branch on the most balanced unknown cell of the line.
  const isRow = br.id < H;
  const seed = isRow ? [br.id, H + br.cell] : [br.id, br.cell];
  const other = br.first === FILLED ? EMPTY : FILLED;
  for (const v of [br.first, other]) {
    const g2 = g.slice();
    if (isRow) g2[br.id * W + br.cell] = v;
    else g2[br.cell * W + br.id - H] = v;
    // Seed with the branched line and the one line crossing the set cell.
    if (!propagate(g2, ctx, seed)) continue;
    if (dfs(g2, ctx)) { g.set(g2); return true; }
    if (ctx.nodes > ctx.nodeLimit || ctx.work >= ctx.workLimit) return false;
  }
  return false;
}

// Exact per-cell marginals for one line, in log space: pFill[i] is the
// fraction of the line's consistent placements in which cell i is filled.
// Log space is essential: placement counts grow astronomically (a 70-long
// line can have far more than 2^53 placements), so integer counts saturate
// and their ratios go meaningless. Returns { pFill, total } (total is the
// log of the placement count, -Infinity when the line is contradictory).
const LOG_NEG = -1e100;
function logAdd(a, b) {
  if (a === LOG_NEG) return b;
  if (b === LOG_NEG) return a;
  const m = Math.max(a, b);
  return m + Math.log(Math.exp(a - m) + Math.exp(b - m));
}

function lineMarginals(clue, s, n) {
  const m = clue.length;
  const w = m + 1;
  const pref = new Uint16Array(n + 1);
  for (let i = 0; i < n; i++) pref[i + 1] = pref[i] + (s[i] === EMPTY ? 1 : 0);
  const logA = new Float64Array((n + 1) * w).fill(LOG_NEG);
  const logB = new Float64Array((n + 1) * w).fill(LOG_NEG);
  logA[0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      let v = LOG_NEG;
      if (s[i - 1] !== FILLED) v = logAdd(v, logA[(i - 1) * w + j]);
      if (j > 0) {
        const b = clue[j - 1];
        if (i >= b && pref[i] - pref[i - b] === 0) {
          if (i - b === 0) v = logAdd(v, logA[j - 1]);
          else if (s[i - b - 1] !== FILLED) v = logAdd(v, logA[(i - b - 1) * w + j - 1]);
        }
      }
      logA[i * w + j] = v;
    }
  }
  const total = logA[n * w + m];
  const pFill = new Float64Array(n);
  if (total === LOG_NEG) return { pFill, total };
  logB[n * w + m] = 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      let v = LOG_NEG;
      if (s[i] !== FILLED) v = logAdd(v, logB[(i + 1) * w + j]);
      if (j < m) {
        const b = clue[j];
        if (i + b <= n && pref[i + b] - pref[i] === 0) {
          if (i + b === n) v = logAdd(v, logB[n * w + j + 1]);
          else if (s[i + b] !== FILLED) v = logAdd(v, logB[(i + b + 1) * w + j + 1]);
        }
      }
      logB[i * w + j] = v;
    }
  }
  const diff = new Float64Array(n + 1);
  for (let j = 0; j < m; j++) {
    const b = clue[j];
    for (let st = 0; st + b <= n; st++) {
      if (pref[st + b] - pref[st] !== 0) continue;
      let pre;
      if (st === 0) pre = logA[j];
      else if (s[st - 1] !== FILLED) pre = logA[(st - 1) * w + j];
      else continue;
      let post;
      if (st + b === n) post = logB[n * w + j + 1];
      else if (s[st + b] !== FILLED) post = logB[(st + b + 1) * w + j + 1];
      else continue;
      const wgt = Math.exp(pre + post - total);
      if (wgt > 0) { diff[st] += wgt; diff[st + b] -= wgt; }
    }
  }
  let run = 0;
  for (let i = 0; i < n; i++) { run += diff[i]; pFill[i] = run; }
  return { pFill, total };
}

// Fill the remaining unknown cells by majority vote of their exact
// row/column marginals (combined as a sum of log-odds), so a puzzle the
// search could not finish still gets a plausible grid in the stated format
// instead of an all-empty one.
function guessFill(g, ctx) {
  const { W, H, rows, cols } = ctx;
  const rowP = new Float64Array(W * H);
  const colP = new Float64Array(W * H);
  const s = new Uint8Array(Math.max(W, H));
  for (let r = 0; r < H; r++) {
    for (let i = 0; i < W; i++) s[i] = g[r * W + i];
    const { pFill } = lineMarginals(rows[r], s, W);
    for (let c = 0; c < W; c++) rowP[r * W + c] = pFill[c];
  }
  for (let c = 0; c < W; c++) {
    for (let i = 0; i < H; i++) s[i] = g[i * W + c];
    const { pFill } = lineMarginals(cols[c], s, H);
    for (let r = 0; r < H; r++) colP[r * W + c] = pFill[r];
  }
  const logit = (x) => {
    const e = 1e-9;
    x = Math.min(1 - e, Math.max(e, x));
    return Math.log(x / (1 - x));
  };
  for (let i = 0; i < g.length; i++) {
    if (g[i] === UNKNOWN) {
      const p = 1 / (1 + Math.exp(-(logit(rowP[i]) + logit(colP[i]))));
      g[i] = p > 0.5 ? FILLED : EMPTY;
    }
  }
}

// Solve one puzzle. Returns a filled grid (Uint8Array of 0/1, row-major).
export const stats = { nodes: 0, work: 0 };

function solvePuzzle(W, H, rows, cols) {
  const ctx = createSolver(W, H, rows, cols);
  const g = new Uint8Array(W * H).fill(UNKNOWN);
  if (propagate(g, ctx) && !isSolved(g)) {
    dfs(g, ctx);
  }
  stats.nodes = ctx.nodes;
  stats.work = ctx.work;
  if (!isSolved(g)) guessFill(g, ctx);
  for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) g[i] = EMPTY;
  return g;
}

function formatSolution(g, W, H) {
  let out = '';
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) out += g[r * W + c] === FILLED ? '#' : '.';
    out += '\n';
  }
  return out;
}

// ------------------------------------------------------------------- driver

function main() {
  for (const id of readdirSync(INPUT_DIR).sort()) {
    let text;
    try {
      text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
    } catch {
      continue; // not an instance directory
    }
    const { W, H, rows, cols } = parsePuzzle(text);
    if (!W || !H) continue;
    const g = solvePuzzle(W, H, rows, cols);
    const dir = join(OUTPUT_DIR, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'solution.txt'), formatSolution(g, W, H));
  }
}

export { parsePuzzle, solveLine, countPlacements, enumPlacements, lineFillCounts, solvePuzzle, makeScratch };
export { propagate as propagateWithCtx, createSolver };
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
