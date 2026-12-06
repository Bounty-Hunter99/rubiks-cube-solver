// Rubik's Cube solver for make.fun: Kociemba two-phase search.
// Phase 1 drives twist/flip/UD-slice coordinates to the G1 subgroup,
// phase 2 permutes inside G1. Move and pruning tables are generated
// at startup from the cubie move definitions; search effort is
// budgeted by node count, never by the clock, so runs are identical.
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
const pruneCS = bfs(40320*24, (s,emit)=>{ const c=(s/24)|0, sp=s%24; for (let k=0;k<10;k++) emit(cornerMove[c*10+k]*24+slicePermMove[sp*10+k]); });
const pruneES = bfs(40320*24, (s,emit)=>{ const c=(s/24)|0, sp=s%24; for (let k=0;k<10;k++) emit(edgeMove[c*10+k]*24+slicePermMove[sp*10+k]); });
const lb1 = (t,f,s) => Math.max(pruneTS[t*495+s], pruneFS[f*495+s]);
const lb2 = (c,e,s) => Math.max(pruneCS[c*24+s], pruneES[e*24+s]);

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
function dfs2(c, e, s, left, prevFace, path) {
  if (c===0 && e===0 && s===0) return true;
  if (left===0) return false;
  if (lb2(c,e,s) > left) return false;
  if (++nodes > budget) { aborted = true; return false; }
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
    if (dfs2(cs[a],es[a],ss[a],left-1,(P2[ks[a]]/3)|0,path)) return true;
    path.pop();
    if (aborted) return false;
  }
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
let foundSol = null;
const bufA = { cp:new Int8Array(8), co:new Int8Array(8), ep:new Int8Array(12), eo:new Int8Array(12) };
const bufB = { cp:new Int8Array(8), co:new Int8Array(8), ep:new Int8Array(12), eo:new Int8Array(12) };
function coordsAfterPath(cube, path) {
  let cur = bufA, nxt = bufB;
  cur.cp.set(cube.cp); cur.co.set(cube.co); cur.ep.set(cube.ep); cur.eo.set(cube.eo);
  for (const m of path) {
    const mv = MOVES[m];
    for (let i=0;i<8;i++) { nxt.cp[i]=cur.cp[mv.cp[i]]; nxt.co[i]=(cur.co[mv.cp[i]]+mv.co[i])%3; }
    for (let i=0;i<12;i++) { nxt.ep[i]=cur.ep[mv.ep[i]]; nxt.eo[i]=(cur.eo[mv.ep[i]]+mv.eo[i])&1; }
    const tmp = cur; cur = nxt; nxt = tmp;
  }
  return [permOf(Array.from(cur.cp)), permOf(Array.from(cur.ep.slice(0,8))), permOf(Array.from(cur.ep.slice(8)).map(x=>x-8))];
}
function processG1(cc, ee, ss, path, d1, T, cache) {
  const cap = T - d1;
  const key = (cc*40320 + ee)*24 + ss;
  const hit = cache.get(key);
  if (hit) {
    if (hit.moves && hit.moves.length <= cap) { foundSol = path.concat(hit.moves); return true; }
    if (hit.failCap >= cap) return false;
  }
  for (let d2 = lb2(cc,ee,ss); d2 <= cap; d2++) {
    const p2 = [];
    if (dfs2(cc,ee,ss,d2,-1,p2)) { cache.set(key, { moves: p2.slice(), failCap: -1 }); foundSol = path.concat(p2); return true; }
    if (aborted) return false;
  }
  cache.set(key, { moves: hit?.moves ?? null, failCap: cap });
  return false;
}
const sc1m = Array.from({length:24},()=>new Int16Array(18));
const sc1t = Array.from({length:24},()=>new Int16Array(18));
const sc1f = Array.from({length:24},()=>new Int16Array(18));
const sc1s = Array.from({length:24},()=>new Int16Array(18));
const sc1lb = Array.from({length:24},()=>new Int16Array(18));
function dfsEnum(cube, t, f, s, left, d1, T, prevFace, path, cache) {
  if (++nodes > budget) { aborted = true; return false; }
  const d = path.length;
  if (left === 0) {
    if (t===0 && f===0 && s===0) {
      const [cc, ee, ss] = coordsAfterPath(cube, path);
      return processG1(cc, ee, ss, path, d1, T, cache);
    }
    return false;
  }
  if (lb1(t,f,s) > left) return false;
  const ms = sc1m[d], ts = sc1t[d], fs = sc1f[d], sss = sc1s[d], lbs = sc1lb[d];
  let cnt = 0;
  for (let m=0;m<18;m++) {
    const face = (m/3)|0;
    if (face===prevFace) continue;
    if (prevFace>=0 && axis(face)===axis(prevFace) && face<prevFace) continue;
    const nt=twistMove[t*18+m], nf=flipMove[f*18+m], ns=sliceMove[s*18+m];
    const lb = lb1(nt,nf,ns);
    if (lb <= left-1) { ms[cnt]=m; ts[cnt]=nt; fs[cnt]=nf; sss[cnt]=ns; lbs[cnt]=lb; cnt++; }
  }
  for (let a=1;a<cnt;a++) {
    const m=ms[a], t1=ts[a], f1=fs[a], s1=sss[a], l=lbs[a]; let b=a-1;
    while (b>=0 && lbs[b]>l) { ms[b+1]=ms[b]; ts[b+1]=ts[b]; fs[b+1]=fs[b]; sss[b+1]=sss[b]; lbs[b+1]=lbs[b]; b--; }
    ms[b+1]=m; ts[b+1]=t1; fs[b+1]=f1; sss[b+1]=s1; lbs[b+1]=l;
  }
  for (let a=0;a<cnt;a++) {
    path.push(ms[a]);
    if (dfsEnum(cube, ts[a], fs[a], sss[a], left-1, d1, T, (ms[a]/3)|0, path, cache)) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}
function tryTarget(cube, T, cache) {
  foundSol = null; aborted = false;
  const t = twistOf(cube.co), f = flipOf(cube.eo), s = sliceOf(cube.ep);
  const lb = lb1(t,f,s);
  if (lb > T) return null;
  for (let d1 = lb; d1 <= Math.min(14, T); d1++) {
    if (dfsEnum(cube, t, f, s, d1, d1, T, -1, [], cache)) return foundSol;
    if (aborted) return null;
  }
  return null;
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

// Stage 1: a plain two-phase solution for every cube, normal and
// inverse, keeping the shorter. This guarantees an answer per cube.
const best = cubes.map(cube => {
  nodes = 0; aborted = false; budget = Infinity;
  let sol = simplify(solveInitial(cube) ?? []);
  const inv = solveInitial(inverseCube(cube));
  if (inv) { const s2 = simplify(invertMoves(inv)); if (s2.length < sol.length) sol = s2; }
  return sol;
});

// Stage 2: spend a fixed node budget on shorter totals, cube by
// cube (longest incumbents first). Each cube tries six conjugates
// (three axes, normal and inverse); a variant keeps targeting one
// move under the incumbent until it fails, proves none, or runs
// out of its share of the cube's budget.
const TOTAL_BUDGET = 30000000;
const VAR_WEIGHTS = [3,3,1,1,1,1];
const order = cubes.map((_, i) => i).sort((a, b) => best[b].length - best[a].length || a - b);
const weightSum = order.reduce((acc, i) => acc + best[i].length, 0);
for (const i of order) {
  const cube = cubes[i];
  let cubeBudget = Math.floor(TOTAL_BUDGET * best[i].length / weightSum);
  const lb = lb1(twistOf(cube.co), flipOf(cube.eo), sliceOf(cube.ep));
  const variants = variantsOf(cube);
  for (let v = 0; v < variants.length && cubeBudget > 0; v++) {
    const variant = variants[v];
    const wLeft = VAR_WEIGHTS.slice(v).reduce((a,b)=>a+b,0);
    let varBudget = Math.floor(cubeBudget * VAR_WEIGHTS[v] / wLeft);
    const cache = new Map();
    while (varBudget > 0 && best[i].length > lb) {
      const T = best[i].length - 1;
      nodes = 0; budget = varBudget;
      const found = tryTarget(variant.cube, T, cache);
      varBudget -= nodes; cubeBudget -= nodes;
      if (!found) break;
      const sol = simplify(variant.back(found));
      if (sol.length < best[i].length) best[i] = sol; else break;
    }
  }
}

ids.forEach((id, i) => {
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), best[i].map(moveStr).join(' ') + '\n');
});
