// exterior.js — everything you see from outside.
//
// The pressure hull of the primary deck is, quite literally, the outward faces of
// the rooms built in interior.js.  That is deliberate: it means every window you
// can see from space is a window you can walk up to and look out of, and there is
// no second skin to fall between.  This module adds the parts of a station that
// have no inside — structure, plant, radiators, arrays, the habitat ring, the
// drive block — plus the greeble that makes a box read as a machine.
//
// Nothing here is a collider.  The player never leaves the pressurised volume and
// the spectator camera flies through everything on purpose, so the exterior is
// stripped of collision flags at the end of the build.
//
import * as THREE from 'three';
import { A, rand, rnd, rndInt, pick, seed } from './assets.js';
import {
  box, cyl, sph, group, mergeParts, boxGeo, greebleSlab, greebleField,
  pipeRun, ladder, decal, sign,
} from './props.js';
import { ROOMS } from './interior.js';

/* ------------------------------------------------------------------ */

let G = null;      // the exterior group
let W = null;

const push = o => { G.add(o); return o; };

/** Merge helper that keeps the part list flat and cheap to author. */
function parts() {
  const list = [];
  const api = {
    b(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) { list.push({ geo: boxGeo(w, h, d, 0.5), pos: [x, y, z], rot: [rx, ry, rz] }); return api; },
    c(rt, rb, h, seg, x, y, z, rx = 0, ry = 0, rz = 0) {
      list.push({ geo: new THREE.CylinderGeometry(rt, rb, h, seg), pos: [x, y, z], rot: [rx, ry, rz] }); return api;
    },
    g(geo, x, y, z, rx = 0, ry = 0, rz = 0) { list.push({ geo, pos: [x, y, z], rot: [rx, ry, rz] }); return api; },
    done(mat) { return mergeParts(list, mat, false); },
    list,
  };
  return api;
}

/* ------------------------------------------------------------------ */
/* instanced detail pools                                              */
/* ------------------------------------------------------------------ */

const winGeo = new THREE.PlaneGeometry(1, 1);
let winMat = null;
const winXforms = [];

/** Queue a lit window panel. Flushed into one InstancedMesh at the end. */
function litPanel(x, y, z, w, h, ry, rx = 0) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, 0, 'YXZ'));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(w, h, 1));
  winXforms.push(m);
}

/** A run of window panels along a line. */
function litRun(from, to, n, w, h, ry, rx = 0) {
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 0.5;
    litPanel(
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t,
      from[2] + (to[2] - from[2]) * t,
      w, h, ry, rx,
    );
  }
}

const navLights = [];
function navLight(x, y, z, color, size = 6, rate = 1.2, phase = 0) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map: color === 0xff4040 ? A.tex.glowOrange : (color === 0x60ff90 ? A.tex.glowBlue : A.tex.glowWhite),
    color, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false,
  }));
  s.position.set(x, y, z);
  s.scale.setScalar(size);
  push(s);
  navLights.push({ s, rate, phase, size });
  return s;
}

/* ------------------------------------------------------------------ */
/* 1 — primary deck: belly, roof decks, module framing                 */
/* ------------------------------------------------------------------ */

