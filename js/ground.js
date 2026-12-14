// The ground right around you in "View from here".
// The elevation data comes in 20 m squares, which up close looks like big flat tilted sheets with a
// blurry photo on them. Here the few hundred metres around you are rebuilt finer: a smooth surface
// with small bumps, ground textures (grass, rock, dirt, snow) chosen from the photo's colour and the
// slope, dirt paths along the trails, and 3D rocks and grass tufts.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

/* ---------- noise ---------- */
function hash2(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = (h ^ (h >>> 13)) * 1274126177 | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const fade = t => t * t * (3 - 2 * t);
// value noise in 0..1; period p (lattice cells) makes it tile
function vnoise(x, y, s = 0, p = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = fade(x - xi), fy = fade(y - yi);
  const w = v => (p ? ((v % p) + p) % p : v);
  const a = hash2(w(xi), w(yi), s), b = hash2(w(xi + 1), w(yi), s), c = hash2(w(xi), w(yi + 1), s), d = hash2(w(xi + 1), w(yi + 1), s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function fbm(x, y, oct, s = 0, p = 0) {
  let v = 0, a = 0.5, f = 1, n = 0;
  for (let o = 0; o < oct; o++) { v += a * vnoise(x * f, y * f, s + o * 17, p ? p * f : 0); n += a; a *= 0.5; f *= 2; }
  return v / n;
}

/* ---------- ground textures (tiling, made once) ---------- */
function makeTex(N, fn) {
  const cv = document.createElement('canvas'); cv.width = cv.height = N;
  const ctx = cv.getContext('2d'), im = ctx.createImageData(N, N), d = im.data;
  let sr = 0, sg = 0, sb = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const [r, g, b] = fn(x / N, y / N), i = (y * N + x) * 4;
    d[i] = r * 255; d[i + 1] = g * 255; d[i + 2] = b * 255; d[i + 3] = 255;
    sr += r ** 2.2; sg += g ** 2.2; sb += b ** 2.2;            // average in linear colour
  }
  ctx.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const n = N * N; t.userData.avg = new THREE.Vector3(sr / n, sg / n, sb / n);
  return t;
}
const mix = (a, b, t) => a + (b - a) * t;
const clamp01 = v => Math.min(1, Math.max(0, v));
function textures(N) {
  const P = 8;   // lattice period at the base octave, so the textures tile
  const grass = makeTex(N, (u, v) => {
    const n = fbm(u * P, v * P, 5, 1, P), blades = fbm(u * 64, v * 16, 2, 2, 16), spot = fbm(u * 4, v * 4, 3, 3, 4);
    const t = clamp01(n * 0.8 + blades * 0.5 - 0.15), dry = clamp01((spot - 0.55) * 3);
    return [mix(mix(0.16, 0.40, t), 0.55, dry * 0.6), mix(mix(0.27, 0.52, t), 0.48, dry * 0.6), mix(mix(0.08, 0.17, t), 0.24, dry * 0.6)];
  });
  const rock = makeTex(N, (u, v) => {
    const n = fbm(u * 4, v * 4, 6, 4, 4), c = Math.abs(fbm(u * 6, v * 6, 4, 5, 6) - 0.5), crack = 1 - clamp01(c * 18);
    const lichen = clamp01((fbm(u * 16, v * 16, 3, 6, 16) - 0.62) * 5);
    let g = mix(0.38, 0.66, n) * (1 - crack * 0.45);
    return [mix(g * 1.02, 0.55, lichen * 0.4), mix(g, 0.58, lichen * 0.4), mix(g * 0.96, 0.32, lichen * 0.4)];
  });
  const dirt = makeTex(N, (u, v) => {
    const n = fbm(u * P, v * P, 5, 7, P), peb = clamp01((vnoise(u * 90, v * 90, 8, 90) - 0.78) * 6);
    const g = mix(0.30, 0.46, n) + peb * 0.18;
    return [g * 1.12, g * 0.95, g * 0.74];
  });
  const snow = makeTex(N, (u, v) => { const n = fbm(u * P, v * P, 4, 9, P); const g = mix(0.86, 0.98, n); return [g * 0.97, g * 0.985, g]; });
  const bumps = makeTex(N, (u, v) => { const n = fbm(u * 4, v * 4, 6, 10, 4); return [n, n, n]; });
  bumps.colorSpace = THREE.NoColorSpace;
  // a tuft of grass blades on a transparent background
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 128;
  const ctx = cv.getContext('2d');
  for (let i = 0; i < 46; i++) {
    const x = 10 + hash2(i, 1, 3) * 108, h = 55 + hash2(i, 2, 3) * 70, lean = (hash2(i, 3, 3) - 0.5) * 50, w = 2 + hash2(i, 4, 3) * 3;
    const gr = ctx.createLinearGradient(0, 128, 0, 128 - h);
    gr.addColorStop(0, '#3d5a1e'); gr.addColorStop(1, hash2(i, 5, 3) > 0.7 ? '#b9b46a' : '#8fae4a');
    ctx.fillStyle = gr; ctx.beginPath(); ctx.moveTo(x - w, 128); ctx.quadraticCurveTo(x + lean * 0.3, 128 - h * 0.6, x + lean, 128 - h); ctx.quadraticCurveTo(x + lean * 0.3 + w * 0.3, 128 - h * 0.6, x + w, 128); ctx.fill();
  }
  const tuft = new THREE.CanvasTexture(cv); tuft.colorSpace = THREE.SRGBColorSpace;
  return { grass, rock, dirt, snow, bumps, tuft };
}

/* ---------- what the photo shows at a spot ---------- */
const lin = v => (v / 255) ** 2.2;
// returns weights {grass, rock, snow, water} like the shader does
function classify(R, G, B, slope) {
  const r = lin(R), g = lin(G), b = lin(B), lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = (mx - mn) / Math.max(mx, 1e-3), green = (g - Math.max(r, b)) / Math.max(lum, 1e-3);
  const ss = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  const snow = ss(0.42, 0.6, lum) * (1 - ss(0.15, 0.35, sat));
  const rock = Math.max(ss(0.18, 0.35, slope), (1 - ss(0.02, 0.12, green)) * (1 - ss(0.35, 0.55, sat)) * 0.85) * (1 - snow);
  const water = B >= G * 0.85 && B > R * 1.05 && R + G + B < 420 ? 1 : 0;
  const forest = R + G + B < 285 && G >= R * 1.05 && G >= B * 0.98 ? 1 : 0;
  return { grass: (1 - rock) * (1 - snow) * (1 - water) * (forest ? 0.35 : 1), rock, snow, water };
}

/* ---------- the hiker for the 3rd person view ---------- */
export function makeHiker() {
  const g = new THREE.Group();
  const M = c => new THREE.MeshLambertMaterial({ color: c });
  const jacket = M(0xc8372d), pants = M(0x2f3540), skin = M(0xd9a581), pack = M(0x3b4a3a), boots = M(0x3a2a1e), hat = M(0x1f2a44);
  const add = (geo, mat, x, y, z, rx = 0, rz = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, 0, rz); m.castShadow = true; g.add(m); return m; };
  // legs, slightly apart and mid-stride
  add(new THREE.CapsuleGeometry(0.075, 0.68, 4, 8), pants, -0.1, 0.46, 0.06, 0.12);
  add(new THREE.CapsuleGeometry(0.075, 0.68, 4, 8), pants, 0.1, 0.46, -0.06, -0.12);
  add(new THREE.BoxGeometry(0.13, 0.1, 0.26), boots, -0.1, 0.05, 0.02);
  add(new THREE.BoxGeometry(0.13, 0.1, 0.26), boots, 0.1, 0.05, -0.1);
  // body, arms, head
  add(new THREE.CapsuleGeometry(0.19, 0.42, 4, 10), jacket, 0, 1.12, 0);
  add(new THREE.CapsuleGeometry(0.06, 0.5, 4, 8), jacket, -0.27, 1.08, -0.04, -0.2, 0.12);
  add(new THREE.CapsuleGeometry(0.06, 0.5, 4, 8), jacket, 0.27, 1.08, 0.04, 0.2, -0.12);
  add(new THREE.SphereGeometry(0.12, 14, 10), skin, 0, 1.6, 0);
  add(new THREE.SphereGeometry(0.125, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), hat, 0, 1.63, 0);
  // backpack (the figure faces -z, so the pack is on +z)
  add(new THREE.BoxGeometry(0.34, 0.5, 0.2), pack, 0, 1.15, 0.24);
  add(new THREE.BoxGeometry(0.3, 0.12, 0.18), pack, 0, 1.43, 0.22);
  g.visible = false;
  return g;
}

/* ---------- the ground patch ---------- */
export class Ground {
  constructor(viewer, fx, { mobile = false } = {}) {
    this.v = viewer; this.fx = fx; this.mobile = mobile;
    this.half = mobile ? 150 : 230;            // metres from the centre to the edge of the patch
    this.step = mobile ? 2 : 1.25;             // metres between vertices
    this.grassR = mobile ? 38 : 65;            // grass tufts out to this distance
    this.group = new THREE.Group();
    this.tex = textures(mobile ? 256 : 512);
    const T = this.tex;
    this.u = {
      uGrass: { value: T.grass }, uRock: { value: T.rock }, uDirt: { value: T.dirt }, uSnow: { value: T.snow },
      uAvgG: { value: T.grass.userData.avg }, uAvgR: { value: T.rock.userData.avg }, uAvgD: { value: T.dirt.userData.avg }, uAvgS: { value: T.snow.userData.avg },
      uGlow: { value: 0.5 }, uFade: { value: new THREE.Vector2(110, this.half * 0.85) },
    };
    this.paths = [];
  }

  // photo: a canvas and the world box it covers {x0,z0,x1,z1}
  setPhoto(img, box) { this.photo = img ? { img, box } : null; this.pix = null; if (this.cx != null) this.build(this.cx, this.cz, true); }
  // trails as lines of [col,row] in the detailed grid: they become dirt paths
  setPaths(lines) {
    const v = this.v, g = v.grid; this.paths = [];
    for (const l of lines) for (let i = 1; i < l.length; i++) {
      const a = l[i - 1], b = l[i];
      this.paths.push([a[0] * g.cellM - v.Wm / 2, a[1] * g.cellM - v.Dm / 2, b[0] * g.cellM - v.Wm / 2, b[1] * g.cellM - v.Dm / 2]);
    }
    this.pathKey = null;
    if (this.cx != null) this.build(this.cx, this.cz, true);
  }

  /* --- heights --- */
  // the height the coarse terrain mesh has at (c,r), triangle by triangle
  meshH(c, r) {
    const { gw, gh, elev } = this.v.grid, base = this.v.base;
    c = Math.min(Math.max(c, 0), gw - 1.0001); r = Math.min(Math.max(r, 0), gh - 1.0001);
    const c0 = c | 0, r0 = r | 0, fc = c - c0, fr = r - r0, i = r0 * gw + c0;
    const e = j => Math.max(elev[j], 0) - base;
    const ha = e(i), hd = e(i + 1), hb = e(i + gw), hc = e(i + gw + 1);
    return fc + fr <= 1 ? ha + (hd - ha) * fc + (hb - ha) * fr : hc + (hb - hc) * (1 - fc) + (hd - hc) * (1 - fr);
  }
  // a smooth (Catmull-Rom) height through the same points
  cubicH(c, r) {
    const { gw, gh, elev } = this.v.grid, base = this.v.base;
    const c0 = Math.floor(c), r0 = Math.floor(r), tx = c - c0, ty = r - r0;
    const E = (x, y) => Math.max(elev[Math.min(gh - 1, Math.max(0, y)) * gw + Math.min(gw - 1, Math.max(0, x))], 0);
    const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
    const row = y => cr(E(c0 - 1, y), E(c0, y), E(c0 + 1, y), E(c0 + 2, y), tx);
    return cr(row(r0 - 1), row(r0), row(r0 + 1), row(r0 + 2), ty) - base;
  }
  pathDist(x, z) {
    const b = this.pathBins; if (!b) return Infinity;
    const k = Math.floor((x - b.x0) / b.s) + Math.floor((z - b.z0) / b.s) * b.n, list = b.cells.get(k);
    if (!list) return Infinity;
    let best = Infinity;
    for (const [ax, az, bx, bz] of list) {
      const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / L));
      best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
    }
    return best;
  }
  photoAt(x, z) {
    const P = this.pix; if (!P) return null;
    const px = Math.floor((x - P.x0) * P.sx), pz = Math.floor((z - P.z0) * P.sz);
    if (px < 0 || pz < 0 || px >= P.w || pz >= P.h) return null;
    const o = (pz * P.w + px) * 4; return [P.d[o], P.d[o + 1], P.d[o + 2]];
  }
  // ground height (world y) at world (x,z) on the patch, or null outside it
  heightAt(x, z) {
    if (this.cx == null) return null;
    const d = Math.max(Math.abs(x - this.cx), Math.abs(z - this.cz)) / this.half;
    if (d >= 1) return null;
    const g = this.v.grid, c = (x + this.v.Wm / 2) / g.cellM, r = (z + this.v.Dm / 2) / g.cellM;
    const hm = this.meshH(c, r);
    const t = 1 - (d < 0.72 ? 0 : d > 0.96 ? 1 : fade((d - 0.72) / 0.24));   // 1 inside, 0 at the edge
    if (t <= 0) return hm;
    // small bumps, none on paths or in water; never below the coarse surface (keeps shadows right)
    const pd = this.pathDist(x, z), path = pd < 1.2 ? 1 : pd > 3 ? 0 : 1 - (pd - 1.2) / 1.8;
    const ph = this.photoAt(x, z), wet = ph && ph[2] >= ph[1] * 0.85 && ph[2] > ph[0] * 1.05 && ph[0] + ph[1] + ph[2] < 420;
    const dry = clamp01((hm + this.v.base - 1) / 3) * (wet ? 0 : 1);
    const bump = (vnoise(x / 14, z / 14, 21) * 0.9 + vnoise(x / 5, z / 5, 22) * 0.35 + vnoise(x / 1.8, z / 1.8, 23) * 0.12) * (1 - path * 0.85) * dry;
    return hm + t * (Math.max(0, this.cubicH(c, r) - hm) * dry + bump);
  }

  /* --- build --- */
  // make sure the patch covers (x,z); rebuild when you've walked far from its centre
  ensure(x, z) {
    this.eyeXZ = [x, z];
    if (!this.photo) return;
    const v = this.v, h = this.half;
    if (this.cx == null || Math.max(Math.abs(x - this.cx), Math.abs(z - this.cz)) > h * 0.45) {
      // keep the patch inside the detailed terrain
      const cx = Math.min(Math.max(x, -v.Wm / 2 + h), v.Wm / 2 - h), cz = Math.min(Math.max(z, -v.Dm / 2 + h), v.Dm / 2 - h);
      this.build(cx, cz);
    }
    if (!this.grassAt || Math.hypot(x - this.grassAt[0], z - this.grassAt[1]) > this.grassR * 0.4) this.plantGrass(x, z);
  }
  clear() {
    for (const m of [this.mesh, this.rocks, this.grass]) if (m) { this.group.remove(m); m.geometry.dispose(); m.material.dispose(); }
    this.mesh = this.rocks = this.grass = null; this.photoTex?.dispose(); this.photoTex = null;
  }
  build(cx, cz, keepGrass = false) {
    const v = this.v, h = this.half, step = this.step;
    this.clear(); this.cx = cx; this.cz = cz; if (!keepGrass) this.grassAt = null;
    // the photo, cropped to the patch
    const P = this.photo, b = P.box, img = P.img;
    const sx = img.width / (b.x1 - b.x0), sz = img.height / (b.z1 - b.z0);
    const px0 = Math.max(0, Math.floor((cx - h - b.x0) * sx)), pz0 = Math.max(0, Math.floor((cz - h - b.z0) * sz));
    const px1 = Math.min(img.width, Math.ceil((cx + h - b.x0) * sx)), pz1 = Math.min(img.height, Math.ceil((cz + h - b.z0) * sz));
    if (px1 - px0 < 2 || pz1 - pz0 < 2) { this.cx = null; return; }
    const crop = document.createElement('canvas'); crop.width = px1 - px0; crop.height = pz1 - pz0;
    const cctx = crop.getContext('2d', { willReadFrequently: true }); cctx.drawImage(img, px0, pz0, crop.width, crop.height, 0, 0, crop.width, crop.height);
    this.pix = { d: cctx.getImageData(0, 0, crop.width, crop.height).data, w: crop.width, h: crop.height, x0: b.x0 + px0 / sx, z0: b.z0 + pz0 / sz, sx, sz };
    const X0 = this.pix.x0, Z0 = this.pix.z0, CW = crop.width / sx, CD = crop.height / sz;
    // trail segments near the patch, binned in 20 m squares
    const s = 20, n = Math.ceil(2 * h / s) + 2, bx0 = cx - h - s, bz0 = cz - h - s, cells = new Map();
    for (const seg of this.paths) {
      const [ax, az, bx, bz] = seg;
      if (Math.max(ax, bx) < bx0 || Math.min(ax, bx) > cx + h + s || Math.max(az, bz) < bz0 || Math.min(az, bz) > cz + h + s) continue;
      for (let i = Math.floor((Math.min(ax, bx) - 3 - bx0) / s); i <= Math.floor((Math.max(ax, bx) + 3 - bx0) / s); i++)
        for (let j = Math.floor((Math.min(az, bz) - 3 - bz0) / s); j <= Math.floor((Math.max(az, bz) + 3 - bz0) / s); j++) {
          if (i < 0 || j < 0 || i >= n || j >= n) continue;
          const k = i + j * n; if (!cells.has(k)) cells.set(k, []); cells.get(k).push(seg);
        }
    }
    this.pathBins = cells.size ? { x0: bx0, z0: bz0, s, n, cells } : null;

    // the surface
    const N = Math.round(2 * h / step), geo = new THREE.PlaneGeometry(2 * h, 2 * h, N, N);
    geo.rotateX(-Math.PI / 2); geo.translate(cx, 0, cz);
    const pos = geo.attributes.position, uv = geo.attributes.uv, uv1 = new Float32Array(pos.count * 2), aPath = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      pos.setY(i, this.heightAt(x, z) ?? this.meshH((x + v.Wm / 2) / v.grid.cellM, (z + v.Dm / 2) / v.grid.cellM));
      uv.setXY(i, (x - X0) / CW, 1 - (z - Z0) / CD);
      uv1[i * 2] = x / 4; uv1[i * 2 + 1] = z / 4;
      const pd = this.pathDist(x, z); aPath[i] = pd < 0.9 ? 1 : pd > 2.2 ? 0 : 1 - (pd - 0.9) / 1.3;
    }
    geo.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
    geo.setAttribute('aPath', new THREE.BufferAttribute(aPath, 1));
    geo.computeVertexNormals();
    this.photoTex = new THREE.CanvasTexture(crop); this.photoTex.colorSpace = THREE.SRGBColorSpace;
    const bump = this.tex.bumps; bump.channel = 1;
    const mat = new THREE.MeshLambertMaterial({ map: this.photoTex, bumpMap: bump, bumpScale: this.mobile ? 1.2 : 2.2 });
    mat.onBeforeCompile = sh => this.shader(sh);
    mat.customProgramCacheKey = () => 'ground1';
    this.mesh = new THREE.Mesh(geo, mat); this.mesh.receiveShadow = true; this.mesh.castShadow = !this.mobile;
    this.group.add(this.mesh);
    // hide the coarse terrain under the patch (a little inside its edge, so there's no crack)
    this.fx.cutU.uHole.value.set(cx, cz, h - step * 0.5, 1);
    this.scatterRocks();
    this.fx.fitTrees?.();
  }
  shader(sh) {
    Object.assign(sh.uniforms, this.u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPath; varying float vPath; varying vec3 vGP; varying vec3 vGN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPath = aPath; vGP = (modelMatrix * vec4(transformed, 1.0)).xyz; vGN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vPath; varying vec3 vGP; varying vec3 vGN;
uniform sampler2D uGrass, uRock, uDirt, uSnow; uniform vec3 uAvgG, uAvgR, uAvgD, uAvgS; uniform float uGlow; uniform vec2 uFade;`)
      .replace('#include <map_fragment>', `
  vec3 photo = texture2D(map, vMapUv).rgb;
  float lum = dot(photo, vec3(0.2126, 0.7152, 0.0722));
  float mx = max(photo.r, max(photo.g, photo.b)), mn = min(photo.r, min(photo.g, photo.b));
  float sat = (mx - mn) / max(mx, 1e-3), green = (photo.g - max(photo.r, photo.b)) / max(lum, 1e-3);
  float slope = 1.0 - clamp(vGN.y, 0.0, 1.0);
  vec2 p = vGP.xz;
  vec3 tg = mix(texture2D(uGrass, p / 2.2).rgb, texture2D(uGrass, p / 7.3 + 0.37).rgb, 0.35);
  vec3 tr = mix(texture2D(uRock, p / 5.0).rgb, texture2D(uRock, p / 13.0 + 0.71).rgb, 0.4);
  vec3 td = mix(texture2D(uDirt, p / 2.6).rgb, texture2D(uDirt, p / 9.1 + 0.13).rgb, 0.3);
  vec3 ts = texture2D(uSnow, p / 4.0).rgb;
  float wS = smoothstep(0.42, 0.6, lum) * (1.0 - smoothstep(0.15, 0.35, sat));
  float wR = max(smoothstep(0.18, 0.35, slope), (1.0 - smoothstep(0.02, 0.12, green)) * (1.0 - smoothstep(0.35, 0.55, sat)) * 0.85) * (1.0 - wS);
  // rocky patches break up the grass a little
  wR = clamp(wR + (texture2D(uRock, p / 37.0).r - 0.55) * 0.5 * (1.0 - wS), 0.0, 1.0);
  float wG = (1.0 - wR) * (1.0 - wS), wD = vPath;
  // under the trees (dark green in the photo): a floor of needles and earth more than grass
  float wF = (1.0 - smoothstep(0.035, 0.09, lum)) * smoothstep(-0.02, 0.05, green) * (1.0 - wS);
  wD = max(wD, wF * 0.55 * wG); wG *= 1.0 - wF * 0.55;
  wG *= 1.0 - wD; wR *= 1.0 - wD; wS *= 1.0 - wD;
  // keep the photo's colour, add the texture's detail, and lean a little to each texture's own colour
  vec3 vary = tg / uAvgG * wG + tr / uAvgR * wR + td / uAvgD * wD + ts / uAvgS * wS;
  vec3 own = tg * wG + tr * wR + td * wD + ts * wS;
  float ownL = max(dot(own, vec3(0.2126, 0.7152, 0.0722)), 1e-3);
  vec3 detail = mix(photo * vary, own * (lum / ownL), 0.35);
  detail = mix(detail, td * 0.85, wD * 0.8);
  float near = 1.0 - smoothstep(uFade.x, uFade.y, length(vGP - cameraPosition));
  diffuseColor.rgb *= mix(photo, detail, near);`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = diffuseColor.rgb * uGlow;');
    this.fx.injectCut(sh, false);     // water still hides the ground under it
  }

  /* --- rocks: boulders on rocky ground, the odd one in the grass --- */
  scatterRocks() {
    const v = this.v, h = this.half, cx = this.cx, cz = this.cz;
    const max = this.mobile ? 900 : 2800, spots = [];
    let seed = (Math.round(cx) * 73856093 ^ Math.round(cz) * 19349663) >>> 0 || 1;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let z = cz - h * 0.92; z < cz + h * 0.92; z += 2.6) for (let x = cx - h * 0.92; x < cx + h * 0.92; x += 2.6) {
      const jx = x + (rnd() - 0.5) * 2.6, jz = z + (rnd() - 0.5) * 2.6;
      const ph = this.photoAt(jx, jz); if (!ph) continue;
      if (this.pathDist(jx, jz) < 2) continue;
      const y = this.heightAt(jx, jz); if (y == null) continue;
      const sl = Math.hypot((this.heightAt(jx + 1, jz) ?? y) - y, (this.heightAt(jx, jz + 1) ?? y) - y);
      const w = classify(ph[0], ph[1], ph[2], 1 - 1 / Math.sqrt(1 + sl * sl));
      if (w.water) continue;
      const p = w.rock * 0.2 + w.grass * 0.01 + w.snow * 0.01;
      if (rnd() > p) continue;
      let big = w.rock > 0.5 ? 0.4 + rnd() ** 2 * 2.6 : 0.25 + rnd() ** 3 * 1.2;
      const dEye = this.eyeXZ ? Math.hypot(jx - this.eyeXZ[0], jz - this.eyeXZ[1]) : 99;
      if (dEye < 3) continue;
      big = Math.min(big, 0.15 + dEye * 0.05);          // no boulders right in your face
      spots.push([jx, y, jz, big, ph]);
      if (spots.length >= max) break;
    }
    if (!spots.length) return;
    // one lumpy rock shape, squashed and turned differently each time
    let geo = new THREE.IcosahedronGeometry(1, 3);
    geo.deleteAttribute('normal'); geo.deleteAttribute('uv'); geo = mergeVertices(geo);
    const P = geo.attributes.position, uv = new Float32Array(P.count * 2);
    for (let i = 0; i < P.count; i++) {
      const x = P.getX(i), y = P.getY(i), z = P.getZ(i);
      const k = 0.7 + vnoise(x * 1.6 + 5, z * 1.6 + y * 2.3, 31) * 0.45 + vnoise(x * 5, z * 5 + y * 4, 32) * 0.1;
      // flat-ish bottom, facets on top
      P.setXYZ(i, x * k, Math.max(y * k * 0.7, -0.35), z * k);
      uv[i * 2] = (x + z) * 0.6; uv[i * 2 + 1] = y * 0.6;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ map: this.tex.rock, emissive: 0x3a3a36 });
    const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), e = new THREE.Euler(), col = new THREE.Color();
    spots.forEach(([x, y, z, big, ph], i) => {
      e.set((rnd() - 0.5) * 0.5, rnd() * 6.28, (rnd() - 0.5) * 0.5); q.setFromEuler(e);
      s.set(big * (0.8 + rnd() * 0.5), big * (0.6 + rnd() * 0.5), big * (0.8 + rnd() * 0.5));
      p.set(x, y - big * 0.25, z); m.compose(p, q, s); mesh.setMatrixAt(i, m);
      const gr = 0.85 + rnd() * 0.3;
      col.setRGB(gr * mix(1, lin(ph[0]) * 4, 0.2), gr * mix(1, lin(ph[1]) * 4, 0.2), gr * mix(1, lin(ph[2]) * 4, 0.2));
      mesh.setColorAt(i, col);
    });
    mesh.castShadow = !this.mobile; mesh.receiveShadow = true;
    this.rocks = mesh; this.group.add(mesh); this.setGlow(this.u.uGlow.value);
  }

  /* --- grass tufts close to you --- */
  plantGrass(x0, z0) {
    if (this.grass) { this.group.remove(this.grass); this.grass.geometry.dispose(); this.grass.material.dispose(); this.grass = null; }
    if (this.cx == null) return;
    this.grassAt = [x0, z0];
    const R = this.grassR, step = this.mobile ? 0.8 : 0.5, max = this.mobile ? 7000 : 30000, spots = [];
    let seed = 987654321; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    // a fixed world lattice, so tufts stay put as you walk
    const gx0 = Math.floor((x0 - R) / step) * step, gz0 = Math.floor((z0 - R) / step) * step;
    for (let z = gz0; z < z0 + R; z += step) for (let x = gx0; x < x0 + R; x += step) {
      const k1 = hash2(Math.round(x / step), Math.round(z / step), 41), k2 = hash2(Math.round(x / step), Math.round(z / step), 42);
      const jx = x + (k1 - 0.5) * step, jz = z + (k2 - 0.5) * step, dd = Math.hypot(jx - x0, jz - z0);
      if (dd > R || dd < 0.6) continue;
      const ph = this.photoAt(jx, jz); if (!ph) continue;
      if (this.pathDist(jx, jz) < 1.1) continue;
      const y = this.heightAt(jx, jz); if (y == null) continue;
      const sl = Math.hypot((this.heightAt(jx + 0.7, jz) ?? y) - y, (this.heightAt(jx, jz + 0.7) ?? y) - y) / 0.7;
      const w = classify(ph[0], ph[1], ph[2], 1 - 1 / Math.sqrt(1 + sl * sl));
      // fewer tufts further away; clumps from a noise pattern
      const clump = vnoise(jx / 6, jz / 6, 43);
      if (hash2(Math.round(x / step), Math.round(z / step), 44) > w.grass * (0.35 + clump * 0.9) * (1 - 0.5 * dd / R)) continue;
      spots.push([jx, y, jz, ph, hash2(Math.round(x / step), Math.round(z / step), 45)]);
      if (spots.length >= max) break;
    }
    if (!spots.length) return;
    // two crossed cards with the blade picture
    const a = new THREE.PlaneGeometry(1, 1); a.translate(0, 0.5, 0);
    const b = a.clone(); b.rotateY(Math.PI / 2);
    const geo = new THREE.BufferGeometry();
    const pos = [...a.attributes.position.array, ...b.attributes.position.array], uv = [...a.attributes.uv.array, ...b.attributes.uv.array];
    const nrm = []; for (let i = 0; i < 8; i++) nrm.push(0, 1, 0);      // light the tufts like the ground under them
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setIndex([0, 2, 1, 2, 3, 1, 4, 6, 5, 6, 7, 5]);
    const mat = new THREE.MeshLambertMaterial({ map: this.tex.tuft, alphaTest: 0.45, side: THREE.DoubleSide, emissive: 0x2c3c16 });
    const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color(), Y = new THREE.Vector3(0, 1, 0);
    spots.forEach(([x, y, z, ph, k], i) => {
      const hgt = 0.28 + k * 0.45;
      q.setFromAxisAngle(Y, k * 40); s.set(hgt * 1.3, hgt, hgt * 1.3); p.set(x, y - 0.04, z);
      m.compose(p, q, s); mesh.setMatrixAt(i, m);
      col.setRGB(mix(1, lin(ph[0]) * 5, 0.35), mix(1, lin(ph[1]) * 4, 0.35), mix(1, lin(ph[2]) * 5, 0.35)); mesh.setColorAt(i, col);
    });
    mesh.receiveShadow = true;
    this.grass = mesh; this.group.add(mesh); this.setGlow(this.u.uGlow.value);
  }

  setGlow(k) {
    this.u.uGlow.value = k;
    if (this.rocks) this.rocks.material.emissiveIntensity = k * 1.3;
    if (this.grass) this.grass.material.emissiveIntensity = k * 1.6;
  }
  dispose() {
    this.clear(); if (this.grass) { this.grass.geometry.dispose(); this.grass.material.dispose(); }
    for (const t of Object.values(this.tex)) t.dispose();
    this.fx.cutU.uHole.value.w = 0;
  }
}
