// Realism for the "view from here": sky and sun for the date and time, terrain shadows,
// haze, reflective water, 3D trees where the satellite photo shows forest, and a sharper
// photo of the ground right around you.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { Ground, makeHiker } from './ground.js?v=20261214b';

const RAD = Math.PI / 180;

// Sun position (SunCalc method). Returns {alt, az}: altitude above the horizon and
// bearing clockwise from north, both in radians.
export function sunPosition(date, lat, lon) {
  const d = date.valueOf() / 86400000 - 0.5 + 2440588 - 2451545;
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI, e = RAD * 23.4397;
  const dec = Math.asin(Math.sin(e) * Math.sin(L)), ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = RAD * (280.16 + 360.9856235 * d) + lon * RAD - ra, phi = lat * RAD;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const azS = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  return { alt, az: azS + Math.PI };
}
// world direction for a bearing/altitude: north is -z, east is +x
const dirOf = (az, alt) => new THREE.Vector3(Math.sin(az) * Math.cos(alt), Math.sin(alt), -Math.cos(az) * Math.cos(alt));

// a tiling normal map of small ripples, drawn once
function rippleNormals() {
  const n = 256, cv = document.createElement('canvas'); cv.width = cv.height = n;
  const cx = cv.getContext('2d'), img = cx.createImageData(n, n), h = new Float32Array(n * n);
  const waves = Array.from({ length: 14 }, () => ({ kx: Math.round((Math.random() - 0.5) * 16), ky: Math.round((Math.random() - 0.5) * 16), p: Math.random() * 6.28, a: 0.3 + Math.random() }));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { let v = 0; for (const w of waves) v += w.a * Math.sin(2 * Math.PI * (w.kx * x + w.ky * y) / n + w.p); h[y * n + x] = v; }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const dx = h[y * n + (x + 1) % n] - h[y * n + (x - 1 + n) % n], dy = h[((y + 1) % n) * n + x] - h[((y - 1 + n) % n) * n + x];
    const nx = -dx * 0.25, ny = -dy * 0.25, l = Math.hypot(nx, ny, 1), o = (y * n + x) * 4;
    img.data[o] = (nx / l * 0.5 + 0.5) * 255; img.data[o + 1] = (ny / l * 0.5 + 0.5) * 255; img.data[o + 2] = (1 / l * 0.5 + 0.5) * 255; img.data[o + 3] = 255;
  }
  cx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 1);
  return t;
}