function primaryHull() {
  const p = parts();

  // ---- belly: one continuous armoured underside beneath every room -------
  const footKeys = [
    'HUB', 'W_COR', 'E_COR', 'N_COR', 'S_COR',
    'LOUNGE', 'BRIDGE', 'MED', 'SERVER', 'AIRLOCK',
    'WORKSHOP', 'N_HALL', 'S_HALL', 'HYDRO', 'QUARTERS',
    'ENGINE', 'CARGO',
    'E_LINK', 'PROM', 'MARKET', 'HAB',              // the civilian quarter
  ];
  const foot = footKeys.map(k => ROOMS[k]);
  for (const R of foot) {
    const w = R.x1 - R.x0 + 1.8, d = R.z1 - R.z0 + 1.8;
    p.b(w, 1.1, d, (R.x0 + R.x1) / 2, -1.15, (R.z0 + R.z1) / 2);
    // stringers under the belly
    const n = Math.max(2, Math.round(w / 6));
    for (let i = 0; i < n; i++)
      p.b(0.55, 0.7, d + 0.4, R.x0 - 0.9 + (i + .5) * w / n, -1.95, (R.z0 + R.z1) / 2);
  }

  // ---- roof decks over everything that is not glazed ---------------------
  for (const key of ['W_COR', 'E_COR', 'N_COR', 'S_COR', 'LOUNGE', 'BRIDGE', 'MED',
    'SERVER', 'AIRLOCK', 'WORKSHOP', 'N_HALL', 'S_HALL', 'QUARTERS', 'ENGINE', 'CARGO',
    'E_LINK', 'MARKET', 'HAB']) {                   // PROM is skipped — glazed roof
    const R = ROOMS[key];
    const w = R.x1 - R.x0 + 1.6, d = R.z1 - R.z0 + 1.6;
    p.b(w, 0.9, d, (R.x0 + R.x1) / 2, R.h + 0.85, (R.z0 + R.z1) / 2);
    const n = Math.max(2, Math.round(d / 5));
    for (let i = 0; i < n; i++)
      p.b(w + 0.3, 0.45, 0.5, (R.x0 + R.x1) / 2, R.h + 1.5, R.z0 - 0.8 + (i + .5) * d / n);
  }

  // ---- lit window bands wrapping every outward-facing hull flank ---------
  //
  // A panel is only placed where the face it sits on actually looks at space:
  // if the point just outside the wall falls inside another room's footprint
  // the two modules are butted together and there is no view to sell.
  // The two big glazed walls (lounge west, bridge east) are skipped — those
  // have real glass and real interior behind them.
  const insideAnyRoom = (x, z) => {
    for (const R of foot)
      if (x > R.x0 + 0.25 && x < R.x1 - 0.25 && z > R.z0 + 0.25 && z < R.z1 - 0.25) return true;
    return false;
  };
  const GLAZED = { LOUNGE: 'x0', BRIDGE: 'x1' };
  for (let k = 0; k < footKeys.length; k++) {
    const key = footKeys[k], R = foot[k];
    const rows = R.h > 8 ? 3 : R.h > 5.5 ? 2 : 1;
    const yOf = r => (rows === 1 ? R.h * 0.46 : 1.5 + r * (R.h - 3.0) / (rows - 1));

    for (const sz of [-1, 1]) {                       // faces whose normal is ±z
      const zf = (sz < 0 ? R.z0 : R.z1) + sz * 0.55;
      const span = R.x1 - R.x0 - 2.6;
      const n = Math.max(1, Math.floor(span / 2.5));
      for (let i = 0; i < n; i++) {
        const x = R.x0 + 1.3 + (i + .5) * span / n;
        if (insideAnyRoom(x, zf + sz * 0.6)) continue;
        for (let r = 0; r < rows; r++) litPanel(x, yOf(r), zf, 1.45, 0.95, sz < 0 ? Math.PI : 0);
      }
    }
    for (const sx of [-1, 1]) {                       // faces whose normal is ±x
      if (GLAZED[key] === (sx < 0 ? 'x0' : 'x1')) continue;
      const xf = (sx < 0 ? R.x0 : R.x1) + sx * 0.55;
      const span = R.z1 - R.z0 - 2.6;
      const n = Math.max(1, Math.floor(span / 2.5));
      for (let i = 0; i < n; i++) {
        const z = R.z0 + 1.3 + (i + .5) * span / n;
        if (insideAnyRoom(xf + sx * 0.6, z)) continue;
        for (let r = 0; r < rows; r++) litPanel(xf, yOf(r), z, 1.45, 0.95, sx < 0 ? -Math.PI / 2 : Math.PI / 2);
      }
    }
  }

  // ---- corner girders on every module ------------------------------------
  for (const R of foot) {
    for (const x of [R.x0, R.x1]) for (const z of [R.z0, R.z1]) {
      const sx = x === R.x0 ? -1 : 1, sz = z === R.z0 ? -1 : 1;
      p.b(1.1, R.h + 2.6, 1.1, x + sx * 0.42, (R.h) / 2 + 0.2, z + sz * 0.42);
      p.b(1.5, 0.7, 1.5, x + sx * 0.42, R.h + 1.4, z + sz * 0.42);
      p.b(1.5, 0.7, 1.5, x + sx * 0.42, -1.4, z + sz * 0.42);
    }
  }

  push(p.done(A.mat.hullMid));

  // ---- hub crown: the skylight sits in a raised collar -------------------
  const c = parts();
  const H = ROOMS.HUB;
  for (const s of [-1, 1]) {
    c.b(H.x1 - H.x0 + 3, 1.6, 3.0, 0, H.h + 1.4, s * (H.z1 + 1.0));
    c.b(3.0, 1.6, H.z1 - H.z0 + 3, s * (H.x1 + 1.0), H.h + 1.4, 0);
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    c.b(3.4, 3.0, 3.4, sx * 14.6, H.h + 2.2, sz * 14.6);
    c.c(0.5, 0.7, 3.0, 8, sx * 14.6, H.h + 4.6, sz * 14.6);
  }
  push(c.done(A.mat.hullLight));

  // ---- window frames, seen from outside, around the big glazed walls -----
  const f = parts();
  const rim = (x0, x1, y0, y1, z0, z1, t) => {
    const w = x1 - x0 || t, h = y1 - y0, d = z1 - z0 || t;
    f.b(w, t, d, (x0 + x1) / 2, y0, (z0 + z1) / 2);
    f.b(w, t, d, (x0 + x1) / 2, y1, (z0 + z1) / 2);
  };
  // lounge west face
  rim(ROOMS.LOUNGE.x0 - 0.35, ROOMS.LOUNGE.x0 - 0.35, 0.4, 5.8, -21, 21, 1.0);
  for (let i = 0; i < 8; i++)
    f.b(0.9, 6.4, 1.0, ROOMS.LOUNGE.x0 - 0.35, 3.0, -21 + i * 6);
  // bridge east face
  rim(ROOMS.BRIDGE.x1 + 0.35, ROOMS.BRIDGE.x1 + 0.35, 0.5, 4.8, -15, 15, 0.9);
  for (let i = 0; i < 7; i++)
    f.b(0.8, 5.0, 0.9, ROOMS.BRIDGE.x1 + 0.35, 2.6, -15 + i * 5);
  push(f.done(A.mat.hullDark));

  // ---- greeble fields glued to the roof decks ----------------------------
  for (const key of ['LOUNGE', 'BRIDGE', 'CARGO', 'ENGINE', 'QUARTERS', 'SERVER', 'WORKSHOP', 'MED', 'AIRLOCK',
    'MARKET', 'HAB']) {
    const R = ROOMS[key];
    const gf = greebleField(rndInt(70, 130),
      { x: R.x1 - R.x0 - 2, y: 1.6, z: R.z1 - R.z0 - 2 },
      pick([A.mat.hullDark, A.mat.hullMid, A.mat.steel, A.mat.hullWarm]));
    gf.position.set((R.x0 + R.x1) / 2, R.h + 2.1, (R.z0 + R.z1) / 2);
    push(gf);
  }

  // ---- plumbing runs along the roof lines --------------------------------
  for (let i = 0; i < 5; i++) {
    const pr = pipeRun(150, rnd(0.18, 0.34), pick([A.mat.copper, A.mat.steel, A.mat.brass]));
    pr.position.set(-2, ROOMS.CARGO.h + 1.9 + i * 0.1, -44 - i * 1.1);
    push(pr);
  }
  for (let i = 0; i < 4; i++) {
    const pr = pipeRun(120, rnd(0.16, 0.3), pick([A.mat.copper, A.mat.steel]));
    pr.rotation.y = Math.PI / 2;
    pr.position.set(-30 - i * 1.2, 6.2, -6);
    push(pr);
  }

  // ---- hull markings -----------------------------------------------------
  const mk = (text, x, z, w, rot) => {
    const d = decal(text, w, w * 0.2, '#e8eef2', .55);
    d.rotation.x = Math.PI / 2;
    d.rotation.z = rot;
    d.position.set(x, -1.72, z);
    push(d);
  };
  mk('KESTREL  KX-9', 0, -20, 40, 0);
  mk('APHELION DEEP SURVEY', 0, 20, 40, 0);
  mk('DO NOT TOUCH RADIATOR FACES', -20, -60, 26, 0);
  const bigName = sign('KESTREL', 26, 5.2, '#e8eef2', '#0a1218');
  bigName.position.set(-58, 5.0, ROOMS.LOUNGE.z1 + 0.7);
  push(bigName);
  const bigName2 = sign('KX-9', 12, 4.0, '#ffb347', '#0a1218');
  bigName2.position.set(57, 4.2, ROOMS.BRIDGE.z0 - 0.7);
  bigName2.rotation.y = Math.PI;
  push(bigName2);
}

