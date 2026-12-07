// Rubik's Cube solver for make.fun: Kociemba two-phase search, v4.
// v4 tunes v2: all six variants get a stage-1 solution and are
// improved in promise order, stage-2a budget is a shared pool
// (per-cube cap first, then redistribution to unproven variants
// with resumable per-depth enumeration), the total-bounded
// search uses an exact corner-distance bound, and hot paths
// avoid recomputing bounds and allocations. Node budget 47M.
// Phase 1 drives twist/flip/UD-slice coordinates to the G1 subgroup,
// phase 2 permutes inside G1. Move and pruning tables are generated
// at startup from the cubie move definitions; search effort is
// budgeted by node count, never by the clock, so runs are identical.
// v2 adds a twist x flip pruning table, a global phase-2
// transposition table and G1-state cache shared across cubes and
// conjugates, incremental corner-coordinate tracking during phase-1
// enumeration, and a phase-1 depth cap at the G1 diameter (12).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const CF = [[8,9,20],[6,18,38],[0,36,47],[2,45,11],[29,26,15],[27,44,24],[33,53,42],[35,17,51]];
const EF = [[5,10],[7,19],[3,37],[1,46],[32,16],[28,25],[30,43],[34,52],[23,12],[21,41],[50,39],[48,14]];
const CCOL = ['URF','UFL','ULB','UBR','DFR','DLF','DBL','DRB'];
const ECOL = ['UR','UF','UL','UB','DR','DF','DL','DB','FR','FL','BL','BR'];
// Quarter turns U R F D L B as cubie permutations + orientation deltas.
const BASIC = [
 {cp:[3,0,1,2,4,5,6,7],co:[0,0,0,0,0,0,0,0],ep:[3,0,1,2,4,5,6,7,8,9,10,11],eo:[0,0,0,0,0,0,0,0,0,0,0,0]},
 {cp:[4,1,2,0,7,5,6,3],co:[2,0,0,1,1,0,0,2],ep:[8,1,2,3,11,5,6,7,4,9,10,0],eo:[0,0,0,0,0,0,0,0,0,0,0,0]},
 {cp:[1,5,2,3,0,4,6,7],co:[1,2,0,0,2,1,0,0],ep:[0,9,2,3,4,8,6,7,1,5,10,11],eo:[0,1,0,0,0,1,0,0,1,1,0,0]},
 {cp:[0,1,2,3,5,6,7,4],co:[0,0,0,0,0,0,0,0],ep:[0,1,2,3,5,6,7,4,8,9,10,11],eo:[0,0,0,0,0,0,0,0,0,0,0,0]},
 {cp:[0,2,6,3,4,1,5,7],co:[0,1,2,0,0,2,1,0],ep:[0,1,10,3,4,5,9,7,8,2,6,11],eo:[0,0,0,0,0,0,0,0,0,0,0,0]},
 {cp:[0,1,3,7,4,5,2,6],co:[0,0,1,2,0,0,2,1],ep:[0,1,2,11,4,5,6,10,8,9,3,7],eo:[0,0,0,1,0,0,0,1,0,0,1,1]},
];
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let cur = { cp:[0,1,2,3,4,5,6,7], co:[0,0,0,0,0,0,0,0], ep:[0,1,2,3,4,5,6,7,8,9,10,11], eo:[0,0,0,0,0,0,0,0,0,0,0,0] };
  for (let p = 0; p < 3; p++) { cur = compose(cur, BASIC[f]); MOVES.push(cur); }
}
function compose(a, b) { // cube a, then move b
  const cp = [], co = [], ep = [], eo = [];
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
function applyMoves(cube, moves) { let c = cube; for (const m of moves) c = compose(c, MOVES[m]); return c; }

function parseCube(s) {
  const cp = [], co = [], ep = [], eo = [];
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
    const a = s[CF[i][ori]], b = s[CF[i][(ori+1)%3]], c = s[CF[i][(ori+2)%3]];
    cp[i] = CCOL.findIndex(x => x[0] === a && x[1] === b && x[2] === c);
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]], b = s[EF[i][1]];
    let j = ECOL.findIndex(x => x[0] === a && x[1] === b), o = 0;
    if (j < 0) { j = ECOL.findIndex(x => x[0] === b && x[1] === a); o = 1; }
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---- coordinates ----
const FACT = [1,1,2,6,24,120,720,5040];
const C = (n,k) => { if (k<0||k>n) return 0; let r=1; for (let i=0;i<k;i++) r = r*(n-i)/(i+1); return r; };
function twistOf(co) { let t=0; for (let i=0;i<7;i++) t = t*3+co[i]; return t; }
function flipOf(eo) { let f=0; for (let i=0;i<11;i++) f = (f<<1)|eo[i]; return f; }
function sliceOf(ep) {
  let rank=0, j=0;
  for (let i=0;i<12;i++) if (ep[i]>=8) { j++; rank += C(i,j); }
  return 494-rank;
}
function permOf(p) { // Lehmer code, p length n<=8
  let r=0; const n=p.length;
  for (let i=0;i<n;i++) { let k=0; for (let j=i+1;j<n;j++) if (p[j]<p[i]) k++; r += k*FACT[n-1-i]; }
  return r;
}
function cornerPermOf(cp) { return permOf(cp); }
function udEdgePermOf(ep) { return permOf(ep.slice(0,8)); }
function slicePermOf(ep) { return permOf(ep.slice(8).map(x=>x-8)); }
function permDecode(coord, n) {
  const p = new Array(n), avail = [];
  for (let i=0;i<n;i++) avail.push(i);
  for (let i=0;i<n;i++) { const f = FACT[n-1-i], k = (coord/f)|0; coord -= k*f; p[i] = avail.splice(k,1)[0]; }
  return p;
}

