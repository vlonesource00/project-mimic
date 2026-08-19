// props.js — geometry construction kit.
// Everything the station is made of: walls with cut-outs, greeble, furniture, machinery.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { A, rand, rnd, rndInt, pick } from './assets.js';

/* ---------------- primitives ---------------- */

// Scale a box's UVs into world space so texel density is constant across the station.
export function uvBox(geo, w, h, d, s = 0.5) {
  const uv = geo.attributes.uv;
  const spans = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    const su = spans[f][0] * s, sv = spans[f][1] * s;
    for (let i = 0; i < 4; i++) {
      const k = f * 4 + i;
      uv.setXY(k, uv.getX(k) * su, uv.getY(k) * sv);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

export function boxGeo(w, h, d, tex = 0.5) {
  return uvBox(new THREE.BoxGeometry(w, h, d), w, h, d, tex);
}

/** Box mesh. opts: {tex, collider, rx,ry,rz, name} */
export function box(w, h, d, mat, x = 0, y = 0, z = 0, opts = {}) {
  const m = new THREE.Mesh(boxGeo(w, h, d, opts.tex ?? 0.5), mat);
  m.position.set(x, y, z);
  if (opts.rx) m.rotation.x = opts.rx;
  if (opts.ry) m.rotation.y = opts.ry;
  if (opts.rz) m.rotation.z = opts.rz;
  if (opts.collider) m.userData.collider = true;
  if (opts.name) m.name = opts.name;
  return m;
}

export function cyl(rt, rb, h, seg, mat, x = 0, y = 0, z = 0, opts = {}) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg, 1, !!opts.open), mat);
  m.position.set(x, y, z);
  if (opts.rx) m.rotation.x = opts.rx;
  if (opts.ry) m.rotation.y = opts.ry;
  if (opts.rz) m.rotation.z = opts.rz;
  if (opts.collider) m.userData.collider = true;
  return m;
}

export function sph(r, mat, x = 0, y = 0, z = 0, seg = 16) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, seg, Math.max(6, seg / 2)), mat);
  m.position.set(x, y, z);
  return m;
}

export function group(...children) {
  const g = new THREE.Group();
  children.forEach(c => c && g.add(c));
  return g;
}

/** Merge a list of {geo, pos:[x,y,z], rot:[x,y,z]} into a single mesh. */
export function mergeParts(parts, mat, collider = false) {
  const geos = parts.map(p => {
    const g = p.geo.clone();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    if (p.rot) q.setFromEuler(new THREE.Euler(p.rot[0] || 0, p.rot[1] || 0, p.rot[2] || 0));
    m.compose(new THREE.Vector3(...(p.pos || [0, 0, 0])), q, new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    return g;
  });
  const merged = mergeGeometries(geos, false);
  geos.forEach(g => g.dispose());
  const mesh = new THREE.Mesh(merged, mat);
  if (collider) mesh.userData.collider = true;
  return mesh;
}

/* ---------------- walls with openings ---------------- */

/**
 * Rectangular wall in the XY plane (facing +Z), spanning x∈[-W/2,W/2], y∈[0,H],
 * with rectangular holes removed.  The wall is split on every hole edge and only
 * the solid cells are emitted, then merged into one mesh.
 * openings: [{u0,u1,v0,v1}] in local coords (u from 0..W, v from 0..H)
 */
export function panelWall(W, H, t, openings, mat, texScale = 0.5) {
  const us = new Set([0, W]), vs = new Set([0, H]);
  openings.forEach(o => {
    us.add(Math.max(0, Math.min(W, o.u0))); us.add(Math.max(0, Math.min(W, o.u1)));
    vs.add(Math.max(0, Math.min(H, o.v0))); vs.add(Math.max(0, Math.min(H, o.v1)));
  });
  const U = [...us].sort((a, b) => a - b), V = [...vs].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < U.length - 1; i++) {
    for (let j = 0; j < V.length - 1; j++) {
      const u0 = U[i], u1 = U[i + 1], v0 = V[j], v1 = V[j + 1];
      const w = u1 - u0, h = v1 - v0;
      if (w < 1e-4 || h < 1e-4) continue;
      const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
      const inside = openings.some(o => cu > o.u0 && cu < o.u1 && cv > o.v0 && cv < o.v1);
      if (inside) continue;
      parts.push({ geo: boxGeo(w, h, t, texScale), pos: [cu - W / 2, cv, 0] });
    }
  }
  if (!parts.length) return null;
  return mergeParts(parts, mat, true);
}

