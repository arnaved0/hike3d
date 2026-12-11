import fs from 'fs';
import Module from '../vendor/manifold/manifold.js';
import { buildParts, meshOf } from '../js/model.js';
import { stl, threeMF, step } from '../js/export.js';
const M = await Module(); M.setup();
const meta = JSON.parse(fs.readFileSync('test/meta.json'));
const elev = new Float32Array(fs.readFileSync('test/elev.f32').buffer.slice(0));
const grid = { gw: meta.gw, gh: meta.gh, elev, cellM: meta.cellM };
for (const mode of ['terrain','color','puzzle']) {
  const t0 = Date.now();
  const r = buildParts(M, grid, meta.trails, { mode });
  const parts = r.parts.map(p => ({ name: p.name, color: p.role === 'trail' ? '#e02020' : '#c8c8c0', ...meshOf(p.manifold), st: p.manifold.status(), tri: p.manifold.numTri(), genus: p.manifold.genus?.() }));
  console.log(mode, Date.now()-t0, 'ms', parts.map(p => [p.name, p.st, p.tri, p.genus]), r.info.heightMM.toFixed(1));
  parts.forEach(p => fs.writeFileSync(`test/out_${mode}_${p.name}.stl`, stl(p)));
  fs.writeFileSync(`test/out_${mode}.3mf`, threeMF(parts, mode === 'color'));
  if (mode !== 'terrain') {
    const small = r.parts.map(p => ({ name: p.name, color: p.role === 'trail' ? '#e02020' : '#c8c8c0', ...meshOf(p.manifold.simplify(0.05)) }));
    const t1 = Date.now(); const s = step(small, 'Brunswick ' + mode); fs.writeFileSync(`test/out_${mode}.step`, s);
    console.log(' step', small.map(p => p.T.length / 3), (s.length / 1e6).toFixed(1), 'MB', Date.now() - t1, 'ms');
  }
}
