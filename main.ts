// Rubik's Cube solver for the make.fun rubiks-cube-solver-01-run-20261129 bounty.
//
// A Kociemba-style two-phase search, written from scratch in this session:
// phase 1 drives the cube into the subgroup where every corner and edge is
// oriented and the middle-slice edges sit in the middle slice; phase 2
// finishes the cube with quarter turns of U and D and half turns of the
// other faces. Both phases are guided by pruning tables that are built at
// startup by breadth-first search from the solved state, so the whole
// program is deterministic: every search is cut off by a fixed node budget,
// never by the clock, so two runs write byte-identical output.
//
// Usage: node /bot/main.ts reads /input/<id>/cube.txt for every instance
// directory and writes /output/<id>/solution.txt (moves separated by
// spaces, half-turn metric). It never deletes /output.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const INPUT_DIR = "/input";
const OUTPUT_DIR = "/output";

// ---------------------------------------------------------------------------
// The cube: cubie model, faces in the order U, R, F, D, L, B.
// A state holds the corner permutation and orientation (cp, co: 8 corners)
// and the edge permutation and orientation (ep, eo: 12 edges). Corner and
// edge slots are numbered URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB and
// UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
// ---------------------------------------------------------------------------

const FACES = "URFDLB";

// One clockwise quarter turn of each face, as cubie moves: for a slot `to`,
// the cubie now there came from slot cp[to] / ep[to], twisted by co[to] /
// flipped by eo[to]. (The standard cubejs/Kociemba face turns.)
const BASE_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BASE_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASE_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BASE_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

interface Move {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

interface CubeState {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

// Compose two moves: apply `a` first, then `b`.
function composeMove(a: Move, b: Move): Move {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    const s = b.cp[i];
    cp[i] = a.cp[s];
    co[i] = (a.co[s] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const s = b.ep[i];
    ep[i] = a.ep[s];
    eo[i] = (a.eo[s] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m is face (m / 3) | 0, power m % 3 (0 quarter, 1 half,
// 2 counter-quarter), in the order U, U2, U', R, R2, R', ... B'.
const MOVES: Move[] = [];
for (let f = 0; f < 6; f++) {
  const base: Move = { cp: BASE_CP[f], co: BASE_CO[f], ep: BASE_EP[f], eo: BASE_EO[f] };
  const half = composeMove(base, base);
  MOVES.push(base, half, composeMove(half, base));
}

// Phase 2 uses only U, U2, U', D, D2, D', R2, L2, F2, B2.
const P2: number[] = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

function moveName(m: number): string {
  return FACES[(m / 3) | 0] + ["", "2", "'"][m % 3];
}

// Apply move m to a cubie state, in place.
function applyMoveToState(s: CubeState, m: number): void {
  const mv = MOVES[m];
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    const f = mv.cp[i];
    ncp[i] = s.cp[f];
    nco[i] = (s.co[f] + mv.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const f = mv.ep[i];
    nep[i] = s.ep[f];
    neo[i] = (s.eo[f] + mv.eo[i]) % 2;
  }
  s.cp = ncp;
  s.co = nco;
  s.ep = nep;
  s.eo = neo;
}

function cloneState(s: CubeState): CubeState {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}

function isSolved(s: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Facelet strings: Kociemba order, faces U, R, F, D, L, B, nine facelets
// each, read row by row as the face is seen from outside with U up.
// ---------------------------------------------------------------------------

const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ["URF", "UFL", "ULB", "UBR", "DFR", "DLF", "DBL", "DRB"];
const EDGE_COLOR = ["UR", "UF", "UL", "UB", "DR", "DF", "DL", "DB", "FR", "FL", "BL", "BR"];

function parseFacelets(s: string): CubeState | null {
  if (s.length !== 54) return null;
  for (let i = 0; i < 54; i++) if (FACES.indexOf(s[i]) < 0) return null;
  for (let f = 0; f < 6; f++) if (s[9 * f + 4] !== FACES[f]) return null;
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  const seenC = new Set<number>();
  const seenE = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (
      ori < 3 &&
      s[CORNER_FACELET[i][ori]] !== "U" &&
      s[CORNER_FACELET[i][ori]] !== "D"
    ) {
      ori++;
    }
    if (ori === 3) return null;
    const first = s[CORNER_FACELET[i][ori]];
    const second = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const third = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (
        CORNER_COLOR[k][0] === first &&
        CORNER_COLOR[k][1] === second &&
        CORNER_COLOR[k][2] === third
      ) {
        j = k;
        break;
      }
    }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) {
        j = k;
        break;
      }
    }
    if (j < 0) {
      for (let k = 0; k < 12; k++) {
        if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) {
          j = k;
          break;
        }
      }
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function toFacelets(s: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][n];
    }
  }
  return out.join("");
}

// ---------------------------------------------------------------------------
// Coordinates. Twist (corner orientation, 0..2186), flip (edge orientation,
// 0..2047), slice (which 4 of the 12 slots hold the middle-slice edges,
// 0..494), corner permutation (0..40319), U/D edge permutation (0..40319)
// and middle-slice edge permutation (0..23).
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Binomial coefficients C[n][k] for n up to 12.
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array<number>(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}

function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

function twistToCo(t: number, co: number[]): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
}

function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}