/**
 * Room shell.  Walls are only built where requested so neighbouring rooms don't
 * double up.  Openings are given in world-axis coordinates.
 */
export function buildRoom(o) {
  const g = new THREE.Group();
  const { x0, x1, z0, z1 } = o;
  const y = o.y ?? 0, h = o.h ?? 4.2, t = o.t ?? 0.4;
  const W = x1 - x0, D = z1 - z0;
  const mats = {
    wall: o.wallMat || A.mat.wall,
    floor: o.floorMat || A.mat.floor,
    ceil: o.ceilMat || A.mat.ceiling,
  };
  const op = o.openings || {};
  const walls = o.walls || { n: 1, s: 1, e: 1, w: 1 };

  if (!o.noFloor) {
    const f = box(W, 0.36, D, mats.floor, (x0 + x1) / 2, y - 0.18, (z0 + z1) / 2, { collider: true, tex: o.floorTex ?? 0.35 });
    g.add(f);
  }
  if (!o.noCeiling) {
    const c = box(W, 0.3, D, mats.ceil, (x0 + x1) / 2, y + h + 0.15, (z0 + z1) / 2, { collider: true, tex: 0.35 });
    g.add(c);
  }

  const mk = (span, holes, axis, at, facing) => {
    const local = (holes || []).map(o2 => ({ u0: o2.a0 - axis.min, u1: o2.a1 - axis.min, v0: o2.v0 ?? 0, v1: o2.v1 ?? h }));
    const w = panelWall(span, h, t, local, mats.wall, o.wallTex ?? 0.45);
    if (!w) return;
    if (facing === 'z') { w.position.set((x0 + x1) / 2, y, at); }
    // -PI/2 keeps local +X mapped to world +Z, so opening coordinates stay un-mirrored
    else { w.rotation.y = -Math.PI / 2; w.position.set(at, y, (z0 + z1) / 2); }
    g.add(w);
  };

  if (walls.s) mk(W, op.s, { min: x0 }, z0, 'z');
  if (walls.n) mk(W, op.n, { min: x0 }, z1, 'z');
  if (walls.w) mk(D, op.w, { min: z0 }, x0, 'x');
  if (walls.e) mk(D, op.e, { min: z0 }, x1, 'x');

  return g;
}

/* ---------------- window assemblies ---------------- */

/**
 * A glazed opening: mullion frame + glass pane + inner sill.
 * Built in the XY plane facing +Z, spanning w × h centred on x, bottom at y=0.
 */
export function windowUnit(w, h, cols = 3, rows = 2, opts = {}) {
  const g = new THREE.Group();
  const fr = opts.frameMat || A.mat.darkSteel;
  const t = opts.depth ?? 0.34;
  const b = opts.bar ?? 0.09;
  const parts = [];
  // outer frame
  parts.push({ geo: boxGeo(w + b * 2, b * 2, t, 1), pos: [0, -b, 0] });
  parts.push({ geo: boxGeo(w + b * 2, b * 2, t, 1), pos: [0, h + b, 0] });
  parts.push({ geo: boxGeo(b * 2, h + b * 4, t, 1), pos: [-w / 2 - b, h / 2, 0] });
  parts.push({ geo: boxGeo(b * 2, h + b * 4, t, 1), pos: [w / 2 + b, h / 2, 0] });
  for (let i = 1; i < cols; i++) parts.push({ geo: boxGeo(b, h, t * .8, 1), pos: [-w / 2 + i * w / cols, h / 2, 0] });
  for (let j = 1; j < rows; j++) parts.push({ geo: boxGeo(w, b, t * .8, 1), pos: [0, j * h / rows, 0] });
  g.add(mergeParts(parts, fr, true));

  const glass = new THREE.Mesh(new THREE.PlaneGeometry(w, h), opts.glassMat || A.mat.glass);
  glass.position.set(0, h / 2, 0);
  glass.renderOrder = 3;
  g.add(glass);

  // faint interior reflection strip so glass reads as glass even against black space
  const sheen = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ color: 0x8fd6ff, transparent: true, opacity: .022, blending: THREE.AdditiveBlending, depthWrite: false }));
  sheen.position.set(0, h / 2, 0.02);
  sheen.renderOrder = 4;
  g.add(sheen);

  if (!opts.noSill) {
    g.add(box(w + b * 4, 0.12, 0.5, A.mat.hullMid, 0, -0.06, 0.28, { collider: true }));
  }
  return g;
}

