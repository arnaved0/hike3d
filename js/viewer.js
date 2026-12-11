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
    const loop = () => { this.ctl.update(); this.R.render(this.scene, this.cam); this.drawLabels(); this.frame++; };
    R.setAnimationLoop(loop);
  }
  resize() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    this.R.setSize(w, h); this.cam.aspect = w / h; this.cam.updateProjectionMatrix();
  }
  clearGroup(g) { for (const c of [...g.children]) { if (c === this.trailGroup) continue; g.remove(c); c.geometry?.dispose(); if (c.material) { c.material.map?.dispose(); c.material.dispose(); } } }

  // grid: {gw,gh,elev,cellM}; look: 'satellite'|'relief'|'plain'; imagery: canvas|null
  setTerrain(grid, look, imagery, exag, refit = true) {
    this.clearGroup(this.world); this.clearGroup(this.trailGroup);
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
  setTrails(trails) {
    this.clearGroup(this.trailGroup);
    if (!this.grid) return;
    const rad = Math.max(this.Wm, this.Dm) / 900;
    for (const t of trails) for (const line of t.lines) {
      if (line.length < 2) continue;
      // resample to ~ half a cell so the tube hugs the ground
      const pts = [];
      for (let i = 0; i < line.length - 1; i++) {
        const [a, b] = [line[i], line[i + 1]], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2));
        for (let k = 0; k < n; k++) pts.push(this.pos(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, rad * 1.5));
      }
      const l = line[line.length - 1]; pts.push(this.pos(l[0], l[1], rad * 1.5));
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
      this.labelEl.append(d); this.labels.push({ d, p: this.pos(L.col, L.row, 0) });
    }
  }
  drawLabels() {
    const show = this.mode === 'world' && this.showLabels !== false;
    const w = this.el.clientWidth, h = this.el.clientHeight, v = new THREE.Vector3();
    const placed = [];
    const order = this.labels.slice().sort((a, b) => b.d.classList.contains('hi') - a.d.classList.contains('hi'));
    for (const L of order) {
      if (!show) { L.d.style.display = 'none'; continue; }
      v.copy(L.p); v.y *= this.exag;
      if (this.frame % 8 === 0 && this.terrain) {
        const dir = v.clone().sub(this.cam.position); const dist = dir.length();
        this.ray.set(this.cam.position, dir.normalize()); this.ray.far = dist - dist * 0.01;
        L.hid = this.ray.intersectObject(this.terrain).length > 0;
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
  snapshot() { return this.R.domElement.toDataURL('image/jpeg', 0.85); }
}
