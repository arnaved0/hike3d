import { Viewer } from './viewer.js';
import { search, trailsInRegion, trailForResult, SAC, hooks } from './osm.js';
import { loadGrid, loadImagery } from './terrain.js';
import { regionAround, regionOfLines, regionSizeKm, distToLine, haversine, inRegion } from './geo.js';

const $ = id => document.getElementById(id);
const nameMatchLoose = (a, b) => { a = a.toLowerCase(); b = b.toLowerCase(); return a.includes(b) || b.includes(a); };
const L = window.L;

const MAX_KM = 40;

const st = {
  region: null, place: null, grid: null, imagery: null,
  trails: [], peaks: [], checked: new Set(),
  look: 'satellite', mode: 'terrain', loadId: 0, abort: null, built: null
};

/* ---------- status / busy ---------- */
function status(msg, err) { const s = $('status'); s.textContent = msg || ''; s.classList.toggle('err', !!err); }
function busy(msg) { $('busy').hidden = !msg; $('busyT').textContent = msg || ''; }
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

hooks.onRetry = msg => { if (msg) status(msg); };

/* ---------- map ---------- */
const map = L.map('map', { zoomControl: true }).setView([49.4874, -123.1972], 11);
const layers = {
  'Topo': L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: 'Map: © OpenStreetMap contributors, SRTM | style © OpenTopoMap (CC-BY-SA)' }),
  'Streets': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }),
  'Satellite': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' })
};
layers.Topo.addTo(map);
L.control.layers(layers, null, { position: 'topright' }).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
const regionLayer = L.layerGroup().addTo(map), trailLayer = L.layerGroup().addTo(map), markLayer = L.layerGroup().addTo(map);

/* The area box: drag corners/edges to resize, drag inside to move. Reloads on release. */
let box = null;
function drawRegion(r) {
  regionLayer.clearLayers();
  const rect = L.rectangle([[r.S, r.W], [r.N, r.E]], { color: '#e8202a', weight: 2, fillOpacity: 0.08, dashArray: '6 4', className: 'area-box' }).addTo(regionLayer);
  rect.bindTooltip('', { permanent: false, direction: 'center', className: 'area-size' });
  const cur = { ...r };
  // handle: [which sides it moves, cursor]
  const H = { nw: ['NW', 'nwse'], n: ['N', 'ns'], ne: ['NE', 'nesw'], e: ['E', 'ew'], se: ['SE', 'nwse'], s: ['S', 'ns'], sw: ['SW', 'nesw'], w: ['W', 'ew'] };
  const spot = (k, b) => {
    const la = k.includes('n') ? b.N : k.includes('s') ? b.S : (b.N + b.S) / 2;
    const lo = k.includes('w') ? b.W : k.includes('e') ? b.E : (b.W + b.E) / 2;
    return [la, lo];
  };
  const handles = {};
  const sync = (skip) => {
    rect.setBounds([[cur.S, cur.W], [cur.N, cur.E]]);
    for (const k in handles) if (k !== skip) handles[k].setLatLng(spot(k, cur));
    const [w, h] = regionSizeKm(cur);
    rect.setTooltipContent(`${w.toFixed(1)} × ${h.toFixed(1)} km`);
  };
  const commit = () => {
    rect.closeTooltip();
    const n = { S: Math.min(cur.S, cur.N), N: Math.max(cur.S, cur.N), W: Math.min(cur.W, cur.E), E: Math.max(cur.W, cur.E) };
    const [w, h] = regionSizeKm(n);
    if (w < 0.3 || h < 0.3) { status('That area is too small.', true); drawRegion(st.region); return; }
    openRegion(n, { ...st.ctx, keep: true, noFit: true });
  };
  for (const [k, [, c]] of Object.entries(H)) {
    const m = L.marker(spot(k, cur), { draggable: true, keyboard: false, icon: L.divIcon({ className: 'rh rh-' + c, iconSize: [16, 16] }) }).addTo(regionLayer);
    m.on('dragstart', () => rect.openTooltip());
    m.on('drag', e => {
      const { lat, lng } = e.target.getLatLng();
      if (k.includes('n')) cur.N = lat; if (k.includes('s')) cur.S = lat;
      if (k.includes('w')) cur.W = lng; if (k.includes('e')) cur.E = lng;
      sync(k);
    });
    m.on('dragend', () => { sync(); commit(); });
    handles[k] = m;
  }
  // move by dragging inside the box
  rect.on('mousedown touchstart', e => {
    if (drawing) return;
    L.DomEvent.stop(e);
    map.dragging.disable();
    const start = e.latlng, s0 = { ...cur };
    let moved = false;
    rect.openTooltip();
    const mv = ev => {
      const dLa = ev.latlng.lat - start.lat, dLo = ev.latlng.lng - start.lng;
      moved = moved || Math.abs(dLa) + Math.abs(dLo) > 0;
      cur.S = s0.S + dLa; cur.N = s0.N + dLa; cur.W = s0.W + dLo; cur.E = s0.E + dLo; sync();
    };
    const up = () => {
      map.off('mousemove', mv); map.off('mouseup', up); document.removeEventListener('mouseup', up); map.dragging.enable();
      if (moved) commit(); else rect.closeTooltip();
    };
    map.on('mousemove', mv); map.on('mouseup', up); document.addEventListener('mouseup', up);
  });
  sync();
  box = { rect, handles };
}