/** Small round porthole. */
export function porthole(r = 0.45, opts = {}) {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(r + 0.07, 0.09, 8, 24), A.mat.steel);
  g.add(ring);
  const inner = new THREE.Mesh(new THREE.TorusGeometry(r + 0.16, 0.05, 6, 24), A.mat.darkSteel);
  g.add(inner);
  const glass = new THREE.Mesh(new THREE.CircleGeometry(r + 0.05, 24), A.mat.glass);
  glass.renderOrder = 3;
  g.add(glass);
  // bolts
  const bolts = [];
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * Math.PI * 2;
    bolts.push({ geo: new THREE.CylinderGeometry(0.035, 0.035, 0.1, 6), pos: [Math.cos(a) * (r + 0.19), Math.sin(a) * (r + 0.19), 0], rot: [Math.PI / 2, 0, 0] });
  }
  g.add(mergeParts(bolts, A.mat.steel));
  return g;
}

/* ---------------- greeble ---------------- */

/** Random pipes / boxes / vents plastered over a rectangle — the detail that sells scale. */
export function greebleSlab(w, h, d, mat, density = 1) {
  const parts = [{ geo: boxGeo(w, h, d, .5) }];
  const n = Math.floor(w * h * 0.5 * density);
  for (let i = 0; i < n; i++) {
    const gw = rnd(0.15, Math.min(2.2, w * .3));
    const gh = rnd(0.15, Math.min(2.2, h * .3));
    const gd = rnd(0.05, 0.5);
    parts.push({
      geo: boxGeo(gw, gh, gd, .6),
      pos: [rnd(-w / 2 + gw, w / 2 - gw), rnd(-h / 2 + gh, h / 2 - gh), d / 2 + gd / 2],
    });
  }
  return mergeParts(parts, mat, true);
}

/** Instanced hull greeble scattered over a set of face definitions. */
export function greebleField(count, spread, mat) {
  const geo = boxGeo(1, 1, 1, .6);
  const im = new THREE.InstancedMesh(geo, mat, count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let i = 0; i < count; i++) {
    e.set(rnd(0, 7), rnd(0, 7), rnd(0, 7));
    q.setFromEuler(e);
    m.compose(
      new THREE.Vector3(rnd(-spread.x, spread.x), rnd(-spread.y, spread.y), rnd(-spread.z, spread.z)),
      q,
      new THREE.Vector3(rnd(.3, 2.4), rnd(.3, 1.6), rnd(.3, 2.4)));
    im.setMatrixAt(i, m);
  }
  im.instanceMatrix.needsUpdate = true;
  return im;
}

/** Pipe run along an axis with flanges and elbows. */
export function pipeRun(len, r, mat, opts = {}) {
  const parts = [];
  parts.push({ geo: new THREE.CylinderGeometry(r, r, len, 10), rot: [0, 0, Math.PI / 2] });
  const n = Math.max(2, Math.floor(len / (opts.flangeEvery ?? 3)));
  for (let i = 0; i <= n; i++) {
    const x = -len / 2 + i * len / n;
    parts.push({ geo: new THREE.CylinderGeometry(r * 1.45, r * 1.45, r * .8, 10), pos: [x, 0, 0], rot: [0, 0, Math.PI / 2] });
  }
  const m = mergeParts(parts, mat, !!opts.collider);
  return m;
}

/* ---------------- lighting fixtures ---------------- */

export function ceilingStrip(len, mat = A.mat.lampWhite) {
  const g = new THREE.Group();
  g.add(box(len, 0.12, 0.42, A.mat.darkSteel, 0, 0, 0));
  const lamp = box(len - 0.2, 0.05, 0.3, mat, 0, -0.08, 0);
  lamp.userData.lamp = true;
  g.add(lamp);
  return g;
}