/* ------------------------------------------------------------------ */
/* 2 — dorsal spine tower                                              */
/* ------------------------------------------------------------------ */

const SPINE = { x: 0, z: 37, base: 5.6, top: 78 };

function spine() {
  const p = parts();
  const { x, z } = SPINE;

  // splayed legs off the north hall roof
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    p.b(1.6, 14, 1.6, x + sx * 9, 12, z + sz * 4.2, 0, 0, sx * 0.14);
    p.b(2.4, 1.4, 2.4, x + sx * 9, 5.6, z + sz * 4.2);
  }

  // stacked blocky modules
  const stack = [
    { y: 18, w: 15, h: 12, d: 12 },
    { y: 30, w: 12, h: 10, d: 14 },
    { y: 40, w: 17, h: 8, d: 10 },
    { y: 48, w: 10, h: 12, d: 10 },
    { y: 60, w: 13, h: 7, d: 13 },
    { y: 67, w: 7, h: 11, d: 7 },
  ];
  for (const s of stack) {
    p.b(s.w, s.h, s.d, x, s.y + s.h / 2, z);
    p.b(s.w + 1.4, 0.8, s.d + 1.4, x, s.y + 0.5, z);
    p.b(s.w + 1.4, 0.8, s.d + 1.4, x, s.y + s.h - 0.5, z);
    // corner ribs
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      p.b(0.7, s.h, 0.7, x + sx * s.w / 2, s.y + s.h / 2, z + sz * s.d / 2);
    // lit strip windows on all four faces
    const rows = Math.max(1, Math.floor(s.h / 3));
    for (let r = 0; r < rows; r++) {
      const yy = s.y + 1.6 + r * (s.h - 3.2) / Math.max(1, rows - 1 || 1);
      litRun([x - s.w * .38, yy, z + s.d / 2 + 0.06], [x + s.w * .38, yy, z + s.d / 2 + 0.06], 5, 1.5, 0.8, 0);
      litRun([x - s.w * .38, yy, z - s.d / 2 - 0.06], [x + s.w * .38, yy, z - s.d / 2 - 0.06], 5, 1.5, 0.8, Math.PI);
      litRun([x + s.w / 2 + 0.06, yy, z - s.d * .38], [x + s.w / 2 + 0.06, yy, z + s.d * .38], 5, 1.5, 0.8, Math.PI / 2);
      litRun([x - s.w / 2 - 0.06, yy, z - s.d * .38], [x - s.w / 2 - 0.06, yy, z + s.d * .38], 5, 1.5, 0.8, -Math.PI / 2);
    }
  }

  // mast + guy struts
  p.c(0.5, 0.9, 34, 8, x, 96, z);
  for (let i = 0; i < 4; i++) {
    const a = i / 4 * Math.PI * 2 + Math.PI / 4;
    p.b(0.35, 14, 0.35, x + Math.cos(a) * 3.2, 86, z + Math.sin(a) * 3.2, Math.sin(a) * .22, 0, -Math.cos(a) * .22);
  }
  for (let i = 0; i < 9; i++) p.b(2.4, 0.18, 0.18, x, 82 + i * 3.2, z, 0, i * 0.7, 0);

  push(p.done(A.mat.hullLight));

  // greeble jackets
  for (const s of stack) {
    const gs = greebleSlab(s.w * .9, s.h * .8, 0.5, pick([A.mat.hullDark, A.mat.steel]), 1.4);
    gs.position.set(x, s.y + s.h / 2, z + s.d / 2 + 0.3);
    push(gs);
    const gs2 = greebleSlab(0.5, s.h * .8, s.d * .9, pick([A.mat.hullDark, A.mat.steel]), 1.4);
    gs2.position.set(x + s.w / 2 + 0.3, s.y + s.h / 2, z);
    push(gs2);
  }

  // ---- comms dishes -------------------------------------------------------
  const dishes = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const a = i / 4 * Math.PI * 2 + 0.6;
    const d = new THREE.Group();
    const r = 3.4 + rand() * 2.6;
    const bowl = new THREE.Mesh(
      new THREE.SphereGeometry(r, 20, 10, 0, Math.PI * 2, 0, 0.62),
      new THREE.MeshStandardMaterial({ color: 0xdfe6ea, roughness: .42, metalness: .5, side: THREE.DoubleSide }));
    bowl.rotation.x = Math.PI;
    d.add(bowl);
    d.add(cyl(0.12, 0.12, r * 0.9, 6, A.mat.steel, 0, r * 0.45, 0));
    d.add(box(0.5, 0.5, 0.5, A.mat.hullDark, 0, r * 0.9, 0));
    d.position.set(SPINE.x + Math.cos(a) * 11, 34 + i * 8, SPINE.z + Math.sin(a) * 11);
    d.rotation.y = a;
    d.rotation.x = -0.6 - rand() * 0.4;
    d.userData.spin = rnd(-0.04, 0.04);
    dishes.add(d);
  }
  push(dishes);
  W.onUpdate((dt, t) => { dishes.children.forEach((d, i) => { d.rotation.y = i + t * d.userData.spin; }); });

  // ---- long-baseline interferometer boom ---------------------------------
  const boom = parts();
  for (let i = 0; i < 26; i++) {
    boom.b(0.3, 0.3, 5, 0, 0, -60 + i * 5);
    boom.b(0.24, 4, 0.24, 0, 2, -60 + i * 5, 0, 0, .5);
  }
  boom.b(0.3, 0.3, 132, 0, 4, 6);
  boom.b(0.3, 0.3, 132, 0, -4, 6);
  const bm = boom.done(A.mat.steel);
  bm.position.set(SPINE.x, 52, SPINE.z);
  push(bm);
  for (let i = 0; i < 9; i++) {
    const el = box(2.2, 0.3, 2.2, A.mat.hullDark, SPINE.x, 52.4, SPINE.z - 58 + i * 16);
    push(el);
    litPanel(SPINE.x, 52.62, SPINE.z - 58 + i * 16, 1.6, 1.6, 0, -Math.PI / 2);
  }

  navLight(SPINE.x, 113, SPINE.z, 0xff4040, 9, 1.0);
  navLight(SPINE.x, 78, SPINE.z, 0xffffff, 5, 2.4, 0.5);
}