/* draw an area */
let drawing = false, drawStart = null, drawRect = null;
$('drawBtn').onclick = () => setDrawing(!drawing);
function setDrawing(on) {
  drawing = on; $('drawBtn').setAttribute('aria-pressed', on);
  $('drawBtn').textContent = on ? 'Drag a box on the map… (click to cancel)' : 'Draw an area on the map';
  document.body.classList.toggle('drawing', on);
  on ? map.dragging.disable() : map.dragging.enable();
  if (on) { showPane('map'); status('Press and drag on the map to mark the area.'); }
}
map.on('mousedown', e => { if (!drawing) return; drawStart = e.latlng; drawRect = L.rectangle([e.latlng, e.latlng], { color: '#e8202a', weight: 2 }).addTo(map); });
map.on('mousemove', e => { if (drawing && drawStart) drawRect.setBounds([drawStart, e.latlng]); });
map.on('mouseup', e => {
  if (!drawing || !drawStart) return;
  const b = L.latLngBounds(drawStart, e.latlng); map.removeLayer(drawRect); drawStart = null; setDrawing(false);
  const r = { S: b.getSouth(), N: b.getNorth(), W: b.getWest(), E: b.getEast() };
  const [w, h] = regionSizeKm(r);
  if (w < 0.3 || h < 0.3) { status('That box is too small. Drag a bigger one.', true); return; }
  st.place = { kind: 'area', name: 'Custom area' };
  showPane('split'); openRegion(r, {});
});
// touch: tap twice for corners
let tapCorner = null;
map.on('click', e => {
  if (!drawing || !L.Browser.touch) return;
  if (!tapCorner) { tapCorner = e.latlng; status('Now tap the opposite corner.'); return; }
  const b = L.latLngBounds(tapCorner, e.latlng); tapCorner = null; setDrawing(false);
  st.place = { kind: 'area', name: 'Custom area' };
  showPane('split'); openRegion({ S: b.getSouth(), N: b.getNorth(), W: b.getWest(), E: b.getEast() }, {});
});

/* ---------- search ---------- */
$('searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if (!q) return;
  status('Searching…'); $('results').hidden = true;
  try {
    const res = await search(q);
    if (!res.length) { status('Nothing found. Try adding a region, e.g. "Brunswick Mountain BC".', true); return; }
    status('');
    renderResults(res);
  } catch (err) { status(err.message, true); }
};
const KIND = { mountain: 'Mountain', trail: 'Trail', park: 'Park', place: 'Place' };
function renderResults(res) {
  const box = $('results'); box.hidden = false; box.innerHTML = '';
  for (const r of res) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'res';
    b.innerHTML = `<i class="tag ${r.kind}">${KIND[r.kind]}</i><div><b>${esc(r.name)}${r.ele ? ' · ' + r.ele.toLocaleString() + ' m' : ''}</b><span>${esc(r.label)}</span></div>`;
    b.onclick = () => { box.hidden = true; pickResult(r); };
    box.append(b);
  }
}

