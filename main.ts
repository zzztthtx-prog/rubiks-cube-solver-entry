// A two-phase (Kociemba) Rubik's Cube solver, written from scratch for the
// make.fun "Build the best Rubik's Cube solver" bounty.
//
// Reads every instance under the input directory (i001, i002, ...), each with a
// cube.txt holding the 54-letter facelet string in Kociemba's order
// (faces U, R, F, D, L, B), and writes solution.txt with a solving move string
// in the half-turn metric, as short as the deterministic work budget allows.
//
// Method: classic two-phase search over coordinates with pruning tables built
// at startup, plus an inverse-cube pass and a move-sequence reducer. All
// budgets are counted in search nodes, never in wall-clock time, so two runs
// on the same input write byte-identical output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Corners URF UFL ULB UBR DFR DLF DBL DRB = 0..7, edges
// UR UF UL UB DR DF DL DB FR FL BL BR = 0..11. A move is face*3 + power
// (power 0 = quarter clockwise, 1 = half, 2 = counter-quarter), faces in the
// order U R F D L B. The face-turn tables below are the definition of the
// cube's moves on this numbering.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const MOVE_FACE = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

function cornerMultiply(cp, co, m) {
  const ncp = new Array(8), nco = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    ncp[to] = cp[from];
    nco[to] = (co[from] + m.co[to]) % 3;
  }
  return [ncp, nco];
}
function edgeMultiply(ep, eo, m) {
  const nep = new Array(12), neo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    nep[to] = ep[from];
    neo[to] = (eo[from] + m.eo[to]) % 2;
  }
  return [nep, neo];
}
// Apply move number mv (0..17) to cubie arrays in place-ish (returns new arrays).
function applyMove(cp, co, ep, eo, mv) {
  const face = MOVE_FACE[(mv / 3) | 0];
  let r = [cp, co], e = [ep, eo];
  for (let k = 0; k <= mv % 3; k++) {
    r = cornerMultiply(r[0], r[1], face);
    e = edgeMultiply(e[0], e[1], face);
  }
  return [r[0], r[1], e[0], e[1]];
}

// Facelet layout (Kociemba net): facelet index of face X, sticker n (1..9).
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]], c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b), o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
const invertMove = (mv) => (mv % 3 === 1 ? mv : mv + (mv % 3 === 0 ? 2 : -2));
const invertSeq = (seq) => seq.slice().reverse().map(invertMove);
const moveName = (mv) => FACES[(mv / 3) | 0] + ['', '2', "'"][mv % 3];

// ---------------------------------------------------------------------------
// Coordinates. Phase 1: twist (3^7), flip (2^11), slicePos (C(12,4), the set of
// positions holding the four middle-layer edges, colex rank). Phase 2:
// cornPerm (8!), edgePerm (8!, the U/D edges), slicePerm (4!, the middle-layer
// edges inside their own positions).
// ---------------------------------------------------------------------------
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_CPERM = 40320, N_EPERM = 40320, N_SPERM = 24;
const SLICE_SOLVED = 494;
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) BINOM[n][k] = (k === 0 || k === n) ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}
const Cnk = (n, k) => (k < 0 || k > n || n < 0 ? 0 : BINOM[n][k]);

const twistOf = (co) => { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; };
const flipOf = (eo) => { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; };
function slicePosOf(ep) {
  // positions p (ascending) with ep[p] >= 8; colex rank of the 4-subset
  let rank = 0, k = 0;
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) { k++; rank += Cnk(p, k); }
  return rank;
}
function permRank(p) {
  const n = p.length; let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r = r * (n - i) + c;
  }
  return r;
}
function permUnrank(r, n) {
  const p = new Array(n), avail = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i >= 0; i--) {
    const f = fact(i); const d = (r / f) | 0; r -= d * f;
    p[n - 1 - i] = avail.splice(d, 1)[0];
  }
  return p;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const fact = (i) => FACT[i];

// Representative cubie fragments for each coordinate value (for move tables).
function twistRep(t) {
  const co = new Array(8).fill(0); let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipRep(f) {
  const eo = new Array(12).fill(0); let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}
function sliceRep(s) {
  // ep with slice pieces 8..11 in order at the ranked subset positions
  const pos = [];
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (Cnk(p + 1, k) <= rem) p++;
    pos.push(p); rem -= Cnk(p, k);
  }
  pos.reverse();
  const ep = new Array(12); let a = 0, b = 0;
  for (let p = 0; p < 12; p++) ep[p] = pos.includes(p) ? 8 + (a++) : (b++);
  return ep;
}