function flipToEo(f: number, eo: number[]): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f & 1;
    sum += eo[i];
    f >>= 1;
  }
  eo[11] = sum % 2;
}

// Index of the set of slots holding the slice edges (FR, FL, BL, BR).
// Positions p0 < p1 < p2 < p3 are mirrored to q[k] = 11 - p[3-k] so that
// the solved cube (slice edges in the last four slots) has index 0; the
// index is C[q0][1] + C[q1][2] + C[q2][3] + C[q3][4].
function sliceOf(ep: number[]): number {
  const p = [-1, -1, -1, -1];
  let k = 0;
  for (let j = 0; j < 12; j++) {
    if (ep[j] >= 8) p[k++] = j;
  }
  let idx = 0;
  for (let kk = 0; kk < 4; kk++) idx += CNK[11 - p[3 - kk]][kk + 1];
  return idx;
}

function slicePositions(idx: number, pos: number[]): void {
  let rest = idx;
  let q3 = 3;
  while (q3 + 1 <= 11 && CNK[q3 + 1][4] <= rest) q3++;
  rest -= CNK[q3][4];
  let q2 = 2;
  while (q2 + 1 < q3 && CNK[q2 + 1][3] <= rest) q2++;
  rest -= CNK[q2][3];
  let q1 = 1;
  while (q1 + 1 < q2 && CNK[q1 + 1][2] <= rest) q1++;
  rest -= CNK[q1][2];
  let q0 = 0;
  while (q0 + 1 < q1 && CNK[q0 + 1][1] <= rest) q0++;
  const q = [q0, q1, q2, q3];
  for (let k = 0; k < 4; k++) pos[k] = 11 - q[3 - k];
}

// An edge permutation with the slice edges at the indexed slots and the
// U/D edges filling the rest in order.
function sliceToEp(idx: number, ep: number[]): void {
  const pos = [0, 0, 0, 0];
  slicePositions(idx, pos);
  let u = 0;
  let s = 0;
  for (let j = 0; j < 12; j++) {
    if (s < 4 && pos[s] === j) {
      ep[j] = 8 + s;
      s++;
    } else {
      ep[j] = u;
      u++;
    }
  }
}

// Factorial number system (Lehmer code) for a permutation of 0..n-1.
function permIndex(arr: number[], off: number, n: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[off + j] < arr[off + i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}

function permFromIndex(idx: number, n: number, out: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  let rest = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (rest / f) | 0;
    out[i] = avail[q];
    avail.splice(q, 1);
    rest -= q * f;
  }
}

// Permutation of the four slice edges over the four slice slots.
function slicePermOf(ep: number[]): number {
  const a = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  return permIndex(a, 0, 4);
}

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CORN = 40320;
const N_EDGE = 40320;
const N_SP = 24;

// Move tables, built once at startup by applying each move to every
// coordinate value and reading the coordinate back.
let TWIST_MOVE: Uint16Array = new Uint16Array(0);
let FLIP_MOVE: Uint16Array = new Uint16Array(0);
let SLICE_MOVE: Uint16Array = new Uint16Array(0);
let CORN_MOVE: Uint16Array = new Uint16Array(0);
let EDGE_MOVE: Uint16Array = new Uint16Array(0);
let SP_MOVE: Uint16Array = new Uint16Array(0);

