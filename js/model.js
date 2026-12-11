// Builds printable solids from an elevation grid and trail polylines.
// Runs in a Web Worker in the app, and in Node for tests.
//
// grid:   { gw, gh, elev: Float32Array (row 0 = north), cellM: metres per cell }
// trails: array of polylines, each an array of [col,row] fractional grid coords
// p:      { widthMM, exag, base, seaLevelFlat, trailWidth, raise, clearance,
//           inlayDepth, mode: 'terrain'|'color'|'puzzle' }

export const DEFAULTS = {
  widthMM: 150, exag: 1.5, base: 4, seaLevelFlat: true,
  trailWidth: 1.8, raise: 0.8, clearance: 0.12, inlayDepth: 1.5, mode: 'terrain'
};

export function surface(grid, p) {
  const { gw, gh, elev } = grid;
  let lo = Infinity;
  for (let i = 0; i < elev.length; i++) {
    const e = p.seaLevelFlat ? Math.max(elev[i], 0) : elev[i];
    if (e < lo) lo = e;
  }
  const cellMM = p.widthMM / (Math.max(gw, gh) - 1);
  const s = cellMM / grid.cellM;                 // mm per metre
  const Z = new Float32Array(gw * gh);
  let hi = 0;
  for (let i = 0; i < Z.length; i++) {
    const e = p.seaLevelFlat ? Math.max(elev[i], 0) : elev[i];
    Z[i] = (e - lo) * s * p.exag + p.base;
    if (Z[i] > hi) hi = Z[i];
  }
  const W = (gw - 1) * cellMM, D = (gh - 1) * cellMM;
  // bilinear height in mm at model (x,y); y is north-up
  const zAt = (x, y) => {
    let c = x / cellMM, r = (D - y) / cellMM;
    c = Math.min(Math.max(c, 0), gw - 1.0001); r = Math.min(Math.max(r, 0), gh - 1.0001);
    const c0 = c | 0, r0 = r | 0, fc = c - c0, fr = r - r0, i = r0 * gw + c0;
    return Z[i] * (1 - fc) * (1 - fr) + Z[i + 1] * fc * (1 - fr) + Z[i + gw] * (1 - fc) * fr + Z[i + gw + 1] * fc * fr;
  };
  return { Z, cellMM, W, D, zTop: hi, lowElev: lo, mmPerM: s, zAt };
}

// Closed solid: top surface grid + side walls + flat bottom fan.
export function terrainMesh(grid, S) {
  const { gw, gh } = grid, { Z, cellMM, D } = S;
  const n = gw * gh;
  const ring = [];
  for (let c = 0; c < gw; c++) ring.push((gh - 1) * gw + c);           // south edge, west->east
  for (let r = gh - 2; r >= 0; r--) ring.push(r * gw + gw - 1);         // east edge, south->north
  for (let c = gw - 2; c >= 0; c--) ring.push(c);                       // north edge, east->west
  for (let r = 1; r <= gh - 2; r++) ring.push(r * gw);                  // west edge, north->south
  const p = ring.length;
  const nv = n + p + 1;
  const V = new Float32Array(nv * 3);
  for (let r = 0; r < gh; r++) for (let c = 0; c < gw; c++) {
    const i = r * gw + c;
    V[i * 3] = c * cellMM; V[i * 3 + 1] = D - r * cellMM; V[i * 3 + 2] = Z[i];
  }
  for (let k = 0; k < p; k++) {
    const t = ring[k], j = n + k;
    V[j * 3] = V[t * 3]; V[j * 3 + 1] = V[t * 3 + 1]; V[j * 3 + 2] = 0;
  }
  const ctr = n + p;
  V[ctr * 3] = (gw - 1) * cellMM / 2; V[ctr * 3 + 1] = D / 2; V[ctr * 3 + 2] = 0;
  const nt = (gw - 1) * (gh - 1) * 2 + p * 2 + p;
  const T = new Uint32Array(nt * 3);
  let q = 0;
  const tri = (a, b, c) => { T[q++] = a; T[q++] = b; T[q++] = c; };
  for (let r = 0; r < gh - 1; r++) for (let c = 0; c < gw - 1; c++) {
    const a = r * gw + c, b = a + 1, cc = a + gw, d = cc + 1;
    tri(a, cc, b); tri(b, cc, d);
  }
  for (let k = 0; k < p; k++) {
    const k1 = (k + 1) % p;
    const t0 = ring[k], t1 = ring[k1], b0 = n + k, b1 = n + k1;
    tri(t0, b0, b1); tri(t0, b1, t1);
    tri(ctr, b1, b0);
  }
  return { V, T };
}

