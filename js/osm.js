// OpenStreetMap: place search (Nominatim) and trail data (Overpass).
import { lineLength } from './geo.js';
import { osmApiRegion } from './osmapi.js';

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];

const PEAK_TYPES = new Set(['peak', 'volcano', 'mountain_range', 'ridge', 'hill', 'saddle', 'mountain']);
const TRAIL_TYPES = new Set(['path', 'footway', 'track', 'bridleway', 'steps', 'hiking', 'foot', 'walking']);

export function kindOf(r) {
  const c = r.category || r.class, t = r.type;
  if (c === 'natural' && PEAK_TYPES.has(t)) return 'mountain';
  if ((c === 'highway' && TRAIL_TYPES.has(t)) || (c === 'route' && TRAIL_TYPES.has(t))) return 'trail';
  if (c === 'leisure' && t === 'park' || c === 'boundary' && (t === 'national_park' || t === 'protected_area')) return 'park';
  return 'place';
}

export async function search(q) {
  const u = `${NOMINATIM}/search?format=jsonv2&limit=12&polygon_geojson=1&extratags=1&q=${encodeURIComponent(q)}`;
  const res = await fetch(u, { headers: { 'Accept-Language': 'en' } });
  if (!res.ok) throw new Error('Search failed (' + res.status + ')');
  const rows = await res.json();
  return rows.map(r => ({
    id: r.osm_type[0] + r.osm_id, osmType: r.osm_type, osmId: r.osm_id,
    name: r.name || r.display_name.split(',')[0], label: r.display_name,
    kind: kindOf(r), type: r.type, lat: +r.lat, lon: +r.lon,
    ele: r.extratags?.ele ? Math.round(parseFloat(r.extratags.ele)) : null,
    bbox: r.boundingbox ? { S: +r.boundingbox[0], N: +r.boundingbox[1], W: +r.boundingbox[2], E: +r.boundingbox[3] } : null,
    geojson: r.geojson
  })).sort((a, b) => rank(a) - rank(b));
}
const rank = r => ({ mountain: 0, trail: 1, park: 2, place: 3 })[r.kind];

// One request at a time (the public servers allow very few at once), with retries and mirrors.
let queue = Promise.resolve();
export function overpass(q, signal) {
  const run = () => overpassNow(q, signal);
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}
const sleep = (ms, signal) => new Promise((res, rej) => { const t = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('aborted', 'AbortError')); }); });
export const hooks = { onRetry: null };      // app shows "busy, retrying…"
const host = u => new URL(u).host.replace(/^(www|maps)\./, '');
async function overpassNow(q, signal) {
  const report = [];
  for (const url of OVERPASS) {
    let why = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal });
        if ([429, 502, 503, 504].includes(res.status)) {
          why = res.status === 429 ? 'too many requests (429)' : `busy (${res.status})`;
          if (attempt < 2) { hooks.onRetry?.(`${host(url)} is busy, retrying…`); await sleep([3000, 8000][attempt], signal); }
          continue;
        }
        if (!res.ok) { why = `error ${res.status}`; break; }
        const data = await res.json();
        // Overpass reports timeouts and memory limits as a 200 with a "remark"
        if (data.remark && /error|timed out|out of memory/i.test(data.remark)) { why = data.remark.replace(/^runtime error:\s*/i, '').slice(0, 80); break; }
        hooks.onRetry?.('');
        return data;
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        why = 'unreachable (blocked or offline)'; break;
      }
    }
    report.push(`${host(url)}: ${why}`);
    hooks.onRetry?.('Trying another trail server…');
  }
  hooks.onRetry?.('');
  throw new Error('every trail server failed — ' + report.join(' · '));
}

const bb = r => `${r.S},${r.W},${r.N},${r.E}`;
// geometry -> list of lines, split wherever a point is missing (clipped outside the box)
const geoms = g => {
  const out = []; let cur = [];
  for (const p of g || []) { if (p && p.lat != null) cur.push([p.lat, p.lon]); else { if (cur.length > 1) out.push(cur); cur = []; } }
  if (cur.length > 1) out.push(cur);
  return out;
};
const geom = g => geoms(g)[0] || [];

