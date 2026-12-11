// Builds print models and export files off the main thread.
import Module from '../vendor/manifold/manifold.js';
import { buildParts, meshOf } from './model.js';
import { stl, threeMF, step, zip } from './export.js';

let M, last = null;
const ready = Module({ locateFile: () => new URL('../vendor/manifold/manifold.wasm', import.meta.url).href }).then(m => { m.setup(); M = m; });

function downsample(grid, trails, cells) {
  const f = Math.max(grid.gw, grid.gh) / cells;
  if (f <= 1) return { grid, trails };
  const gw = Math.max(8, Math.round(grid.gw / f)), gh = Math.max(8, Math.round(grid.gh / f));
  const elev = new Float32Array(gw * gh), sx = (grid.gw - 1) / (gw - 1), sy = (grid.gh - 1) / (gh - 1);
  for (let r = 0; r < gh; r++) for (let c = 0; c < gw; c++) {
    const x = c * sx, y = r * sy, x0 = Math.min(x | 0, grid.gw - 2), y0 = Math.min(y | 0, grid.gh - 2), fx = x - x0, fy = y - y0, i = y0 * grid.gw + x0, E = grid.elev;
    elev[r * gw + c] = E[i] * (1 - fx) * (1 - fy) + E[i + 1] * fx * (1 - fy) + E[i + grid.gw] * (1 - fx) * fy + E[i + grid.gw + 1] * fx * fy;
  }
  return { grid: { gw, gh, elev, cellM: grid.cellM * sx }, trails: trails.map(l => l.map(([c, r]) => [c / sx, r / sy])) };
}

function build(grid, trails, params, colors) {
  const r = buildParts(M, grid, trails, params);
  return { ...r, meshes: r.parts.map(p => ({ name: p.name, role: p.role, color: colors[p.role], ...meshOf(p.manifold) })) };
}

onmessage = async ({ data: d }) => {
  try {
    await ready;
    if (d.type === 'build') {
      const t0 = performance.now();
      const { grid, trails } = downsample(d.grid, d.trails, d.params.printCells);
      const r = build(grid, trails, d.params, d.colors);
      r.parts.forEach(p => p.manifold.delete());
      last = { d, meshes: r.meshes, info: r.info };
      const tris = r.meshes.reduce((s, m) => s + m.T.length / 3, 0);
      postMessage({ id: d.id, type: 'built', meshes: r.meshes, info: r.info, note: r.note, tris, ms: Math.round(performance.now() - t0) });
    } else if (d.type === 'export') {
      if (!last) throw new Error('Build the model first');
      const { meshes } = last, base = d.name, mode = last.d.params.mode, files = {};
      let out, fname, mime = 'application/octet-stream';
      if (d.format === 'stl') {
        if (meshes.length === 1) { out = stl(meshes[0]); fname = `${base}.stl`; }
        else { for (const m of meshes) files[`${base} - ${m.name}.stl`] = stl(m); out = zip(files); fname = `${base} (STL parts).zip`; }
      } else if (d.format === '3mf') {
        out = threeMF(meshes, mode === 'color'); fname = `${base}.3mf`;
      } else if (d.format === 'step') {
        const { grid, trails } = downsample(last.d.grid, last.d.trails, d.stepCells);
        const r = build(grid, trails, last.d.params, last.d.colors);
        r.parts.forEach(p => p.manifold.delete());
        if (mode === 'puzzle' && d.separate) {
          for (const m of r.meshes) files[`${base} - ${m.name}.step`] = step([m], `${base} ${m.name}`);
          out = zip(files); fname = `${base} (STEP parts).zip`;
        } else { out = step(r.meshes, base); fname = `${base}.step`; }
      }
      postMessage({ id: d.id, type: 'file', name: fname, bytes: out, mime }, [out.buffer]);
    }
  } catch (e) { postMessage({ id: d.id, type: 'error', message: e.message || String(e) }); }
};
