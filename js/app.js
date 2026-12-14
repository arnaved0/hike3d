import { Viewer } from './viewer.js';
import { search, trailsInRegion, trailForResult, peaksIn, lakesIn, SAC, hooks } from './osm.js';
import { EyeFX } from './eyefx.js?v=20261214b';
import { loadGrid, loadImagery } from './terrain.js';
import { regionAround, regionOfLines, regionSizeKm, distToLine, haversine, inRegion } from './geo.js';
import { decode, linkFor } from './polyline.js';
const TRAILS_APP = location.hostname.endsWith('github.io') ? '/trails/' : 'https://arnaved0.github.io/trails/';

const $ = id => document.getElementById(id);
const L = window.L;
const MAX_KM = 40;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const nameMatchLoose = (a, b) => { a = a.toLowerCase(); b = b.toLowerCase(); return a.includes(b) || b.includes(a); };
const small = () => matchMedia('(max-width:860px)').matches;

const st = {
  region: null, place: null, ctx: {}, grid: null, imagery: null,
  trails: [], peaks: [], checked: new Set(), trailsLoading: false, trailError: null,
  look: 'satellite', mode: 'terrain', loadId: 0, abort: null, built: null
};

function status(msg, err) { const s = $('status'); s.textContent = msg || ''; s.classList.toggle('err', !!err); }

/* ---------- loading panel ----------
   Lists each step (terrain, imagery, trails, …) with a spinner, detail text and elapsed time,
   so a slow server never looks like a frozen page. */
const prog = {
  steps: [], t0: 0, timer: null, hideT: null,
  start(title, steps) {
    clearTimeout(this.hideT); clearInterval(this.timer); this.timer = null;
    this.steps = steps.map(([k, label, detail]) => ({ k, label, state: 'run', detail: detail || '' }));
    this.t0 = Date.now(); $('loadTitle').textContent = title; $('load').hidden = false; $('loadClose').hidden = true;
    this.timer = setInterval(() => this.tick(), 500); this.render();
  },
  add(k, label, detail) {
    clearTimeout(this.hideT); $('loadClose').hidden = true;
    if (!this.timer) this.timer = setInterval(() => this.tick(), 500);
    if (!this.steps.some(s => s.k === k)) { this.steps.push({ k, label, state: 'run', detail: detail || '' }); this.render(); }
  },
  set(k, state, detail) {
    const s = this.steps.find(x => x.k === k); if (!s) return;
    s.state = state; if (detail !== undefined) s.detail = detail; this.render();
    if (this.steps.every(x => x.state !== 'run')) this.finish();
  },
  tick() { const sec = Math.round((Date.now() - this.t0) / 1000); $('loadTime').textContent = sec >= 2 ? sec + ' s' : ''; },
  render() {
    $('loadSteps').innerHTML = this.steps.map(s => `<li class="${s.state}"><span class="ic"></span><span class="lbl">${esc(s.label)}</span><span class="det">${esc(s.detail)}</span></li>`).join('');
    $('load').querySelector('.bar').classList.toggle('done', this.steps.every(x => x.state !== 'run'));
    const done = this.steps.filter(x => x.state !== 'run').length, bad = this.steps.some(x => x.state === 'err' || x.state === 'warn');
    $('loadCount').textContent = done < this.steps.length ? `${done} of ${this.steps.length}` : bad ? 'done, some parts missing' : 'done';
  },
  finish() {
    clearInterval(this.timer); this.timer = null; this.tick();
    const bad = this.steps.some(s => s.state === 'err' || s.state === 'warn');
    if (bad) $('loadClose').hidden = false;
    else this.hideT = setTimeout(() => { $('load').hidden = true; }, 900);
  },
  hide() { clearInterval(this.timer); this.timer = null; clearTimeout(this.hideT); $('load').hidden = true; }
};
$('loadClose').onclick = e => { e.stopPropagation(); prog.hide(); };
// shrink the panel to a pill (remembered), tap the pill to open it again
let loadMin = false; try { loadMin = localStorage.getItem('loadMin') === '1'; } catch {}
const setLoadMin = on => { loadMin = on; $('load').classList.toggle('min', on); $('loadMin').setAttribute('aria-label', on ? 'Show details' : 'Hide details'); try { localStorage.setItem('loadMin', on ? '1' : '0'); } catch {} };
setLoadMin(loadMin);
$('loadMin').onclick = e => { e.stopPropagation(); setLoadMin(!loadMin); };
$('load').addEventListener('click', () => { if (loadMin) setLoadMin(false); });
// busy-server messages go to whichever trail step is running
hooks.onRetry = msg => {
  if (!msg) return;
  const s = prog.steps.find(x => (x.k === 'trails' || x.k === 'find') && x.state === 'run');
  if (s) prog.set(s.k, 'run', msg);
};

/* ---------- map ---------- */
const map = L.map('map', { zoomControl: true }).setView([49.4874, -123.1972], 10);
const layers = {
  'Topo': L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)' }),
  'Streets': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }),
  'Satellite': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' })
};
layers.Topo.addTo(map);
L.control.layers(layers, null, { position: 'topright' }).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
const regionLayer = L.layerGroup().addTo(map), trailLayer = L.layerGroup().addTo(map), markLayer = L.layerGroup().addTo(map);