/* ------------------------------------------------------------------ */
/* 3 — habitat ring                                                    */
/* ------------------------------------------------------------------ */

function habitatRing() {
  const RY = 104, RAD = 132, SEG = 44;
  const ring = new THREE.Group();
  ring.position.set(SPINE.x, RY, SPINE.z);

  const p = parts();
  for (let i = 0; i < SEG; i++) {
    const a = i / SEG * Math.PI * 2;
    const px = Math.cos(a) * RAD, pz = Math.sin(a) * RAD;
    const seglen = (Math.PI * 2 * RAD) / SEG * 1.02;
    p.b(7.5, 6.5, seglen, px, 0, pz, 0, -a, 0);
    p.b(8.6, 1.0, seglen * .5, px, 3.4, pz, 0, -a, 0);
    p.b(8.6, 1.0, seglen * .5, px, -3.4, pz, 0, -a, 0);
    if (i % 4 === 0) {
      p.b(9.5, 8.5, 4.0, px, 0, pz, 0, -a, 0);
      p.b(2.0, 2.0, 6.0, px + Math.cos(a) * 5.4, 4.6, pz + Math.sin(a) * 5.4, 0, -a, 0);
    }
    // ring windows, outward face and both flanks
    const nx = Math.cos(a), nz = Math.sin(a);
    for (let k = 0; k < 3; k++) {
      const off = (k - 1) * seglen * 0.28;
      const tx = -Math.sin(a) * off, tz = Math.cos(a) * off;
      litPanel(px + nx * 3.85 + tx, 0.4, pz + nz * 3.85 + tz, 2.4, 2.0, -a + Math.PI / 2);
      litPanel(px - nx * 3.85 + tx, 0.4, pz - nz * 3.85 + tz, 2.4, 2.0, -a - Math.PI / 2);
    }
  }
  // inner + outer rails
  for (const r of [RAD - 4.4, RAD + 4.4]) {
    for (let i = 0; i < SEG * 2; i++) {
      const a = i / (SEG * 2) * Math.PI * 2;
      p.b(1.0, 1.0, (Math.PI * 2 * r) / (SEG * 2) * 1.02, Math.cos(a) * r, 4.0, Math.sin(a) * r, 0, -a, 0);
    }
  }
  // spokes
  for (let i = 0; i < 6; i++) {
    const a = i / 6 * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    for (const off of [-1.6, 1.6]) {
      p.b(RAD, 1.5, 1.5, ca * RAD / 2 - sa * off, 0, sa * RAD / 2 + ca * off, 0, -a, 0);
    }
    for (let j = 1; j < 14; j++) {
      const t = j / 14;
      p.b(1.0, 3.2, 1.0, ca * RAD * t, 0, sa * RAD * t, 0, -a, 0.0);
      p.b(3.4, 0.5, 0.5, ca * RAD * t, 0, sa * RAD * t, 0, -a, j % 2 ? .8 : -.8);
    }
    navLight(ca * RAD, 6, sa * RAD, i % 2 ? 0xff4040 : 0x60ff90, 5, 1.4, i * 0.4);
  }
  // hub
  p.c(9, 11, 10, 12, 0, 0, 0);
  p.c(12, 12, 1.5, 12, 0, 5.2, 0);
  p.c(12, 12, 1.5, 12, 0, -5.2, 0);
  p.c(3, 3, 26, 10, 0, -18, 0);

  ring.add(p.done(A.mat.hullLight));

  // nav beacons on the rim
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({
      map: A.tex.glowWhite, color: i % 3 ? 0xffffff : 0xff5a3c,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false,
    }));
    s.position.set(Math.cos(a) * (RAD + 5), 0, Math.sin(a) * (RAD + 5));
    s.scale.setScalar(5);
    ring.add(s);
    navLights.push({ s, rate: 1.1, phase: i * 0.3, size: 5 });
  }

  push(ring);
  W.onUpdate(dt => { if (W.flags.spinRing) ring.rotation.y += dt * 0.043; });
  W.ring = ring;
}

