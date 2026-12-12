// Elevation (AWS Terrain Tiles, terrarium encoding) and satellite imagery for a region.
import { mercY, tileX, tileY, R_EARTH } from './geo.js';

const DEM_URL = (z, x, y) => `https://elevation-tiles-prod.s3.amazonaws.com/terrarium/${z}/${x}/${y}.png`;
const IMG_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;

function loadImg(url, signal) {
  return new Promise((res, rej) => {
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => res(im); im.onerror = () => rej(new Error('tile ' + url));
    if (signal) signal.addEventListener('abort', () => { im.src = ''; rej(new DOMException('aborted', 'AbortError')); });
    im.src = url;
  });
}
async function pool(jobs, n, onDone) {
  let i = 0, done = 0;
  const run = async () => { while (i < jobs.length) { const j = jobs[i++]; await j(); onDone && onDone(++done, jobs.length); } };
  await Promise.all(Array.from({ length: n }, run));
}

export function gridShape(r, cells) {
  const wMerc = (r.E - r.W) * Math.PI / 180, hMerc = mercY(r.N) - mercY(r.S);
  const gw = wMerc >= hMerc ? cells : Math.max(8, Math.round(cells * wMerc / hMerc));
  const gh = hMerc > wMerc ? cells : Math.max(8, Math.round(cells * hMerc / wMerc));
  return { gw, gh };
}

function pickZoom(r, pxNeeded, maxTiles, maxZ) {
  let z = Math.ceil(Math.log2(pxNeeded * 360 / (256 * (r.E - r.W))));
  z = Math.min(Math.max(z, 2), maxZ);
  const count = z => (Math.floor(tileX(r.E, z)) - Math.floor(tileX(r.W, z)) + 1) * (Math.floor(tileY(r.S, z)) - Math.floor(tileY(r.N, z)) + 1);
  while (z > 2 && count(z) > maxTiles) z--;
  return z;
}

async function mosaic(r, z, urlf, signal, onProgress, isDem) {
  const x0 = Math.floor(tileX(r.W, z)), x1 = Math.floor(tileX(r.E, z));
  const y0 = Math.floor(tileY(r.N, z)), y1 = Math.floor(tileY(r.S, z));
  const cv = document.createElement('canvas');
  cv.width = (x1 - x0 + 1) * 256; cv.height = (y1 - y0 + 1) * 256;
  const cx = cv.getContext('2d', { willReadFrequently: isDem });
  if (isDem) { cx.fillStyle = 'rgb(128,0,0)'; cx.fillRect(0, 0, cv.width, cv.height); } // = 0 m
  const jobs = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) jobs.push(async () => {
    try { cx.drawImage(await loadImg(urlf(z, x, y), signal), (x - x0) * 256, (y - y0) * 256); }
    catch (e) { if (e.name === 'AbortError') throw e; }
  });
  await pool(jobs, 6, onProgress);
  return { cv, cx, x0, y0, z };
}

// -> { gw, gh, elev, cellM, region, toGrid(lat,lon) }
export async function loadGrid(r, cells, onProgress, signal) {
  const { gw, gh } = gridShape(r, cells);
  const z = pickZoom(r, Math.max(gw, gh) * 1.1, 120, 15);
  const m = await mosaic(r, z, DEM_URL, signal, onProgress, true);
  const px = m.cx.getImageData(0, 0, m.cv.width, m.cv.height).data, W = m.cv.width, H = m.cv.height;
  const hAt = (i) => px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
  const yN = mercY(r.N), yS = mercY(r.S);
  const elev = new Float32Array(gw * gh);
  for (let row = 0; row < gh; row++) {
    const lat = Math.atan(Math.sinh(yN - (yN - yS) * row / (gh - 1))) * 180 / Math.PI;
    const ty = (tileY(lat, z) - m.y0) * 256 - 0.5;
    for (let col = 0; col < gw; col++) {
      const lon = r.W + (r.E - r.W) * col / (gw - 1);
      const tx = (tileX(lon, z) - m.x0) * 256 - 0.5;
      const x = Math.min(Math.max(tx, 0), W - 1.001), y = Math.min(Math.max(ty, 0), H - 1.001);
      const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi, i = yi * W + xi;
      elev[row * gw + col] = hAt(i) * (1 - fx) * (1 - fy) + hAt(i + 1) * fx * (1 - fy) + hAt(i + W) * (1 - fx) * fy + hAt(i + W + 1) * fx * fy;
    }
  }
  const cLat = (r.S + r.N) / 2;
  const cellM = ((r.E - r.W) * Math.PI / 180) / (gw - 1) * R_EARTH * Math.cos(cLat * Math.PI / 180);
  const toGrid = (lat, lon) => [(lon - r.W) / (r.E - r.W) * (gw - 1), (yN - mercY(lat)) / (yN - yS) * (gh - 1)];
  const fromGrid = (col, row) => [Math.atan(Math.sinh(yN - (yN - yS) * row / (gh - 1))) * 180 / Math.PI, r.W + (r.E - r.W) * col / (gw - 1)];
  let lo = Infinity, hi = -Infinity; for (const e of elev) { if (e < lo) lo = e; if (e > hi) hi = e; }
  return { gw, gh, elev, cellM, region: r, toGrid, fromGrid, zoom: z, minElev: lo, maxElev: hi };
}

// Satellite image cropped exactly to the region (canvas), or null if it can't be loaded.
export async function loadImagery(r, maxPx, signal, maxTiles = 100) {
  try {
    const z = pickZoom(r, maxPx, maxTiles, 17);
    const m = await mosaic(r, z, IMG_URL, signal, null, false);
    const x0 = (tileX(r.W, z) - m.x0) * 256, x1 = (tileX(r.E, z) - m.x0) * 256;
    const y0 = (tileY(r.N, z) - m.y0) * 256, y1 = (tileY(r.S, z) - m.y0) * 256;
    const out = document.createElement('canvas');
    out.width = Math.round(x1 - x0); out.height = Math.round(y1 - y0);
    out.getContext('2d').drawImage(m.cv, x0, y0, x1 - x0, y1 - y0, 0, 0, out.width, out.height);
    out.getContext('2d').getImageData(0, 0, 1, 1); // throws if tainted (no CORS)
    return out;
  } catch (e) { if (e.name === 'AbortError') throw e; return null; }
}