/* The area box: drag corners/edges to resize, drag inside to move. Reloads on release. */
function drawRegion(r) {
  regionLayer.clearLayers();
  const rect = L.rectangle([[r.S, r.W], [r.N, r.E]], { color: '#d93b2b', weight: 2, fillOpacity: 0.07, dashArray: '6 4', className: 'area-box' }).addTo(regionLayer);
  rect.bindTooltip('', { direction: 'center', className: 'area-size' });
  const cur = { ...r };
  const H = { nw: 'nwse', n: 'ns', ne: 'nesw', e: 'ew', se: 'nwse', s: 'ns', sw: 'nesw', w: 'ew' };
  const spot = (k, b) => [k.includes('n') ? b.N : k.includes('s') ? b.S : (b.N + b.S) / 2, k.includes('w') ? b.W : k.includes('e') ? b.E : (b.W + b.E) / 2];
  const handles = {};
  const sync = skip => {
    rect.setBounds([[cur.S, cur.W], [cur.N, cur.E]]);
    for (const k in handles) if (k !== skip) handles[k].setLatLng(spot(k, cur));
    const [w, h] = regionSizeKm(cur); rect.setTooltipContent(`${w.toFixed(1)} × ${h.toFixed(1)} km`);
  };
  const commit = () => {
    rect.closeTooltip();
    const n = { S: Math.min(cur.S, cur.N), N: Math.max(cur.S, cur.N), W: Math.min(cur.W, cur.E), E: Math.max(cur.W, cur.E) };
    const [w, h] = regionSizeKm(n);
    if (w < 0.3 || h < 0.3) { status('That area is too small.', true); drawRegion(st.region); return; }
    openRegion(n, { ...st.ctx, keep: true, edited: true });
  };
  for (const [k, c] of Object.entries(H)) {
    const m = L.marker(spot(k, cur), { draggable: true, keyboard: false, icon: L.divIcon({ className: 'rh rh-' + c, iconSize: small() ? [22, 22] : [14, 14] }) }).addTo(regionLayer);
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
  rect.on('mousedown', e => {
    if (drawing) return;
    L.DomEvent.stop(e); map.dragging.disable();
    const start = e.latlng, s0 = { ...cur }; let moved = false;
    rect.openTooltip();
    const mv = ev => {
      const dLa = ev.latlng.lat - start.lat, dLo = ev.latlng.lng - start.lng; moved = true;
      cur.S = s0.S + dLa; cur.N = s0.N + dLa; cur.W = s0.W + dLo; cur.E = s0.E + dLo; sync();
    };
    const up = () => {
      map.off('mousemove', mv); map.off('mouseup', up); document.removeEventListener('mouseup', up); map.dragging.enable();
      if (moved) commit(); else rect.closeTooltip();
    };
    map.on('mousemove', mv); map.on('mouseup', up); document.addEventListener('mouseup', up);
  });
  sync();
}

/* draw a new area: drag on desktop, tap two corners on touch */
let drawing = false, drawStart = null, drawRect = null, tapCorner = null;
$('drawBtn').onclick = () => setDrawing(!drawing);
function setDrawing(on) {
  drawing = on; tapCorner = null;
  $('drawBtn').setAttribute('aria-pressed', on);
  $('drawBtn').textContent = on ? 'Cancel' : 'Draw area';
  document.body.classList.toggle('drawing', on);
  on ? map.dragging.disable() : map.dragging.enable();
  if (on) { showPane('map'); status(L.Browser.touch ? 'Tap one corner of the area, then the opposite corner.' : 'Drag a box on the map.'); }
  else status('');
}
const newArea = b => {
  setDrawing(false);
  const r = { S: b.getSouth(), N: b.getNorth(), W: b.getWest(), E: b.getEast() };
  const [w, h] = regionSizeKm(r);
  if (w < 0.3 || h < 0.3) { status('That box is too small. Try a bigger one.', true); return; }
  st.place = { kind: 'area', name: 'Custom area' }; markLayer.clearLayers();
  openRegion(r, {});
};
map.on('mousedown', e => { if (!drawing || L.Browser.touch) return; drawStart = e.latlng; drawRect = L.rectangle([e.latlng, e.latlng], { color: '#d93b2b', weight: 2 }).addTo(map); });
map.on('mousemove', e => { if (drawing && drawStart) drawRect.setBounds([drawStart, e.latlng]); });
map.on('mouseup', e => { if (!drawing || !drawStart) return; const b = L.latLngBounds(drawStart, e.latlng); map.removeLayer(drawRect); drawStart = null; newArea(b); });
map.on('click', e => {
  if (picking && !drawing) { startEye(e.latlng.lat, e.latlng.lng); return; }
  if (!drawing || !L.Browser.touch) return;
  if (!tapCorner) { tapCorner = e.latlng; drawRect = L.circleMarker(e.latlng, { radius: 6, color: '#d93b2b' }).addTo(map); status('Now tap the opposite corner.'); return; }
  map.removeLayer(drawRect); const b = L.latLngBounds(tapCorner, e.latlng); newArea(b);
});

/* ---------- search ---------- */
$('searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if (!q) return;
  $('q').blur(); $('results').hidden = true;
  prog.start('Searching', [['search', 'Search', `“${q}”`]]);
  try {
    const res = await search(q);
    if (!res.length) { prog.set('search', 'err', 'Nothing found. Try adding a region, like “Black Tusk BC”.'); return; }
    prog.set('search', 'ok', `${res.length} result${res.length > 1 ? 's' : ''}`);
    renderResults(res);
  } catch (err) { prog.set('search', 'err', err.message); }
};
const KIND = { mountain: 'Mountain', trail: 'Trail', park: 'Park', place: 'Place' };
function renderResults(res) {
  const box = $('results'); box.hidden = false; box.innerHTML = '';
  for (const r of res) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'res';
    b.innerHTML = `<span class="kind">${KIND[r.kind]}</span><div><b>${esc(r.name)}${r.ele ? ' · ' + r.ele.toLocaleString() + ' m' : ''}</b><span>${esc(r.label)}</span></div>`;
    b.onclick = () => { box.hidden = true; pickResult(r); };
    box.append(b);
  }
}
document.addEventListener('click', e => { if (!e.target.closest('#results, #searchForm')) $('results').hidden = true; });