/* ------------------------------------------------------------------ */
/* 4 — solar wings                                                     */
/* ------------------------------------------------------------------ */

function solarWings() {
  const panelMat = new THREE.MeshStandardMaterial({
    color: 0x16305c, roughness: .35, metalness: .8,
    emissive: 0x0a1c3a, emissiveIntensity: .35,
  });
  const cellMat = new THREE.MeshStandardMaterial({ color: 0x2a4a80, roughness: .25, metalness: .9 });

  for (const side of [-1, 1]) {
    for (let k = 0; k < 3; k++) {
      const z = -20 + k * 24;
      const wing = new THREE.Group();
      const rootX = side < 0 ? ROOMS.LOUNGE.x0 - 2 : ROOMS.BRIDGE.x1 + 2;
      wing.position.set(rootX, 16 + k * 5, z);

      // boom truss
      const p = parts();
      const L = 170;
      for (let i = 0; i < 34; i++) {
        const x = side * (4 + i * 5);
        p.b(5.2, 0.34, 0.34, x, 1.3, 1.3);
        p.b(5.2, 0.34, 0.34, x, 1.3, -1.3);
        p.b(5.2, 0.34, 0.34, x, -1.3, 0);
        p.b(0.3, 2.9, 0.3, x, 0, 1.3, 0, 0, i % 2 ? .7 : -.7);
        p.b(0.3, 2.9, 0.3, x, 0, -1.3, 0, 0, i % 2 ? -.7 : .7);
        p.b(0.3, 0.3, 2.9, x, 1.3, 0);
      }
      p.b(3.5, 3.5, 3.5, side * 3, 0, 0);
      wing.add(p.done(A.mat.steel));

      // gimbal
      wing.add(cyl(2.2, 2.6, 3.0, 12, A.mat.hullDark, side * 1.5, 0, 0, { rz: Math.PI / 2 }));

      // panel blades
      for (let b = 0; b < 4; b++) {
        const bx = side * (22 + b * 44);
        const pw = 40, ph = 30;
        const blade = new THREE.Group();
        blade.position.set(bx, 0, 0);
        const pl = new THREE.Mesh(new THREE.BoxGeometry(pw, 0.3, ph), panelMat);
        blade.add(pl);
        // cell grid
        const cg = parts();
        for (let i = 0; i < 8; i++) cg.b(0.35, 0.4, ph, -pw / 2 + (i + .5) * pw / 8, 0.2, 0);
        for (let j = 0; j < 6; j++) cg.b(pw, 0.4, 0.35, 0, 0.2, -ph / 2 + (j + .5) * ph / 6);
        blade.add(cg.done(cellMat));
        blade.add(box(pw + 1.2, 0.5, 1.0, A.mat.steel, 0, 0, ph / 2 + 0.4));
        blade.add(box(pw + 1.2, 0.5, 1.0, A.mat.steel, 0, 0, -ph / 2 - 0.4));
        wing.add(blade);
      }
      wing.rotation.x = -0.32 * side + rnd(-0.05, 0.05);
      push(wing);

      navLight(rootX + side * 176, 16 + k * 5, z, 0xff4040, 7, 1.3, k * .5 + (side > 0 ? .25 : 0));
    }
  }
}

/* ------------------------------------------------------------------ */
/* 5 — radiators                                                       */
/* ------------------------------------------------------------------ */

function radiators() {
  const finMat = new THREE.MeshStandardMaterial({
    color: 0xc9ccd0, roughness: .55, metalness: .35,
    emissive: 0x3a1408, emissiveIntensity: .6,
  });
  for (const side of [-1, 1]) {
    for (let k = 0; k < 3; k++) {
      const rig = new THREE.Group();
      rig.position.set(side * 30, ROOMS.CARGO.h + 3, -50 - k * 11);

      const p = parts();
      for (let i = 0; i < 12; i++) p.b(3.4, 0.5, 0.5, side * (2 + i * 3), 0, 0);
      for (let i = 0; i < 12; i++) p.b(0.4, 0.4, 3.0, side * (2 + i * 3), 0, 0, 0, i % 2 ? .6 : -.6);
      rig.add(p.done(A.mat.steel));

      for (let i = 0; i < 5; i++) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.28, 26, 15), finMat);
        fin.position.set(side * (7 + i * 7), 11, 0);
        rig.add(fin);
        const rib = parts();
        for (let j = 0; j < 6; j++) rib.b(0.5, 0.6, 15, 0, -11 + j * 4.4, 0);
        const rm = rib.done(A.mat.darkSteel);
        rm.position.copy(fin.position);
        rig.add(rm);
      }
      // header pipes
      for (let i = 0; i < 3; i++) {
        const pr = pipeRun(38, 0.22, A.mat.copper);
        pr.position.set(side * 19, -0.8 - i * 0.5, 0);
        rig.add(pr);
      }
      push(rig);
      navLight(side * 44, ROOMS.CARGO.h + 26, -50 - k * 11, 0xffffff, 4, 2.0, k * .7);
    }
  }
  // ventral radiator pair
  for (const side of [-1, 1]) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.3, 20, 46),
      new THREE.MeshStandardMaterial({ color: 0xb9bcc0, roughness: .6, metalness: .3, emissive: 0x2a1006, emissiveIntensity: .5 }));
    fin.position.set(side * 46, -14, -20);
    fin.rotation.z = side * 0.5;
    push(fin);
    push(box(1.0, 1.0, 44, A.mat.steel, side * 42, -4, -20));
  }
}