// Pruning tables: exact depths from the solved state, built by BFS.
let PRUNE_TF: Uint8Array = new Uint8Array(0); // twist x flip
let PRUNE_ST: Uint8Array = new Uint8Array(0); // slice x twist
let PRUNE_SF: Uint8Array = new Uint8Array(0); // slice x flip
let PRUNE_SC: Uint8Array = new Uint8Array(0); // slice-perm x corner-perm
let PRUNE_SE: Uint8Array = new Uint8Array(0); // slice-perm x edge-perm

let tablesBuilt = false;

function buildMoveTables(): void {
  TWIST_MOVE = new Uint16Array(N_TWIST * 18);
  FLIP_MOVE = new Uint16Array(N_FLIP * 18);
  SLICE_MOVE = new Uint16Array(N_SLICE * 18);
  CORN_MOVE = new Uint16Array(N_CORN * 10);
  EDGE_MOVE = new Uint16Array(N_EDGE * 10);
  SP_MOVE = new Uint16Array(N_SP * 10);

  const co = new Array<number>(8);
  const co2 = new Array<number>(8);
  for (let t = 0; t < N_TWIST; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 8; i++) co2[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      TWIST_MOVE[t * 18 + m] = twistOf(co2);
    }
  }

  const eo = new Array<number>(12);
  const eo2 = new Array<number>(12);
  for (let f = 0; f < N_FLIP; f++) {
    flipToEo(f, eo);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 12; i++) eo2[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      FLIP_MOVE[f * 18 + m] = flipOf(eo2);
    }
  }

  const ep = new Array<number>(12);
  const ep2 = new Array<number>(12);
  for (let s = 0; s < N_SLICE; s++) {
    sliceToEp(s, ep);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 12; i++) ep2[i] = ep[mv.ep[i]];
      SLICE_MOVE[s * 18 + m] = sliceOf(ep2);
    }
  }

  const cp = new Array<number>(8);
  const cp2 = new Array<number>(8);
  for (let c = 0; c < N_CORN; c++) {
    permFromIndex(c, 8, cp);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2[k]];
      for (let i = 0; i < 8; i++) cp2[i] = cp[mv.cp[i]];
      CORN_MOVE[c * 10 + k] = permIndex(cp2, 0, 8);
    }
  }

  const e8 = new Array<number>(8);
  const e82 = new Array<number>(8);
  for (let e = 0; e < N_EDGE; e++) {
    permFromIndex(e, 8, e8);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2[k]];
      for (let i = 0; i < 8; i++) e82[i] = e8[mv.ep[i]];
      EDGE_MOVE[e * 10 + k] = permIndex(e82, 0, 8);
    }
  }

  const sp = new Array<number>(4);
  const sp2 = new Array<number>(4);
  const full = new Array<number>(12);
  const full2 = new Array<number>(12);
  for (let p = 0; p < N_SP; p++) {
    permFromIndex(p, 4, sp);
    for (let j = 0; j < 8; j++) full[j] = j;
    for (let j = 0; j < 4; j++) full[8 + j] = 8 + sp[j];
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2[k]];
      for (let i = 0; i < 12; i++) full2[i] = full[mv.ep[i]];
      for (let j = 0; j < 4; j++) sp2[j] = full2[8 + j] - 8;
      SP_MOVE[p * 10 + k] = permIndex(sp2, 0, 4);
    }
  }
}

