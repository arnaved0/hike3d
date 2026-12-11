// Encoded polylines (Google's format, 5 decimals): short enough to put a trail in a link.
export function encode(pts) {
  let out = '', pa = 0, po = 0;
  const enc = v => { v = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [la, lo] of pts) { const a = Math.round(la * 1e5), o = Math.round(lo * 1e5); out += enc(a - pa) + enc(o - po); pa = a; po = o; }
  return out;
}
export function decode(str) {
  const pts = []; let i = 0, la = 0, lo = 0;
  const dec = () => { let r = 0, sh = 0, b; do { b = str.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < str.length) { la += dec(); lo += dec(); pts.push([la / 1e5, lo / 1e5]); }
  return pts;
}
// thin a path so the link stays short (keeps ~1 point per `step` metres of bend)
export function linkFor(base, name, pts, max = 700) {
  let p = pts;
  if (p.length > max) { const k = Math.ceil(p.length / max); p = p.filter((_, i) => i % k === 0 || i === pts.length - 1); }
  return `${base}?name=${encodeURIComponent(name)}&route=${encodeURIComponent(encode(p))}`;
}