// Join ways that share endpoints into longer lines
function chain(lines) {
  const key = p => p[0].toFixed(7) + ',' + p[1].toFixed(7);
  const ends = new Map(), used = new Array(lines.length).fill(false);
  const add = (k, i) => { if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); };
  lines.forEach((l, i) => { add(key(l[0]), i); add(key(l[l.length - 1]), i); });
  const next = k => (ends.get(k) || []).find(j => !used[j]);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let cur = lines[i].slice();
    for (const dir of [1, -1]) {
      if (dir === -1) cur.reverse();
      for (;;) {
        const k = key(cur[cur.length - 1]), j = next(k);
        if (j === undefined) break;
        used[j] = true;
        const l = lines[j];
        cur = cur.concat((key(l[0]) === k ? l : l.slice().reverse()).slice(1));
      }
    }
    out.push(cur);
  }
  return out;
}

// Turn an Overpass result into a list of trails: [{id, name, kind, lines, km, difficulty}]
export function trailsFrom(data) {
  const byName = new Map(), out = [], peaks = [];
  const unnamed = [];
  for (const el of data.elements) {
    if (el.type === 'node' && el.tags?.name) { peaks.push({ name: el.tags.name, lat: el.lat, lon: el.lon, ele: el.tags.ele ? Math.round(parseFloat(el.tags.ele)) : null }); continue; }
    if (el.type === 'relation') {
      const lines = chain((el.members || []).filter(m => m.type === 'way' && m.geometry).flatMap(m => geoms(m.geometry)));
      if (!lines.length) continue;
      out.push({ id: 'r' + el.id, name: el.tags?.name || 'Unnamed route', kind: 'Route', lines, difficulty: el.tags?.sac_scale || '' });
    } else if (el.type === 'way' && el.geometry) {
      const n = el.tags?.name;
      if (!n) { unnamed.push(...geoms(el.geometry)); continue; }
      const k = n.toLowerCase();
      if (!byName.has(k)) byName.set(k, { id: 'w' + el.id, name: n, kind: kindLabel(el.tags.highway), ways: [], difficulty: el.tags.sac_scale || '' });
      const t = byName.get(k); t.ways.push(...geoms(el.geometry)); t.ids = (t.ids || []).concat(el.id);
      if (!t.difficulty && el.tags.sac_scale) t.difficulty = el.tags.sac_scale;
    }
  }
  for (const t of byName.values()) { t.lines = chain(t.ways); delete t.ways; out.push(t); }
  if (unnamed.length) out.push({ id: 'unnamed', name: 'Unnamed paths & tracks', kind: 'Paths', lines: chain(unnamed), difficulty: '' });
  for (const t of out) t.km = t.lines.reduce((s, l) => s + lineLength(l), 0) / 1000;
  // same name as both a route and named paths: keep whichever covers more
  const best = new Map();
  for (const t of out) { const k = t.name.toLowerCase(); if (!best.has(k) || best.get(k).km < t.km) best.set(k, t); }
  return { trails: out.filter(t => t.id === 'unnamed' || best.get(t.name.toLowerCase()) === t), peaks };
}
const kindLabel = h => ({ track: 'Track', footway: 'Footpath', path: 'Trail', bridleway: 'Bridleway', steps: 'Steps' })[h] || 'Trail';

export async function trailsInRegion(r, signal) {
  // geometry clipped to the box, so long routes crossing it stay small
  const q = `[out:json][timeout:40];
(relation["route"~"^(hiking|foot|walking)$"](${bb(r)});
 way["highway"~"^(path|footway|track|bridleway|steps)$"](${bb(r)});
 node["natural"~"^(peak|volcano)$"]["name"](${bb(r)}););
out geom(${bb(r)});`;
  try { return trailsFrom(await overpass(q, signal)); }
  catch (e) {
    if (e.name === 'AbortError') throw e;
    hooks.onRetry?.('Trail servers are busy, using the OpenStreetMap backup…');
    try {
      const data = await osmApiRegion(r, signal, (d, n) => hooks.onRetry?.(`Loading trails from OpenStreetMap backup… ${d}/${n}`));
      hooks.onRetry?.('');
      return { ...trailsFrom(data), backup: true };
    } catch (e2) {
      if (e2.name === 'AbortError') throw e2;
      hooks.onRetry?.('');
      throw new Error(e.message + ' · ' + e2.message);
    }
  }
}