export function wallLight(mat = A.mat.lampCyan) {
  const g = new THREE.Group();
  g.add(box(0.5, 0.16, 0.16, A.mat.darkSteel));
  const l = box(0.42, 0.06, 0.1, mat, 0, -0.07, 0.02);
  l.userData.lamp = true;
  g.add(l);
  return g;
}

export function statusLight(color) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), A.emisBasic(color));
  return m;
}

/* ---------------- furniture & machinery ---------------- */

export function console_(w = 1.6, screens = [], opts = {}) {
  const g = new THREE.Group();
  const parts = [
    { geo: boxGeo(w, 0.9, 0.7, .7), pos: [0, 0.45, 0] },                 // desk body
    { geo: boxGeo(w + .08, 0.1, 0.78, .7), pos: [0, 0.94, 0.02] },       // top lip
    { geo: boxGeo(w, 0.5, 0.16, .7), pos: [0, 1.22, -0.28], rot: [-0.25, 0, 0] }, // riser
    { geo: boxGeo(w * .9, 0.06, 0.3, .7), pos: [0, 1.0, 0.18], rot: [-0.18, 0, 0] }, // keyboard deck
  ];
  g.add(mergeParts(parts, A.mat.hullDark, true));
  // keys
  const keys = [];
  for (let i = 0; i < 5; i++) for (let j = 0; j < Math.floor(w * 7); j++) {
    keys.push({ geo: boxGeo(0.055, 0.02, 0.05, 1), pos: [-w * .42 + j * 0.075, 1.03 + i * 0.008, 0.28 - i * 0.05], rot: [-0.18, 0, 0] });
  }
  g.add(mergeParts(keys, A.mat.black));

  screens.forEach((s, i) => {
    const sw = s.w ?? 0.5, sh = s.h ?? 0.36;
    const frame = box(sw + .06, sh + .06, 0.05, A.mat.black, s.x ?? 0, s.y ?? 1.45, s.z ?? -0.22, { rz: 0 });
    frame.rotation.x = s.tilt ?? -0.25;
    g.add(frame);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(sw, sh),
      new THREE.MeshBasicMaterial({ map: s.tex, toneMapped: false }));
    scr.position.copy(frame.position);
    scr.rotation.copy(frame.rotation);
    scr.translateZ(0.031);
    g.add(scr);
  });

  // indicator row
  for (let i = 0; i < Math.floor(w * 4); i++) {
    const c = pick([0x39ff88, 0xffb347, 0x67e8f9, 0xff3b30]);
    const l = statusLight(c);
    l.position.set(-w * .45 + i * 0.24, 0.99, 0.3);
    l.userData.blink = rand() > .6 ? rnd(.5, 3) : 0;
    g.add(l);
  }
  return g;
}

export function chair(swivel = true) {
  const g = new THREE.Group();
  const seat = mergeParts([
    { geo: boxGeo(0.56, 0.12, 0.54, 1.4), pos: [0, 0.46, 0] },
    { geo: boxGeo(0.56, 0.62, 0.12, 1.4), pos: [0, 0.78, -0.24], rot: [-0.12, 0, 0] },
    { geo: boxGeo(0.12, 0.1, 0.42, 1.4), pos: [-0.32, 0.62, 0.02] },
    { geo: boxGeo(0.12, 0.1, 0.42, 1.4), pos: [0.32, 0.62, 0.02] },
  ], A.mat.fabric, true);
  g.add(seat);
  const frame = mergeParts([
    { geo: new THREE.CylinderGeometry(0.05, 0.05, 0.42, 8), pos: [0, 0.21, 0] },
    { geo: new THREE.CylinderGeometry(0.26, 0.3, 0.06, swivel ? 12 : 4), pos: [0, 0.03, 0] },
    { geo: boxGeo(0.1, 0.34, 0.1, 1.4), pos: [-0.32, 0.42, 0.02] },
    { geo: boxGeo(0.1, 0.34, 0.1, 1.4), pos: [0.32, 0.42, 0.02] },
  ], A.mat.darkSteel, true);
  g.add(frame);
  return g;
}