async function pickResult(r) {
  st.place = r; markLayer.clearLayers();
  if (r.kind === 'mountain') {
    L.circleMarker([r.lat, r.lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#1e201f', fillOpacity: 1 }).addTo(markLayer);
    openRegion(regionAround(r.lat, r.lon, +$('areaKm').value), { peak: r });
  } else if (r.kind === 'trail') {
    prog.start(`Loading ${r.name}`, [['find', 'Trail route', 'finding every section…']]);
    try {
      const t = await trailForResult(r);
      if (!t || !t.lines.length) throw new Error('no route found');
      prog.set('find', 'ok', `${t.km.toFixed(1)} km`);
      openRegion(regionOfLines(t.lines), { mainTrail: t }, true);
    } catch (e) {
      // trail servers down: open the area around it and tick trails with that name
      prog.set('find', 'warn', 'trail servers busy, showing the area around it');
      const g = r.geojson;
      const coords = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : null;
      const reg = coords ? regionOfLines(coords.map(l => l.map(([lo, la]) => [la, lo])), 0.6, 4) : regionAround(r.lat, r.lon, 5);
      openRegion(reg, { wanted: r.name }, true);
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

/* ---------- open an area: terrain, imagery and trails, each shown in the loading panel ---------- */
async function openRegion(r, ctx, continueProg) {
  const [w, h] = regionSizeKm(r);
  if (w > MAX_KM || h > MAX_KM) { status(`That area is ${w.toFixed(0)} × ${h.toFixed(0)} km. Keep it under ${MAX_KM} km a side.`, true); return; }
  if (eye) leaveEye(false);
  st.abort?.abort(); const ac = st.abort = new AbortController(); const id = ++st.loadId;
  const keep = ctx.keep ? new Set(st.checked) : new Set();
  st.region = r; st.ctx = { peak: ctx.peak, mainTrail: ctx.mainTrail };
  resetPrint(); status('');
  drawRegion(r); if (!ctx.edited) map.fitBounds([[r.S, r.W], [r.N, r.E]], { padding: [20, 20] });
  showPlace(ctx);
  const steps = [['terrain', 'Terrain', 'starting…'], ['imagery', 'Satellite image', 'waiting…'], ['trails', 'Trails', 'asking the trail server…']];
  if (continueProg && !$('load').hidden) { $('loadTitle').textContent = 'Loading area'; steps.forEach(s => prog.add(...s)); }
  else prog.start('Loading area', steps);
  st.trailsLoading = true; st.trailError = null; st.trails = [];
  // a trail we already have (from a search or a link) is shown straight away; the rest of the area's trails load after
  if (ctx.mainTrail) { st.trails = [{ ...ctx.mainTrail, id: 'main' }]; st.checked = new Set(['main']); }
  renderTrails();

  const gridP = loadGrid(r, 360, (d, n) => { if (id === st.loadId) prog.set('terrain', 'run', `${Math.round(d / n * 100)}%`); }, ac.signal);
  const imgP = loadImagery(r, 2048, ac.signal);
  const trailP = trailsInRegion(r, ac.signal).catch(e => { if (e.name === 'AbortError') throw e; return { error: e }; });

  // terrain first; show it right away in relief, swap in imagery when it arrives
  try {
    const grid = await gridP; if (id !== st.loadId) return;
    st.grid = grid; st.imagery = null;
    prog.set('terrain', 'ok', `${w.toFixed(1)} × ${h.toFixed(1)} km`);
    $('empty3d').hidden = true;
    viewer.setTerrain(grid, st.look === 'satellite' ? 'relief' : st.look, null, +$('exag').value);
    $('regionInfo').textContent = `${w.toFixed(1)} × ${h.toFixed(1)} km · ${Math.round(Math.max(0, grid.minElev))}–${Math.round(grid.maxElev)} m`;
    $('ptabs').hidden = false; showTab(curTab);
    refreshTrails(); refreshLabels();
    if (small()) showPane('3d');
  } catch (e) {
    if (e.name === 'AbortError') return;
    prog.set('terrain', 'err', e.message); prog.set('imagery', 'err', 'skipped'); prog.set('trails', 'err', 'skipped');
    return;
  }
  imgP.then(img => {
    if (id !== st.loadId) return;
    st.imagery = img;
    prog.set('imagery', img ? 'ok' : 'warn', img ? 'done' : 'not available, showing relief');
    if (img && st.look === 'satellite' && !eye) { viewer.setTerrain(st.grid, 'satellite', img, +$('exag').value, false); refreshTrails(); refreshLabels(); }
  }).catch(e => { if (e.name !== 'AbortError' && id === st.loadId) prog.set('imagery', 'warn', 'not available'); });

  let td;
  try { td = await trailP; } catch { return; }
  if (id !== st.loadId) return;
  st.trailsLoading = false;
  if (td.error) {
    st.trailError = td.error.message; st.peaks = [];
    prog.set('trails', 'err', 'trail servers are busy. Try again in a minute.');
  } else {
    st.trails = td.trails; st.peaks = td.peaks;
    if (ctx.mainTrail) {
      const k = ctx.mainTrail.name.toLowerCase(); let main = ctx.mainTrail;
      for (const t of st.trails) if (t.name.toLowerCase() === k && t.km > main.km * 1.05) main = t;
      st.trails = st.trails.filter(t => t.name.toLowerCase() !== k);
      st.trails.unshift({ ...main, id: 'main' }); keep.add('main');
    }
    if (ctx.peak) {
      const p = [ctx.peak.lat, ctx.peak.lon];
      st.trails.forEach(t => t.dist = Math.min(...t.lines.map(l => distToLine(p, l))));
      st.trails.sort((a, b) => (a.id === 'unnamed') - (b.id === 'unnamed') || a.dist - b.dist);
    } else st.trails.sort((a, b) => (a.id === 'main' ? -1 : b.id === 'main' ? 1 : 0) || (a.id === 'unnamed') - (b.id === 'unnamed') || b.km - a.km);
    let note = '';
    if (ctx.wanted) {
      const hits = st.trails.filter(t => t.id !== 'unnamed' && nameMatchLoose(t.name, ctx.wanted));
      hits.forEach(t => keep.add(t.id));
      note = hits.length ? `, ticked ${hits.length} named like “${ctx.wanted}”` : `, none named “${ctx.wanted}”`;
    }
    st.checked = new Set([...keep].filter(i => st.trails.some(t => t.id === i)));
    const n = st.trails.filter(t => t.id !== 'unnamed').length;
    prog.set('trails', 'ok', `${n} found${td.backup ? ' (backup server)' : ''}${note}`);
  }
  renderTrails(); refreshTrails(); refreshLabels();
}

function showPlace(ctx) {
  $('intro').hidden = true; $('placeBlk').hidden = false;
  const p = st.place || {};
  $('placeName').textContent = ctx.mainTrail ? ctx.mainTrail.name : p.name || 'Area';
  $('placeSub').textContent = ctx.mainTrail ? `Trail · ${ctx.mainTrail.km.toFixed(1)} km` : p.kind === 'mountain' ? `Mountain${p.ele ? ' · ' + p.ele.toLocaleString() + ' m' : ''}` : p.kind === 'area' ? 'Area you drew' : (p.label || '').split(',').slice(1, 3).join(',').trim();
  $('sizeField').hidden = p.kind !== 'mountain' || !!ctx.mainTrail || !!ctx.edited;
}

/* ---------- panel tabs ---------- */
let curTab = 'trails';
function showTab(v) {
  curTab = v;
  document.querySelectorAll('#ptabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v));
  $('tab-trails').hidden = v !== 'trails'; $('tab-print').hidden = v !== 'print';
}
document.querySelectorAll('#ptabs button').forEach(b => b.onclick = () => showTab(b.dataset.v));

/* ---------- trails list ---------- */
function renderTrails() {
  const ul = $('trails'); ul.innerHTML = '';
  const n = st.trails.filter(t => t.id !== 'unnamed').length;
  $('trailCount').textContent = n ? `(${n})` : '';
  const waitRow = '<li class="wait"><span class="wait-ic"></span>Loading the other trails in this area… this can take up to a minute when the trail servers are busy.</li>';
  if (st.trailsLoading && !st.trails.length) { $('trailHint').textContent = ''; ul.innerHTML = waitRow; return; }
  if (st.trailError) {
    $('trailHint').innerHTML = '';
    const msg = document.createElement('p'); msg.className = 'status err'; msg.textContent = 'Couldn’t load trails. The free trail servers are busy right now. ' + st.trailError;
    const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Try again'; b.className = 'retry';
    b.onclick = () => openRegion(st.region, { ...st.ctx, keep: true, edited: true });
    $('trailHint').append(msg, b); return;
  }
  $('trailHint').textContent = !st.trails.length ? 'No mapped trails in this area.' : st.ctx.peak ? 'Closest to the peak first. Tick the ones to highlight.' : 'Tick the trails to highlight.';
  const f = $('trailFilter').value.trim().toLowerCase();
  for (const t of st.trails) {
    if (f && !t.name.toLowerCase().includes(f)) continue;
    const li = document.createElement('li');
    const meta = [t.km.toFixed(1) + ' km', SAC[t.difficulty], t.dist != null ? (t.dist < 150 ? 'reaches the peak' : (t.dist / 1000).toFixed(1) + ' km from peak') : ''].filter(Boolean).join(' · ');
    li.innerHTML = `<label><input type="checkbox" ${st.checked.has(t.id) ? 'checked' : ''}><div><b>${esc(t.name)}</b><span>${esc(meta)}</span></div></label>`;
    const cb = li.querySelector('input');
    cb.onchange = () => { cb.checked ? st.checked.add(t.id) : st.checked.delete(t.id); refreshTrails(); invalidatePrint(); };
    li.onmouseenter = () => hoverTrail(t); li.onmouseleave = () => hoverTrail(null);
    ul.append(li);
  }
  if (st.trailsLoading) ul.insertAdjacentHTML('beforeend', waitRow);
}
$('trailFilter').oninput = () => renderTrails();

let hoverLayer = null;
function hoverTrail(t) {
  if (hoverLayer) { map.removeLayer(hoverLayer); hoverLayer = null; }
  if (t) hoverLayer = L.polyline(t.lines, { color: '#f2b705', weight: 7, opacity: 0.9 }).addTo(map);
}
const hl = () => $('hlColor').value;
const selectedTrails = () => st.trails.filter(t => st.checked.has(t.id));
// "Open in Trails": the highlighted trail if there is one, otherwise the area
function updateNavLink() {
  const a = $('toNav'); if (!a || !st.region) return;
  const sel = selectedTrails().sort((x, y) => (y.id === 'main') - (x.id === 'main') || y.km - x.km)[0];
  if (sel) {
    const lines = sel.lines.slice().sort((x, y) => y.length - x.length);
    a.href = linkFor(TRAILS_APP, sel.name, lines[0]);
    a.textContent = `Open ${sel.name} in Trails`;
  } else {
    const r = st.region;
    a.href = `${TRAILS_APP}?bbox=${[r.S, r.W, r.N, r.E].map(v => v.toFixed(5)).join(',')}&name=${encodeURIComponent($('placeName').textContent || '')}`;
    a.textContent = 'Find trails here in Trails';
  }
}
function refreshTrails() {
  updateNavLink();
  trailLayer.clearLayers();
  for (const t of st.trails) {
    const on = st.checked.has(t.id);
    L.polyline(t.lines, on ? { color: $('plain').checked ? '#444' : hl(), weight: 5, opacity: 0.95 } : { color: '#6d4c8f', weight: 2, opacity: 0.55, dashArray: t.id === 'unnamed' ? '3 5' : null })
      .addTo(trailLayer).bindTooltip(t.name, { sticky: true });
  }
  if (!st.grid) return;
  if (eye) { if (eye.near) buildEye(); return; }
  const show = $('plain').checked ? [] : selectedTrails();
  viewer.setTrails(show.map(t => ({ color: hl(), lines: t.lines.map(l => l.map(([la, lo]) => st.grid.toGrid(la, lo))) })));
}
function refreshLabels() {
  if (!st.grid || eye) return;
  viewer.setLabels(st.peaks.filter(p => inRegion(st.region, p.lat, p.lon)).map(p => {
    const [col, row] = st.grid.toGrid(p.lat, p.lon);
    const main = st.place?.kind === 'mountain' && haversine([p.lat, p.lon], [st.place.lat, st.place.lon]) < 300;
    return { text: p.name, sub: p.ele ? p.ele.toLocaleString() + ' m' : '', col, row, cls: main ? 'hi' : '' };
  }));
}
$('hlColor').oninput = refreshTrails;
$('plain').onchange = () => { refreshTrails(); invalidatePrint(); };

/* ---------- 3D view ---------- */
const viewer = new Viewer($('v3'), $('labs'));
$('lookSel').onchange = e => {
  st.look = e.target.value;
  if (eye) { buildEye(); return; }
  if (!st.grid) return;
  viewer.setTerrain(st.grid, st.look === 'satellite' && !st.imagery ? 'relief' : st.look, st.imagery, +$('exag').value, false);
  refreshTrails(); refreshLabels(); setVMode('world', false);
};
$('exag').oninput = e => { $('exagV').textContent = (+e.target.value).toFixed(1) + '×'; if (!eye) viewer.setExag(+e.target.value); invalidatePrint(); };
$('labels').onchange = e => { viewer.showLabels = e.target.checked; };
$('resetView').onclick = () => viewer.fit(); $('topView').onclick = () => viewer.fit(true);
document.querySelectorAll('#vmode button').forEach(b => b.onclick = () => setVMode(b.dataset.v));
function setVMode(v, refit = true) {
  document.querySelectorAll('#vmode button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v));
  if (v === 'print' && st.built) { viewer.showPrint(st.built.meshes, +$('explode').value, 1); $('explodeL').hidden = st.built.meshes.length < 2; }
  else { viewer.showWorld(); if (refit) viewer.fit(); $('explodeL').hidden = true; }
}
$('explode').oninput = e => viewer.setExplode(+e.target.value, 1);
document.addEventListener('click', e => { const d = $('viewOpts'); if (d.open && !e.target.closest('#viewOpts')) d.open = false; });


/* ---------- view from a spot (like street view) ---------- */
let picking = false, eye = null, eyeMark = null;
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
function setPicking(on) {
  picking = on && !!st.grid; viewer.pickMode = picking;
  $('eyeBtn').setAttribute('aria-pressed', picking);
  document.body.classList.toggle('picking', picking);
  if (picking) { status('Tap a spot on the map or the 3D model to stand there.'); if (small()) showPane('3d'); }
  else if ($('status').textContent.startsWith('Tap a spot')) status('');
}
$('eyeBtn').onclick = () => setPicking(!picking);
viewer.onPick = (c, r) => { if (picking && st.grid) startEye(...st.grid.fromGrid(c, r)); };
const bearing = (a, b) => { const r = Math.PI / 180, y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r), x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r); return Math.atan2(y, x); };

async function startEye(lat, lon) {
  setPicking(false);
  eye?.ac.abort();
  const ac = new AbortController(), me = eye = { ac, lat, lon };
  const nearR = regionAround(lat, lon, 10), farR = regionAround(lat, lon, 70);
  prog.start('Loading the view', [['near', 'Terrain nearby', 'starting…'], ['far', 'Distant mountains', 'waiting…'], ['img', 'Satellite image', 'waiting…'], ['peaks', 'Peak names', 'waiting…']]);
  // facing: towards the peak you searched, or the middle of the area
  const target = st.place?.kind === 'mountain' ? [st.place.lat, st.place.lon] : st.region ? [(st.region.S + st.region.N) / 2, (st.region.W + st.region.E) / 2] : null;
  me.yaw = target && haversine([lat, lon], target) > 300 ? bearing([lat, lon], target) : 0;
  try {
    me.near = await loadGrid(nearR, 500, (d, n) => prog.set('near', 'run', Math.round(d / n * 100) + '%'), ac.signal); prog.set('near', 'ok', '10 × 10 km');
    me.far = await loadGrid(farR, 420, (d, n) => prog.set('far', 'run', Math.round(d / n * 100) + '%'), ac.signal); prog.set('far', 'ok', '70 × 70 km');
  } catch (e) { if (e.name !== 'AbortError') { prog.set('near', 'err', e.message); prog.set('far', 'err', ''); prog.set('img', 'err', ''); prog.set('peaks', 'err', ''); } return; }
  if (eye !== me) return;
  me.peaks = st.peaks.slice();
  document.body.classList.add('eye-mode'); $('eyeBar').hidden = false; $('empty3d').hidden = true;
  if (small()) showPane('3d');
  me.fx = new EyeFX(viewer, { mobile: small() });
  viewer.onFrame = () => me.fx?.update();
  // the detailed ground around you, and you (seen in 3rd person)
  me.ground = me.fx.addGround();
  viewer.hiker = me.fx.hiker;
  viewer.groundAt = (x, z) => me.fx.groundY(x, z);
  viewer.beforePlace = (c, r) => { if (eye === me) { const p = viewer.pos(c, r); me.ground.ensure(p.x, p.z); } };
  setPov(false);
  prog.add('trees', 'Trees', 'after the satellite image'); prog.add('water', 'Water', 'loading…');
  buildEye();
  groundPaths(me);
  const [c, r] = me.near.toGrid(lat, lon);
  viewer.enterEye(c, r, me.yaw);
  // time of day: now at this spot (approximate local time from the longitude)
  me.tz = Math.round(lon / 15);
  const now = new Date(), hr = ((now.getUTCHours() + now.getUTCMinutes() / 60 + me.tz) % 24 + 24) % 24;
  $('eyeTime').value = Math.min(22, Math.max(4, Math.round(hr * 4) / 4)); applyTime();
  lakesIn(nearR, ac.signal).then(rings => {
    if (eye !== me) return;
    me.lakes = rings.map(ring => ring.map(([la, lo]) => me.near.toGrid(la, lo)));
    me.fx.setWater(me.lakes); prog.set('water', 'ok', me.lakes.length ? `sea and ${me.lakes.length} lake${me.lakes.length > 1 ? 's' : ''}` : 'done');
  }).catch(e => { if (e.name !== 'AbortError' && eye === me) { me.fx.setWater([]); prog.set('water', 'warn', 'lakes unavailable (servers busy)'); } });
  me.fx.setWater([]);
  loadDetail(me);
  // the satellite images and peak names fill in when they arrive
  prog.set('img', 'run', 'loading…');
  Promise.all([loadImagery(nearR, 4096, ac.signal, 300), loadImagery(farR, 2048, ac.signal, 120)]).then(([a, b]) => {
    if (eye !== me) return; me.nearImg = a; me.farImg = b; me.fx.setImages(a, b);
    if (a && !me.detailImg) me.ground.setPhoto(a, { x0: -viewer.Wm / 2, z0: -viewer.Dm / 2, x1: viewer.Wm / 2, z1: viewer.Dm / 2 });
    prog.set('img', a ? 'ok' : 'warn', a ? 'done' : 'not available');
    if (st.look === 'satellite' && a) buildEye(); else if (viewer.eyeAt) viewer.placeEye(...viewer.eyeAt);
    plantTrees(me);
  }).catch(e => { if (e.name !== 'AbortError') { console.error(e); prog.set('img', 'warn', 'not available'); } });
  prog.set('peaks', 'run', 'loading…');
  peaksIn(farR, ac.signal).then(p => { if (eye !== me) return; me.peaks = p; prog.set('peaks', 'ok', `${p.length} found`); eyeLabels(); })
    .catch(e => { if (e.name !== 'AbortError' && eye === me) prog.set('peaks', 'warn', 'trail servers busy, showing nearby names only'); });
}
function buildEye() {
  const me = eye; if (!me?.near) return;
  const look = st.look === 'satellite' && !me.nearImg ? 'relief' : st.look;
  viewer.setTerrain(me.near, look, me.nearImg, 1, false, { skirt: false });
  viewer.setFar(me.far, me.farImg);
  if (me.fx) { viewer.world.add(me.fx.group); me.fx.shadows(); }
  eyeTrails();
  eyeLabels();
  if (viewer.eyeAt) viewer.placeEye(...viewer.eyeAt);
}
// highlighted trails as a thin line on the ground: cut to the detailed area, and left out for
// the few metres around you (right under your feet it would fill the view)
function eyeTrails() {
  const me = eye; if (!me?.near) return;
  const sel = $('plain').checked ? [] : selectedTrails(), g = me.near, at = viewer.eyeAt, clear = 35 / g.cellM;
  const lines = [];
  for (const t of sel) for (const l of t.lines) {
    let cur = [];
    for (const [la, lo] of l) {
      const [c, r] = g.toGrid(la, lo);
      const ok = c >= 0 && r >= 0 && c <= g.gw - 1 && r <= g.gh - 1 && !(at && Math.hypot(c - at[0], r - at[1]) < clear);
      if (ok) cur.push([c, r]); else { if (cur.length > 1) lines.push(cur); cur = []; }
    }
    if (cur.length > 1) lines.push(cur);
  }
  viewer.setTrails([{ color: hl(), lines }], 0.6, 0.5);
}
function eyeLabels() {
  const me = eye; if (!me?.near || !viewer.far) return;
  const here = viewer.eyeAt ? me.near.fromGrid(...viewer.eyeAt) : [me.lat, me.lon];
  viewer.setLabels(me.peaks.filter(p => haversine(here, [p.lat, p.lon]) > 150).map(p => {
    const [c, r] = me.near.toGrid(p.lat, p.lon), inNear = c >= 0 && r >= 0 && c <= me.near.gw - 1 && r <= me.near.gh - 1;
    const xyz = inNear ? null : viewer.farXYZ(...me.far.toGrid(p.lat, p.lon), 40);
    const km = haversine(here, [p.lat, p.lon]) / 1000;
    return { text: p.name, sub: [p.ele ? p.ele.toLocaleString() + ' m' : '', km.toFixed(km < 10 ? 1 : 0) + ' km'].filter(Boolean).join(' · '), col: c, row: r, xyz, lift: 30, cls: '' };
  }));
}
viewer.onLook = yaw => {
  const deg = ((yaw * 180 / Math.PI) % 360 + 360) % 360;
  eye && (eye.yaw = yaw);
  const el = eyeMark?.getElement()?.querySelector('.eyecone'); if (el) el.style.transform = `rotate(${deg}deg)`;
  $('eyeInfo').textContent = `Facing ${DIRS[Math.round(deg / 45) % 8]} ${Math.round(deg)}°${eye?.elevHere != null ? ' · you’re at ' + Math.round(eye.elevHere).toLocaleString() + ' m' : ''}`;
};
viewer.onMove = (c, r) => {
  if (!eye?.near) return;
  const ll = eye.near.fromGrid(c, r), g = eye.near, i = Math.min(Math.round(r), g.gh - 1) * g.gw + Math.min(Math.round(c), g.gw - 1);
  eye.elevHere = Math.max(0, g.elev[i]);
  if (!eyeMark) eyeMark = L.marker(ll, { interactive: false, icon: L.divIcon({ className: '', iconSize: [60, 60], iconAnchor: [30, 30], html: '<svg class="eyecone" viewBox="0 0 60 60"><path d="M30 30 L16 3 A30 30 0 0 1 44 3 Z" fill="rgba(217,59,43,.45)"/><circle cx="30" cy="30" r="6" fill="#d93b2b" stroke="#fff" stroke-width="2"/></svg>' }) }).addTo(map);
  else eyeMark.setLatLng(ll);
  if (!small()) map.panTo(ll, { animate: true });
  eyeLabels(); eyeTrails(); viewer.onLook(eye.yaw ?? 0);
  if (eye.fx) {
    applyTime();
    clearTimeout(eye.moveT);
    const me = eye;
    me.moveT = setTimeout(() => {
      if (eye !== me) return;
      if (me.treesAt && haversine(me.treesAt, ll) > 400) plantTrees(me);
      if (me.detailAt && haversine(me.detailAt, ll) > 700) loadDetail(me);
    }, 600);
  }
};
function applyTime() {
  const me = eye; if (!me?.fx) return;
  const h = +$('eyeTime').value, hh = Math.floor(h), mm = Math.round((h - hh) * 60);
  $('eyeTimeV').textContent = `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'am' : 'pm'}`;
  const now = new Date(), here = viewer.eyeAt ? me.near.fromGrid(...viewer.eyeAt) : [me.lat, me.lon];
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0) + (h - me.tz) * 3600000);
  me.fx.setTime(d, here[0], here[1]);
}
$('eyeTime').oninput = applyTime;
function plantTrees(me) {
  if (eye !== me || !me.fx || !me.nearImg || !viewer.eyeAt) { if (eye === me && !me.nearImg) prog.set('trees', 'warn', 'no satellite image'); return; }
  const [c, r] = viewer.eyeAt;
  const n = me.fx.setTrees(me.nearImg, c, r, small() ? 900 : 1300);
  me.treesAt = me.near.fromGrid(c, r);
  prog.set('trees', 'ok', n ? `${n.toLocaleString()} around you` : 'no forest nearby');
}
function loadDetail(me) {
  if (eye !== me) return;
  const here = viewer.eyeAt ? me.near.fromGrid(...viewer.eyeAt) : [me.lat, me.lon];
  const box = regionAround(here[0], here[1], small() ? 1.6 : 2.4);
  me.detailAt = here;
  loadImagery(box, small() ? 1536 : 2560, me.ac.signal, 140).then(img => {
    if (eye !== me || !img) return;
    const [c0, r0] = me.near.toGrid(box.N, box.W), [c1, r1] = me.near.toGrid(box.S, box.E);
    me.fx.setDetail(img, { c0, r0, c1, r1 });
    // the sharper photo also dresses the ground under you
    const cm = me.near.cellM;
    me.detailImg = img;
    me.ground.setPhoto(img, { x0: c0 * cm - viewer.Wm / 2, z0: r0 * cm - viewer.Dm / 2, x1: c1 * cm - viewer.Wm / 2, z1: r1 * cm - viewer.Dm / 2 });
    if (viewer.eyeAt) viewer.placeEye(...viewer.eyeAt);
  }).catch(() => {});
}
function leaveEye(restore = true) {
  viewer.hiker = null; viewer.groundAt = null; viewer.beforePlace = null;
  eye?.ac.abort(); eye?.fx?.dispose(); viewer.onFrame = null; eye = null;
  if (eyeMark) { map.removeLayer(eyeMark); eyeMark = null; }
  document.body.classList.remove('eye-mode'); $('eyeBar').hidden = true;
  viewer.exitEye(); viewer.eyeAt = null; prog.hide();
  if (restore && st.grid) {
    viewer.setTerrain(st.grid, st.look === 'satellite' && !st.imagery ? 'relief' : st.look, st.imagery, +$('exag').value);
    refreshTrails(); refreshLabels();
  }
}
$('eyeBack').onclick = () => leaveEye(true);
// every trail in the area becomes a dirt path on the ground near you
function groundPaths(me) {
  if (!me.ground || !me.near) return;
  const lines = [];
  for (const t of st.trails || []) for (const l of t.lines || []) lines.push(l.map(([la, lo]) => me.near.toGrid(la, lo)));
  me.ground.setPaths(lines);
}
// 1st / 3rd person
function setPov(third) {
  for (const b of $('eyePov').querySelectorAll('button')) b.setAttribute('aria-pressed', String((b.dataset.p === '3') === third));
  $('eyeHint').textContent = third ? 'Drag to look around you · pinch or scroll to move the camera in and out · tap the ground to walk there'
    : 'Drag to look around · pinch or scroll to zoom · tap the ground to walk there';
  if (viewer.eye) viewer.setThird(third);
}
$('eyePov').onclick = e => { const b = e.target.closest('button'); if (b && eye) setPov(b.dataset.p === '3'); };

/* map / 3D tabs on phones */
function showPane(v) {
  $('panes').className = small() ? (v === '3d' ? 'three' : 'map') : 'both';
  document.querySelectorAll('.vtabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v));
  setTimeout(() => { map.invalidateSize(); viewer.resize(); }, 30);
}
document.querySelectorAll('.vtabs button').forEach(b => b.onclick = () => showPane(b.dataset.v));
addEventListener('resize', () => showPane(document.querySelector('.vtabs [aria-pressed=true]').dataset.v));
showPane('map');

/* ---------- print model ---------- */
const HELP = {
  terrain: 'The landscape as one solid.',
  color: 'For multi-colour printers: terrain and trail as two parts of one object, with the trail inlaid in its own colour.',
  puzzle: 'Two separate prints. The trail is a flat-bottomed strip that pushes up into a matching slot through the mountain.'
};
document.querySelectorAll('#pmode button').forEach(b => b.onclick = () => {
  st.mode = b.dataset.v;
  document.querySelectorAll('#pmode button').forEach(x => x.setAttribute('aria-pressed', x === b));
  updateModeUI(); invalidatePrint();
});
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
  document.querySelector('#vmode [data-v=print]').disabled = true;
  if (viewer.mode === 'print') setVMode('world');
}
function resetPrint() { st.built = null; $('exportBlk').hidden = true; $('buildInfo').textContent = ''; document.querySelector('#vmode [data-v=print]').disabled = true; setVMode('world', false); }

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
  if (p.mode !== 'terrain' && !sel.length) { $('buildInfo').textContent = $('plain').checked ? 'Turn off “No highlight” and tick a trail first.' : 'Tick at least one trail in the Trails tab first.'; return; }
  const trails = p.mode === 'terrain' ? [] : sel.flatMap(t => t.lines.map(l => l.map(([la, lo]) => st.grid.toGrid(la, lo))));
  $('buildBtn').disabled = true; $('buildInfo').textContent = '';
  prog.start('Building print model', [['build', 'Model', { terrain: 'terrain solid…', color: 'terrain and inlaid trail…', puzzle: 'mountain, slot and trail strip…' }[p.mode]]]);
  try {
    const g = st.grid;
    const r = await ask({ type: 'build', grid: { gw: g.gw, gh: g.gh, elev: g.elev, cellM: g.cellM }, trails, params: p, colors: { terrain: '#cfcbc2', trail: hl() } });
    st.built = { ...r, mode: p.mode };
    const i = r.info;
    prog.set('build', 'ok', `${(r.ms / 1000).toFixed(1)} s`);
    $('buildInfo').textContent = `${i.widthMM.toFixed(0)} × ${i.depthMM.toFixed(0)} × ${i.heightMM.toFixed(0)} mm · scale 1:${Math.round(1000 / i.mmPerM).toLocaleString()}, heights ×${p.exag}${r.note ? ' · ' + r.note : ''}`;
    $('exportBlk').hidden = false;
    $('exportHelp').textContent = { terrain: '3MF opens straight in Bambu Studio, PrusaSlicer and Cura. STL and STEP give one solid.', color: '3MF loads as one object with two coloured parts; just pick a filament for the trail. STL gives a zip of both parts (load together as one multi-part object). STEP holds both solids.', puzzle: 'You get the mountain and the trail as separate files (3MF puts both on one plate). Print the mountain base-down and the trail standing on its flat edge, with a brim.' }[p.mode];
    document.querySelector('#vmode [data-v=print]').disabled = false;
    setVMode('print'); if (small()) showPane('3d');
  } catch (e) { prog.set('build', 'err', e.message); $('buildInfo').textContent = 'Couldn’t build the model: ' + e.message; }
  finally { $('buildBtn').disabled = false; }
};

function fileBase() {
  const main = st.trails.find(t => t.id === 'main');
  const n = (main ? main.name : st.place?.name) || 'Terrain';
  const kind = { terrain: 'terrain', color: 'colour trail', puzzle: 'puzzle' }[st.built.mode];
  return (n + ' ' + kind).replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim();
}
document.querySelectorAll('.exports button').forEach(b => b.onclick = async () => {
  if (!st.built) return;
  const f = b.dataset.f, label = { stl: 'STL', '3mf': '3MF', step: 'STEP' }[f];
  b.disabled = true;
  prog.start(`Preparing ${label}`, [['file', label + ' file', f === 'step' ? 'STEP files are large; this can take a while…' : 'writing…']]);
  try {
    const r = await ask({ type: 'export', format: f, name: fileBase(), stepCells: +$('stepCells').value, separate: true });
    const url = URL.createObjectURL(new Blob([r.bytes], { type: r.mime }));
    const a = document.createElement('a'); a.href = url; a.download = r.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    prog.set('file', 'ok', `${r.name} (${(r.bytes.length / 1e6).toFixed(1)} MB)`);
  } catch (e) { prog.set('file', 'err', e.message); }
  finally { b.disabled = false; }
});

// links from the Trails app: ?name=…&route=<encoded polyline>, or ?bbox=S,W,N,E
{
  const q = new URLSearchParams(location.search);
  try {
    if (q.get('route')) {
      const pts = decode(q.get('route'));
      if (pts.length > 1) {
        const name = q.get('name') || 'Shared route';
        const km = pts.reduce((s, p, i) => i ? s + haversine(pts[i - 1], p) : 0, 0) / 1000;
        st.place = { kind: 'trail', name };
        openRegion(regionOfLines([pts]), { mainTrail: { id: 'main', name, kind: 'Trail', lines: [pts], km, difficulty: '' } });
      }
    } else if (q.get('bbox')) {
      const [S, W, N, E] = q.get('bbox').split(',').map(Number);
      if ([S, W, N, E].every(isFinite)) { st.place = { kind: 'area', name: q.get('name') || 'Area from Trails' }; openRegion({ S, W, N, E }, {}); }
    }
  } catch {}
  if (q.has('route') || q.has('bbox')) history.replaceState(null, '', location.pathname);
}

window.hike3d = { st, viewer, map, openRegion, pickResult, get eye() { return eye; } };
