// Geography helpers: Web Mercator, regions, distances.
export const R_EARTH = 6378137;
export const mercY = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
export const latOfMercY = y => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180 / Math.PI;
// fractional tile coords
export const tileX = (lon, z) => (lon + 180) / 360 * 2 ** z;
export const tileY = (lat, z) => (1 - mercY(lat) / Math.PI) / 2 * 2 ** z;

export function haversine(a, b) {
  const toR = Math.PI / 180, dLa = (b[0] - a[0]) * toR, dLo = (b[1] - a[1]) * toR;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLo / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
export const lineLength = line => { let s = 0; for (let i = 1; i < line.length; i++) s += haversine(line[i - 1], line[i]); return s; };

// region = {S,N,W,E}
export function regionAround(lat, lon, sizeKm) {
  const dLat = sizeKm / 2 / 111.32, dLon = sizeKm / 2 / (111.32 * Math.cos(lat * Math.PI / 180));
  return { S: lat - dLat, N: lat + dLat, W: lon - dLon, E: lon + dLon };
}
export function regionOfLines(lines, marginFrac = 0.25, minKm = 2.5) {
  let S = 90, N = -90, W = 180, E = -180;
  for (const l of lines) for (const [la, lo] of l) { S = Math.min(S, la); N = Math.max(N, la); W = Math.min(W, lo); E = Math.max(E, lo); }
  const cLat = (S + N) / 2, cLon = (W + E) / 2;
  const kLon = 111.32 * Math.cos(cLat * Math.PI / 180);
  let hKm = Math.max((N - S) * 111.32 * (1 + 2 * marginFrac), minKm), wKm = Math.max((E - W) * kLon * (1 + 2 * marginFrac), minKm);
  return { S: cLat - hKm / 2 / 111.32, N: cLat + hKm / 2 / 111.32, W: cLon - wKm / 2 / kLon, E: cLon + wKm / 2 / kLon };
}
export function regionSizeKm(r) {
  const c = (r.S + r.N) / 2;
  return [(r.E - r.W) * 111.32 * Math.cos(c * Math.PI / 180), (r.N - r.S) * 111.32];
}
export function unionRegion(a, b) { return { S: Math.min(a.S, b.S), N: Math.max(a.N, b.N), W: Math.min(a.W, b.W), E: Math.max(a.E, b.E) }; }
export function inRegion(r, la, lo) { return la >= r.S && la <= r.N && lo >= r.W && lo <= r.E; }
export function distToLine(pt, line) { let m = Infinity; for (const p of line) m = Math.min(m, haversine(pt, p)); return m; }