// ---- move tables ----
const twistMove = new Int16Array(2187*18), flipMove = new Int16Array(2048*18), sliceMove = new Int16Array(495*18);
for (let t=0;t<2187;t++) {
  const co = new Array(8); let x=t, sum=0;
  for (let i=6;i>=0;i--) { co[i]=x%3; sum+=co[i]; x=(x/3)|0; }
  co[7]=(3-(sum%3))%3;
  for (let m=0;m<18;m++) { const mv=MOVES[m], nc=new Array(8); for (let i=0;i<8;i++) nc[i]=(co[mv.cp[i]]+mv.co[i])%3; twistMove[t*18+m]=twistOf(nc); }
}
for (let t=0;t<2048;t++) {
  const eo = new Array(12); let par=0;
  for (let i=0;i<11;i++) { eo[i]=(t>>(10-i))&1; par^=eo[i]; }
  eo[11]=par;
  for (let m=0;m<18;m++) { const mv=MOVES[m], ne=new Array(12); for (let i=0;i<12;i++) ne[i]=(eo[mv.ep[i]]+mv.eo[i])&1; flipMove[t*18+m]=flipOf(ne); }
}
for (let s=0;s<495;s++) {
  // decode: slice edges (values 8..11) at positions given by rank 494-s
  let rank = 494-s; const pos=[];
  for (let j=4;j>=1;j--) { let p=j-1; while (C(p+1,j)<=rank) p++; pos[j-1]=p; rank-=C(p,j); }
  const ep = new Array(12); let a=0,b=8;
  for (let i=0;i<12;i++) ep[i] = pos.includes(i) ? b++ : a++;
  for (let m=0;m<18;m++) { const mv=MOVES[m], ne=new Array(12); for (let i=0;i<12;i++) ne[i]=ep[mv.ep[i]]; sliceMove[s*18+m]=sliceOf(ne); }
}
const P2 = [0,1,2,9,10,11,4,7,13,16]; // U U2 U' D D2 D' R2 F2 L2 B2
const cornerMove18 = new Uint16Array(40320*18);
for (let c=0;c<40320;c++) {
  const cp = permDecode(c,8);
  for (let m=0;m<18;m++) { const mv=MOVES[m], nc=new Array(8); for (let i=0;i<8;i++) nc[i]=cp[mv.cp[i]]; cornerMove18[c*18+m]=permOf(nc); }
}
const cornerMove = new Uint16Array(40320*10), edgeMove = new Uint16Array(40320*10), slicePermMove = new Uint8Array(24*10);
for (let c=0;c<40320;c++) {
  const cp = permDecode(c,8);
  for (let k=0;k<10;k++) { const mv=MOVES[P2[k]], nc=new Array(8); for (let i=0;i<8;i++) nc[i]=cp[mv.cp[i]]; cornerMove[c*10+k]=permOf(nc); }
}
for (let c=0;c<40320;c++) {
  const ep = permDecode(c,8);
  for (let k=0;k<10;k++) { const mv=MOVES[P2[k]], ne=new Array(8); for (let i=0;i<8;i++) ne[i]=ep[mv.ep[i]]; edgeMove[c*10+k]=permOf(ne); }
}
for (let c=0;c<24;c++) {
  const sp = permDecode(c,4);
  for (let k=0;k<10;k++) { const mv=MOVES[P2[k]], ne=new Array(4); for (let i=0;i<4;i++) ne[i]=sp[mv.ep[8+i]-8]; slicePermMove[c*10+k]=permOf(ne); }
}