async function pickResult(r) {
  st.place = r;
  markLayer.clearLayers();
  if (r.kind === 'mountain') {
    L.circleMarker([r.lat, r.lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#173027', fillOpacity: 1 }).addTo(markLayer).bindTooltip(r.name, { permanent: true, direction: 'top', offset: [0, -6] });
    openRegion(regionAround(r.lat, r.lon, +$('areaKm').value), { peak: r });
  } else if (r.kind === 'trail') {
    status('Finding the whole trail…');
    try {
      const t = await trailForResult(r);
      if (!t || !t.lines.length) throw new Error('no route geometry');
      openRegion(regionOfLines(t.lines), { mainTrail: t });
    } catch (e) {
      // Overpass is down: show the area around the trail and tick every trail with that name
      const g = r.geojson;
      const coords = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : null;
      const reg = coords ? regionOfLines(coords.map(l => l.map(([lo, la]) => [la, lo])), 0.6, 4) : regionAround(r.lat, r.lon, 5);
      openRegion(reg, { wanted: r.name });
    }
  } else {
    let reg = r.bbox;
    const [w, h] = reg ? regionSizeKm(reg) : [0, 0];
    if (!reg || w > MAX_KM || h > MAX_KM || w < 1) reg = regionAround(r.lat, r.lon, 8);
    openRegion(reg, {});
  }
}

$('areaKm').oninput = e => { $('areaKmV').textContent = e.target.value + ' km'; };
$('areaKm').onchange = () => { if (st.place?.kind === 'mountain') openRegion(regionAround(st.place.lat, st.place.lon, +$('areaKm').value), { peak: st.place, keep: true }); };

/* ---------- open a region: terrain + trails ---------- */
async function openRegion(r, ctx) {
  const [w, h] = regionSizeKm(r);
  if (w > MAX_KM || h > MAX_KM) { status(`That area is ${w.toFixed(0)} × ${h.toFixed(0)} km. Keep it under ${MAX_KM} km a side.`, true); return; }
  st.abort?.abort(); const ac = st.abort = new AbortController(); const id = ++st.loadId;
  const keepChecked = ctx.keep ? new Set(st.checked) : new Set();
  st.region = r; st.built = null; resetPrint();
  st.ctx = { peak: ctx.peak, mainTrail: ctx.mainTrail };
  drawRegion(r); if (!ctx.noFit) map.fitBounds([[r.S, r.W], [r.N, r.E]], { padding: [20, 20] });
  showPlace(r, ctx);
  $('empty3d').hidden = true; busy('Loading terrain…');
  status('Loading terrain and trails…');
  const prog = (d, n) => { if (id === st.loadId) busy(`Loading terrain… ${Math.round(d / n * 100)}%`); };
  const gridP = loadGrid(r, 360, prog, ac.signal);
  const imgP = loadImagery(r, 2048, ac.signal);
  const trailP = trailsInRegion(r, ac.signal).catch(e => { if (e.name === 'AbortError') throw e; return { error: e }; });
  try {
    const grid = await gridP; if (id !== st.loadId) return;
    st.grid = grid; busy('Loading imagery…');
    st.imagery = await imgP; if (id !== st.loadId) return;
    viewer.setTerrain(grid, st.look === 'satellite' && !st.imagery ? 'relief' : st.look, st.imagery, +$('exag').value);
    busy('');
    $('regionInfo').textContent = `${w.toFixed(1)} × ${h.toFixed(1)} km · ${Math.round(Math.max(0, grid.minElev))}–${Math.round(grid.maxElev)} m`;
    $('viewBlk').hidden = false; $('printBlk').hidden = false;
    if (!st.imagery && st.look === 'satellite') status('Satellite imagery unavailable here, showing relief colours.');
    const td = await trailP; if (id !== st.loadId) return;
    if (td.error) { st.trails = []; st.peaks = []; st.trailError = td.error.message; status(''); }
    else {
      st.trails = td.trails; st.peaks = td.peaks;
      if (ctx.mainTrail) {
        const k = ctx.mainTrail.name.toLowerCase();
        let main = ctx.mainTrail;
        for (const t of st.trails) if (t.name.toLowerCase() === k && t.km > main.km * 1.05) main = t;
        st.trails = st.trails.filter(t => t.name.toLowerCase() !== k);
        st.trails.unshift({ ...main, id: 'main' });
        keepChecked.add('main');
      }
      if (ctx.peak) {
        const p = [ctx.peak.lat, ctx.peak.lon];
        st.trails.forEach(t => t.dist = Math.min(...t.lines.map(l => distToLine(p, l))));
        st.trails.sort((a, b) => (a.id === 'unnamed') - (b.id === 'unnamed') || a.dist - b.dist);
      } else st.trails.sort((a, b) => (a.id === 'main' ? -1 : b.id === 'main' ? 1 : 0) || (a.id === 'unnamed') - (b.id === 'unnamed') || b.km - a.km);
      if (ctx.wanted) {
        const hits = st.trails.filter(t => t.id !== 'unnamed' && nameMatchLoose(t.name, ctx.wanted));
        hits.forEach(t => keepChecked.add(t.id));
        status(hits.length ? `Ticked ${hits.length} trail section${hits.length > 1 ? 's' : ''} named like “${ctx.wanted}”.` : `Couldn’t find “${ctx.wanted}” in this area’s trails.`, !hits.length);
      }
      if (td.backup && !ctx.wanted) status('Trails loaded from the OpenStreetMap backup (main trail servers are busy).');
      st.checked = new Set([...keepChecked].filter(i => st.trails.some(t => t.id === i)));
      st.trailError = null;
      if (!ctx.wanted && !td.backup) status('');
    }
    renderTrails(ctx); refreshTrails(); refreshLabels(ctx);
  } catch (e) {
    if (e.name === 'AbortError') return;
    busy(''); status('Couldn’t load this area: ' + e.message, true);
  }
}

function showPlace(r, ctx) {
  $('placeBlk').hidden = false;
  const p = st.place || {};
  $('placeName').textContent = ctx.mainTrail ? ctx.mainTrail.name : p.name || 'Area';
  $('placeSub').textContent = ctx.mainTrail ? `Trail · ${ctx.mainTrail.km.toFixed(1)} km mapped` : p.kind === 'mountain' ? `Mountain${p.ele ? ' · ' + p.ele.toLocaleString() + ' m' : ''}` : p.kind === 'area' ? 'Area you drew' : (p.label || '').split(',').slice(1, 3).join(',').trim();
  $('sizeField').hidden = p.kind !== 'mountain' || !!ctx.mainTrail || !!ctx.noFit;
}

/* ---------- trails list ---------- */
function renderTrails(ctx) {
  $('trailBlk').hidden = false;
  const n = st.trails.filter(t => t.id !== 'unnamed').length;
  $('trailCount').textContent = n ? `${n} found` : '';
  if (st.trailError) {
    $('trailHint').innerHTML = '';
    const msg = document.createElement('span'); msg.textContent = 'Couldn’t load trails: ' + st.trailError + '. ';
    const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Try again'; b.className = 'retry';
    b.onclick = () => openRegion(st.region, { ...st.ctx, keep: true, noFit: true });
    $('trailHint').append(msg, b); $('trails').innerHTML = ''; return;
  }
  $('trailHint').textContent = !st.trails.length ? 'No mapped trails in this area.' :
    ctx.peak ? 'Trails near the peak, closest first. Tick any you want highlighted.' : 'Tick the trails you want highlighted.';
  const ul = $('trails'); ul.innerHTML = '';
  const f = $('trailFilter').value.trim().toLowerCase();
  for (const t of st.trails) {
    if (f && !t.name.toLowerCase().includes(f)) continue;
    const li = document.createElement('li');
    const meta = [t.kind, t.km.toFixed(1) + ' km', SAC[t.difficulty], t.dist != null ? (t.dist < 150 ? 'reaches the peak' : (t.dist / 1000).toFixed(1) + ' km from peak') : ''].filter(Boolean).join(' · ');
    li.innerHTML = `<label><input type="checkbox" ${st.checked.has(t.id) ? 'checked' : ''}><div><b>${esc(t.name)}</b><span>${esc(meta)}</span></div></label>`;
    const cb = li.querySelector('input');
    cb.onchange = () => { cb.checked ? st.checked.add(t.id) : st.checked.delete(t.id); refreshTrails(); invalidatePrint(); };
    li.onmouseenter = () => hoverTrail(t); li.onmouseleave = () => hoverTrail(null);
    ul.append(li);
  }
}
$('trailFilter').oninput = () => renderTrails({ peak: st.place?.kind === 'mountain' ? st.place : null });

let hoverLayer = null;
function hoverTrail(t) {
  if (hoverLayer) { map.removeLayer(hoverLayer); hoverLayer = null; }
  if (t) hoverLayer = L.polyline(t.lines, { color: '#ffd34d', weight: 7, opacity: 0.9 }).addTo(map);
}
const hl = () => $('hlColor').value;
function selectedTrails() { return st.trails.filter(t => st.checked.has(t.id)); }
function refreshTrails() {
  trailLayer.clearLayers();
  for (const t of st.trails) {
    const on = st.checked.has(t.id);
    L.polyline(t.lines, on ? { color: $('plain').checked ? '#555' : hl(), weight: 5, opacity: 0.95 } : { color: '#7a3b9a', weight: 2, opacity: 0.6, dashArray: t.id === 'unnamed' ? '3 5' : null })
      .addTo(trailLayer).bindTooltip(t.name, { sticky: true });
  }
  if (!st.grid) return;
  const show = $('plain').checked ? [] : selectedTrails();
  viewer.setTrails(show.map(t => ({ color: hl(), lines: t.lines.map(l => l.map(([la, lo]) => st.grid.toGrid(la, lo))) })));
}
function refreshLabels(ctx = {}) {
  if (!st.grid) return;
  const labs = st.peaks.filter(p => inRegion(st.region, p.lat, p.lon)).map(p => {
    const [col, row] = st.grid.toGrid(p.lat, p.lon);
    const main = st.place?.kind === 'mountain' && haversine([p.lat, p.lon], [st.place.lat, st.place.lon]) < 300;
    return { text: p.name, sub: p.ele ? p.ele.toLocaleString() + ' m' : '', col, row, cls: main ? 'hi' : '' };
  });
  viewer.setLabels(labs);
}
$('hlColor').oninput = () => { refreshTrails(); };
$('plain').onchange = () => { refreshTrails(); invalidatePrint(); };

/* ---------- 3D view controls ---------- */
const viewer = new Viewer($('v3'), $('labs'));
segment('look', v => { st.look = v; if (st.grid) { viewer.setTerrain(st.grid, v === 'satellite' && !st.imagery ? 'relief' : v, st.imagery, +$('exag').value); refreshTrails(); refreshLabels(); setVMode('world'); } });
$('exag').oninput = e => { $('exagV').textContent = (+e.target.value).toFixed(1) + '×'; viewer.setExag(+e.target.value); invalidatePrint(); };
$('labels').onchange = e => { viewer.showLabels = e.target.checked; };
$('resetView').onclick = () => viewer.fit(); $('topView').onclick = () => viewer.fit(true);
segment('vmode', v => setVMode(v));
function setVMode(v) {
  pressSeg('vmode', v);
  if (v === 'print' && st.built) { viewer.showPrint(st.built.meshes, +$('explode').value, 1); $('explodeL').hidden = st.built.meshes.length < 2; }
  else { viewer.showWorld(); viewer.fit(); $('explodeL').hidden = true; }
}
$('explode').oninput = e => viewer.setExplode(+e.target.value, 1);

function segment(id, cb) {
  $(id).querySelectorAll('button').forEach(b => b.onclick = () => { pressSeg(id, b.dataset.v); cb(b.dataset.v); });
}
function pressSeg(id, v) { $(id).querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v)); }