export function crate(s = 0.8, mat = A.mat.hullWarm) {
  const g = new THREE.Group();
  const parts = [{ geo: boxGeo(s, s * .85, s, 1) }];
  const r = s * .5, rr = s * .425;
  // corner ribs
  [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, b]) => {
    parts.push({ geo: boxGeo(0.07, s * .85 + .02, 0.07, 1), pos: [a * r, 0, b * r] });
  });
  parts.push({ geo: boxGeo(s + .03, 0.07, s + .03, 1), pos: [0, rr, 0] });
  parts.push({ geo: boxGeo(s + .03, 0.07, s + .03, 1), pos: [0, -rr, 0] });
  parts.push({ geo: boxGeo(s * .5, 0.05, 0.06, 1), pos: [0, 0, r] });
  g.add(mergeParts(parts, mat));
  const label = new THREE.Mesh(new THREE.PlaneGeometry(s * .5, s * .22), A.mat.hazard);
  label.position.set(0, s * .18, r + 0.005);
  g.add(label);
  return g;
}

export function locker(w = 0.8, h = 2.0) {
  const g = new THREE.Group();
  g.add(mergeParts([
    { geo: boxGeo(w, h, 0.55, .8) },
    { geo: boxGeo(w + .04, 0.08, 0.6, .8), pos: [0, h / 2, 0] },
  ], A.mat.hullMid, true));
  const doors = [];
  for (let i = 0; i < 2; i++) {
    doors.push({ geo: boxGeo(w * .46, h * .46, 0.04, 1), pos: [(i ? .24 : -.24) * w, h * .22, 0.29] });
    doors.push({ geo: boxGeo(w * .46, h * .46, 0.04, 1), pos: [(i ? .24 : -.24) * w, -h * .22, 0.29] });
  }
  g.add(mergeParts(doors, A.mat.wallAccent));
  const handles = [];
  for (let i = 0; i < 4; i++) {
    handles.push({ geo: boxGeo(0.04, 0.16, 0.05, 1), pos: [(i % 2 ? .38 : -.05) * w, (i < 2 ? .22 : -.22) * h, 0.33] });
  }
  g.add(mergeParts(handles, A.mat.steel));
  // Big enough to fold somebody into.  sense.js collects these at boot as the
  // station's stash points; a body in one stops being evidence.
  g.userData.stash = true;
  return g;
}

export function bunk() {
  const g = new THREE.Group();
  g.add(mergeParts([
    { geo: boxGeo(2.1, 0.1, 0.95, .8), pos: [0, 0.45, 0] },
    { geo: boxGeo(2.1, 0.1, 0.95, .8), pos: [0, 1.85, 0] },
    { geo: boxGeo(0.09, 2.3, 0.09, 1), pos: [-1.0, 1.15, -0.43] },
    { geo: boxGeo(0.09, 2.3, 0.09, 1), pos: [1.0, 1.15, -0.43] },
    { geo: boxGeo(0.09, 2.3, 0.09, 1), pos: [-1.0, 1.15, 0.43] },
    { geo: boxGeo(0.09, 2.3, 0.09, 1), pos: [1.0, 1.15, 0.43] },
    { geo: boxGeo(2.1, 0.5, 0.06, 1), pos: [0, 1.6, -0.45] },
  ], A.mat.hullMid, true));
  [0.56, 1.96].forEach((y, i) => {
    g.add(box(1.95, 0.14, 0.82, i ? A.mat.fabricWarm : A.mat.fabric, 0, y, 0, { collider: true }));
    g.add(box(0.5, 0.12, 0.34, A.mat.plasticW, -0.68, y + 0.12, 0));
  });
  return g;
}

export function table(w = 1.6, d = 0.9, h = 0.78) {
  return group(
    mergeParts([
      { geo: boxGeo(w, 0.08, d, .8), pos: [0, h, 0] },
      { geo: boxGeo(0.1, h, 0.1, 1), pos: [-w / 2 + .12, h / 2, -d / 2 + .12] },
      { geo: boxGeo(0.1, h, 0.1, 1), pos: [w / 2 - .12, h / 2, -d / 2 + .12] },
      { geo: boxGeo(0.1, h, 0.1, 1), pos: [-w / 2 + .12, h / 2, d / 2 - .12] },
      { geo: boxGeo(0.1, h, 0.1, 1), pos: [w / 2 - .12, h / 2, d / 2 - .12] },
    ], A.mat.hullLight, true));
}