// ---- pruning tables (BFS distances) ----
function bfs(size, expand) {
  const dist = new Int8Array(size).fill(-1);
  const q = new Int32Array(size); let qh=0, qt=0;
  dist[0]=0; q[qt++]=0;
  while (qh<qt) { const s=q[qh++], d=dist[s]+1; expand(s, (ns)=>{ if (dist[ns]<0) { dist[ns]=d; q[qt++]=ns; } }); }
  return dist;
}
const pruneTS = bfs(2187*495, (s,emit)=>{ const t=(s/495)|0, sl=s%495; for (let m=0;m<18;m++) emit(twistMove[t*18+m]*495+sliceMove[sl*18+m]); });
const pruneFS = bfs(2048*495, (s,emit)=>{ const t=(s/495)|0, sl=s%495; for (let m=0;m<18;m++) emit(flipMove[t*18+m]*495+sliceMove[sl*18+m]); });
// Twist x flip joint pruning: BFS over the 2187*2048 product space,
// written as a flat loop (no per-state callback) to keep startup fast.
const pruneTF = (() => {
  const dist = new Int8Array(2187*2048).fill(-1);
  const q = new Int32Array(2187*2048); let qh=0, qt=0;
  dist[0]=0; q[qt++]=0;
  while (qh<qt) {
    const s=q[qh++], d=dist[s]+1, t=(s/2048)|0, f=s%2048;
    const tb=t*18, fb=f*18;
    for (let m=0;m<18;m++) {
      const ns = twistMove[tb+m]*2048 + flipMove[fb+m];
      if (dist[ns]<0) { dist[ns]=d; q[qt++]=ns; }
    }
  }
  return dist;
})();
const pruneCS = bfs(40320*24, (s,emit)=>{ const c=(s/24)|0, sp=s%24; for (let k=0;k<10;k++) emit(cornerMove[c*10+k]*24+slicePermMove[sp*10+k]); });
const pruneES = bfs(40320*24, (s,emit)=>{ const c=(s/24)|0, sp=s%24; for (let k=0;k<10;k++) emit(edgeMove[c*10+k]*24+slicePermMove[sp*10+k]); });
const lb1 = (t,f,s) => Math.max(pruneTS[t*495+s], pruneFS[f*495+s], pruneTF[t*2048+f]);
const lb2 = (c,e,s) => Math.max(pruneCS[c*24+s], pruneES[e*24+s]);
// Corner-only phase-2 distance (BFS on cornerPerm with the ten G1
// moves): a cheap signal for ordering phase-1 children toward G1
// states whose corners are already close to solved.
const cornerDist = bfs(40320, (s,emit)=>{ for (let k=0;k<10;k++) emit(cornerMove[s*10+k]); });
// Largest cornerDist change one move can cause (triangle inequality
// in the corner Cayley graph), for the total-search bound below.
const DCMAX = Math.max(...MOVES.map(mv => cornerDist[permOf(mv.cp)]));
// Exact corner-permutation distance under all 18 moves: an
// admissible bound for total search (every move permutes corners
// by one step of this graph).
const cornerDist18 = bfs(40320, (s,emit)=>{ for (let m=0;m<18;m++) emit(cornerMove18[s*18+m]); });