/* panes */
function showPane(v) {
  const small = matchMedia('(max-width:900px)').matches;
  if (small && v === 'split') v = 'map';
  $('panes').className = v === '3d' ? 'three' : v;
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v));
  setTimeout(() => { map.invalidateSize(); viewer.resize(); }, 50);
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => showPane(b.dataset.v));
showPane('split');

/* ---------- print model ---------- */
const HELP = {
  terrain: 'Just the landscape, as one solid.',
  color: 'Two parts that print as one object on a multi-colour printer: the terrain, and the trail inlaid in its own colour.',
  puzzle: 'Two separate prints. The trail is a flat-bottomed strip that pushes up into a matching slot cut through the mountain.'
};
segment('pmode', v => { st.mode = v; updateModeUI(); invalidatePrint(); });
function updateModeUI() {
  $('modeHelp').textContent = HELP[st.mode];
  document.querySelectorAll('.field.tr').forEach(e => e.hidden = st.mode === 'terrain');
  document.querySelectorAll('.field.pz').forEach(e => e.hidden = st.mode !== 'puzzle');
}
updateModeUI();
['widthMM', 'base', 'trailWidth', 'raise', 'clearance', 'printCells', 'seaFlat'].forEach(k => $(k).onchange = invalidatePrint);
function invalidatePrint() {
  if (!st.built) return;
  st.built = null; $('exportBlk').hidden = true; $('buildInfo').textContent = 'Settings changed. Build again to update.';
  const pb = document.querySelector('#vmode [data-v=print]'); pb.disabled = true;
  if (viewer.mode === 'print') setVMode('world');
}
function resetPrint() { st.built = null; $('exportBlk').hidden = true; $('buildInfo').textContent = ''; document.querySelector('#vmode [data-v=print]').disabled = true; setVMode('world'); }

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let reqId = 0; const pending = new Map();
worker.onmessage = ({ data }) => { const p = pending.get(data.id); if (!p) return; pending.delete(data.id); data.type === 'error' ? p.rej(new Error(data.message)) : p.res(data); };
worker.onerror = e => { for (const p of pending.values()) p.rej(new Error(e.message || 'Model builder failed to start')); pending.clear(); };
const ask = msg => new Promise((res, rej) => { const id = ++reqId; pending.set(id, { res, rej }); worker.postMessage({ ...msg, id }); });