export function sofa(w = 2.4) {
  const g = new THREE.Group();
  g.add(mergeParts([
    { geo: boxGeo(w, 0.42, 0.9, 1), pos: [0, 0.3, 0] },
    { geo: boxGeo(w, 0.7, 0.2, 1), pos: [0, 0.72, -0.36] },
    { geo: boxGeo(0.2, 0.5, 0.9, 1), pos: [-w / 2 + .1, 0.66, 0] },
    { geo: boxGeo(0.2, 0.5, 0.9, 1), pos: [w / 2 - .1, 0.66, 0] },
  ], A.mat.fabric, true));
  g.add(mergeParts([
    { geo: boxGeo(w - .1, 0.12, 0.2, 1), pos: [0, 0.06, 0] },
  ], A.mat.darkSteel));
  for (let i = 0; i < 3; i++) {
    const c = box(0.32, 0.12, 0.3, i % 2 ? A.mat.fabricWarm : A.mat.plasticB, rnd(-w / 2 + .5, w / 2 - .5), 0.58, rnd(-.28, -.1), { rz: rnd(-.3, .3) });
    g.add(c);
  }
  return g;
}

export function plant(scale = 1) {
  const g = new THREE.Group();
  g.add(cyl(0.22 * scale, 0.17 * scale, 0.3 * scale, 10, A.mat.hullWarm, 0, 0.15 * scale, 0, { collider: true }));
  g.add(cyl(0.2 * scale, 0.2 * scale, 0.06 * scale, 10, A.mat.soil, 0, 0.3 * scale, 0));
  const n = rndInt(7, 14);
  for (let i = 0; i < n; i++) {
    const a = rand() * Math.PI * 2, t = rnd(.3, 1);
    const leaf = new THREE.Mesh(new THREE.PlaneGeometry(0.1 * scale, rnd(.4, .9) * scale),
      rand() > .5 ? A.mat.leaf : A.mat.leafDark);
    leaf.position.set(Math.cos(a) * 0.1 * scale, (0.35 + t * 0.4) * scale, Math.sin(a) * 0.1 * scale);
    leaf.rotation.set(rnd(-.6, .2), a, rnd(-.5, .5));
    g.add(leaf);
  }
  return g;
}

export function monitorArm(tex, w = 0.62, h = 0.4) {
  const g = new THREE.Group();
  g.add(mergeParts([
    { geo: new THREE.CylinderGeometry(0.03, 0.03, 0.5, 6), pos: [0, 0.25, 0] },
    { geo: new THREE.CylinderGeometry(0.09, 0.11, 0.04, 10), pos: [0, 0.01, 0] },
    { geo: boxGeo(0.06, 0.06, 0.16, 1), pos: [0, 0.48, 0.07] },
  ], A.mat.darkSteel));
  const f = box(w + .04, h + .04, 0.035, A.mat.black, 0, 0.52 + h / 2, 0.12);
  g.add(f);
  const s = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  s.position.set(0, 0.52 + h / 2, 0.139);
  g.add(s);
  return g;
}

export function pipeWallCluster(len, mat = A.mat.steel) {
  const g = new THREE.Group();
  const n = rndInt(3, 6);
  for (let i = 0; i < n; i++) {
    const r = rnd(0.05, 0.14);
    const p = pipeRun(len, r, i % 3 === 0 ? A.mat.copper : mat, { flangeEvery: rnd(2, 5) });
    p.position.set(0, rnd(0.4, 3.4), rnd(-0.25, 0.25));
    g.add(p);
  }
  return g;
}

export function valve(r = 0.28) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.TorusGeometry(r, 0.045, 6, 16), A.mat.plasticR));
  const spokes = [];
  for (let i = 0; i < 4; i++) spokes.push({ geo: boxGeo(r * 2, 0.05, 0.05, 1), rot: [0, 0, i * Math.PI / 4] });
  spokes.push({ geo: new THREE.CylinderGeometry(0.07, 0.07, 0.18, 8), rot: [Math.PI / 2, 0, 0] });
  g.add(mergeParts(spokes, A.mat.plasticR));
  return g;
}