/* ------------------------------------------------------------------ */
/* 6 — drive block                                                     */
/* ------------------------------------------------------------------ */

function driveBlock() {
  const z0 = ROOMS.ENGINE.z0;
  const g = new THREE.Group();
  g.position.set(-2, 3.5, z0 - 12);

  const p = parts();
  p.b(64, 16, 20, 0, 0, 0);
  p.b(70, 4, 22, 0, -7, 0);
  p.b(58, 4, 22, 0, 7.5, 0);
  for (let i = 0; i < 9; i++) p.b(1.4, 18, 21, -30 + i * 7.5, 0, 0);
  for (const sx of [-1, 1]) p.b(4, 20, 24, sx * 33, 0, 0);
  g.add(p.done(A.mat.hullMid));

  // nozzles
  const nozzles = [];
  for (let i = 0; i < 5; i++) {
    const x = -26 + i * 13;
    const n = new THREE.Group();
    n.position.set(x, -1, -12);
    n.add(cyl(3.2, 5.4, 9, 18, A.mat.darkSteel, 0, 0, -4.5, { rx: Math.PI / 2, open: true }));
    n.add(cyl(3.4, 3.4, 2.2, 18, A.mat.hullDark, 0, 0, 1.0, { rx: Math.PI / 2 }));
    const glow = new THREE.Mesh(new THREE.CircleGeometry(4.9, 20),
      new THREE.MeshBasicMaterial({ color: 0x6fb0ff, transparent: true, opacity: .55, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    glow.position.z = -8.6;
    glow.rotation.y = Math.PI;
    n.add(glow);
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({
      map: A.tex.glowBlue, color: 0x9fd0ff, blending: THREE.AdditiveBlending,
      transparent: true, depthWrite: false, toneMapped: false,
    }));
    spr.scale.setScalar(18);
    spr.position.z = -10;
    n.add(spr);
    g.add(n);
    nozzles.push({ glow, spr, ph: i });
  }
  W.onUpdate((dt, t) => {
    for (const n of nozzles) {
      const f = 0.35 + Math.sin(t * 1.7 + n.ph) * 0.12 + Math.sin(t * 5.3 + n.ph * 2) * 0.05;
      n.glow.material.opacity = f;
      n.spr.scale.setScalar(14 + f * 12);
    }
  });

  // RCS quads and tankage
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const q = new THREE.Group();
    q.position.set(sx * 34, sy * 9, 6);
    for (let i = 0; i < 4; i++) {
      const a = i / 4 * Math.PI * 2;
      q.add(cyl(0.32, 0.5, 1.2, 8, A.mat.darkSteel, Math.cos(a) * 1.1, Math.sin(a) * 1.1, 0, { rx: Math.PI / 2 }));
    }
    q.add(box(3, 3, 2, A.mat.hullDark, 0, 0, 1.2));
    g.add(q);
  }
  for (let i = 0; i < 4; i++) {
    g.add(cyl(3.4, 3.4, 16, 14, A.mat.hullLight, -20 + i * 13, 12.5, 2, { rz: Math.PI / 2 }));
    g.add(cyl(3.6, 3.6, 0.5, 14, A.mat.darkSteel, -28 + i * 13, 12.5, 2, { rz: Math.PI / 2 }));
  }

  push(g);
  navLight(-2, 3.5 + 16, z0 - 12, 0xff4040, 8, 0.9, 0.2);

  // greeble
  for (let i = 0; i < 6; i++) {
    const gs = greebleSlab(10, 6, 0.8, pick([A.mat.hullDark, A.mat.steel]), 1.6);
    gs.position.set(-30 + i * 12, 12, z0 - 22.2);
    push(gs);
  }
}

/* ------------------------------------------------------------------ */
/* 7 — docking arms, tug cradle, antennae, sensor pods                 */
/* ------------------------------------------------------------------ */

function docking() {
  // two arms reaching out past the quarters
  for (const side of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(side < 0 ? -40 : 40, 8, 58);

    const p = parts();
    for (let i = 0; i < 10; i++) {
      p.b(6, 0.5, 0.5, side * (i * 6), 2, 2);
      p.b(6, 0.5, 0.5, side * (i * 6), 2, -2);
      p.b(6, 0.5, 0.5, side * (i * 6), -2, 0);
      p.b(0.4, 4.4, 0.4, side * (i * 6), 0, 2, 0, 0, i % 2 ? .8 : -.8);
      p.b(0.4, 0.4, 4.4, side * (i * 6), 2, 0);
    }
    p.b(9, 9, 9, side * 60, 0, 0);
    arm.add(p.done(A.mat.steel));

    // clamp head
    const head = new THREE.Group();
    head.position.set(side * 60, 0, 0);
    head.add(cyl(3.6, 4.2, 3.0, 12, A.mat.hullDark, 0, 0, 0, { rz: Math.PI / 2 }));
    for (let i = 0; i < 4; i++) {
      const a = i / 4 * Math.PI * 2;
      head.add(box(1.0, 3.0, 1.0, A.mat.steel, side * 2.6, Math.sin(a) * 3.4, Math.cos(a) * 3.4));
    }
    const ringL = new THREE.Mesh(new THREE.TorusGeometry(3.2, 0.25, 8, 24), A.emisBasic(0x67e8f9, .7));
    ringL.rotation.y = Math.PI / 2;
    ringL.position.x = side * 2.9;
    head.add(ringL);
    arm.add(head);
    push(arm);

    navLight(side * 100, 8, 58, side < 0 ? 0x60ff90 : 0xff4040, 7, 1.6, side < 0 ? 0 : .5);
    for (let i = 0; i < 4; i++)
      navLight(side * (44 + i * 14), 8, 58, 0xffffff, 3, 2.6, i * .35);
  }

  // a freighter berthed at the port arm
  const ship = new THREE.Group();
  ship.position.set(-108, 8, 58);
  const s = parts();
  s.b(26, 12, 12, -14, 0, 0);
  s.b(14, 9, 10, 4, 0, 0);
  s.b(10, 8, 9, 14, 0.5, 0);
  s.b(30, 1.4, 14, -14, 6.6, 0);
  s.b(30, 1.4, 14, -14, -6.6, 0);
  for (let i = 0; i < 6; i++) s.b(1.2, 13, 13, -25 + i * 4.6, 0, 0);
  for (const sy of [-1, 1]) for (const sz of [-1, 1]) s.b(24, 2, 2, -14, sy * 6, sz * 6);
  ship.add(s.done(A.mat.hullWarm));
  for (let i = 0; i < 3; i++) {
    ship.add(cyl(2.2, 3.0, 5, 12, A.mat.darkSteel, -30, -3 + i * 3, 0, { rz: Math.PI / 2, open: true }));
  }
  ship.add(box(6, 3, 8, A.mat.glassTint, 17, 2, 0));
  for (let i = 0; i < 10; i++) litPanel(-24 + i * 3, 2.5, 6.1, 1.4, 1.0, 0);
  for (let i = 0; i < 10; i++) litPanel(-24 + i * 3, 2.5, -6.1, 1.4, 1.0, Math.PI);
  push(ship);
  navLight(-108, 16, 58, 0xffffff, 5, 1.8, .2);
  const nm = decal('TARSIS  LINE', 10, 2, '#e8eef2', .6);
  nm.position.set(-116, 11, 64.2);
  push(nm);

  // sensor pods scattered on the hull edges
  for (let i = 0; i < 14; i++) {
    const pod = new THREE.Group();
    const R = pick([ROOMS.LOUNGE, ROOMS.BRIDGE, ROOMS.CARGO, ROOMS.QUARTERS, ROOMS.ENGINE, ROOMS.SERVER, ROOMS.WORKSHOP]);
    const x = rand() > .5 ? R.x0 - 1.6 : R.x1 + 1.6;
    const z = rnd(R.z0 + 3, R.z1 - 3);
    pod.position.set(x, rnd(2, R.h), z);
    pod.add(box(1.4, 1.4, 1.4, A.mat.hullDark));
    pod.add(cyl(0.5, 0.6, 1.6, 8, A.mat.steel, x > 0 ? 1.1 : -1.1, 0, 0, { rz: Math.PI / 2 }));
    pod.add(sph(0.4, A.mat.glassTint, x > 0 ? 1.9 : -1.9, 0, 0, 10));
    push(pod);
    if (i % 3 === 0) navLight(x, pod.position.y + 1.4, z, 0x60ff90, 2.5, 2.2, i * .3);
  }

  // whip antennae
  for (let i = 0; i < 10; i++) {
    const R = pick([ROOMS.CARGO, ROOMS.QUARTERS, ROOMS.LOUNGE, ROOMS.BRIDGE, ROOMS.N_HALL, ROOMS.S_HALL]);
    const x = rnd(R.x0 + 2, R.x1 - 2), z = rnd(R.z0 + 2, R.z1 - 2);
    const h = rnd(6, 16);
    push(cyl(0.06, 0.14, h, 5, A.mat.steel, x, R.h + 1.5 + h / 2, z));
    push(box(0.5, 0.5, 0.5, A.mat.hullDark, x, R.h + 1.6, z));
  }

  // handrails / EVA translation paths along the belly
  const rails = parts();
  for (let i = 0; i < 40; i++) {
    rails.c(0.09, 0.09, 3.4, 5, -70 + i * 3.6, -2.3, 24, 0, 0, Math.PI / 2);
    rails.b(0.16, 0.5, 0.16, -70 + i * 3.6 - 1.5, -2.05, 24);
    rails.b(0.16, 0.5, 0.16, -70 + i * 3.6 + 1.5, -2.05, 24);
  }
  push(rails.done(A.mat.plasticY));
}

/* ------------------------------------------------------------------ */
/* 8 — the greeble pass                                                */
/* ------------------------------------------------------------------ */

function greeblePass() {
  // tanks, bottles and machinery bolted to the flanks of the big modules
  const spots = [
    [ROOMS.CARGO.x1 + 2.6, 4, -50], [ROOMS.CARGO.x1 + 2.6, 4, -64],
    [ROOMS.ENGINE.x0 - 2.6, 5, -50], [ROOMS.ENGINE.x0 - 2.6, 5, -66],
    [ROOMS.QUARTERS.x1 + 2.6, 3, 48], [ROOMS.QUARTERS.x1 + 2.6, 3, 62],
    [ROOMS.HYDRO.x0 - 2.6, 4, 48], [ROOMS.HYDRO.x0 - 2.6, 4, 62],
    [ROOMS.SERVER.x1 + 2.6, 2.6, 26], [ROOMS.WORKSHOP.x1 + 2.6, 2.6, -26],
    [ROOMS.MED.x0 - 2.6, 2.6, 26], [ROOMS.AIRLOCK.x0 - 2.6, 2.6, -26],
    [ROOMS.N_HALL.x1 + 2.2, 2.6, 37], [ROOMS.S_HALL.x0 - 2.2, 2.6, -37],
  ];
  for (const [x, y, z] of spots) {
    const cluster = new THREE.Group();
    cluster.position.set(x, y, z);
    for (let i = 0; i < 4; i++) {
      const r = rnd(0.7, 1.5), h = rnd(3, 7);
      cluster.add(cyl(r, r, h, 12, pick([A.mat.hullLight, A.mat.hullWarm, A.mat.steel]),
        rnd(-1, 1), rnd(-1, 2), -3 + i * 2));
      cluster.add(cyl(r * 1.1, r * 1.1, 0.3, 12, A.mat.darkSteel, 0, h / 2 + rnd(-1, 2), -3 + i * 2));
    }
    for (let i = 0; i < 3; i++) {
      const pr = pipeRun(rnd(4, 9), rnd(0.1, 0.2), pick([A.mat.copper, A.mat.brass]));
      pr.rotation.y = Math.PI / 2;
      pr.position.set(rnd(-1, 1), rnd(-1, 3), 0);
      cluster.add(pr);
    }
    const gf = greebleField(rndInt(30, 60), { x: 3, y: 5, z: 9 }, pick([A.mat.hullDark, A.mat.steel]));
    cluster.add(gf);
    push(cluster);
  }

  // panel-line greeble sheets over the large flat roofs
  for (const key of ['CARGO', 'ENGINE', 'LOUNGE', 'BRIDGE', 'QUARTERS']) {
    const R = ROOMS[key];
    for (let i = 0; i < 6; i++) {
      const gs = greebleSlab(rnd(5, 12), rnd(4, 10), rnd(0.5, 1.6),
        pick([A.mat.hullDark, A.mat.hullMid, A.mat.steel, A.mat.hullWarm]), 1.3);
      gs.rotation.x = -Math.PI / 2;
      gs.position.set(rnd(R.x0 + 4, R.x1 - 4), R.h + 1.9, rnd(R.z0 + 4, R.z1 - 4));
      push(gs);
    }
  }

  // a scattering of thruster quads around the perimeter for station keeping
  for (let i = 0; i < 12; i++) {
    const R = pick([ROOMS.LOUNGE, ROOMS.BRIDGE, ROOMS.CARGO, ROOMS.QUARTERS, ROOMS.ENGINE]);
    const sx = rand() > .5 ? 1 : -1;
    const x = sx > 0 ? R.x1 + 1.4 : R.x0 - 1.4;
    const z = rnd(R.z0 + 4, R.z1 - 4);
    const q = new THREE.Group();
    q.position.set(x, rnd(1, R.h - 1), z);
    q.add(box(2.2, 2.2, 2.4, A.mat.hullDark));
    for (let j = 0; j < 4; j++) {
      const a = j / 4 * Math.PI * 2;
      q.add(cyl(0.28, 0.44, 1.0, 8, A.mat.darkSteel, sx * 1.4, Math.sin(a) * 0.7, Math.cos(a) * 0.7, { rz: Math.PI / 2 }));
    }
    push(q);
  }
}

/* ------------------------------------------------------------------ */
/* build                                                               */
/* ------------------------------------------------------------------ */

export function buildExterior(world) {
  W = world;
  seed(4242);
  G = new THREE.Group();
  G.name = 'exterior';
  world.station.add(G);
  winXforms.length = 0;
  navLights.length = 0;

  primaryHull();
  spine();
  habitatRing();
  solarWings();
  radiators();
  driveBlock();
  docking();
  greeblePass();

  // ---- flush every queued lit panel into one instanced draw --------------
  winMat = new THREE.MeshBasicMaterial({
    map: A.tex.windows, transparent: true, toneMapped: false,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const inst = new THREE.InstancedMesh(winGeo, winMat, winXforms.length);
  const col = new THREE.Color();
  for (let i = 0; i < winXforms.length; i++) {
    inst.setMatrixAt(i, winXforms[i]);
    const warm = rand();
    col.setRGB(0.65 + warm * 0.35, 0.72 + warm * 0.22, 0.95 - warm * 0.25)
      .multiplyScalar(rand() > 0.08 ? rnd(0.5, 1.0) : 0.06);
    inst.setColorAt(i, col);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.frustumCulled = false;
  G.add(inst);
  world.exteriorWindows = winXforms.length;

  // ---- blinkers -----------------------------------------------------------
  world.onUpdate((dt, t) => {
    for (let i = 0; i < navLights.length; i++) {
      const n = navLights[i];
      const f = Math.sin(t / n.rate * 2.6 + n.phase * 6.2);
      n.s.material.opacity = f > 0.55 ? 1 : 0.06;
      n.s.scale.setScalar(n.size * (f > 0.55 ? 1 : 0.55));
    }
  });

  // ---- the exterior never collides ---------------------------------------
  G.traverse(o => { if (o.userData) o.userData.collider = false; });

  return G;
}