function params() {
  return {
    mode: st.mode, widthMM: +$('widthMM').value, base: +$('base').value, exag: +$('exag').value,
    trailWidth: +$('trailWidth').value, raise: +$('raise').value, clearance: +$('clearance').value,
    inlayDepth: 1.5, seaLevelFlat: $('seaFlat').checked, printCells: +$('printCells').value
  };
}
$('buildBtn').onclick = async () => {
  if (!st.grid) return;
  const p = params();
  const sel = $('plain').checked ? [] : selectedTrails();
  if (p.mode !== 'terrain' && !sel.length) { $('buildInfo').textContent = $('plain').checked ? 'Turn off “Plain” and tick a trail to use this model type.' : 'Tick at least one trail above to use this model type.'; return; }
  const trails = p.mode === 'terrain' ? [] : sel.flatMap(t => t.lines.map(l => l.map(([la, lo]) => st.grid.toGrid(la, lo))));
  $('buildBtn').disabled = true; busy('Building print model…'); $('buildInfo').textContent = '';
  try {
    const g = st.grid;
    const r = await ask({ type: 'build', grid: { gw: g.gw, gh: g.gh, elev: g.elev, cellM: g.cellM }, trails, params: p, colors: { terrain: '#cfcbc2', trail: hl() } });
    st.built = { ...r, mode: p.mode };
    const i = r.info;
    $('buildInfo').textContent = `${i.widthMM.toFixed(0)} × ${i.depthMM.toFixed(0)} × ${i.heightMM.toFixed(0)} mm · scale 1:${Math.round(1000 / i.mmPerM).toLocaleString()} (heights ×${p.exag}) · ${r.tris.toLocaleString()} triangles${r.note ? ' · ' + r.note : ''}`;
    $('exportBlk').hidden = false;
    $('exportHelp').textContent = { terrain: 'STL and STEP give one solid. 3MF opens straight in Bambu Studio, PrusaSlicer and Cura.', color: '3MF is best: it loads as one object with two coloured parts, so you just pick a filament for the trail. STL gives a zip of the two parts; load them together and say yes to “multi-part object”. STEP holds both solids, coloured.', puzzle: 'STL and STEP give a zip with the mountain and the trail as separate files. 3MF puts both on one plate, side by side. Print the mountain base-down and the trail standing on its flat bottom, with a brim.' }[p.mode];
    document.querySelector('#vmode [data-v=print]').disabled = false;
    setVMode('print');
  } catch (e) { $('buildInfo').textContent = 'Couldn’t build the model: ' + e.message; }
  finally { busy(''); $('buildBtn').disabled = false; }
};

function fileBase() {
  const n = (st.place?.kind === 'trail' || st.trails.find(t => t.id === 'main') ? (st.trails.find(t => t.id === 'main')?.name) : st.place?.name) || 'Terrain';
  const kind = { terrain: 'terrain', color: 'colour trail', puzzle: 'puzzle' }[st.built.mode];
  return (n + ' ' + kind).replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim();
}
document.querySelectorAll('.exports button').forEach(b => b.onclick = async () => {
  if (!st.built) return;
  const f = b.dataset.f; b.disabled = true; const old = b.textContent; b.textContent = 'Preparing…';
  try {
    const r = await ask({ type: 'export', format: f, name: fileBase(), stepCells: +$('stepCells').value, separate: true });
    const url = URL.createObjectURL(new Blob([r.bytes], { type: r.mime }));
    const a = document.createElement('a'); a.href = url; a.download = r.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e) { $('exportHelp').textContent = 'Export failed: ' + e.message; }
  finally { b.disabled = false; b.textContent = old; }
});

// start somewhere useful
window.hike3d = { st, viewer, map, openRegion, pickResult };