// ---- search ----
let nodes = 0, budget = Infinity, aborted = false;
const axis = f => f % 3;
function dfs1(t, f, s, left, prevFace, path) {
  if (t===0 && f===0 && s===0) return true;
  if (left===0) return false;
  if (lb1(t,f,s) > left) return false;
  if (++nodes > budget) { aborted = true; return false; }
  for (let m=0;m<18;m++) {
    const face = (m/3)|0;
    if (face===prevFace) continue;
    if (prevFace>=0 && axis(face)===axis(prevFace) && face<prevFace) continue;
    path.push(m);
    if (dfs1(twistMove[t*18+m], flipMove[f*18+m], sliceMove[s*18+m], left-1, face, path)) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}
// Phase-2 transposition table: a G1 state (corner, edge, slice
// coords) that failed with `left` moves remaining under a given
// previous face will fail again at any smaller allowance, for any
// cube or conjugate that reaches it, so one table serves the run.
// Open-addressing hash over typed arrays (a JS Map is far slower
// at this scale); cleared deterministically when it fills.
const TT_SIZE = 1 << 23, TT_MASK = TT_SIZE - 1;
const ttK1 = new Int32Array(TT_SIZE).fill(-1), ttK2 = new Int16Array(TT_SIZE), ttV = new Int8Array(TT_SIZE);
let ttCount = 0;
function ttGet(c, e, s, pf) {
  const k1 = c*40320 + e, k2 = s*7 + pf + 1;
  let h = (Math.imul(k1, 2654435761) ^ Math.imul(k2, 40503)) & TT_MASK;
  while (true) {
    const kk = ttK1[h];
    if (kk === -1) return -1;
    if (kk === k1 && ttK2[h] === k2) return ttV[h];
    h = (h + 1) & TT_MASK;
  }
}
function ttSet(c, e, s, pf, v) {
  if (ttCount > TT_SIZE * 0.7) { ttK1.fill(-1); ttCount = 0; }
  const k1 = c*40320 + e, k2 = s*7 + pf + 1;
  let h = (Math.imul(k1, 2654435761) ^ Math.imul(k2, 40503)) & TT_MASK;
  while (true) {
    const kk = ttK1[h];
    if (kk === -1) { ttK1[h] = k1; ttK2[h] = k2; ttV[h] = v; ttCount++; return; }
    if (kk === k1 && ttK2[h] === k2) { ttV[h] = v; return; }
    h = (h + 1) & TT_MASK;
  }
}
function dfs2(c, e, s, left, prevFace, path, lbIn = -1) {
  if (c===0 && e===0 && s===0) return true;
  if (left===0) return false;
  if ((lbIn >= 0 ? lbIn : lb2(c,e,s)) > left) return false;
  if (ttGet(c,e,s,prevFace) >= left) return false;
  if (++nodes > budget) { aborted = true; return false; }
  if (nodes > softLimit) { softAbort = true; aborted = true; return false; }
  const d = path.length;
  const ks = sc2k[d], cs = sc2c[d], es = sc2e[d], ss = sc2s[d], lbs = sc2lb[d];
  let cnt = 0;
  for (let k=0;k<10;k++) {
    const m = P2[k], face = (m/3)|0;
    if (face===prevFace) continue;
    if (prevFace>=0 && axis(face)===axis(prevFace) && face<prevFace) continue;
    const nc=cornerMove[c*10+k], ne=edgeMove[e*10+k], ns=slicePermMove[s*10+k];
    const lb = lb2(nc,ne,ns);
    if (lb <= left-1) { ks[cnt]=k; cs[cnt]=nc; es[cnt]=ne; ss[cnt]=ns; lbs[cnt]=lb; cnt++; }
  }
  for (let a=1;a<cnt;a++) { // insertion sort by lb
    const k=ks[a], c1=cs[a], e1=es[a], s1=ss[a], l=lbs[a]; let b=a-1;
    while (b>=0 && lbs[b]>l) { ks[b+1]=ks[b]; cs[b+1]=cs[b]; es[b+1]=es[b]; ss[b+1]=ss[b]; lbs[b+1]=lbs[b]; b--; }
    ks[b+1]=k; cs[b+1]=c1; es[b+1]=e1; ss[b+1]=s1; lbs[b+1]=l;
  }
  for (let a=0;a<cnt;a++) {
    path.push(P2[ks[a]]);
    if (dfs2(cs[a],es[a],ss[a],left-1,(P2[ks[a]]/3)|0,path,lbs[a])) return true;
    path.pop();
    if (aborted) return false;
  }
  if (ttCount > TT_SIZE * 0.7) { ttK1.fill(-1); ttCount = 0; }
  ttSet(c, e, s, prevFace, left);
  return false;
}
const sc2k = Array.from({length:24},()=>new Int16Array(10));
const sc2c = Array.from({length:24},()=>new Int32Array(10));
const sc2e = Array.from({length:24},()=>new Int32Array(10));
const sc2s = Array.from({length:24},()=>new Int16Array(10));
const sc2lb = Array.from({length:24},()=>new Int16Array(10));
function solvePhase2(cube) {
  const c = cornerPermOf(cube.cp), e = udEdgePermOf(cube.ep), s = slicePermOf(cube.ep);
  for (let d=lb2(c,e,s); d<=20; d++) {
    const path = [];
    if (dfs2(c,e,s,d,-1,path)) return path;
    if (aborted) return null;
  }
  return null;
}
function solveInitial(cube) {
  const t = twistOf(cube.co), f = flipOf(cube.eo), s = sliceOf(cube.ep);
  for (let d=lb1(t,f,s); d<=14; d++) {
    const path = [];
    if (dfs1(t,f,s,d,-1,path)) {
      const p2 = solvePhase2(applyMoves(cube, path));
      if (p2) return path.concat(p2);
    }
    if (aborted) return null;
  }
  return null;
}
function inverseCube(c) {
  const cp=[], co=[], ep=[], eo=[];
  for (let i=0;i<8;i++) { cp[c.cp[i]]=i; co[c.cp[i]]=(3-c.co[i])%3; }
  for (let i=0;i<12;i++) { ep[c.ep[i]]=i; eo[c.ep[i]]=c.eo[i]; }
  return { cp, co, ep, eo };
}
function invertMoves(moves) {
  const out = [];
  for (let i=moves.length-1;i>=0;i--) { const m=moves[i]; out.push(((m/3)|0)*3 + (m%3===0?2:m%3===2?0:1)); }
  return out;
}
// Bounded total-length search: find a solution of at most T moves.
// Phase-1 sequences are enumerated by exact depth (G1 is reachable
// within 12 moves); each G1 end state gets an iterative-deepening
// phase-2 search capped at what remains of T. Phase-2 results are
// cached per G1 state across attempts.
// G1-state cache, shared across cubes, conjugates and targets: a
// phase-2 result depends only on the G1 coordinates, so a state
// solved (or proven unsolvable within a cap) once never needs the
// same search again. A state whose phase-2 search hit the soft
// per-state node cap is marked soft-failed at that cap: not a
// proof, just "do not spend the same effort again at this cap".
const g1Cache = new Map();
let softAbort = false, softLimit = Infinity;
const epBufA = new Int8Array(12), epBufB = new Int8Array(12);
function edgeCoordsAfterPath(cube, path) {
  let cur = epBufA, nxt = epBufB;
  cur.set(cube.ep);
  for (const m of path) {
    const mv = MOVES[m];
    for (let i=0;i<12;i++) nxt[i]=cur[mv.ep[i]];
    const tmp = cur; cur = nxt; nxt = tmp;
  }
  return [permOf8(cur, 0), permOf4s(cur, 8)];
}
// Anytime improvement state for the cube currently being improved:
// curBestLen/curBestSol hold the incumbent (in the current
// variant's move frame); every G1 leaf whose phase-2 search beats
// it tightens the target for the rest of the enumeration at once.
let curBestLen = Infinity, curBestSol = null, enumSoftAborted = false;
function processG1(cc, ee, ss, path, d1) {
  const cap = curBestLen - 1 - d1;
  const lbv = lb2(cc,ee,ss);
  if (cap < 0 || lbv > cap) return;
  const key = (cc*40320 + ee)*24 + ss;
  const hit = g1Cache.get(key);
  if (hit) {
    if (hit.moves && hit.moves.length <= cap) {
      const sol = simplify(path.concat(hit.moves));
      if (sol.length < curBestLen) { curBestLen = sol.length; curBestSol = sol; }
      return;
    }
    if (hit.failCap >= cap || hit.softCap >= cap) return;
  }
  // States with slack (lb2 well under the cap) are where solutions
  // hide; states at lb2 == cap mostly burn nodes on proofs, so
  // they get a much smaller soft allowance.
  const slack = cap - lbv;
  softLimit = nodes + (slack === 0 ? 8000 : 120000);
  for (let d2 = lbv; d2 <= cap; d2++) {
    const p2 = [];
    if (dfs2(cc,ee,ss,d2,-1,p2)) {
      softLimit = Infinity;
      g1Cache.set(key, { moves: p2.slice(), failCap: -1, softCap: -1 });
      const sol = simplify(path.concat(p2));
      if (sol.length < curBestLen) { curBestLen = sol.length; curBestSol = sol; }
      return;
    }
    if (aborted) {
      softLimit = Infinity;
      if (softAbort) {
        enumSoftAborted = true; softAbortCount++;
        g1Cache.set(key, { moves: hit?.moves ?? null, failCap: hit?.failCap ?? -1, softCap: cap });
        aborted = false; softAbort = false;
      }
      return;
    }
  }
  softLimit = Infinity;
  if (g1Cache.size > 1000000) g1Cache.clear();
  g1Cache.set(key, { moves: hit?.moves ?? null, failCap: cap, softCap: -1 });
}
const sc1m = Array.from({length:24},()=>new Int16Array(18));
const sc1t = Array.from({length:24},()=>new Int16Array(18));
const sc1f = Array.from({length:24},()=>new Int16Array(18));
const sc1s = Array.from({length:24},()=>new Int16Array(18));
const sc1c = Array.from({length:24},()=>new Int32Array(18));
const sc1lb = Array.from({length:24},()=>new Int16Array(18));
// Phase-1 enumeration collects G1 leaves instead of searching
// phase 2 inline: leaves are then processed in order of their
// phase-2 lower bound, so the most promising states get the
// phase-2 effort first. Children are ordered by phase-1 bound,
// then by corner distance, biasing enumeration toward G1 states
// whose corners are close to solved.
let leaves = [];
const epEnum = new Int8Array(12), epEnumTmp = new Int8Array(12);
function permOf8(a, off) {
  let r = 0;
  for (let i = 0; i < 8; i++) { let k = 0; const v = a[off+i]; for (let j = i+1; j < 8; j++) if (a[off+j] < v) k++; r += k * FACT[7-i]; }
  return r;
}
function permOf4s(a, off) {
  let r = 0;
  for (let i = 0; i < 4; i++) { let k = 0; const v = a[off+i]; for (let j = i+1; j < 4; j++) if (a[off+j] < v) k++; r += k * FACT[3-i]; }
  return r;
}
const LEAF_CAP = 120000;
function dfsEnum(cube, t, f, s, cc, left, d1, prevFace, path, lbIn = -1, hIn = -1) {
  if (++nodes > budget) { aborted = true; return; }
  const d = path.length;
  if (left === 0) {
    if (t===0 && f===0 && s===0) {
      const [ee, ss] = edgeCoordsAfterPath(cube, path);
      leaves.push([lb2(cc,ee,ss), cc, ee, ss, path.slice()]);
    }
    return;
  }
  if ((lbIn >= 0 ? lbIn : lb1(t,f,s)) > left) return;
  if (d + (hIn >= 0 ? hIn : cornerDist18[cc]) >= curBestLen) return;
  for (let m=0;m<18;m++) {
    const face = (m/3)|0;
    if (face===prevFace) continue;
    if (prevFace>=0 && axis(face)===axis(prevFace) && face<prevFace) continue;
    const nt=twistMove[t*18+m], nf=flipMove[f*18+m], ns=sliceMove[s*18+m];
    const lb = lb1(nt,nf,ns);
    if (lb > left-1) continue;
    const ncc = cornerMove18[cc*18+m];
    const h = cornerDist18[ncc];
    if (d + 1 + h >= curBestLen) continue;
    path.push(m);
    dfsEnum(cube, nt, nf, ns, ncc, left-1, d1, face, path, lb, h);
    path.pop();
    if (aborted) return;
    if (leaves.length >= LEAF_CAP) return;
  }
}
// Resumable across calls at phase-1-depth granularity: state
// carries the next depth to enumerate and whether any soft-capped
// phase-2 search ever fired (which voids the optimality proof).
function improveVariant(cube, nodeBudget, state) {
  nodes = 0; budget = nodeBudget; aborted = false; softAbort = false; softLimit = Infinity;
  enumSoftAborted = false; curBestSol = null;
  const t = twistOf(cube.co), f = flipOf(cube.eo), s = sliceOf(cube.ep);
  const lb = lb1(t,f,s);
  const cc = cornerPermOf(cube.cp);
  if (state.nextD1 === undefined) state.nextD1 = lb;
  for (let d1 = state.nextD1; d1 <= 12; d1++) {
    if (d1 > curBestLen - 1) { state.nextD1 = 13; break; }
    leaves = [];
    dfsEnum(cube, t, f, s, cc, d1, d1, -1, []);
    if (aborted) { state.nextD1 = d1; break; }
    leaves.sort((a, b) => a[0] - b[0]);
    for (const [, lcc, lee, lss, lpath] of leaves) {
      processG1(lcc, lee, lss, lpath, d1);
      if (aborted) break;
    }
    if (leaves.length >= LEAF_CAP) state.soft = true;
    if (enumSoftAborted) state.soft = true;
    if (aborted) { state.nextD1 = d1; break; }
    state.nextD1 = d1 + 1;
  }
  const proven = state.nextD1 > 12 && !state.soft;
  return { spent: nodes, proven };
}

// ---- total-bounded search ----
// Two-phase search cannot beat the two-phase optimum, which can
// sit above the true optimum: a shorter solution may enter G1,
// leave it again, and re-enter. This DFS searches directly for a
// solution of at most T moves: at G1 states it shortcuts through
// the phase-2 search, then expands only the non-G1 quarter turns
// (G1 continuations are already covered by the shortcut). Bounds:
// depth + phase-1 lower bound, and a corner-distance bound via
// the triangle inequality in the corner Cayley graph. A hash
// transposition table over (twist, flip, slice, cornerPerm,
// edge-hash, previous face) records remaining depths proven to
// fail; the 32-bit edge hash makes a false hit (and a missed
// improvement, never an invalid answer) negligible.
const epCur = new Int8Array(12), epTmp = new Int8Array(12);
const EP_HASH_P = [0x9e3779b1, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c, 0xfd7046c5, 0xb55a4f09, 0x1b56c4e9, 0x9fb21c65, 0x9e3779b9, 0x85ebca77];
function epHash() { let h = 0; for (let i=0;i<12;i++) h = (h + Math.imul(epCur[i]+1, EP_HASH_P[i])) | 0; return h; }
const TT2_SIZE = 1 << 23, TT2_MASK = TT2_SIZE - 1;
const tt2A = new Int32Array(TT2_SIZE).fill(-1), tt2B = new Int32Array(TT2_SIZE), tt2C = new Int32Array(TT2_SIZE), tt2V = new Int8Array(TT2_SIZE);
let tt2Count = 0, softAbortCount = 0;
function tt2Get(cc, eh, kC) {
  let h = (Math.imul(cc, 2654435761) ^ Math.imul(eh, 40503) ^ Math.imul(kC, 0x9e3779b1)) & TT2_MASK;
  while (true) {
    const a = tt2A[h];
    if (a === -1) return -1;
    if (a === cc && tt2B[h] === eh && tt2C[h] === kC) return tt2V[h];
    h = (h + 1) & TT2_MASK;
  }
}
function tt2Set(cc, eh, kC, v) {
  if (tt2Count > TT2_SIZE * 0.7) { tt2A.fill(-1); tt2Count = 0; }
  let h = (Math.imul(cc, 2654435761) ^ Math.imul(eh, 40503) ^ Math.imul(kC, 0x9e3779b1)) & TT2_MASK;
  while (true) {
    const a = tt2A[h];
    if (a === -1) { tt2A[h] = cc; tt2B[h] = eh; tt2C[h] = kC; tt2V[h] = v; tt2Count++; return; }
    if (a === cc && tt2B[h] === eh && tt2C[h] === kC) { tt2V[h] = v; return; }
    h = (h + 1) & TT2_MASK;
  }
}
const NON_G1 = [3,5,6,8,12,14,15,17]; // R R' F F' L L' B B'
let totalSol = null;
function dfsTotal(t, f, s, cc, depth, T, prevFace, path) {
  if (++nodes > budget) { aborted = true; return false; }
  const inG1 = t===0 && f===0 && s===0;
  if (inG1) {
    const ee = permOf(Array.from(epCur.slice(0,8))), ss = permOf(Array.from(epCur.slice(8)).map(x=>x-8));
    processG1(cc, ee, ss, path, depth);
    if (curBestSol) { totalSol = curBestSol; return true; }
    if (aborted) return false;
  }
  if (depth === T) return false;
  const lb = lb1(t,f,s);
  if (depth + Math.max(lb, cornerDist18[cc]) > T) return false;
  const remaining = T - depth;
  const eh = epHash(), kC = ((t*2048 + f)*495 + s)*7 + (prevFace+1);
  if (tt2Get(cc, eh, kC) >= remaining) return false;
  const inc0 = softAbortCount;
  const ms = sc1m[depth], ts = sc1t[depth], fs = sc1f[depth], sss = sc1s[depth], ccs = sc1c[depth], lbs = sc1lb[depth];
  let cnt = 0;
  const moveList = inG1 ? NON_G1 : null;
  for (let mi=0; mi<18; mi++) {
    const m = moveList ? moveList[mi] : mi;
    if (moveList && mi >= moveList.length) break;
    const face = (m/3)|0;
    if (face===prevFace) continue;
    if (prevFace>=0 && axis(face)===axis(prevFace) && face<prevFace) continue;
    const nt=twistMove[t*18+m], nf=flipMove[f*18+m], ns=sliceMove[s*18+m];
    const clb = lb1(nt,nf,ns);
    if (depth + 1 + clb > T) continue;
    const ncc = cornerMove18[cc*18+m];
    ms[cnt]=m; ts[cnt]=nt; fs[cnt]=nf; sss[cnt]=ns; ccs[cnt]=ncc; lbs[cnt]=Math.max(clb, cornerDist18[ncc])*32 + cornerDist[ncc]; cnt++;
  }
  for (let a=1;a<cnt;a++) {
    const m=ms[a], t1=ts[a], f1=fs[a], s1=sss[a], c1=ccs[a], l=lbs[a]; let b=a-1;
    while (b>=0 && lbs[b]>l) { ms[b+1]=ms[b]; ts[b+1]=ts[b]; fs[b+1]=fs[b]; sss[b+1]=sss[b]; ccs[b+1]=ccs[b]; lbs[b+1]=lbs[b]; b--; }
    ms[b+1]=m; ts[b+1]=t1; fs[b+1]=f1; sss[b+1]=s1; ccs[b+1]=c1; lbs[b+1]=l;
  }
  for (let a=0;a<cnt;a++) {
    const m = ms[a], mv = MOVES[m];
    for (let i=0;i<12;i++) epTmp[i]=epCur[mv.ep[i]];
    epCur.set(epTmp);
    path.push(m);
    if (dfsTotal(ts[a], fs[a], sss[a], ccs[a], depth+1, T, (m/3)|0, path)) return true;
    path.pop();
    const inv = MOVES[((m/3)|0)*3 + (m%3===0?2:m%3===2?0:1)];
    for (let i=0;i<12;i++) epTmp[i]=epCur[inv.ep[i]];
    epCur.set(epTmp);
    if (aborted) return false;
  }
  if (softAbortCount === inc0) tt2Set(cc, eh, kC, remaining);
  return false;
}
function improveTotal(cube, T, nodeBudget) {
  nodes = 0; budget = nodeBudget; aborted = false; softAbort = false; softLimit = Infinity;
  enumSoftAborted = false; curBestLen = T + 1; curBestSol = null; totalSol = null;
  epCur.set(cube.ep);
  const inc0 = softAbortCount;
  dfsTotal(twistOf(cube.co), flipOf(cube.eo), sliceOf(cube.ep), cornerPermOf(cube.cp), 0, T, -1, []);
  return { found: totalSol, spent: nodes, proven: !aborted && softAbortCount === inc0 };
}
// Whole-cube rotations conjugate the two-phase split onto the other
// two axes. Facelets get 3D coordinates from the net; a rotation
// permutes them, colours are relabelled so centres sit standard.
function faceletGeom() {
  const g = [];
  const add = (face, pos, nrm) => { g[9*face + pos] = nrm; };
  for (let r=0;r<3;r++) for (let c=0;c<3;c++) {
    const p = r*3+c;
    add(0, p, [c-1, 1, r-1, 0,1,0]);       // U: x, y=1, z (back row first)
    add(3, p, [c-1, -1, 1-r, 0,-1,0]);    // D: front row first
    add(2, p, [c-1, 1-r, 1, 0,0,1]);      // F
    add(5, p, [1-c, 1-r, -1, 0,0,-1]);    // B
    add(1, p, [1, 1-r, 1-c, 1,0,0]);      // R
    add(4, p, [-1, 1-r, c-1, -1,0,0]);    // L
  }
  return g;
}
const GEOM = faceletGeom();
const geomIndex = new Map(GEOM.map((v,i)=>[v.join(','), i]));
function rotation(rot) { // rot: [x,y,z] -> [x,y,z]
  const perm = new Array(54), faceBack = new Array(6);
  for (let i=0;i<54;i++) {
    const v = GEOM[i];
    const p = rot([v[0],v[1],v[2]]), n = rot([v[3],v[4],v[5]]);
    perm[i] = geomIndex.get(p.concat(n).join(','));
  }
  for (let f=0;f<6;f++) { // rotated face B comes from original face A with rot(nA)=nB
    const nB = GEOM[9*f+4].slice(3);
    for (let a=0;a<6;a++) { const r = rot(GEOM[9*a+4].slice(3)); if (r[0]===nB[0]&&r[1]===nB[1]&&r[2]===nB[2]) faceBack[f]=a; }
  }
  return { perm, faceBack };
}
const ROTX = rotation(([x,y,z])=>[x,-z,y]);
const ROTZ = rotation(([x,y,z])=>[-y,x,z]);
function toFacelets(c) {
  const out = new Array(54);
  for (let i=0;i<6;i++) out[9*i+4] = FACES[i];
  for (let i=0;i<8;i++) for (let n=0;n<3;n++) out[CF[i][(n+c.co[i])%3]] = CCOL[c.cp[i]][n];
  for (let i=0;i<12;i++) for (let n=0;n<2;n++) out[EF[i][(n+c.eo[i])%2]] = ECOL[c.ep[i]][n];
  return out.join('');
}
function rotatedCube(cube, R) {
  const s = toFacelets(cube), out = new Array(54);
  for (let i=0;i<54;i++) out[R.perm[i]] = s[i];
  const cmap = {};
  for (let f=0;f<6;f++) cmap[out[9*f+4]] = FACES[f];
  return parseCube(out.map(ch=>cmap[ch]).join(''));
}
function variantsOf(cube) {
  const rx = rotatedCube(cube, ROTX), rz = rotatedCube(cube, ROTZ);
  const back = R => moves => moves.map(m => R.faceBack[(m/3)|0]*3 + (m%3));
  return [
    { cube, back: m => m },
    { cube: inverseCube(cube), back: invertMoves },
    { cube: rx, back: back(ROTX) },
    { cube: inverseCube(rx), back: m => back(ROTX)(invertMoves(m)) },
    { cube: rz, back: back(ROTZ) },
    { cube: inverseCube(rz), back: m => back(ROTZ)(invertMoves(m)) },
  ];
}
function simplify(moves) {
  const st = [];
  for (const m of moves) {
    let cur = m;
    while (cur >= 0 && st.length && ((st[st.length-1]/3)|0) === ((cur/3)|0)) {
      const top = st.pop();
      const q = ((top%3)+1 + (cur%3)+1) % 4;
      cur = q===0 ? -1 : ((cur/3)|0)*3 + (q-1);
    }
    if (cur >= 0) st.push(cur);
  }
  return st;
}
const moveStr = m => FACES[(m/3)|0] + (m%3===1 ? '2' : m%3===2 ? "'" : '');

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
const cubes = ids.map(id => parseCube(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim()));

// Stage 1: a plain two-phase solution for every cube under all
// six variants, keeping the shortest. Per-variant lengths order
// the improvement stages.
const cubeState = cubes.map(cube => {
  const variants = variantsOf(cube);
  const cubeLB = Math.max(...variants.map(v => Math.max(lb1(twistOf(v.cube.co), flipOf(v.cube.eo), sliceOf(v.cube.ep)), cornerDist18[cornerPermOf(v.cube.cp)])));
  return { variants, cubeLB, proven: variants.map(() => false), initLen: variants.map(() => 99), vstate: variants.map(() => ({})) };
});
const best = cubes.map((cube, i) => {
  const st = cubeState[i];
  let bestSol = null;
  for (let v = 0; v < st.variants.length; v++) {
    nodes = 0; aborted = false; budget = Infinity;
    const sol = solveInitial(st.variants[v].cube);
    if (sol) {
      const mapped = simplify(st.variants[v].back(sol));
      st.initLen[v] = mapped.length;
      if (!bestSol || mapped.length < bestSol.length) bestSol = mapped;
    }
  }
  return bestSol ?? [];
});
const varOrder = cubeState.map(st => st.variants.map((_, v) => v).sort((a, b) => st.initLen[a] - st.initLen[b] || a - b));
const order = cubes.map((_, i) => i).sort((a, b) => best[b].length - best[a].length || a - b);

// Stage 2a: two-phase improvement. Pass 1 gives every cube a
// fixed cap shared over its variants by weight; pass 2 spends
// what proven cubes returned on the variants still unproven.
const TOTAL_BUDGET = 47000000;
const POOL_A = 45590000;
const CUBE_CAP = 5000000;
const VAR_WEIGHTS = [3,3,1,1,1,1];
let spentA = 0;
function runVariant(i, v, cap) {
  const st = cubeState[i];
  curBestLen = best[i].length;
  const res = improveVariant(st.variants[v].cube, cap, st.vstate[v]);
  spentA += res.spent;
  if (res.proven) st.proven[v] = true;
  if (curBestSol) {
    const sol = simplify(st.variants[v].back(curBestSol));
    if (sol.length < best[i].length) best[i] = sol;
    curBestSol = null;
  }
  return res.spent;
}
for (const i of order) {
  const st = cubeState[i];
  let cubeBudget = CUBE_CAP;
  const ord = varOrder[i];
  for (let k = 0; k < ord.length && cubeBudget > 0 && spentA < POOL_A; k++) {
    const v = ord[k];
    if (st.proven[v]) continue;
    const wLeft = ord.slice(k).reduce((a, vv) => a + VAR_WEIGHTS[vv], 0);
    const share = Math.floor(cubeBudget * VAR_WEIGHTS[v] / wLeft);
    cubeBudget -= runVariant(i, v, Math.min(share, POOL_A - spentA));
    if (best[i].length <= st.cubeLB) break;
  }
}
{
  let slice = 1000000;
  while (spentA < POOL_A) {
    let anyUnproven = false;
    for (const i of order) {
      const st = cubeState[i];
      if (best[i].length <= st.cubeLB) continue;
      for (const v of varOrder[i]) {
        if (st.proven[v]) continue;
        anyUnproven = true;
        if (spentA >= POOL_A) break;
        runVariant(i, v, Math.min(slice, POOL_A - spentA));
        if (best[i].length <= st.cubeLB) break;
      }
      if (spentA >= POOL_A) break;
    }
    if (!anyUnproven) break;
    slice *= 2;
  }
}

// Stage 2b: total-bounded search past the two-phase optimum, in
// rounds of per-variant slices, largest gap to the lower bound
// first.
const budgetB = TOTAL_BUDGET - spentA;
let spentB = 0;
{
  let slice = 400000;
  while (spentB < budgetB) {
    let anyWork = false;
    const gapOrder = cubes.map((_, i) => i).sort((a, b) => (best[b].length - cubeState[b].cubeLB) - (best[a].length - cubeState[a].cubeLB) || a - b);
    for (const i of gapOrder) {
      const st = cubeState[i];
      if (best[i].length <= st.cubeLB) continue;
      for (const v of varOrder[i]) {
        if (spentB >= budgetB) break;
        anyWork = true;
        const res = improveTotal(st.variants[v].cube, best[i].length - 1, Math.min(slice, budgetB - spentB));
        spentB += res.spent;
        if (res.found) {
          const sol = simplify(st.variants[v].back(res.found));
        }
        if (best[i].length <= st.cubeLB) break;
      }
      if (spentB >= budgetB) break;
    }
    if (!anyWork) break;
    slice *= 2;
  }
}

ids.forEach((id, i) => {
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), best[i].map(moveStr).join(' ') + '\n');
});
