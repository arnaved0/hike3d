// Backup trail source: the main OpenStreetMap API (api.openstreetmap.org/api/0.6/map.json).
// Used only when every Overpass server fails. Slower and limited to small areas, so the
// box is split into tiles, fetched one at a time, and converted to Overpass-style elements.
const API = 'https://api.openstreetmap.org/api/0.6/map.json?bbox=';
const TILE_LAT = 0.035, TILE_LON = 0.05;         // ~4 km tiles
const MAX_TILES = 30;
const HW = /^(path|footway|track|bridleway|steps)$/;

const sleep = (ms, signal) => new Promise((res, rej) => { const id = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(id); rej(new DOMException('aborted', 'AbortError')); }); });
async function fetchTile(t, signal, depth = 0) {
  let res;
  for (let a = 0; a < 3; a++) {
    res = await fetch(`${API}${t.W},${t.S},${t.E},${t.N}`, { signal });
    if (res.status !== 429 && res.status !== 503) break;
    await sleep((+res.headers.get('retry-after') || 4 * (a + 1)) * 1000, signal);
  }
  if (res.status === 400 && depth < 2) {          // too many nodes: split in four
    const mLa = (t.S + t.N) / 2, mLo = (t.W + t.E) / 2;
    const parts = [{ S: t.S, N: mLa, W: t.W, E: mLo }, { S: t.S, N: mLa, W: mLo, E: t.E }, { S: mLa, N: t.N, W: t.W, E: mLo }, { S: mLa, N: t.N, W: mLo, E: t.E }];
    const out = [];
    for (const p of parts) out.push(...await fetchTile(p, signal, depth + 1));
    return out;
  }
  if (!res.ok) throw new Error(`openstreetmap.org: error ${res.status}`);
  return (await res.json()).elements || [];
}

export async function osmApiRegion(r, signal, onProgress) {
  const ny = Math.ceil((r.N - r.S) / TILE_LAT), nx = Math.ceil((r.E - r.W) / TILE_LON);
  if (nx * ny > MAX_TILES) throw new Error('area too big for the backup trail source; shrink the box');
  const nodes = new Map(), ways = new Map(), rels = new Map();
  let done = 0;
  for (let i = 0; i < ny; i++) for (let j = 0; j < nx; j++) {
    const t = { S: r.S + i * TILE_LAT, N: Math.min(r.N, r.S + (i + 1) * TILE_LAT), W: r.W + j * TILE_LON, E: Math.min(r.E, r.W + (j + 1) * TILE_LON) };
    for (const e of await fetchTile(t, signal)) {
      if (e.type === 'node') nodes.set(e.id, e); else if (e.type === 'way') ways.set(e.id, e); else if (e.type === 'relation') rels.set(e.id, e);
    }
    onProgress?.(++done, nx * ny);
  }
  const geomOf = w => w.nodes.map(id => { const n = nodes.get(id); return n ? { lat: n.lat, lon: n.lon } : null; });
  const elements = [];
  for (const w of ways.values()) if (w.tags && HW.test(w.tags.highway || '')) elements.push({ type: 'way', id: w.id, tags: w.tags, geometry: geomOf(w) });
  for (const rel of rels.values()) {
    if (!/^(hiking|foot|walking)$/.test(rel.tags?.route || '')) continue;
    const members = rel.members.filter(m => m.type === 'way' && ways.has(m.ref)).map(m => ({ type: 'way', ref: m.ref, geometry: geomOf(ways.get(m.ref)) }));
    if (members.length) elements.push({ type: 'relation', id: rel.id, tags: rel.tags, members });
  }
  for (const n of nodes.values()) if (n.tags?.name && /^(peak|volcano)$/.test(n.tags.natural || '')) elements.push(n);
  return { elements };
}
