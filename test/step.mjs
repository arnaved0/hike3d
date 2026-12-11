import fs from 'fs';
import Module from '../vendor/manifold/manifold.js';
import { buildParts, meshOf } from '../js/model.js';
import { step } from '../js/export.js';
const M = await Module(); M.setup();
const meta = JSON.parse(fs.readFileSync('test/meta.json'));
const full = new Float32Array(fs.readFileSync('test/elev.f32').buffer.slice(0));
// downsample to ~120 cells on long side
const f = Math.max(meta.gw, meta.gh) / 120, gw = Math.round(meta.gw / f), gh = Math.round(meta.gh / f);
const elev = new Float32Array(gw * gh);
for (let r = 0; r < gh; r++) for (let c = 0; c < gw; c++) elev[r * gw + c] = full[Math.round(r * (meta.gh - 1) / (gh - 1)) * meta.gw + Math.round(c * (meta.gw - 1) / (gw - 1))];
const sc = (gw - 1) / (meta.gw - 1);
const trails = meta.trails.map(l => l.map(([c, r]) => [c * sc, r * (gh - 1) / (meta.gh - 1)]));
const r = buildParts(M, { gw, gh, elev, cellM: meta.cellM / sc }, trails, { mode: 'puzzle' });
const parts = r.parts.map(p => ({ name: p.name, color: p.role === 'trail' ? '#e02020' : '#c8c8c0', ...meshOf(p.manifold) }));
const s = step(parts, 'Brunswick puzzle'); fs.writeFileSync('test/small.step', s);
console.log(parts.map(p => p.T.length / 3), (s.length / 1e6).toFixed(1), 'MB');