export class EyeFX {
  constructor(viewer, { mobile = false } = {}) {
    this.v = viewer; this.mobile = mobile;
    const R = viewer.R, scene = viewer.scene;
    this.group = new THREE.Group(); viewer.world.add(this.group);
    // sky
    this.sky = new Sky(); this.sky.renderOrder = -2; this.sky.scale.setScalar(110000);     // inside the camera's far distance; follows the camera
    const u = this.sky.material.uniforms;
    u.turbidity.value = 4; u.rayleigh.value = 1.2; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.8;
    scene.add(this.sky);
    // lighting
    this.prev = { tone: R.toneMapping, exp: R.toneMappingExposure, bg: scene.background, fog: scene.fog };
    R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = 1.05;
    R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFSoftShadowMap;
    scene.background = null;
    const sun = viewer.sun;
    sun.castShadow = true;
    sun.shadow.mapSize.set(mobile ? 2048 : 4096, mobile ? 2048 : 4096);
    const c = sun.shadow.camera; c.left = -5500; c.right = 5500; c.top = 5500; c.bottom = -5500; c.near = 100; c.far = 60000;
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 3;
    scene.add(sun.target);
    this.hemi = scene.children.find(o => o.isHemisphereLight);
    this.pmrem = new THREE.PMREMGenerator(R);
    // water
    this.normals = rippleNormals();
    this.waterMat = new THREE.MeshStandardMaterial({ color: 0x1d3f52, roughness: 0.08, metalness: 0.15, normalMap: this.normals, normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.1 });
    this.lakeMat = this.waterMat.clone(); this.lakeMat.depthWrite = false;
    const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1); blank.needsUpdate = true;
    this.cutU = { uSea: { value: blank }, uSeaBox: { value: new THREE.Vector4() }, uLake: { value: blank }, uLakeBox: { value: new THREE.Vector4() }, uHole: { value: new THREE.Vector4() } };
    this.t0 = performance.now();
  }

  // time: a Date (the moment to show), at lat/lon
  setTime(date, lat, lon) {
    const { alt, az } = sunPosition(date, lat, lon);
    this.sun = { alt, az };
    const d = dirOf(az, alt), v = this.v;
    this.sky.material.uniforms.sunPosition.value.copy(d);
    // light colour and strength follow the sun's height
    const h = Math.max(0, Math.sin(alt));
    const warm = Math.max(0, 1 - h * 3);
    v.sun.color.setRGB(1, 0.93 - 0.25 * warm, 0.85 - 0.45 * warm);
    v.sun.intensity = alt > -0.02 ? 0.3 + 2.0 * Math.min(1, h * 2.2) : 0;
    v.sun.position.copy(v.cam.position).addScaledVector(d, 25000);
    v.sun.target.position.copy(v.cam.position);
    if (this.hemi) { this.hemi.intensity = 0.2 + 0.7 * Math.min(1, h * 3 + 0.15); this.hemi.color.setRGB(0.78 + 0.22 * h, 0.85 + 0.12 * h, 1); this.hemi.groundColor.setRGB(0.55, 0.52, 0.45); }
    // haze: blue by day, warm at sunrise and sunset, dark at night
    const day = new THREE.Color(0xc4d4e2), dusk = new THREE.Color(0xe7b996), night = new THREE.Color(0x1b2433);
    const fog = alt < -0.1 ? night : alt < 0.12 ? dusk.clone().lerp(day, Math.max(0, alt) / 0.12).lerp(night, Math.max(0, -alt) / 0.1) : day;
    v.scene.fog = new THREE.Fog(fog, 1500, this.mobile ? 42000 : 52000);     // distant ranges fade into the air
    this.R().toneMappingExposure = alt > 0 ? 1.0 : 1.0 + Math.max(-0.5, alt * 2.5);
    // the satellite photo already has the sun's light and shadows baked in, so lighting it again
    // makes it far too dark: let part of the photo glow on its own, fading out after sunset
    this.glowK = 0.55 * Math.min(1, Math.max(0.12, h * 2.5 + (alt > -0.1 ? 0.25 : 0)));
    this.glow();
    // sky reflection for the water
    clearTimeout(this.envT);
    this.envT = setTimeout(() => {
      const s = new THREE.Scene(), sk = this.sky.clone(); sk.material = this.sky.material; s.add(sk);
      const rt = this.pmrem.fromScene(s, 0, 1, 500000);
      this.env?.dispose(); this.env = rt; this.waterMat.envMap = rt.texture; this.waterMat.needsUpdate = true;
      if (this.sea) { this.sea.material.envMap = rt.texture; this.sea.material.needsUpdate = true; }
      this.lakeMat.envMap = rt.texture; this.lakeMat.needsUpdate = true;
    }, 120);
    return { alt, az };
  }
  R() { return this.v.R; }

  // shadows on the detailed terrain (the far terrain is too coarse to bother)
  shadows() {
    const t = this.v.terrain; if (!t) return;
    t.castShadow = true; t.receiveShadow = true;
    if (t.material) t.material.needsUpdate = true;
    this.glow();
  }
  glow() {
    const k = this.glowK ?? 0.5;
    for (const m of [this.v.terrain, this.v.far, this.detail]) this.cut(m?.material);
    for (const m of [this.v.terrain, this.v.far, this.detail]) {
      const mat = m?.material; if (!mat?.map || !('emissive' in mat)) continue;
      if (mat.emissiveMap !== mat.map) { mat.emissiveMap = mat.map; mat.emissive.set(0xffffff); mat.needsUpdate = true; }
      mat.emissiveIntensity = k;
    }
    if (this.trees) this.trees.material.emissiveIntensity = k * 1.6;
    this.ground?.setGlow(k);
  }

  // sea plus lakes: rings of [col,row] in the detailed grid
  setWater(lakes) {
    for (const m of this.waterMeshes || []) { this.group.remove(m); m.geometry.dispose(); }
    this.waterMeshes = []; this.lakes = lakes || [];
    const v = this.v, g = v.grid;
    this.buildSea();
    // lake levels go into a texture (16-bit height in red+blue) so the terrain under each lake can be cut away
    const N = this.mobile ? 768 : 1024, cv = document.createElement('canvas'); cv.width = cv.height = N;
    const ctx = cv.getContext('2d'), sx = N / v.Wm, sz = N / v.Dm;
    for (const ring of lakes || []) {
      if (ring.length < 4) continue;
      // lake level: the low end of the elevations around the shore
      const hs = ring.map(([c, r]) => v.hAt(c, r)).sort((a, b) => a - b);
      const level = hs[Math.floor(hs.length * 0.2)] + 0.7;
      if (level + v.base < 3) continue;             // sea level lakes are part of the sea
      const shape = new THREE.Shape(ring.map(([c, r]) => new THREE.Vector2(c * g.cellM - v.Wm / 2, -(r * g.cellM - v.Dm / 2))));
      const geo = new THREE.ShapeGeometry(shape); geo.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, this.lakeMat); m.position.y = level; m.receiveShadow = true; m.renderOrder = -1;
      this.group.add(m); this.waterMeshes.push(m);
      const q = Math.max(0, Math.min(65535, Math.round((level + v.base + 1) * 10)));    // 0.1 m steps
      ctx.fillStyle = `rgb(${q >> 8},255,${q & 255})`;
      ctx.beginPath(); ring.forEach(([c, r], n) => { const X = c * g.cellM * sx, Z = r * g.cellM * sz; n ? ctx.lineTo(X, Z) : ctx.moveTo(X, Z); }); ctx.fill();
    }
    // keep only whole pixels (anti-aliased edges would decode to wrong heights)
    const im = ctx.getImageData(0, 0, N, N), d = im.data;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 255) d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0;
    ctx.putImageData(im, 0, 0);
    this.lakeTex?.dispose();
    this.lakeTex = new THREE.CanvasTexture(cv); this.lakeTex.magFilter = this.lakeTex.minFilter = THREE.NearestFilter; this.lakeTex.generateMipmaps = false;
    this.cutU.uLake.value = this.lakeTex; this.cutU.uLakeBox.value.set(v.Wm, v.Dm, -v.base, 1);
  }

  // Water and the ground under it are almost the same height, and from kilometres away the depth
  // buffer can't tell which is in front, so they flicker in and out. Instead the water is drawn
  // first without depth, and the terrain cuts itself away wherever it lies under water.
  cut(mat) {
    if (!mat || mat.userData.cut) return;
    mat.userData.cut = true;
    mat.onBeforeCompile = sh => this.injectCut(sh, true);
    mat.customProgramCacheKey = () => 'cut2';
    mat.needsUpdate = true;
  }
  // hole: also cut away the coarse terrain under the detailed ground patch
  injectCut(sh, hole) {
    Object.assign(sh.uniforms, this.cutU);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCutP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCutP = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vCutP; uniform sampler2D uSea; uniform vec4 uSeaBox; uniform sampler2D uLake; uniform vec4 uLakeBox; uniform vec4 uHole;`)
      .replace('void main() {', `void main() {
  ${hole ? 'if (uHole.w > 0.5 && abs(vCutP.x - uHole.x) < uHole.z && abs(vCutP.z - uHole.y) < uHole.z) discard;' : ''}
  if (uSeaBox.w > 0.5 && vCutP.y < uSeaBox.z) {
    vec2 su = clamp(vec2(vCutP.x / uSeaBox.x + 0.5, 0.5 - vCutP.z / uSeaBox.y), 0.0, 1.0);
    if (texture2D(uSea, su).g > 0.5) discard;
  }
  if (uLakeBox.w > 0.5) {
    vec2 lu = vec2(vCutP.x / uLakeBox.x + 0.5, 0.5 - vCutP.z / uLakeBox.y);
    if (lu.x > 0.0 && lu.x < 1.0 && lu.y > 0.0 && lu.y < 1.0) {
      vec4 L = texture2D(uLake, lu);
      if (L.g > 0.5) { float lvl = (floor(L.r * 255.0 + 0.5) * 256.0 + floor(L.b * 255.0 + 0.5)) / 10.0 - 1.0 + uLakeBox.z; if (vCutP.y < lvl + 0.5) discard; }
    }
  }`);
  }

  // the detailed ground right around you, and the hiker for the 3rd person view
  addGround() {
    this.ground = new Ground(this.v, this, { mobile: this.mobile });
    this.group.add(this.ground.group); this.ground.setGlow(this.glowK ?? 0.5);
    this.hiker = makeHiker(); this.group.add(this.hiker);
    return this.ground;
  }
  // ground height (world y) at world (x,z): the detailed patch where there is one, else the terrain
  groundY(x, z) {
    const v = this.v, h = this.ground?.heightAt(x, z);
    return h ?? v.hAt((x + v.Wm / 2) / v.grid.cellM, (z + v.Dm / 2) / v.grid.cellM);
  }
  // trees inside the patch sit on its ground
  fitTrees() {
    const t = this.trees, xz = this.treeXZ; if (!t || !xz) return;
    const m = new THREE.Matrix4();
    for (let i = 0; i < xz.length / 2; i++) {
      const x = xz[i * 2], z = xz[i * 2 + 1];
      t.getMatrixAt(i, m); m.elements[13] = this.groundY(x, z) - 0.6; t.setMatrixAt(i, m);
    }
    t.instanceMatrix.needsUpdate = true;
  }

  // Trees: wherever the satellite photo is forest-green, within `radius` metres of (c,r).
  // img: the satellite canvas covering the detailed grid exactly.
  setTrees(img, c0, r0, radius = 1200) {
    if (this.trees) { this.group.remove(this.trees); this.trees.geometry.dispose(); this.trees = null; }
    const v = this.v, g = v.grid; if (!img) return 0;
    const sx = img.width / ((g.gw - 1) * g.cellM), sy = img.height / ((g.gh - 1) * g.cellM);   // pixels per metre
    const x0 = c0 * g.cellM, y0 = r0 * g.cellM;
    const px0 = Math.max(0, Math.floor((x0 - radius) * sx)), py0 = Math.max(0, Math.floor((y0 - radius) * sy));
    const px1 = Math.min(img.width, Math.ceil((x0 + radius) * sx)), py1 = Math.min(img.height, Math.ceil((y0 + radius) * sy));
    if (px1 <= px0 || py1 <= py0) return 0;
    const data = img.getContext('2d', { willReadFrequently: true }).getImageData(px0, py0, px1 - px0, py1 - py0).data, W = px1 - px0;
    const step = this.mobile ? 10 : 6.5, max = this.mobile ? 18000 : 70000;
    const spots = [];
    let seed = 12345; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let y = y0 - radius; y < y0 + radius; y += step) for (let x = x0 - radius; x < x0 + radius; x += step) {
      const jx = x + (rnd() - 0.5) * step, jy = y + (rnd() - 0.5) * step;
      const dd = Math.hypot(jx - x0, jy - y0);
      if (dd > radius || dd < 25) continue;
      const px = Math.floor(jx * sx) - px0, py = Math.floor(jy * sy) - py0;
      if (px < 0 || py < 0 || px >= W || py >= py1 - py0) continue;
      const o = (py * W + px) * 4, R = data[o], G = data[o + 1], B = data[o + 2], sum = R + G + B;
      // forest in BC satellite photos: dark, green-leaning, not blue (water) or grey (rock, snow)
      const forest = sum < 285 && sum > 60 && G >= R * 1.05 && G >= B * 0.98;
      if (!forest) continue;
      // treeline: coastal BC forest thins out from about 1,350 m and stops by about 1,650 m
      const cc = jx / g.cellM, rr = jy / g.cellM, elev = v.hAt(cc, rr) + v.base;
      if (elev > 1650 || (elev > 1350 && rnd() < (elev - 1350) / 300)) continue;
      // thin out towards the edge of the radius, and on gentler-green patches
      if (rnd() > Math.min(1, 1.4 - dd / radius)) continue;
      const c = jx / g.cellM, r = jy / g.cellM;
      const slope = Math.hypot(v.hAt(c + 0.5, r) - v.hAt(c - 0.5, r), v.hAt(c, r + 0.5) - v.hAt(c, r - 0.5)) / g.cellM;
      if (slope > 1.3) continue;                                   // cliffs
      spots.push([jx, jy, c, r, G / (sum + 1)]);
      if (spots.length >= max) break;
    }
    if (!spots.length) return 0;
    // a conifer: two stacked cones, base at the origin
    const a = new THREE.ConeGeometry(0.34, 0.62, 7); a.translate(0, 0.45, 0);
    const b = new THREE.ConeGeometry(0.25, 0.5, 7); b.translate(0, 0.78, 0);
    const trunk = new THREE.CylinderGeometry(0.035, 0.05, 0.2, 5); trunk.translate(0, 0.1, 0);
    const geo = mergeSimple([a, b, trunk], [new THREE.Color(0x24452b), new THREE.Color(0x2d5233), new THREE.Color(0x4a3a2a)]);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x1e3a22 });
    const mesh = new THREE.InstancedMesh(geo, mat, spots.length), xz = this.treeXZ = new Float32Array(spots.length * 2);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
    spots.forEach(([x, y, c, r, gr], i) => {
      const h = 14 + rnd() * 22, w = h * (0.75 + rnd() * 0.35);
      p.set(x - v.Wm / 2, this.groundY(x - v.Wm / 2, y - v.Dm / 2) - 0.6, y - v.Dm / 2);
      xz[i * 2] = x - v.Wm / 2; xz[i * 2 + 1] = y - v.Dm / 2;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6.28);
      s.set(w * 0.42, h, w * 0.42); m.compose(p, q, s); mesh.setMatrixAt(i, m);
      col.setHSL(0.27 + rnd() * 0.08, 0.35 + rnd() * 0.2, 0.75 + rnd() * 0.45 + (gr - 0.36)); mesh.setColorAt(i, col);
    });
    mesh.receiveShadow = true; mesh.castShadow = !this.mobile;
    this.trees = mesh; this.group.add(mesh); this.glow();
    return spots.length;
  }

  // a sharper photo for the ground right around you, laid over the detailed terrain
  setDetail(img, box) {   // box: {c0,r0,c1,r1} in grid coords of the area the photo covers
    if (this.detail) { this.group.remove(this.detail); this.detail.geometry.dispose(); this.detail.material.map?.dispose(); this.detail.material.dispose(); this.detail = null; }
    if (!img) return;
    const v = this.v, g = v.grid;
    const c0 = Math.max(0, Math.floor(box.c0)), r0 = Math.max(0, Math.floor(box.r0)), c1 = Math.min(g.gw - 1, Math.ceil(box.c1)), r1 = Math.min(g.gh - 1, Math.ceil(box.r1));
    const nc = c1 - c0 + 1, nr = r1 - r0 + 1;
    const pos = new Float32Array(nc * nr * 3), uv = new Float32Array(nc * nr * 2), idx = [];
    for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
      const i = r * nc + c, cc = c0 + c, rr = r0 + r;
      pos[i * 3] = cc * g.cellM - v.Wm / 2; pos[i * 3 + 1] = v.hAt(cc, rr); pos[i * 3 + 2] = rr * g.cellM - v.Dm / 2;
      uv[i * 2] = (cc - box.c0) / (box.c1 - box.c0); uv[i * 2 + 1] = 1 - (rr - box.r0) / (box.r1 - box.r0);
    }
    for (let r = 0; r < nr - 1; r++) for (let c = 0; c < nc - 1; c++) { const a = r * nc + c; idx.push(a, a + nc, a + 1, a + 1, a + nc, a + nc + 1); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); geo.setIndex(idx); geo.computeVertexNormals();
    const tex = new THREE.CanvasTexture(img); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = v.R.capabilities.getMaxAnisotropy();
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    // only draw where the photo has pixels (uv inside 0..1), on top of the normal ground
    const mat = new THREE.MeshLambertMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    mat.onBeforeCompile = sh => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n if (vMapUv.x < 0.0 || vMapUv.x > 1.0 || vMapUv.y < 0.0 || vMapUv.y > 1.0) discard;');
    };
    this.detail = new THREE.Mesh(geo, mat); this.detail.receiveShadow = true; this.glow();
    this.group.add(this.detail);
  }

  // satellite photos (detailed and distant) let the sea tell real water from low farmland
  setImages(near, far) { this.imgs = { near, far }; this.buildSea(); }

  // The sea is one big plane just above sea level, but low land (deltas, dyked farmland, river
  // flats) sits at about the same height and would be flooded. So the plane gets a mask: water
  // only where the ground is at sea level AND the photo looks like water (or OSM maps water there).
  buildSea() {
    this.waterMeshes = (this.waterMeshes || []).filter(m => m !== this.sea);
    if (this.sea) { this.group.remove(this.sea); this.sea.geometry.dispose(); this.sea.material.dispose(); this.seaMask?.dispose(); this.sea = null; }
    const v = this.v, g = v.grid, fg = v.far?.userData.grid;
    const lowNear = g.minElev <= 1.5, lowFar = fg ? (fg.minElev ?? fg.elev.reduce((a, b) => Math.min(a, b), Infinity)) : Infinity;
    this.cutU.uSeaBox.value.w = 0;
    if (!lowNear && !(lowFar <= 1.5)) return;
    // the mask covers the distant grid (or the detailed one if that's all there is), centred on the origin
    const box = fg ? { W: (fg.gw - 1) * fg.cellM, D: (fg.gh - 1) * fg.cellM } : { W: v.Wm, D: v.Dm };
    const N = this.mobile ? 512 : 900, cv = document.createElement('canvas'); cv.width = cv.height = N;
    const ctx = cv.getContext('2d'), out = ctx.createImageData(N, N), o = out.data;
    const pix = img => { if (!img) return null; const c = img.getContext ? img : null; if (!c) return null;
      try { return { w: img.width, h: img.height, d: c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, img.width, img.height).data }; } catch { return null; } };
    const P = { near: pix(this.imgs?.near), far: pix(this.imgs?.far) };
    const hx = v.Wm / 2, hz = v.Dm / 2;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = (i + 0.5) / N * box.W - box.W / 2, z = (j + 0.5) / N * box.D - box.D / 2;
      const inNear = Math.abs(x) < hx && Math.abs(z) < hz;
      let elev, img, u, w;
      if (inNear) { elev = v.hAt((x + hx) / g.cellM, (z + hz) / g.cellM) + v.base; img = P.near; u = (x + hx) / v.Wm; w = (z + hz) / v.Dm; }
      else if (fg) { const c = (x + box.W / 2) / fg.cellM, r = (z + box.D / 2) / fg.cellM; elev = sampleGrid(fg, c, r); img = P.far; u = (x + box.W / 2) / box.W; w = (z + box.D / 2) / box.D; }
      else continue;
      let sea = elev <= 1.5;
      if (sea && img) {
        const k = (Math.min(img.h - 1, (w * img.h) | 0) * img.w + Math.min(img.w - 1, (u * img.w) | 0)) * 4;
        const R = img.d[k], G = img.d[k + 1], B = img.d[k + 2];
        if (img.d[k + 3] < 128) sea = elev < -1;     // a hole in the photo: only clearly below sea level (sea floor data)
        else sea = (B >= G * 0.85 && B > R * 1.05 && R + G + B < 420) || R + G + B < 70;
      } else if (sea) sea = elev < -1;            // no photo yet: only the sea floor, not low farmland
      o[(j * N + i) * 4 + 1] = sea ? 255 : 0; o[(j * N + i) * 4 + 3] = 255;
    }
    ctx.putImageData(out, 0, 0);
    // water OSM maps at sea level (river mouths, tidal channels) counts as sea
    const sx = N / box.W, sz = N / box.D;
    ctx.fillStyle = '#0f0';
    for (const ring of this.lakes || []) {
      if (ring.length < 4) continue;
      const lvl = Math.min(...ring.map(([c, r]) => v.hAt(c, r))) + v.base; if (lvl > 3) continue;
      ctx.beginPath(); ring.forEach(([c, r], n) => { const X = (c * g.cellM - hx + box.W / 2) * sx, Z = (r * g.cellM - hz + box.D / 2) * sz; n ? ctx.lineTo(X, Z) : ctx.moveTo(X, Z); }); ctx.fill();
    }
    // soften the edges, and drop single stray pixels
    const sm = document.createElement('canvas'); sm.width = sm.height = N;
    const c2 = sm.getContext('2d'); c2.filter = 'blur(1.2px)'; c2.drawImage(cv, 0, 0);
    this.seaMask = new THREE.CanvasTexture(sm); this.seaMask.channel = 1;
    this.seaMask.wrapS = this.seaMask.wrapT = THREE.ClampToEdgeWrapping;   // beyond the map: same as its edge
    const mat = this.waterMat.clone(); mat.alphaMap = this.seaMask; mat.alphaTest = 0.5; mat.envMap = this.waterMat.envMap;
    const geo = new THREE.PlaneGeometry(160000, 160000); geo.rotateX(-Math.PI / 2);
    const p = geo.attributes.position, uv1 = new Float32Array(p.count * 2);
    for (let n = 0; n < p.count; n++) { uv1[n * 2] = (p.getX(n) + box.W / 2) / box.W; uv1[n * 2 + 1] = 1 - (p.getZ(n) + box.D / 2) / box.D; }
    geo.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
    mat.depthWrite = false;
    this.sea = new THREE.Mesh(geo, mat); this.sea.position.y = -v.base + 0.6; this.sea.receiveShadow = true; this.sea.renderOrder = -1;
    this.cutU.uSea.value = this.seaMask; this.cutU.uSeaBox.value.set(box.W, box.D, -v.base + 3, 1);
    this.group.add(this.sea); this.waterMeshes.push(this.sea);
  }

  update() {
    const t = (performance.now() - this.t0) / 1000;
    this.sky.position.copy(this.v.cam.position);
    this.normals.offset.set(t * 0.004, t * 0.0027);
    this.waterMat.normalMap.repeat.set(1, 1);
    // ripples tile every ~60 m on the water
    for (const m of this.waterMeshes || []) if (!m.userData.uvSet) { setWorldUV(m, 60); m.userData.uvSet = true; }
  }

  dispose() {
    const v = this.v, R = v.R;
    clearTimeout(this.envT);
    v.scene.remove(this.sky); this.sky.geometry.dispose(); this.sky.material.dispose();
    v.world.remove(this.group);
    this.trees?.geometry.dispose(); this.detail?.geometry.dispose(); this.ground?.dispose();
    this.hiker?.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    for (const m of this.waterMeshes || []) m.geometry.dispose();
    this.sea?.material.dispose(); this.seaMask?.dispose(); this.lakeMat.dispose(); this.lakeTex?.dispose();
    for (const m of [v.terrain, v.far]) if (m?.material?.userData.cut) { m.material.onBeforeCompile = () => {}; m.material.customProgramCacheKey = () => ''; m.material.userData.cut = false; m.material.needsUpdate = true; }
    this.waterMat.dispose(); this.normals.dispose(); this.env?.dispose(); this.pmrem.dispose();
    R.toneMapping = this.prev.tone; R.toneMappingExposure = this.prev.exp;
    v.scene.background = this.prev.bg; v.scene.fog = null;
    v.sun.castShadow = false; v.sun.color.set(0xfff4e0); v.sun.intensity = 1.7;
    for (const m of [v.terrain, v.far]) { const mat = m?.material; if (mat?.emissiveMap) { mat.emissiveMap = null; mat.emissive.set(0); mat.needsUpdate = true; } }
    if (this.hemi) { this.hemi.intensity = 1.0; this.hemi.color.set(0xffffff); this.hemi.groundColor.set(0x445544); }
  }
}

// water ripples: uv from world x/z so the pattern has the same size everywhere
function setWorldUV(mesh, size) {
  const g = mesh.geometry, p = g.attributes.position, uv = new Float32Array(p.count * 2);
  mesh.updateMatrixWorld(); const w = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { w.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld); uv[i * 2] = w.x / size; uv[i * 2 + 1] = w.z / size; }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

// merge a few small non-indexed geometries, each with one colour
function mergeSimple(geos, colors) {
  const pos = [], nor = [], col = [];
  geos.forEach((g0, k) => {
    const g = g0.index ? g0.toNonIndexed() : g0;
    pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array);
    for (let i = 0; i < g.attributes.position.count; i++) col.push(colors[k].r, colors[k].g, colors[k].b);
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return out;
}

function sampleGrid(f, c, r) {
  const cc = Math.min(Math.max(c, 0), f.gw - 1.001), rr = Math.min(Math.max(r, 0), f.gh - 1.001), c0 = cc | 0, r0 = rr | 0, a = cc - c0, b = rr - r0, i = r0 * f.gw + c0;
  return (f.elev[i] * (1 - a) + f.elev[i + 1] * a) * (1 - b) + (f.elev[i + f.gw] * (1 - a) + f.elev[i + f.gw + 1] * a) * b;
}
