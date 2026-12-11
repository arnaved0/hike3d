// File writers. Each part: { name, color: '#rrggbb', V: Float32Array xyz, T: Uint32Array }
import { zipSync, strToU8 } from '../vendor/fflate/browser.js';

export function stl(part) {
  const { V, T } = part, nt = T.length / 3;
  const buf = new ArrayBuffer(84 + nt * 50), dv = new DataView(buf);
  const head = 'Hike3D ' + part.name;
  for (let i = 0; i < Math.min(80, head.length); i++) dv.setUint8(i, head.charCodeAt(i));
  dv.setUint32(80, nt, true);
  let o = 84;
  for (let t = 0; t < nt; t++) {
    const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
    const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2];
    const vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    dv.setFloat32(o, nx / l, true); dv.setFloat32(o + 4, ny / l, true); dv.setFloat32(o + 8, nz / l, true); o += 12;
    for (const k of [a, b, c]) { dv.setFloat32(o, V[k], true); dv.setFloat32(o + 4, V[k + 1], true); dv.setFloat32(o + 8, V[k + 2], true); o += 12; }
    o += 2;
  }
  return new Uint8Array(buf);
}

const f = x => (Math.round(x * 10000) / 10000).toString();

// assembled=true: one object made of parts (multi-colour print); false: separate objects side by side
export function threeMF(parts, assembled, gap = 10) {
  const mats = parts.map(p => `<base name="${p.name}" displaycolor="${p.color.toUpperCase()}FF"/>`).join('');
  let objs = '', comps = '', items = '', xoff = 0;
  parts.forEach((p, i) => {
    const id = i + 2;
    const vs = [], ts = [];
    for (let k = 0; k < p.V.length; k += 3) vs.push(`<vertex x="${f(p.V[k])}" y="${f(p.V[k + 1])}" z="${f(p.V[k + 2])}"/>`);
    for (let k = 0; k < p.T.length; k += 3) ts.push(`<triangle v1="${p.T[k]}" v2="${p.T[k + 1]}" v3="${p.T[k + 2]}"/>`);
    objs += `<object id="${id}" name="${p.name}" type="model" pid="1" pindex="${i}"><mesh><vertices>${vs.join('')}</vertices><triangles>${ts.join('')}</triangles></mesh></object>`;
    if (assembled) comps += `<component objectid="${id}"/>`;
    else {
      let minx = Infinity, maxx = -Infinity;
      for (let k = 0; k < p.V.length; k += 3) { minx = Math.min(minx, p.V[k]); maxx = Math.max(maxx, p.V[k]); }
      const tx = xoff - minx; xoff += (maxx - minx) + gap;
      items += `<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${f(tx)} 0 0"/>`;
    }
  });
  const cid = parts.length + 2;
  if (assembled) { objs += `<object id="${cid}" name="Hike3D model" type="model"><components>${comps}</components></object>`; items = `<item objectid="${cid}"/>`; }
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">Hike3D</metadata><resources><basematerials id="1">${mats}</basematerials>${objs}</resources><build>${items}</build></model>`;
  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': strToU8(model)
  }, { level: 6 });
}

export function zip(files) {
  const o = {};
  for (const [n, d] of Object.entries(files)) o[n] = d;
  return zipSync(o, { level: 6 });
}

