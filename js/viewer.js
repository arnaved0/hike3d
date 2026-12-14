import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export class Viewer {
  constructor(el, labelEl) {
    this.el = el; this.labelEl = labelEl;
    const R = this.R = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    R.setPixelRatio(Math.min(devicePixelRatio, 2));
    R.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(R.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xc9d6de);
    this.cam = new THREE.PerspectiveCamera(42, 1, 1, 1e6);
    this.ctl = new OrbitControls(this.cam, R.domElement);
    this.ctl.enableDamping = true; this.ctl.maxPolarAngle = Math.PI * 0.495;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445544, 1.0));
    this.sun = new THREE.DirectionalLight(0xfff4e0, 1.7); this.scene.add(this.sun);
    this.under = new THREE.DirectionalLight(0xffffff, 0); this.under.position.set(0.3, -1, 0.4); this.scene.add(this.under);   // lights the underside in print preview
    this.world = new THREE.Group(); this.scene.add(this.world);       // terrain view (metres)
    this.print = new THREE.Group(); this.scene.add(this.print);       // print preview (mm)
    this.trailGroup = new THREE.Group(); this.world.add(this.trailGroup);
    this.labels = []; this.exag = 1.5; this.mode = 'world';
    this.ray = new THREE.Raycaster(); this.frame = 0;
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    const loop = () => { if (this.mode !== 'eye') this.ctl.update(); this.onFrame?.(); this.R.render(this.scene, this.cam); this.drawLabels(); this.frame++; };
    this.bindPointer();
    R.setAnimationLoop(loop);
  }
  resize() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    this.R.setSize(w, h); this.cam.aspect = w / h; this.cam.updateProjectionMatrix();
  }
  clearGroup(g) { for (const c of [...g.children]) { if (c === this.trailGroup) continue; g.remove(c); c.geometry?.dispose(); if (c.material) { c.material.map?.dispose(); c.material.dispose(); } } }

  // grid: {gw,gh,elev,cellM}; look: 'satellite'|'relief'|'plain'; imagery: canvas|null
  setTerrain(grid, look, imagery, exag, refit = true, { skirt = true } = {}) {
    this.clearGroup(this.world); this.clearGroup(this.trailGroup); this.far = null;
    this.grid = grid; this.exag = exag;
    const { gw, gh, elev, cellM } = grid;
    this.Wm = (gw - 1) * cellM; this.Dm = (gh - 1) * cellM;
    this.base = Math.max(0, grid.minElev);
    const g = new THREE.PlaneGeometry(this.Wm, this.Dm, gw - 1, gh - 1); g.rotateX(-Math.PI / 2);
    const P = g.attributes.position;
    for (let i = 0; i < P.count; i++) P.setY(i, Math.max(elev[i], 0) - this.base);
    g.computeVertexNormals();
    let mat;
    if (look === 'satellite' && imagery) {
      const tex = new THREE.CanvasTexture(imagery); tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this.R.capabilities.getMaxAnisotropy();
      mat = new THREE.MeshLambertMaterial({ map: tex });
    } else if (look === 'plain') {
      mat = new THREE.MeshStandardMaterial({ color: 0xd8d6cf, roughness: 0.9 });
    } else {
      const col = new Float32Array(P.count * 3), c = new THREE.Color();
      const span = Math.max(1, grid.maxElev - Math.max(0, grid.minElev));
      for (let i = 0; i < P.count; i++) {
        const e = elev[i];
        if (e <= 0.5) c.setRGB(0.55, 0.7, 0.82); else {
          const t = (e - Math.max(0, grid.minElev)) / span;
          c.setHSL(0.30 - 0.22 * t, 0.35 - 0.2 * t, 0.36 + 0.5 * t * t);
        }
        col.set([c.r, c.g, c.b], i * 3);
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    }
    this.terrain = new THREE.Mesh(g, mat); this.world.add(this.terrain);
    this.look = look;
    if (!skirt) { this.setExag(exag); if (refit) this.fit(); return; }
    // side walls that follow the terrain edge, plus a bottom; no top face under the
    // terrain, so flat water at sea level can't flicker against it
    const skirtH = (grid.maxElev - this.base) * 0.04 + this.Wm * 0.01;
    const edge = [];
    for (let c = 0; c < gw; c++) edge.push(c);                                   // north, west->east
    for (let r = 1; r < gh; r++) edge.push(r * gw + gw - 1);                     // east, north->south
    for (let c = gw - 2; c >= 0; c--) edge.push((gh - 1) * gw + c);              // south, east->west
    for (let r = gh - 2; r >= 0; r--) edge.push(r * gw);                         // west, south->north
    const wp = [], P2 = g.attributes.position;
    for (let k = 0; k < edge.length - 1; k++) {
      const a = edge[k], b = edge[k + 1];
      const ax = P2.getX(a), az = P2.getZ(a), ay = P2.getY(a), bx = P2.getX(b), bz = P2.getZ(b), by = P2.getY(b);
      wp.push(ax, ay, az, ax, -skirtH, az, bx, by, bz, bx, by, bz, ax, -skirtH, az, bx, -skirtH, bz);
    }
    const hw = this.Wm / 2, hd = this.Dm / 2;
    wp.push(-hw, -skirtH, -hd, hw, -skirtH, -hd, hw, -skirtH, hd, -hw, -skirtH, -hd, hw, -skirtH, hd, -hw, -skirtH, hd);
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(wp, 3)); sg.computeVertexNormals();
    this.world.add(new THREE.Mesh(sg, new THREE.MeshLambertMaterial({ color: 0x5b4c40, side: THREE.DoubleSide })));
    this.setExag(exag);
    this.sun.position.set(-this.Wm, this.Wm * 1.2, -this.Dm * 0.6);
    this.showWorld(); if (refit) this.fit();
  }
  hAt(c, r) {
    const { gw, gh, elev } = this.grid;
    c = Math.min(Math.max(c, 0), gw - 1.001); r = Math.min(Math.max(r, 0), gh - 1.001);
    const c0 = c | 0, r0 = r | 0, fc = c - c0, fr = r - r0, i = r0 * gw + c0;
    const e = j => Math.max(elev[j], 0);
    return e(i) * (1 - fc) * (1 - fr) + e(i + 1) * fc * (1 - fr) + e(i + gw) * (1 - fc) * fr + e(i + gw + 1) * fc * fr - this.base;
  }
  pos(c, r, lift = 0) {
    return new THREE.Vector3(c * this.grid.cellM - this.Wm / 2, this.hAt(c, r) + lift, r * this.grid.cellM - this.Dm / 2);
  }
  // trails: [{lines: [[[col,row],...]], color}]
  setTrails(trails, radM, liftM) {
    this.clearGroup(this.trailGroup);
    if (!this.grid) return;
    const rad = radM || Math.max(this.Wm, this.Dm) / 900, lift = liftM ?? rad * 1.5;
    for (const t of trails) for (const line of t.lines) {
      if (line.length < 2) continue;
      // resample to ~ half a cell so the tube hugs the ground
      const pts = [];
      for (let i = 0; i < line.length - 1; i++) {
        const [a, b] = [line[i], line[i + 1]], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2));
        for (let k = 0; k < n; k++) pts.push(this.pos(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, lift));
      }
      const l = line[line.length - 1]; pts.push(this.pos(l[0], l[1], lift));
      if (pts.length < 2) continue;
      const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0);
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.min(pts.length * 2, 6000), rad, 6, false), new THREE.MeshBasicMaterial({ color: t.color }));
      this.trailGroup.add(mesh);
    }
  }
  setExag(v) { this.exag = v; this.world.scale.y = v; }
  // labels: [{text, sub, col, row, cls}]
  setLabels(list) {
    this.labelEl.innerHTML = ''; this.labels = [];
    if (!this.grid) return;
    for (const L of list) {
      const d = document.createElement('div'); d.className = 'lab ' + (L.cls || '');
      d.textContent = L.text; if (L.sub) { const s = document.createElement('small'); s.textContent = ' ' + L.sub; d.append(s); }
      this.labelEl.append(d); this.labels.push({ d, p: L.xyz ? new THREE.Vector3(...L.xyz) : this.pos(L.col, L.row, L.lift || 0) });
    }
  }
  drawLabels() {
    const show = (this.mode === 'world' || this.mode === 'eye') && this.showLabels !== false;
    const w = this.el.clientWidth, h = this.el.clientHeight, v = new THREE.Vector3();
    const placed = [];
    const order = this.labels.slice().sort((a, b) => b.d.classList.contains('hi') - a.d.classList.contains('hi'));
    for (const L of order) {
      if (!show) { L.d.style.display = 'none'; continue; }
      v.copy(L.p); v.y *= this.exag;
      if (this.frame % 8 === 0 && this.terrain) {
        const dir = v.clone().sub(this.cam.position); const dist = dir.length();
        this.ray.set(this.cam.position, dir.normalize()); this.ray.far = dist - Math.max(dist * 0.01, this.mode === 'eye' ? 40 : 0);
        const near = this.mode === 'eye' ? 60 : 0;   // at eye level, ignore the ground right around you
        L.hid = this.ray.intersectObjects(this.far ? [this.terrain, this.far] : [this.terrain]).some(h => h.distance > near);
      }
      v.project(this.cam);
      if (L.hid || v.z > 1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) { L.d.style.display = 'none'; continue; }
      const x = (v.x + 1) / 2 * w, y = (1 - v.y) / 2 * h, bw = (L.bw || 120) / 2 + 4;
      if (placed.some(p => Math.abs(p[0] - x) < p[2] + bw && Math.abs(p[1] - y) < 20)) { L.d.style.display = 'none'; continue; }
      placed.push([x, y, bw]);
      L.d.style.display = '';
      L.d.style.transform = `translate(${x}px,${y}px) translate(-50%,-100%)`;
      if (!L.bw) L.bw = L.d.offsetWidth;
    }
  }
  fit(top) {
    if (this.mode === 'world' && !this.grid) return;
    const W = this.mode === 'world' ? this.Wm : this.pW, D = this.mode === 'world' ? this.Dm : this.pD;
    const S = Math.max(W, D) || 1000;
    const H = this.mode === 'world' ? (this.grid.maxElev - this.base) * this.exag : this.pH;
    const v = this.cam.fov * Math.PI / 180, hf = 2 * Math.atan(Math.tan(v / 2) * this.cam.aspect);
    const half = Math.min(v, hf) / 2, dist = (S * 0.72) / Math.tan(half);
    this.ctl.target.set(0, H * 0.3, 0);
    const dir = top ? new THREE.Vector3(0, 1, 0.001) : new THREE.Vector3(-0.45, 0.62, 0.65).normalize();
    this.cam.position.copy(this.ctl.target).addScaledVector(dir, dist);
    this.cam.near = S / 300; this.cam.far = S * 12; this.cam.updateProjectionMatrix();
    this.ctl.maxDistance = Math.min(dist * 3, S * 8); this.ctl.minDistance = S * 0.03;
    this.ctl.update();
  }
  showWorld() { this.mode = 'world'; this.world.visible = true; this.print.visible = false; this.ctl.maxPolarAngle = Math.PI * 0.495; this.under.intensity = 0; this.ctl.update(); }
  // parts: [{V,T,color,role}] in mm; explode: mm to lift trail
  showPrint(parts, explode = 0, dir = -1) {
    this.clearGroup(this.print);
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity, maxz = 0;
    for (const p of parts) for (let i = 0; i < p.V.length; i += 3) { minx = Math.min(minx, p.V[i]); maxx = Math.max(maxx, p.V[i]); miny = Math.min(miny, p.V[i + 1]); maxy = Math.max(maxy, p.V[i + 1]); maxz = Math.max(maxz, p.V[i + 2]); }
    this.pW = maxx - minx; this.pD = maxy - miny; this.pH = maxz;
    const cx = (minx + maxx) / 2, cy = (miny + maxy) / 2;
    this.printMeshes = [];
    for (const p of parts) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p.V, 3)); g.setIndex(new THREE.BufferAttribute(p.T, 1));
      g.translate(-cx, -cy, 0); g.rotateX(-Math.PI / 2);
      const ng = g.toNonIndexed(); ng.computeVertexNormals();
      const m = new THREE.Mesh(ng, new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.75, metalness: 0.0, flatShading: false }));
      m.userData.role = p.role; this.print.add(m); this.printMeshes.push(m);
      g.dispose();
    }
    this.setExplode(explode, dir);
    const was = this.mode; this.mode = 'print'; this.world.visible = false; this.print.visible = true;
    this.ctl.maxPolarAngle = Math.PI;      // print preview: turn all the way round to see the underside
    this.under.intensity = 1.1;
    this.sun.position.set(-this.pW, this.pW * 1.4, -this.pD * 0.4);
    if (was !== 'print') this.fit();
  }
  setExplode(mm, dir = -1) { this.exDir = dir; for (const m of this.printMeshes || []) m.position.y = m.userData.role === 'trail' ? dir * mm : 0; }

  /* ---------- far terrain (for the view from a spot) ----------
     Another grid centred on the same point, much bigger and coarser. A hole is left where the
     detailed terrain is, so the two don't overlap. */
  setFar(far, imagery) {
    const { gw, gh, elev, cellM } = far;
    const W = (gw - 1) * cellM, D = (gh - 1) * cellM, inX = this.Wm / 2 - cellM, inZ = this.Dm / 2 - cellM;
    const pos = new Float32Array(gw * gh * 3), uv = new Float32Array(gw * gh * 2), idx = [];
    for (let r = 0; r < gh; r++) for (let c = 0; c < gw; c++) {
      const i = r * gw + c;
      pos[i * 3] = c * cellM - W / 2; pos[i * 3 + 1] = Math.max(elev[i], 0) - this.base - 2; pos[i * 3 + 2] = r * cellM - D / 2;
      uv[i * 2] = c / (gw - 1); uv[i * 2 + 1] = 1 - r / (gh - 1);
    }
    for (let r = 0; r < gh - 1; r++) for (let c = 0; c < gw - 1; c++) {
      const x0 = c * cellM - W / 2, z0 = r * cellM - D / 2;
      if (x0 > -inX && x0 + cellM < inX && z0 > -inZ && z0 + cellM < inZ) continue;   // covered by the detailed terrain
      const a = r * gw + c; idx.push(a, a + gw, a + 1, a + 1, a + gw, a + gw + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(idx);
    g.computeVertexNormals();
    let mat;
    if (imagery && this.look === 'satellite') { const t = new THREE.CanvasTexture(imagery); t.colorSpace = THREE.SRGBColorSpace; mat = new THREE.MeshLambertMaterial({ map: t }); }
    else mat = new THREE.MeshLambertMaterial({ color: 0x9aa58a });
    this.far = new THREE.Mesh(g, mat); this.far.userData.grid = far; this.world.add(this.far);
  }
  // world position (metres, true scale) of a point given in the far grid's coordinates
  farXYZ(c, r, lift = 0) {
    const f = this.far.userData.grid, { gw, gh, elev, cellM } = f;
    const cc = Math.min(Math.max(c, 0), gw - 1.001), rr = Math.min(Math.max(r, 0), gh - 1.001), c0 = cc | 0, r0 = rr | 0, a = cc - c0, b = rr - r0, i = r0 * gw + c0;
    const e = j => Math.max(elev[j], 0);
    const h = e(i) * (1 - a) * (1 - b) + e(i + 1) * a * (1 - b) + e(i + gw) * (1 - a) * b + e(i + gw + 1) * a * b;
    return [c * cellM - (gw - 1) * cellM / 2, h - this.base + lift, r * cellM - (gh - 1) * cellM / 2];
  }

  /* ---------- the view from a spot: eye height, look around ---------- */
  enterEye(c, r, yaw = 0) {
    this.mode = 'eye'; this.ctl.enabled = false;
    this.eye = { yaw, pitch: -2 * Math.PI / 180, fov: 60 };
    if (!this.scene.fog) this.scene.fog = new THREE.Fog(0xc9d8e4, 4000, 90000);
    this.cam.near = 0.5; this.cam.far = 150000;
    this.placeEye(c, r);
  }
  placeEye(c, r) {
    this.eyeAt = [c, r];
    this.beforePlace?.(c, r);
    const p = this.pos(c, r), G = (x, z) => this.groundAt ? this.groundAt(x, z) : this.hAt((x + this.Wm / 2) / this.grid.cellM, (z + this.Dm / 2) / this.grid.cellM);
    // eye height above the highest ground right around you, so a nearby hump doesn't block the view
    const d = this.groundAt ? 1.5 : 0.7 * this.grid.cellM;
    let top = -Infinity; for (const dx of [-d, 0, d]) for (const dz of [-d, 0, d]) top = Math.max(top, G(p.x + dx, p.z + dz));
    this.eyeFeet = new THREE.Vector3(p.x, G(p.x, p.z), p.z);
    this.eyeHead = top + 1.7;
    this.applyLook();
    this.onMove?.(c, r);
  }
  // 1st person: the camera is your eyes. 3rd person: it follows behind and above you
  applyLook() {
    const { yaw, pitch, fov, third, dist = 7 } = this.eye, cp = Math.cos(pitch);
    const dir = new THREE.Vector3(Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
    const f = this.eyeFeet;
    if (third && f) {
      const target = f.clone(); target.y += 1.4;
      const cam = target.clone().addScaledVector(dir, -dist);
      const g = this.groundAt ? this.groundAt(cam.x, cam.z) : this.hAt((cam.x + this.Wm / 2) / this.grid.cellM, (cam.z + this.Dm / 2) / this.grid.cellM);
      cam.y = Math.max(cam.y, g + 0.5);
      this.cam.position.copy(cam);
      this.cam.fov = fov; this.cam.updateProjectionMatrix();
      this.cam.lookAt(target.x + dir.x * 2, target.y + 0.3 + dir.y * 2, target.z + dir.z * 2);
    } else {
      if (f) this.cam.position.set(f.x, this.eyeHead, f.z);
      this.cam.fov = fov; this.cam.updateProjectionMatrix(); this.cam.lookAt(this.cam.position.clone().add(dir));
    }
    if (this.hiker) {
      this.hiker.visible = !!third && !!f;
      if (f) { this.hiker.position.copy(f); this.hiker.rotation.y = -yaw; }
    }
    this.onLook?.(yaw, fov);
  }
  setThird(on) {
    if (!this.eye) return;
    this.eye.third = on;
    this.eye.pitch = on ? -0.32 : -0.03;
    this.applyLook();
  }
  exitEye() {
    this.mode = 'world'; this.ctl.enabled = true; this.scene.fog = null;
    this.scene.background = new THREE.Color(0xc9d6de); this.cam.fov = 42; this.cam.updateProjectionMatrix();
  }
  // walk forward/back along the view direction (metres), staying on the detailed terrain
  walk(m) {
    const { yaw } = this.eye, [c, r] = this.eyeAt, cell = this.grid.cellM;
    const nc = Math.min(Math.max(c + Math.sin(yaw) * m / cell, 0), this.grid.gw - 1), nr = Math.min(Math.max(r - Math.cos(yaw) * m / cell, 0), this.grid.gh - 1);
    this.placeEye(nc, nr);
  }
  // where on the terrain a screen point lands -> grid [col,row], or null
  pickAt(clientX, clientY) {
    const rect = this.R.domElement.getBoundingClientRect();
    const v = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(v, this.cam); this.ray.far = Infinity;
    const hit = this.ray.intersectObject(this.terrain)[0];
    if (!hit) return null;
    const p = hit.point;          // the terrain group is scaled in y only, so x/z are true metres
    return [(p.x + this.Wm / 2) / this.grid.cellM, (p.z + this.Dm / 2) / this.grid.cellM];
  }
  bindPointer() {
    const el = this.R.domElement, pts = new Map();
    let down = null, pinch = null;
    el.addEventListener('pointerdown', e => {
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      down = { x: e.clientX, y: e.clientY, moved: false, yaw: this.eye?.yaw, pitch: this.eye?.pitch };
      if (pts.size === 2 && this.mode === 'eye') { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), fov: this.eye.fov, dist: this.eye.dist ?? 7 }; }
      if (this.mode === 'eye') el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (Math.hypot(dx, dy) > 6) down.moved = true;
      if (this.mode !== 'eye') return;
      if (pinch && pts.size === 2) {
        const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (this.eye.third) this.eye.dist = Math.min(60, Math.max(2.5, pinch.dist * pinch.d / d));
        else this.eye.fov = Math.min(90, Math.max(12, pinch.fov * pinch.d / d));
        this.applyLook(); return;
      }
      // drag the view like a photo: drag right turns left
      const k = (this.eye.fov / 60) * 0.0045;
      this.eye.yaw = down.yaw - dx * k;
      this.eye.pitch = Math.max(-1.3, Math.min(this.eye.third ? 0.45 : 1.3, down.pitch + dy * k));
      this.applyLook();
    });
    const up = e => {
      const was = down; pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
      if (pts.size === 0) down = null;
      if (!was || was.moved) return;
      // a tap: walk there (in the view) or pick the spot (when picking)
      const at = (this.mode === 'eye' || this.pickMode) ? this.pickAt(e.clientX, e.clientY) : null;
      if (!at) return;
      if (this.mode === 'eye') this.placeEye(at[0], at[1]); else this.onPick?.(at[0], at[1]);
    };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', e => { pts.delete(e.pointerId); down = null; pinch = null; });
    el.addEventListener('wheel', e => { if (this.mode !== 'eye') return; e.preventDefault(); const k = e.deltaY > 0 ? 1.08 : 0.92;
      if (this.eye.third) this.eye.dist = Math.min(60, Math.max(2.5, (this.eye.dist ?? 7) * k)); else this.eye.fov = Math.min(90, Math.max(12, this.eye.fov * k));
      this.applyLook(); }, { passive: false });
    addEventListener('keydown', e => {
      if (this.mode !== 'eye' || /input|select|textarea/i.test(e.target.tagName)) return;
      const step = { ArrowLeft: -0.08, ArrowRight: 0.08 }[e.key];
      if (step) { this.eye.yaw += step; this.applyLook(); e.preventDefault(); }
      if (e.key === 'ArrowUp' || e.key === 'w') { this.walk(this.eye.third ? 8 : 30); e.preventDefault(); }
      if (e.key === 'ArrowDown' || e.key === 's') { this.walk(this.eye.third ? -8 : -30); e.preventDefault(); }
    });
  }
  snapshot() { return this.R.domElement.toDataURL('image/jpeg', 0.85); }
}