// trail polylines (grid coords) -> model mm, resampled
function trailPaths(trails, grid, S, step) {
  const { cellMM, D } = S;
  const out = [];
  for (const line of trails) {
    const P = line.map(([c, r]) => [c * cellMM, D - r * cellMM]);
    if (P.length < 2) continue;
    const R = [P[0]];
    for (let i = 1; i < P.length; i++) {
      const a = R[R.length - 1], b = P[i];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d < step * 0.5) continue;
      const k = Math.ceil(d / step);
      for (let j = 1; j <= k; j++) R.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k]);
    }
    if (R.length > 1) out.push(R);
  }
  return out;
}

export function trailSection(M, trails, grid, S, halfWidth) {
  const { CrossSection } = M;
  const paths = trailPaths(trails, grid, S, Math.max(0.3, halfWidth * 0.6));
  if (!paths.length) return null;
  const pieces = [];
  const circ = (pt) => CrossSection.circle(halfWidth, 12).translate(pt);
  for (const P of paths) {
    for (let i = 0; i < P.length - 1; i++) pieces.push(CrossSection.hull([circ(P[i]), circ(P[i + 1])]));
  }
  let cs = CrossSection.union(pieces);
  pieces.forEach(x => x.delete && x.delete());
  const inset = 0.6;
  const box = CrossSection.square([S.W - 2 * inset, S.D - 2 * inset]).translate([inset, inset]);
  cs = cs.intersect(box);
  cs = cs.simplify(0.005);
  return cs.isEmpty() ? null : cs;
}

function sampler(S, rad) {
  const offs = [];
  for (const dx of [-rad, 0, rad]) for (const dy of [-rad, 0, rad]) offs.push([dx, dy]);
  return {
    max: (x, y) => Math.max(...offs.map(([dx, dy]) => S.zAt(x + dx, y + dy))),
    min: (x, y) => Math.min(...offs.map(([dx, dy]) => S.zAt(x + dx, y + dy)))
  };
}

// Returns [{ name, color, manifold }]
export function buildParts(M, grid, trails, p0) {
  const p = { ...DEFAULTS, ...p0 };
  const { Manifold, Mesh } = M;
  const S = surface(grid, p);
  const tm = terrainMesh(grid, S);
  let terrain = new Manifold(new Mesh({ numProp: 3, vertProperties: tm.V, triVerts: tm.T }));
  if (terrain.status() !== 'NoError') throw new Error('Terrain mesh invalid: ' + terrain.status());
  const info = { widthMM: S.W, depthMM: S.D, heightMM: S.zTop, mmPerM: S.mmPerM, lowElev: S.lowElev };
  if (p.mode === 'terrain' || !trails.length) return { parts: [{ name: 'terrain', role: 'terrain', manifold: terrain }], info };

  const hw = p.trailWidth / 2;
  const cs = trailSection(M, trails, grid, S, hw);
  if (!cs) return { parts: [{ name: 'terrain', role: 'terrain', manifold: terrain }], info, note: 'No trail inside the area' };
  const smp = sampler(S, hw + 0.3);

  if (p.mode === 'color') {
    const fin = cs.extrude(1).warp(v => {
      if (v[2] > 0.5) v[2] = smp.max(v[0], v[1]) + p.raise;
      else v[2] = Math.max(0.4, smp.min(v[0], v[1]) - p.inlayDepth);
    });
    const body = terrain.subtract(fin);
    return { parts: [{ name: 'terrain', role: 'terrain', manifold: body }, { name: 'trail', role: 'trail', manifold: fin }], info };
  }
  // puzzle: trail is a flat-bottomed wall, terrain gets a through-slot with clearance
  const fin = cs.extrude(1).warp(v => { v[2] = v[2] > 0.5 ? smp.max(v[0], v[1]) + p.raise : 0; });
  const slotCs = cs.offset(p.clearance, 'Round', 2, 24);
  const slot = slotCs.extrude(S.zTop + 10).translate([0, 0, -2]);
  const body = terrain.subtract(slot);
  return { parts: [{ name: 'mountain', role: 'terrain', manifold: body }, { name: 'trail', role: 'trail', manifold: fin }], info };
}

export function meshOf(manifold) {
  const m = manifold.getMesh();
  const np = m.numProp;
  const nv = m.vertProperties.length / np;
  let V = m.vertProperties;
  if (np !== 3) { V = new Float32Array(nv * 3); for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) V[i * 3 + k] = m.vertProperties[i * np + k]; }
  return { V: new Float32Array(V), T: new Uint32Array(m.triVerts) };
}