export function ductRun(len, w = 0.7, h = 0.5) {
  const parts = [{ geo: boxGeo(len, h, w, .6) }];
  const n = Math.floor(len / 1.6);
  for (let i = 0; i <= n; i++) parts.push({ geo: boxGeo(0.1, h + .1, w + .1, 1), pos: [-len / 2 + i * len / n, 0, 0] });
  return mergeParts(parts, A.mat.hullMid, true);
}

export function sign(text, w = 1.2, h = 0.3, color = '#67e8f9', bg = '#0b1a22') {
  const c = document.createElement('canvas');
  c.width = 512; c.height = Math.round(512 * h / w);
  const x = c.getContext('2d');
  x.fillStyle = bg; x.fillRect(0, 0, c.width, c.height);
  x.strokeStyle = color; x.lineWidth = 6; x.globalAlpha = .5;
  x.strokeRect(6, 6, c.width - 12, c.height - 12); x.globalAlpha = 1;
  x.fillStyle = color; x.font = `bold ${Math.round(c.height * .46)}px monospace`;
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(text, c.width / 2, c.height / 2 + 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: t, toneMapped: false }));
  return m;
}

export function decal(text, w, h, color = '#c8d4da', alpha = .5, rot = 0) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = Math.max(32, Math.round(512 * h / w));
  const x = c.getContext('2d');
  x.clearRect(0, 0, c.width, c.height);
  x.fillStyle = color; x.globalAlpha = alpha;
  x.font = `bold ${Math.round(c.height * .7)}px monospace`;
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(text, c.width / 2, c.height / 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }));
  m.rotation.z = rot;
  return m;
}

/* ---------------- doors ---------------- */

/**
 * Pressure door: two leaves that retract sideways.
 * Returns { group, open(t), leafL, leafR, width, height }
 */
export function pressureDoor(w = 1.8, h = 2.5, screenTex = null) {
  const g = new THREE.Group();
  const jamb = mergeParts([
    { geo: boxGeo(0.22, h + 0.5, 0.75, .8), pos: [-w / 2 - 0.11, (h + .5) / 2 - .25, 0] },
    { geo: boxGeo(0.22, h + 0.5, 0.75, .8), pos: [w / 2 + 0.11, (h + .5) / 2 - .25, 0] },
    { geo: boxGeo(w + 0.44, 0.34, 0.75, .8), pos: [0, h + 0.17, 0] },
    { geo: boxGeo(w + 0.44, 0.06, 0.9, .8), pos: [0, 0.02, 0] },
  ], A.mat.hullMid, true);
  g.add(jamb);
  // hazard chevrons on the header
  const chev = new THREE.Mesh(new THREE.PlaneGeometry(w + .3, .18), A.mat.hazard);
  chev.position.set(0, h + 0.17, 0.381); g.add(chev);
  const chev2 = chev.clone(); chev2.position.z = -0.381; chev2.rotation.y = Math.PI; g.add(chev2);

  const leafGeo = () => mergeParts([
    { geo: boxGeo(w / 2 - 0.02, h, 0.18, .9) },
    { geo: boxGeo(w / 2 - 0.12, 0.1, 0.22, 1), pos: [0, h * .3, 0] },
    { geo: boxGeo(w / 2 - 0.12, 0.1, 0.22, 1), pos: [0, -h * .3, 0] },
    { geo: boxGeo(0.08, h - .3, 0.24, 1), pos: [w / 4 - .08, 0, 0] },
  ], A.mat.wallAccent);

  const leafL = leafGeo(); leafL.position.set(-w / 4, h / 2, 0);
  const leafR = leafGeo(); leafR.position.set(w / 4, h / 2, 0);
  g.add(leafL, leafR);

  // window slit in each leaf
  [leafL, leafR].forEach((l, i) => {
    const s = new THREE.Mesh(new THREE.PlaneGeometry(w / 2 - .3, 0.4), A.mat.glassTint);
    s.position.set(0, h * .17, 0.1); l.add(s);
    const s2 = s.clone(); s2.position.z = -0.1; l.add(s2);
  });

  if (screenTex) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.26),
      new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false }));
    p.position.set(w / 2 + 0.26, 1.4, 0.38);
    g.add(p);
    const p2 = p.clone(); p2.position.z = -0.38; p2.rotation.y = Math.PI;
    g.add(p2);
  }
  const api = {
    group: g, leafL, leafR, w, h,
    t: 0, target: 0, locked: false,
    set(v) {
      this.t = v;
      leafL.position.x = -w / 4 - v * (w / 2 - 0.02);
      leafR.position.x = w / 4 + v * (w / 2 - 0.02);
    },
  };
  return api;
}