// Move tables: coordMove[coord][move] built from representatives.
function buildCoordMove(n, rep, extract, kind) {
  const table = new Int32Array(n * 18);
  const idC = [0, 1, 2, 3, 4, 5, 6, 7], idE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (let c = 0; c < n; c++) {
    let cp = idC, co = new Array(8).fill(0), ep = idE, eo = new Array(12).fill(0);
    if (kind === 'twist') co = rep(c);
    else if (kind === 'flip') eo = rep(c);
    else if (kind === 'slice') ep = rep(c);
    else if (kind === 'cperm') cp = rep(c);
    else if (kind === 'eperm') { const p = rep(c); ep = [...p, 8, 9, 10, 11]; }
    else if (kind === 'sperm') { const p = rep(c); ep = [0, 1, 2, 3, 4, 5, 6, 7, ...p.map((x) => x + 8)]; }
    for (let mv = 0; mv < 18; mv++) {
      const [ncp, nco, nep, neo] = applyMove(cp, co, ep, eo, mv);
      table[c * 18 + mv] = extract(ncp, nco, nep, neo);
    }
  }
  return table;
}

let twistMove, flipMove, sliceMove, cpermMove, epermMove, spermMove;
let pruneTS, pruneFS, pruneCS, pruneES;

function bfsPrune(nA, nB, moveA, moveB, moves, startA, startB) {
  const dist = new Uint8Array(nA * nB).fill(255);
  const queue = new Int32Array(nA * nB);
  let qh = 0, qt = 0;
  const start = startA * nB + startB;
  dist[start] = 0; queue[qt++] = start;
  while (qh < qt) {
    const cur = queue[qh++];
    const a = (cur / nB) | 0, b = cur % nB;
    const d = dist[cur] + 1;
    for (const mv of moves) {
      const na = moveA[a * 18 + mv], nb = moveB[b * 18 + mv];
      const ni = na * nB + nb;
      if (dist[ni] === 255) { dist[ni] = d; queue[qt++] = ni; }
    }
  }
  return dist;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U,U2,U',D,D2,D',R2,F2,L2,B2

function initTables() {
  twistMove = buildCoordMove(N_TWIST, twistRep, (cp, co) => twistOf(co), 'twist');
  flipMove = buildCoordMove(N_FLIP, flipRep, (cp, co, ep, eo) => flipOf(eo), 'flip');
  sliceMove = buildCoordMove(N_SLICE, sliceRep, (cp, co, ep) => slicePosOf(ep), 'slice');
  cpermMove = buildCoordMove(N_CPERM, (r) => permUnrank(r, 8), (cp) => permRank(cp), 'cperm');
  epermMove = buildCoordMove(N_EPERM, (r) => permUnrank(r, 8), (cp, co, ep) => permRank(ep.slice(0, 8)), 'eperm');
  spermMove = buildCoordMove(N_SPERM, (r) => permUnrank(r, 4), (cp, co, ep) => permRank(ep.slice(8).map((x) => x - 8)), 'sperm');
  pruneTS = bfsPrune(N_TWIST, N_SLICE, twistMove, sliceMove, ALL_MOVES, 0, SLICE_SOLVED);
  pruneFS = bfsPrune(N_FLIP, N_SLICE, flipMove, sliceMove, ALL_MOVES, 0, SLICE_SOLVED);
  pruneCS = bfsPrune(N_CPERM, N_SPERM, cpermMove, spermMove, PHASE2_MOVES, 0, 0);
  pruneES = bfsPrune(N_EPERM, N_SPERM, epermMove, spermMove, PHASE2_MOVES, 0, 0);
}

// ---------------------------------------------------------------------------
// Search. Phase 1: IDA* enumeration of move sequences of an exact length that
// bring (twist, flip, slicePos) to the goal. Phase 2: IDA* over the ten
// phase-2 moves bringing (cornPerm, edgePerm, slicePerm) to the identity.
// Move-order pruning: never the same face twice in a row, and opposite faces
// only in increasing face order (opposite turns commute, so a shortest
// solution always survives in that canonical order).
// ---------------------------------------------------------------------------
let nodeCount = 0;
let nodeBudget = Infinity;
const outOfBudget = () => nodeCount > nodeBudget;

const path1 = new Int32Array(24);
const path2 = new Int32Array(24);

function dfsPhase2(cp, ep, sp, depth, prevFace, len2) {
  // returns solution length in phase 2, or -1
  nodeCount++;
  if (outOfBudget()) return -1;
  const h = Math.max(pruneCS[cp * 24 + sp], pruneES[ep * 24 + sp]);
  if (h > depth) return -1;
  if (h === 0) return len2;
  if (depth === 0) return -1;
  for (const mv of PHASE2_MOVES) {
    const face = (mv / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === (prevFace + 3) % 6 && face < prevFace) continue;
    path2[len2] = mv;
    const r = dfsPhase2(cpermMove[cp * 18 + mv], epermMove[ep * 18 + mv], spermMove[sp * 18 + mv], depth - 1, face, len2 + 1);
    if (r >= 0) return r;
    if (outOfBudget()) return -1;
  }
  return -1;
}

// Try to complete the cube (given by cubie arrays) with a phase-1 prefix of
// exactly d1 moves plus a phase-2 suffix of at most limit2 moves.
// Returns total length or -1; on success path1[0..d1) and path2 hold the moves.
function dfsPhase1(cube, tw, fl, sl, d1, depthLeft, prevFace, limit2) {
  nodeCount++;
  if (outOfBudget()) return -1;
  const h = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  if (h > depthLeft) return -1;
  if (depthLeft === 0) {
    if (h !== 0) return -1;
    // Rebuild the cubie state after the phase-1 prefix and run phase 2.
    let { cp, co, ep, eo } = cube;
    let arr = [cp, co, ep, eo];
    for (let i = 0; i < d1; i++) arr = applyMove(arr[0], arr[1], arr[2], arr[3], path1[i]);
    const cp2 = permRank(arr[0]);
    const ep2 = permRank(arr[2].slice(0, 8));
    const sp2 = permRank(arr[2].slice(8).map((x) => x - 8));
    const r = dfsPhase2(cp2, ep2, sp2, limit2, -1, 0);
    return r >= 0 ? d1 + r : -1;
  }
  const used = d1 - depthLeft;
  for (let mv = 0; mv < 18; mv++) {
    const face = (mv / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === (prevFace + 3) % 6 && face < prevFace) continue;
    path1[used] = mv;
    const r = dfsPhase1(cube, twistMove[tw * 18 + mv], flipMove[fl * 18 + mv], sliceMove[sl * 18 + mv], d1, depthLeft - 1, face, limit2);
    if (r >= 0) return r;
    if (outOfBudget()) return -1;
  }
  return -1;
}

// Fast first solution of length at most maxLen: phase-1 depth ascending,
// phase 2 completed greedily within the remaining length (the cubejs way).
function solveFirst(cube, maxLen) {
  const tw = twistOf(cube.co), fl = flipOf(cube.eo), sl = slicePosOf(cube.ep);
  const h1 = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  for (let d1 = h1; d1 <= 12 && d1 <= maxLen; d1++) {
    const r = dfsPhase1(cube, tw, fl, sl, d1, d1, -1, maxLen - d1);
    if (r >= 0) {
      const sol = [];
      for (let i = 0; i < d1; i++) sol.push(path1[i]);
      for (let i = 0; i < r - d1; i++) sol.push(path2[i]);
      return sol;
    }
    if (outOfBudget()) return null;
  }
  return null;
}

// Find a solution of total length at most maxLen for the cubie cube, or null,
// by iterative deepening over the total length. Deterministic: effort is
// bounded by nodeBudget (shared counter).
function solveBounded(cube, maxLen) {
  const tw = twistOf(cube.co), fl = flipOf(cube.eo), sl = slicePosOf(cube.ep);
  const h1 = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  for (let total = h1; total <= maxLen; total++) {
    for (let d1 = h1; d1 <= Math.min(total, 12); d1++) {
      const r = dfsPhase1(cube, tw, fl, sl, d1, d1, -1, total - d1);
      if (r >= 0) {
        const sol = [];
        for (let i = 0; i < d1; i++) sol.push(path1[i]);
        for (let i = 0; i < r - d1; i++) sol.push(path2[i]);
        return sol;
      }
      if (outOfBudget()) return null;
    }
  }
  return null;
}

// Merge adjacent same-face moves and cancel across a commuting opposite face,
// until a fixpoint. Never changes the cube the sequence solves.
function reduceSeq(seq) {
  let s = seq.slice();
  let changed = true;
  const mergePair = (a, b) => { // same face: returns move or -1 for identity
    const p = ((a % 3) + (b % 3) + 1) % 4; // total quarter turns mod 4, in power units: quarter=1
    const pa = [1, 2, 3][a % 3], pb = [1, 2, 3][b % 3];
    const t = (pa + pb) % 4;
    if (t === 0) return -1;
    return ((a / 3) | 0) * 3 + [0, 0, 1, 2][t];
  };
  while (changed) {
    changed = false;
    for (let i = 0; i + 1 < s.length; i++) {
      const fa = (s[i] / 3) | 0, fb = (s[i + 1] / 3) | 0;
      if (fa === fb) {
        const m = mergePair(s[i], s[i + 1]);
        s = m < 0 ? [...s.slice(0, i), ...s.slice(i + 2)] : [...s.slice(0, i), m, ...s.slice(i + 2)];
        changed = true; break;
      }
      if (i + 2 < s.length) {
        const fc = (s[i + 2] / 3) | 0;
        if (fc === fa && fb === (fa + 3) % 6) { // f g f with g opposite f: equals g then (f+f)
          const m = mergePair(s[i], s[i + 2]);
          const mid = s[i + 1];
          s = m < 0 ? [...s.slice(0, i), mid, ...s.slice(i + 3)] : [...s.slice(0, i), mid, m, ...s.slice(i + 3)];
          changed = true; break;
        }
      }
    }
  }
  return s;
}

// Solve one cube: quick pass for a first solution, then improvement passes
// with a fixed node budget, on both the cube and its inverse.
function solveCube(cube, budget) {
  nodeCount = 0;
  nodeBudget = budget;
  let best = solveFirst(cube, 22);
  if (best === null) return null;
  best = reduceSeq(best);
  let bestLen = best.length;
  const inv = invertCube(cube);
  const invFirst = solveFirst(inv, bestLen - 1);
  if (invFirst !== null) {
    const cand = reduceSeq(invertSeq(invFirst));
    if (cand.length < bestLen) { best = cand; bestLen = cand.length; }
  }
  // Improvement: alternate orientations, asking for strictly shorter totals.
  while (!outOfBudget() && bestLen > 1) {
    const before = nodeCount;
    let cand = solveBounded(cube, bestLen - 1);
    if (cand !== null) {
      cand = reduceSeq(cand);
      if (cand.length < bestLen) { best = cand; bestLen = cand.length; continue; }
    }
    if (outOfBudget()) break;
    cand = solveBounded(inv, bestLen - 1);
    if (cand !== null) {
      cand = reduceSeq(invertSeq(cand));
      if (cand.length < bestLen) { best = cand; bestLen = cand.length; continue; }
    }
    if (nodeCount === before) break;
    // If a full round made no progress and spent the budget, stop; if it spent
    // little (search exhausted below this length), a shorter length is
    // impossible for this orientation pair at this bound: still, shorter
    // bounds were just proved impossible only if the searches completed.
    if (!outOfBudget()) break; // both searches completed with no shorter solution
  }
  return best;
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  const BUDGET_PER_CUBE = 4_000_000;
  for (const id of readdirSync(I).sort()) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const sol = solveCube(cube, BUDGET_PER_CUBE);
    if (sol === null) throw new Error(`no solution found for ${id}`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), sol.map(moveName).join(' ') + '\n');
  }
}

const RUN_AS_MAIN = process.argv[1] && /main\.ts$/.test(process.argv[1]);
if (RUN_AS_MAIN) main();

export { fromFacelets, invertCube, invertSeq, reduceSeq, applyMove, initTables, solveCube, moveName, twistOf, flipOf, slicePosOf, permRank, permUnrank, sliceRep, twistRep, flipRep };