// The whole trail behind a search result.
// 1) a hiking route relation the way belongs to; 2) every connected way whose name contains the trail name.
const nameMatch = (a, b) => { a = a.toLowerCase(); b = b.toLowerCase(); return a.includes(b) || b.includes(a); };
export async function trailForResult(res, signal) {
  if (res.osmType === 'relation') {
    const { trails } = trailsFrom(await overpass(`[out:json][timeout:60];relation(${res.osmId});out geom;`, signal));
    return trails[0];
  }
  const rels = trailsFrom(await overpass(`[out:json][timeout:60];way(${res.osmId});rel(bw)["route"~"^(hiking|foot|walking)$"];out geom;`, signal))
    .trails.filter(t => t.kind === 'Route' && nameMatch(t.name, res.name)).sort((a, b) => b.km - a.km);
  if (rels.length) return rels[0];
  // regex-safe name for Overpass: special characters become "any character"
  const rx = res.name.replace(/[.*+?^${}()|[\]\\"\/]/g, '.');
  // search a box around the trail (fast, indexed) instead of a radius
  const c = res.bbox || { S: res.lat, N: res.lat, W: res.lon, E: res.lon };
  const dLa = 0.08, dLo = 0.08 / Math.cos(res.lat * Math.PI / 180);   // about 9 km
  const box = `${c.S - dLa},${c.W - dLo},${c.N + dLa},${c.E + dLo}`;
  const data = await overpass(`[out:json][timeout:40];(way["highway"]["name"~"${rx}",i](${box});way(${res.osmId}););out geom;`, signal);
  const ways = data.elements.filter(e => e.type === 'way' && e.geometry);
  // keep only ways connected (sharing any point) to the one that was searched
  const key = p => p.lat.toFixed(7) + ',' + p.lon.toFixed(7);
  const at = new Map();
  ways.forEach((w, i) => w.geometry.forEach(p => { const k = key(p); if (!at.has(k)) at.set(k, []); at.get(k).push(i); }));
  const seed = ways.findIndex(w => w.id === res.osmId);
  const seen = new Set([seed < 0 ? 0 : seed]), queue = [...seen];
  while (queue.length) {
    const i = queue.pop();
    for (const p of ways[i].geometry) for (const j of at.get(key(p))) if (!seen.has(j)) { seen.add(j); queue.push(j); }
  }
  const part = ways.filter((_, i) => seen.has(i));
  const lines = chain(part.flatMap(w => geoms(w.geometry)));
  const difficulty = part.map(w => w.tags?.sac_scale).find(Boolean) || '';
  return { id: 'w' + res.osmId, name: res.name, kind: 'Trail', lines, difficulty, km: lines.reduce((s, l) => s + lineLength(l), 0) / 1000 };
}

export const SAC = { hiking: 'Easy hiking', mountain_hiking: 'Mountain hiking', demanding_mountain_hiking: 'Demanding', alpine_hiking: 'Alpine', demanding_alpine_hiking: 'Demanding alpine', difficult_alpine_hiking: 'Difficult alpine' };

// named peaks in an area (light request, no backup: labels are optional)
export async function peaksIn(r, signal) {
  const q = `[out:json][timeout:25];node["natural"~"^(peak|volcano)$"]["name"](${bb(r)});out;`;
  const d = await overpass(q, signal);
  return d.elements.map(e => ({ name: e.tags.name, lat: e.lat, lon: e.lon, ele: e.tags.ele ? Math.round(parseFloat(e.tags.ele)) : null }));
}

// lake outlines in an area (optional: none if the servers are busy)
export async function lakesIn(r, signal) {
  const q = `[out:json][timeout:25];(way["natural"="water"](${bb(r)});relation["natural"="water"](${bb(r)}););out geom;`;
  const d = await overpass(q, signal), out = [];
  for (const el of d.elements) {
    if (el.type === 'way') out.push(...geoms(el.geometry));
    else if (el.type === 'relation') out.push(...chain((el.members || []).filter(m => m.type === 'way' && m.role !== 'inner' && m.geometry).flatMap(m => geoms(m.geometry))));
  }
  return out;
}