/* ---------------- catwalk / stairs ---------------- */

export function catwalk(len, w = 1.6, railH = 1.05) {
  const g = new THREE.Group();
  g.add(box(len, 0.12, w, A.mat.floor, 0, 0, 0, { collider: true, tex: .4 }));
  const rails = [];
  for (const s of [-1, 1]) {
    rails.push({ geo: new THREE.CylinderGeometry(0.035, 0.035, len, 6), pos: [0, railH, s * w / 2], rot: [0, 0, Math.PI / 2] });
    rails.push({ geo: new THREE.CylinderGeometry(0.03, 0.03, len, 6), pos: [0, railH * .55, s * w / 2], rot: [0, 0, Math.PI / 2] });
    const n = Math.max(2, Math.round(len / 1.4));
    for (let i = 0; i <= n; i++)
      rails.push({ geo: new THREE.CylinderGeometry(0.04, 0.04, railH, 6), pos: [-len / 2 + i * len / n, railH / 2, s * w / 2] });
  }
  g.add(mergeParts(rails, A.mat.steel, true));
  return g;
}

/** Visible stairs + an invisible ramp collider so the capsule glides up smoothly. */
export function stairs(run, rise, width = 1.6, steps = 10) {
  const g = new THREE.Group();
  const parts = [];
  for (let i = 0; i < steps; i++) {
    const y = (i + 1) * rise / steps;
    const z = -run / 2 + (i + 0.5) * run / steps;
    parts.push({ geo: boxGeo(width, 0.1, run / steps, .8), pos: [0, y, z] });
    parts.push({ geo: boxGeo(width, rise / steps, 0.08, .8), pos: [0, y - rise / steps / 2, z - run / steps / 2] });
  }
  g.add(mergeParts(parts, A.mat.floor));
  const ramp = box(width, 0.2, Math.hypot(run, rise) + 0.3, A.mat.black, 0, rise / 2 + 0.02, 0, { collider: true });
  ramp.rotation.x = -Math.atan2(rise, run);
  ramp.visible = false;
  g.add(ramp);
  // side rails
  const rails = [];
  for (const s of [-1, 1]) {
    rails.push({
      geo: new THREE.CylinderGeometry(0.035, 0.035, Math.hypot(run, rise), 6),
      pos: [s * width / 2, rise / 2 + 1.0, 0], rot: [Math.PI / 2 - Math.atan2(rise, run), 0, 0],
    });
    for (let i = 0; i <= 3; i++) {
      const t = i / 3;
      rails.push({ geo: new THREE.CylinderGeometry(0.035, 0.035, 1.0, 6), pos: [s * width / 2, rise * t + .5, -run / 2 + run * t] });
    }
  }
  g.add(mergeParts(rails, A.mat.steel));
  return g;
}

export function ladder(h) {
  const parts = [];
  parts.push({ geo: new THREE.CylinderGeometry(0.04, 0.04, h, 6), pos: [-0.24, h / 2, 0] });
  parts.push({ geo: new THREE.CylinderGeometry(0.04, 0.04, h, 6), pos: [0.24, h / 2, 0] });
  const n = Math.floor(h / 0.32);
  for (let i = 1; i < n; i++) parts.push({ geo: new THREE.CylinderGeometry(0.03, 0.03, 0.5, 6), pos: [0, i * 0.32, 0], rot: [0, 0, Math.PI / 2] });
  return mergeParts(parts, A.mat.steel);
}