// Breadth-first depths over a product of two coordinates: state a * nB + b,
// move tables moveA / moveB, nMoves moves. 255 means unreached (never
// happens for the coordinates used here; the heuristics treat it as 0).
function bfsPair(
  nA: number,
  nB: number,
  moveA: Uint16Array,
  moveB: Uint16Array,
  nMoves: number,
): Uint8Array {
  const size = nA * nB;
  const dist = new Uint8Array(size);
  dist.fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / nB) | 0;
    const b = s - a * nB;
    const d = dist[s] + 1;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[baseA + m] * nB + moveB[baseB + m];
      if (dist[ns] === 255) {
        dist[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

function buildPruneTables(): void {
  PRUNE_TF = bfsPair(N_TWIST, N_FLIP, TWIST_MOVE, FLIP_MOVE, 18);
  PRUNE_ST = bfsPair(N_SLICE, N_TWIST, SLICE_MOVE, TWIST_MOVE, 18);
  PRUNE_SF = bfsPair(N_SLICE, N_FLIP, SLICE_MOVE, FLIP_MOVE, 18);
  PRUNE_SC = bfsPair(N_SP, N_CORN, SP_MOVE, CORN_MOVE, 10);
  PRUNE_SE = bfsPair(N_SP, N_EDGE, SP_MOVE, EDGE_MOVE, 10);
}

function buildTables(): void {
  if (tablesBuilt) return;
  buildMoveTables();
  buildPruneTables();
  tablesBuilt = true;
}

// Phase 1 lower bound: the most moves still needed to reach the subgroup.
function heur1(twist: number, flip: number, slice: number): number {
  let h = PRUNE_TF[twist * N_FLIP + flip];
  const a = PRUNE_ST[slice * N_TWIST + twist];
  if (a > h) h = a;
  const b = PRUNE_SF[slice * N_FLIP + flip];
  if (b > h) h = b;
  return h === 255 ? 0 : h;
}

// Phase 2 lower bound.
function heur2(corn: number, edge: number, sp: number): number {
  let h = PRUNE_SC[sp * N_CORN + corn];
  const e = PRUNE_SE[sp * N_EDGE + edge];
  if (e > h) h = e;
  return h === 255 ? 0 : h;
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Search. Branch and bound on the total move count: one phase-1 depth-first
// search to depth 12 (moves ordered by successor heuristic, so it dives
// toward the subgroup first). At every subgroup state whose lower bound
// beats the best total found so far, a phase-2 search with iterative
// deepening finds that state's shortest finish. Work is bounded by a fixed
// node budget per cube (and a smaller cap per phase-2 attempt), never by
// time, so the result is deterministic.
// ---------------------------------------------------------------------------

const PHASE1_MAX = 11;
const PHASE2_MAX = 18;
const TOTAL_MAX = 30;
const NODE_BUDGET = 10000000;
const NODE_BUDGET_FALLBACK = 15000000;
const ATTEMPT_BUDGET = 15000;

let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let attemptNodes = 0;
let attemptAborted = false;
let best = TOTAL_MAX + 1;
let bestPath: number[] | null = null;
const path: number[] = [];

export const STATS = { nodesUsed: 0, cubesSolved: 0, g1Visits: 0 };

// The cubie state along the current phase-1 path, kept up to date in
// place (no allocation while searching) so a subgroup state's phase-2
// coordinates can be read off directly.
const curCp = new Array<number>(8);
const curCo = new Array<number>(8);
const curEp = new Array<number>(12);
const curEo = new Array<number>(12);
const tmpCp = new Array<number>(8);
const tmpCo = new Array<number>(8);
const tmpEp = new Array<number>(12);
const tmpEo = new Array<number>(12);

function resetCubie(s: CubeState): void {
  for (let i = 0; i < 8; i++) {
    curCp[i] = s.cp[i];
    curCo[i] = s.co[i];
  }
  for (let i = 0; i < 12; i++) {
    curEp[i] = s.ep[i];
    curEo[i] = s.eo[i];
  }
}

function applyCubie(m: number): void {
  const mv = MOVES[m];
  for (let i = 0; i < 8; i++) {
    const f = mv.cp[i];
    tmpCp[i] = curCp[f];
    tmpCo[i] = (curCo[f] + mv.co[i]) % 3;
  }
  for (let i = 0; i < 8; i++) {
    curCp[i] = tmpCp[i];
    curCo[i] = tmpCo[i];
  }
  for (let i = 0; i < 12; i++) {
    const f = mv.ep[i];
    tmpEp[i] = curEp[f];
    tmpEo[i] = (curEo[f] + mv.eo[i]) % 2;
  }
  for (let i = 0; i < 12; i++) {
    curEp[i] = tmpEp[i];
    curEo[i] = tmpEo[i];
  }
}

function inverseMove(m: number): number {
  const face = (m / 3) | 0;
  const pow = m % 3;
  // A quarter turn inverts to a counter-quarter, a half turn to itself,
  // and a counter-quarter to a quarter turn.
  return face * 3 + (pow === 0 ? 2 : pow === 1 ? 1 : 0);
}

// Phase 2: finish a subgroup state within `maxD` moves. Returns true when
// a finish is found, in which case `path` holds the whole solution (the
// caller truncates it back to the phase-1 prefix afterwards).
function dfs2(
  corn: number,
  edge: number,
  sp: number,
  depth: number,
  maxD: number,
  baseDepth: number,
  lastFace: number,
  prevFace: number,
): boolean {
  if (aborted || attemptAborted) return false;
  nodes++;
  attemptNodes++;
  if (nodes > nodeLimit) {
    aborted = true;
    return false;
  }
  if (attemptNodes > ATTEMPT_BUDGET) {
    attemptAborted = true;
    return false;
  }
  if (corn === 0 && edge === 0 && sp === 0) {
    if (baseDepth + depth < best) {
      best = baseDepth + depth;
      bestPath = path.slice();
    }
    return true;
  }
  if (depth >= maxD) return false;
  const h = heur2(corn, edge, sp);
  if (depth + h > maxD) return false;
  // Try the ten phase-2 moves in order of increasing successor heuristic,
  // so a short finish is found early.
  const cand: number[] = [];
  for (let k = 0; k < 10; k++) {
    const m = P2[k];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (
      lastFace >= 0 &&
      prevFace >= 0 &&
      face === ((lastFace + 3) % 6) &&
      face === prevFace
    ) {
      continue;
    }
    const nc = CORN_MOVE[corn * 10 + k];
    const ne = EDGE_MOVE[edge * 10 + k];
    const nsp = SP_MOVE[sp * 10 + k];
    cand.push(k, heur2(nc, ne, nsp));
  }
  for (let i = 2; i < cand.length; i += 2) {
    const k = cand[i];
    const hh = cand[i + 1];
    let j = i - 2;
    while (j >= 0 && cand[j + 1] > hh) {
      cand[j + 2] = cand[j];
      cand[j + 3] = cand[j + 1];
      j -= 2;
    }
    cand[j + 2] = k;
    cand[j + 3] = hh;
  }
  for (let i = 0; i < cand.length; i += 2) {
    const k = cand[i];
    const m = P2[k];
    const face = (m / 3) | 0;
    path.push(m);
    if (
      dfs2(
        CORN_MOVE[corn * 10 + k],
        EDGE_MOVE[edge * 10 + k],
        SP_MOVE[sp * 10 + k],
        depth + 1,
        maxD,
        baseDepth,
        face,
        lastFace,
      )
    ) {
      return true;
    }
    path.pop();
    if (aborted || attemptAborted) return false;
  }
  return false;
}

// Phase 1: drive the cube into the subgroup within 12 moves, trying a
// phase-2 finish at every subgroup state that could beat the best total.
function dfs1(
  twist: number,
  flip: number,
  slice: number,
  depth: number,
  lastFace: number,
  prevFace: number,
): void {
  if (aborted) return;
  nodes++;
  if (nodes > nodeLimit) {
    aborted = true;
    return;
  }
  const h1 = heur1(twist, flip, slice);
  // Cannot reach the subgroup within the phase-1 depth left.
  if (depth + h1 > PHASE1_MAX) return;
  // No strictly better total can pass through this node.
  if (depth + h1 >= best) return;
  if (twist === 0 && flip === 0 && slice === 0) {
    STATS.g1Visits++;
    const corn = permIndex(curCp, 0, 8);
    const edge = permIndex(curEp, 0, 8);
    const sp = slicePermOf(curEp);
    const h2 = heur2(corn, edge, sp);
    if (depth + h2 < best) {
      // Iterative deepening finds this state's shortest finish.
      const maxD2 = Math.min(PHASE2_MAX, best - 1 - depth);
      attemptNodes = 0;
      attemptAborted = false;
      for (let d = h2; d <= maxD2; d++) {
        if (dfs2(corn, edge, sp, 0, d, depth, lastFace, prevFace)) break;
        if (aborted || attemptAborted) break;
      }
      // A successful phase-2 search leaves its moves on the path.
      path.length = depth;
    }
    if (aborted) return;
  }
  if (depth >= PHASE1_MAX) return;
  // Try the eighteen moves in order of increasing successor heuristic, so
  // the search dives toward the subgroup along the most promising moves
  // first and a short solution is found early, tightening the bound.
  const cand: number[] = [];
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (
      lastFace >= 0 &&
      prevFace >= 0 &&
      face === ((lastFace + 3) % 6) &&
      face === prevFace
    ) {
      continue;
    }
    cand.push(
      m,
      heur1(
        TWIST_MOVE[twist * 18 + m],
        FLIP_MOVE[flip * 18 + m],
        SLICE_MOVE[slice * 18 + m],
      ),
    );
  }
  for (let i = 2; i < cand.length; i += 2) {
    const k = cand[i];
    const hh = cand[i + 1];
    let j = i - 2;
    while (j >= 0 && cand[j + 1] > hh) {
      cand[j + 2] = cand[j];
      cand[j + 3] = cand[j + 1];
      j -= 2;
    }
    cand[j + 2] = k;
    cand[j + 3] = hh;
  }
  for (let i = 0; i < cand.length; i += 2) {
    const m = cand[i];
    const face = (m / 3) | 0;
    path.push(m);
    applyCubie(m);
    dfs1(
      TWIST_MOVE[twist * 18 + m],
      FLIP_MOVE[flip * 18 + m],
      SLICE_MOVE[slice * 18 + m],
      depth + 1,
      face,
      lastFace,
    );
    applyCubie(inverseMove(m));
    path.pop();
    if (aborted) return;
  }
}

export function solveCube(start: CubeState): number[] | null {
  buildTables();
  const twist = twistOf(start.co);
  const flip = flipOf(start.eo);
  const slice = sliceOf(start.ep);
  best = TOTAL_MAX + 1;
  bestPath = null;
  path.length = 0;
  nodes = 0;
  aborted = false;
  nodeLimit = NODE_BUDGET;
  resetCubie(start);
  dfs1(twist, flip, slice, 0, -1, -1);
  STATS.nodesUsed += nodes;
  if (bestPath !== null) {
    STATS.cubesSolved++;
    return bestPath;
  }
  // Fallback: the same search with a much larger budget. Still a fixed
  // amount of work, so still deterministic.
  best = TOTAL_MAX + 1;
  bestPath = null;
  path.length = 0;
  nodes = 0;
  aborted = false;
  nodeLimit = NODE_BUDGET_FALLBACK;
  resetCubie(start);
  dfs1(twist, flip, slice, 0, -1, -1);
  STATS.nodesUsed += nodes;
  if (bestPath !== null) STATS.cubesSolved++;
  return bestPath;
}

// Entry point.
// ---------------------------------------------------------------------------

function main(): void {
  buildTables();
  const ids = readdirSync(INPUT_DIR)
    .filter((d) => /^i\d{3}$/.test(d))
    .sort();
  for (const id of ids) {
    const text = readFileSync(join(INPUT_DIR, id, "cube.txt"), "utf8").trim();
    const cube = parseFacelets(text);
    let out = "";
    if (cube !== null) {
      const moves = solveCube(cube);
      if (moves !== null) out = moves.map((m) => moveName(m)).join(" ");
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, "solution.txt"), out, "utf8");
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();

// Test hook: lets a local harness reach the solver's internals without
// changing how the entry runs.
export function internals(): Record<string, unknown> {
  return {
    parseFacelets,
    toFacelets,
    twistOf,
    twistToCo,
    flipOf,
    flipToEo,
    sliceOf,
    sliceToEp,
    permIndex,
    permFromIndex,
    slicePermOf,
    applyMoveToState,
    isSolved,
    cloneState,
    moveName,
    buildTables,
    solveCube,
    MOVES,
    P2,
    tables: () => ({
      TWIST_MOVE,
      FLIP_MOVE,
      SLICE_MOVE,
      CORN_MOVE,
      EDGE_MOVE,
      SP_MOVE,
      PRUNE_TF,
      PRUNE_ST,
      PRUNE_SF,
      PRUNE_SC,
      PRUNE_SE,
    }),
  };
}