// STEP AP214: each part becomes a MANIFOLD_SOLID_BREP of planar triangular faces, coloured.
export function step(parts, name = 'Hike3D model') {
  let id = 0;
  const L = [];
  const e = s => { L.push(`#${++id}=${s};`); return id; };
  const r = x => { const v = Math.round(x * 1e5) / 1e5; return (Number.isInteger(v) ? v.toFixed(1) : v.toString()); };
  const P = (x, y, z) => `(${r(x)},${r(y)},${r(z)})`;

  const appCtx = e(`APPLICATION_CONTEXT('core data for automotive mechanical design processes')`);
  e(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${appCtx})`);
  const pctx = e(`PRODUCT_CONTEXT('',#${appCtx},'mechanical')`);
  const prod = e(`PRODUCT('${name}','${name}','',(#${pctx}))`);
  const pdf = e(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
  const pdctx = e(`PRODUCT_DEFINITION_CONTEXT('part definition',#${appCtx},'design')`);
  const pd = e(`PRODUCT_DEFINITION('design','',#${pdf},#${pdctx})`);
  const pds = e(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
  const lu = e(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))`);
  const au = e(`(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))`);
  const su = e(`(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())`);
  const unc = e(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),#${lu},'distance_accuracy_value','confusion accuracy')`);
  const gctx = e(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lu},#${au},#${su}))REPRESENTATION_CONTEXT('Context3D','3D'))`);
  const origin = e(`CARTESIAN_POINT('',(0.,0.,0.))`);
  const dz = e(`DIRECTION('',(0.,0.,1.))`), dx = e(`DIRECTION('',(1.,0.,0.))`);
  const ax0 = e(`AXIS2_PLACEMENT_3D('',#${origin},#${dz},#${dx})`);

  const solids = [], styled = [];
  for (const part of parts) {
    const { V, T } = part, nv = V.length / 3;
    const vp = new Int32Array(nv), cp = new Int32Array(nv);
    for (let i = 0; i < nv; i++) {
      cp[i] = e(`CARTESIAN_POINT('',${P(V[i * 3], V[i * 3 + 1], V[i * 3 + 2])})`);
      vp[i] = e(`VERTEX_POINT('',#${cp[i]})`);
    }
    const edges = new Map();
    const edge = (a, b) => { // returns [edgeId, sameSense]
      const k = a < b ? a * nv + b : b * nv + a;
      let ed = edges.get(k);
      if (!ed) {
        const lo = Math.min(a, b), hi = Math.max(a, b);
        let ux = V[hi * 3] - V[lo * 3], uy = V[hi * 3 + 1] - V[lo * 3 + 1], uz = V[hi * 3 + 2] - V[lo * 3 + 2];
        const len = Math.hypot(ux, uy, uz) || 1e-9;
        const d = e(`DIRECTION('',${P(ux / len, uy / len, uz / len)})`);
        const vec = e(`VECTOR('',#${d},${r(len)})`);
        const ln = e(`LINE('',#${cp[lo]},#${vec})`);
        ed = [e(`EDGE_CURVE('',#${vp[lo]},#${vp[hi]},#${ln},.T.)`), lo];
        edges.set(k, ed);
      }
      return `ORIENTED_EDGE('',*,*,#${ed[0]},${ed[1] === a ? '.T.' : '.F.'})`;
    };
    const faces = [];
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t], b = T[t + 1], c = T[t + 2];
      const ux = V[b * 3] - V[a * 3], uy = V[b * 3 + 1] - V[a * 3 + 1], uz = V[b * 3 + 2] - V[a * 3 + 2];
      const wx = V[c * 3] - V[a * 3], wy = V[c * 3 + 1] - V[a * 3 + 1], wz = V[c * 3 + 2] - V[a * 3 + 2];
      let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const nl = Math.hypot(nx, ny, nz); if (nl < 1e-12) continue;
      const ul = Math.hypot(ux, uy, uz);
      const nd = e(`DIRECTION('',${P(nx / nl, ny / nl, nz / nl)})`);
      const rd = e(`DIRECTION('',${P(ux / ul, uy / ul, uz / ul)})`);
      const pl = e(`PLANE('',#${e(`AXIS2_PLACEMENT_3D('',#${cp[a]},#${nd},#${rd})`)})`);
      const o1 = e(edge(a, b)), o2 = e(edge(b, c)), o3 = e(edge(c, a));
      const loop = e(`EDGE_LOOP('',(#${o1},#${o2},#${o3}))`);
      const bound = e(`FACE_OUTER_BOUND('',#${loop},.T.)`);
      faces.push(e(`ADVANCED_FACE('',(#${bound}),#${pl},.T.)`));
    }
    const shell = e(`CLOSED_SHELL('',(${faces.map(x => '#' + x).join(',')}))`);
    const solid = e(`MANIFOLD_SOLID_BREP('${part.name}',#${shell})`);
    solids.push(solid);
    const [R, G, B] = [1, 3, 5].map(i => parseInt(part.color.slice(i, i + 2), 16) / 255);
    const col = e(`COLOUR_RGB('${part.name}',${r(R)},${r(G)},${r(B)})`);
    const fill = e(`FILL_AREA_STYLE_COLOUR('',#${col})`);
    const fas = e(`FILL_AREA_STYLE('',(#${fill}))`);
    const ssfa = e(`SURFACE_STYLE_FILL_AREA(#${fas})`);
    const sss = e(`SURFACE_SIDE_STYLE('',(#${ssfa}))`);
    const ssu = e(`SURFACE_STYLE_USAGE(.BOTH.,#${sss})`);
    const psa = e(`PRESENTATION_STYLE_ASSIGNMENT((#${ssu}))`);
    styled.push(e(`STYLED_ITEM('color',(#${psa}),#${solid})`));
  }
  const rep = e(`ADVANCED_BREP_SHAPE_REPRESENTATION('${name}',(#${ax0},${solids.map(x => '#' + x).join(',')}),#${gctx})`);
  e(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep})`);
  e(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styled.map(x => '#' + x).join(',')}),#${gctx})`);
  const now = new Date().toISOString().slice(0, 19);
  const head = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Hike3D terrain model'),'2;1');\nFILE_NAME('${name}.step','${now}',(''),(''),'Hike3D','Hike3D','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n`;
  return strToU8(head + L.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;\n');
}
