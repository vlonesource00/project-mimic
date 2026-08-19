// interior.js — the walkable station.
//
// Deck plan (metres, y = 0 is the deck floor).  Everything is axis-aligned on a
// coarse module grid so the exterior hull in exterior.js can wrap it without
// guessing.  Wall ownership rule: where two rooms share a boundary the TALLER
// room builds the wall; on a tie the corridor builds it.  That keeps every
// surface single-sided in the collider and avoids coplanar z-fighting.
//
//                                 +Z
//        [ HYDROPONICS ] [ CREW QUARTERS ]
//        [ ============ NORTH HALL ===== ]
//        [ MEDBAY ]  |N|  [ SERVER FARM ]
//   [LOUNGE]-[W]-[  CENTRAL  HUB  ]-[E]-[BRIDGE]
//        [ EVA/AIRLOCK ] |S| [ WORKSHOP ]
//        [ ============ SOUTH HALL ===== ]
//        [ REACTOR HALL ] [ CARGO / BAY ]
//                                 -Z
//
import * as THREE from 'three';
import { A, ScreenTex, rand, rnd, rndInt, pick, seed } from './assets.js';
import {
  box, cyl, sph, group, mergeParts, boxGeo, panelWall, buildRoom,
  windowUnit, porthole, greebleSlab, pipeRun, ceilingStrip, wallLight,
  statusLight, console_, chair, crate, locker, bunk, table, sofa, plant,
  monitorArm, pipeWallCluster, valve, ductRun, sign, decal, pressureDoor,
  catwalk, stairs, ladder,
} from './props.js';
import { CIVIC_ROOMS, buildCivic, updateCivic } from './civic.js';

/* ------------------------------------------------------------------ */
/* deck plan                                                           */
/* ------------------------------------------------------------------ */

export const ROOMS = {
  HUB:      { x0: -14,  x1: 14,   z0: -14, z1: 14,  h: 9.0 },
  W_COR:    { x0: -40,  x1: -14,  z0: -2.6, z1: 2.6, h: 4.2 },
  E_COR:    { x0: 14,   x1: 40,   z0: -2.6, z1: 2.6, h: 4.2 },
  N_COR:    { x0: -2.6, x1: 2.6,  z0: 14,  z1: 34,  h: 4.2 },
  S_COR:    { x0: -2.6, x1: 2.6,  z0: -34, z1: -14, h: 4.2 },
  LOUNGE:   { x0: -78,  x1: -40,  z0: -22, z1: 22,  h: 7.0 },
  BRIDGE:   { x0: 40,   x1: 74,   z0: -17, z1: 17,  h: 5.5 },
  MED:      { x0: -32,  x1: -2.6, z0: 18,  z1: 34,  h: 4.2 },
  SERVER:   { x0: 2.6,  x1: 32,   z0: 18,  z1: 34,  h: 4.2 },
  AIRLOCK:  { x0: -32,  x1: -2.6, z0: -34, z1: -18, h: 4.2 },
  WORKSHOP: { x0: 2.6,  x1: 32,   z0: -34, z1: -18, h: 4.2 },
  N_HALL:   { x0: -34,  x1: 34,   z0: 34,  z1: 40,  h: 4.2 },
  S_HALL:   { x0: -34,  x1: 34,   z0: -40, z1: -34, h: 4.2 },
  HYDRO:    { x0: -34,  x1: -2,   z0: 40,  z1: 70,  h: 7.5 },
  QUARTERS: { x0: -2,   x1: 34,   z0: 40,  z1: 70,  h: 4.2 },
  ENGINE:   { x0: -36,  x1: -2,   z0: -76, z1: -40, h: 11.0 },
  CARGO:    { x0: -2,   x1: 36,   z0: -76, z1: -40, h: 9.0 },
};

// the civilian quarter hangs off the east end of the North Gallery
Object.assign(ROOMS, CIVIC_ROOMS);

const DW = 3.1;    // door opening width
const DH = 3.25;   // door opening height
const op = (c, w = DW, v0 = 0, v1 = DH) => ({ a0: c - w / 2, a1: c + w / 2, v0, v1 });

/* ------------------------------------------------------------------ */
/* local helpers                                                       */
/* ------------------------------------------------------------------ */

let W = null;                       // module-scope world, set by buildInterior

function S(kind, w, h) {            // registered animated screen texture
  const s = new ScreenTex(kind, w, h);
  W.screens.push(s);
  return s;
}

function lamp(g, x, y, z, color, intensity, dist) {
  const l = new THREE.PointLight(color, intensity, dist, 2);
  l.position.set(x, y, z);
  l.userData.base = intensity;
  g.add(l);
  W.lights.push(l);
  return l;
}

/** A run of glazed openings along one wall. Returns opening descriptors for buildRoom. */
function winRun(g, o) {
  const ops = [];
  const n = o.count;
  const step = n > 1 ? (o.to - o.from) / (n - 1) : 0;
  for (let i = 0; i < n; i++) {
    const c = n > 1 ? o.from + i * step : (o.from + o.to) / 2;
    ops.push({ a0: c - o.w / 2, a1: c + o.w / 2, v0: o.b, v1: o.b + o.h });
    const u = windowUnit(o.w, o.h, o.cols ?? 3, o.rows ?? 2, o.opts || {});
    if (o.axis === 'x') { u.position.set(o.at, o.b, c); u.rotation.y = o.faceIn > 0 ? Math.PI / 2 : -Math.PI / 2; }
    else { u.position.set(c, o.b, o.at); u.rotation.y = o.faceIn > 0 ? 0 : Math.PI; }
    g.add(u);
    W.windowCount++;
  }
  return ops;
}

/** Round portholes punched through a wall. Returns opening descriptors. */
function portRun(g, o) {
  const ops = [];
  const n = o.count;
  const step = n > 1 ? (o.to - o.from) / (n - 1) : 0;
  const d = o.r * 2 + 0.1;
  for (let i = 0; i < n; i++) {
    const c = n > 1 ? o.from + i * step : (o.from + o.to) / 2;
    ops.push({ a0: c - d / 2, a1: c + d / 2, v0: o.y - d / 2, v1: o.y + d / 2 });
    const p = porthole(o.r);
    if (o.axis === 'x') { p.position.set(o.at, o.y, c); p.rotation.y = Math.PI / 2; }
    else { p.position.set(c, o.y, o.at); }
    g.add(p);
    W.windowCount++;
  }
  return ops;
}

/** Pressure door in a doorway, wired up as a dynamic collider + interactable. */
function door(g, x, z, ry, label, opts = {}) {
  const w = opts.w ?? 2.6, h = opts.h ?? 3.05;
  const d = pressureDoor(w, h, S('door', 128, 96).tex);
  d.group.position.set(x, 0, z);
  d.group.rotation.y = ry;
  g.add(d.group);

  const anchor = new THREE.Object3D();
  anchor.position.set(0, h / 2, 0);
  d.group.add(anchor);
  const alongX = Math.abs(Math.cos(ry)) > 0.5;
  const size = alongX ? new THREE.Vector3(w + .3, h, 0.6) : new THREE.Vector3(0.6, h, w + .3);
  W.collider.addDynamic(anchor, size, () => d.t < 0.55);

  d.label = label;
  d.pos = new THREE.Vector3(x, 1.3, z);
  d.auto = opts.auto !== false;
  d.locked = !!opts.locked;
  W.doors.push(d);

  W.addInteractable({
    object: d.group, radius: 3.6,
    label: () => d.locked ? `${label} — LOCKED` : (d.target > .5 ? `Close ${label}` : `Open ${label}`),
    onUse: () => {
      if (d.locked) { W.emit('toast', { text: `${label}: access denied — hatch is locked`, kind: 'red' }); return; }
      d.auto = false;
      d.target = d.target > .5 ? 0 : 1;
      setTimeout(() => { d.auto = opts.auto !== false; }, 6000);
    },
  });
  return d;
}

/** Wall-mounted terminal that opens the full-screen overlay. */
function terminal(g, x, y, z, ry, title, sub, body, kind = 'log') {
  const t = new THREE.Group();
  t.position.set(x, y, z); t.rotation.y = ry;
  t.add(box(1.15, 0.86, 0.14, A.mat.hullDark, 0, 0, 0, { collider: true }));
  t.add(box(1.25, 0.1, 0.22, A.mat.darkSteel, 0, -0.48, 0.03));
  const tex = S(kind, 320, 240).tex;
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.98, 0.7),
    new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  scr.position.set(0, 0.03, 0.076);
  t.add(scr);
  for (let i = 0; i < 4; i++) {
    const l = statusLight(pick([0x39ff88, 0x67e8f9, 0xffb347]));
    l.position.set(-0.45 + i * 0.3, -0.44, 0.09);
    l.userData.blink = rand() > .5 ? rnd(.6, 2.4) : 0;
    W.blinkers.push(l);
    t.add(l);
  }
  g.add(t);
  W.addInteractable({
    object: t, radius: 2.6, label: `Read ${title}`,
    onUse: () => W.emit('screen', { title, sub, body }),
  });
  return t;
}

/** Small pickup-able prop. */
function pickup(g, mesh, x, y, z, name) {
  mesh.position.set(x, y, z);
  mesh.userData.pickup = { name, r: 0.3 };
  g.add(mesh);
  W.addInteractable({
    object: mesh, radius: 2.2, label: `Pick up ${name}`,
    onUse: () => W.emit('carry', mesh),
  });
  W.pickups.push(mesh);
  return mesh;
}

function mug(color = 0xd8dde2) {
  const g = new THREE.Group();
  g.add(cyl(0.055, 0.048, 0.11, 12, new THREE.MeshStandardMaterial({ color, roughness: .5 })));
  const h = new THREE.Mesh(new THREE.TorusGeometry(0.038, 0.011, 6, 12),
    new THREE.MeshStandardMaterial({ color, roughness: .5 }));
  h.position.set(0.06, 0.01, 0); h.rotation.y = Math.PI / 2;
  g.add(h);
  g.add(cyl(0.045, 0.045, 0.005, 12, A.emis(0x3a2410, .6), 0, 0.05, 0));
  return g;
}

function tablet(kind = 'vitals') {
  const g = new THREE.Group();
  g.add(box(0.3, 0.02, 0.42, A.mat.hullDark));
  const s = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.37),
    new THREE.MeshBasicMaterial({ map: S(kind, 128, 176).tex, toneMapped: false }));
  s.rotation.x = -Math.PI / 2; s.position.y = 0.012;
  g.add(s);
  return g;
}

function toolProp() {
  const g = new THREE.Group();
  g.add(box(0.34, 0.05, 0.06, A.mat.steel));
  g.add(box(0.13, 0.07, 0.08, A.mat.plasticY, -0.12, 0, 0));
  g.add(box(0.06, 0.13, 0.1, A.mat.steel, 0.15, 0.04, 0));
  return g;
}

function helmetProp() {
  const g = new THREE.Group();
  g.add(sph(0.19, A.mat.plasticW, 0, 0, 0, 14));
  const v = new THREE.Mesh(new THREE.SphereGeometry(0.185, 14, 10, -0.9, 1.8, 0.7, 1.0), A.mat.glassTint);
  g.add(v);
  g.add(cyl(0.15, 0.16, 0.07, 12, A.mat.steel, 0, -0.17, 0));
  return g;
}

/** Ceiling light strips laid over a rectangle. */
function ceilLights(g, x0, x1, z0, z1, y, rows = 2, mat = A.mat.lampWhite) {
  const len = (x1 - x0) * 0.86;
  for (let i = 0; i < rows; i++) {
    const z = z0 + (z1 - z0) * (i + 1) / (rows + 1);
    const s = ceilingStrip(len, mat);
    s.position.set((x0 + x1) / 2, y - 0.12, z);
    g.add(s);
    W.lampMats.add(mat);
  }
}

/** Wall sconces spaced along a straight run. */
function sconces(g, axis, at, from, to, y, n, ry) {
  for (let i = 0; i < n; i++) {
    const c = from + (to - from) * (i + 0.5) / n;
    const l = wallLight();
    if (axis === 'x') l.position.set(at, y, c); else l.position.set(c, y, at);
    l.rotation.y = ry;
    g.add(l);
  }
}

/** Floor stripe / hazard markings. */
function stripe(g, x, z, w, d, mat = A.mat.hazard) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat);
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, 0.012, z);
  g.add(m);
  return m;
}

function label(g, text, x, y, z, ry, w = 2.4, h = 0.5, color = '#67e8f9') {
  const s = sign(text, w, h, color);
  s.position.set(x, y, z); s.rotation.y = ry;
  g.add(s);
  return s;
}

function floorText(g, text, x, z, w, rot = 0, color = '#8fa4ae') {
  const d = decal(text, w, w * 0.22, color, .45);
  d.rotation.x = -Math.PI / 2;
  d.rotation.z = rot;
  d.position.set(x, 0.014, z);
  g.add(d);
  return d;
}

/** Structural clutter along a corridor: pipes overhead, ducts, conduit. */
function serviceRun(g, axis, cx, cz, len, y) {
  const rot = axis === 'x' ? 0 : Math.PI / 2;
  for (let i = 0; i < 3; i++) {
    const p = pipeRun(len, rnd(0.07, 0.13), pick([A.mat.steel, A.mat.copper, A.mat.brass, A.mat.darkSteel]));
    p.position.set(cx, y - 0.25 - i * 0.02, cz + (axis === 'x' ? -1.1 + i * 0.34 : 0));
    if (axis === 'z') { p.rotation.y = rot; p.position.set(cx - 1.1 + i * 0.34, y - 0.25, cz); }
    g.add(p);
  }
  const d = ductRun(len * 0.9, 0.62, 0.44);
  d.position.set(cx, y - 0.42, cz + (axis === 'x' ? 1.2 : 0));
  if (axis === 'z') { d.rotation.y = rot; d.position.set(cx + 1.2, y - 0.42, cz); }
  g.add(d);
}

/* ------------------------------------------------------------------ */
/* main build                                                          */
/* ------------------------------------------------------------------ */

export function buildInterior(world) {
  W = world;
  seed(1337);
  world.screens = [];
  world.doors = [];
  world.lights = [];
  world.blinkers = [];
  world.pickups = [];
  world.lampMats = new Set([A.mat.lampWhite, A.mat.lampCyan, A.mat.lampAmber, A.mat.lampGreen, A.mat.lampGrow,
    A.mat.lampWarm, A.mat.lampSoft]);
  world.windowCount = 0;

  const g = new THREE.Group();
  g.name = 'interior';
  world.station.add(g);

  hub(g);
  corridors(g);
  lounge(g);
  bridge(g);
  medbay(g);
  serverFarm(g);
  evaBay(g);
  workshop(g);
  halls(g);
  hydroponics(g);
  quarters(g);
  reactor(g);
  cargo(g);
  buildCivic(g, { world, S, lamp, door, terminal, pickup, label, floorText, mug });

  wireSystems(g);
  world.onUpdate(dt => updateCivic(world, dt));

  world.playerSpawn = new THREE.Vector3(0, 1.0, -6);
  return g;
}

/* ------------------------------------------------------------------ */
/* CENTRAL HUB — two-storey atrium with a glazed roof                  */
/* ------------------------------------------------------------------ */

function hub(g) {
  const R = ROOMS.HUB;
  g.add(buildRoom({
    ...R, noCeiling: true,
    wallMat: A.mat.wall, floorMat: A.mat.floor,
    openings: {
      w: [op(0)], e: [op(0)], s: [op(0)], n: [op(0)],
    },
  }));

  // ---- glazed atrium roof -------------------------------------------------
  const yC = R.h;
  g.add(box(28, 0.3, 7, A.mat.ceiling, 0, yC + 0.15, -10.5, { collider: true }));
  g.add(box(28, 0.3, 7, A.mat.ceiling, 0, yC + 0.15, 10.5, { collider: true }));
  g.add(box(7, 0.3, 14, A.mat.ceiling, -10.5, yC + 0.15, 0, { collider: true }));
  g.add(box(7, 0.3, 14, A.mat.ceiling, 10.5, yC + 0.15, 0, { collider: true }));
  const skyGlass = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), A.mat.glass);
  skyGlass.rotation.x = -Math.PI / 2;
  skyGlass.position.set(0, yC + 0.1, 0);
  skyGlass.renderOrder = 3;
  g.add(skyGlass);
  const mull = [];
  for (let i = -3; i <= 3; i++) {
    mull.push({ geo: boxGeo(0.16, 0.3, 14, 1), pos: [i * 2.33, 0, 0] });
    mull.push({ geo: boxGeo(14, 0.3, 0.16, 1), pos: [0, 0, i * 2.33] });
  }
  const mullM = mergeParts(mull, A.mat.darkSteel, true);
  mullM.position.y = yC + 0.14;
  g.add(mullM);
  W.windowCount += 4;

  // ---- mezzanine ring at 4.8 ---------------------------------------------
  const my = 4.8;
  const deck = (x0, x1, z0, z1) =>
    g.add(box(x1 - x0, 0.36, z1 - z0, A.mat.floor, (x0 + x1) / 2, my - 0.18, (z0 + z1) / 2, { collider: true, tex: .4 }));
  deck(-13.8, -9.3, -13.8, -4.6);
  deck(-13.8, -9.3, 4.4, 13.8);
  deck(9.3, 13.8, -13.8, 13.8);
  deck(-9.3, 9.3, 9.3, 13.8);
  deck(-9.3, 9.3, -13.8, -9.3);

  // railings around the void
  const rail = [];
  const railSeg = (x0, x1, z0, z1) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const ang = Math.atan2(z1 - z0, x1 - x0);
    for (const h of [1.02, 0.56]) {
      rail.push({ geo: new THREE.CylinderGeometry(0.035, 0.035, len, 6), pos: [cx, my + h, cz], rot: [Math.PI / 2, 0, -ang] });
    }
    const n = Math.max(2, Math.round(len / 1.5));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      rail.push({ geo: new THREE.CylinderGeometry(0.04, 0.04, 1.02, 6), pos: [x0 + (x1 - x0) * t, my + 0.51, z0 + (z1 - z0) * t] });
    }
  };
  railSeg(-9.3, 9.3, 9.3, 9.3);
  railSeg(-9.3, 9.3, -9.3, -9.3);
  railSeg(9.3, 9.3, -9.3, 9.3);
  railSeg(-9.3, -9.3, 4.4, 9.3);
  railSeg(-9.3, -9.3, -9.3, -4.6);
  g.add(mergeParts(rail, A.mat.steel, true));

  // stairs up the west side
  const st = stairs(9.2, my, 2.6, 16);
  st.position.set(-11.6, 0, -0.1);
  g.add(st);
  floorText(g, 'UP  DECK 2', -11.6, -6.2, 2.4, Math.PI);

  // ---- centrepiece: holotable with a slowly turning station model --------
  const holo = new THREE.Group();
  holo.position.set(0, 0, 0);
  holo.add(cyl(2.4, 2.8, 0.9, 16, A.mat.hullDark, 0, 0.45, 0, { collider: true }));
  holo.add(cyl(2.55, 2.55, 0.12, 16, A.mat.darkSteel, 0, 0.96, 0, { collider: true }));
  const ringGeo = new THREE.TorusGeometry(2.5, 0.05, 8, 40);
  const ringM = new THREE.Mesh(ringGeo, A.emisBasic(0x67e8f9, .55));
  ringM.rotation.x = Math.PI / 2; ringM.position.y = 1.02;
  holo.add(ringM);
  const proj = new THREE.Group();
  proj.position.y = 2.05;
  // 26 overlapping additive wireframes stack up fast — keep each one faint so
  // the projection reads as lines rather than one blown-out white lump.
  const hm = new THREE.MeshBasicMaterial({ color: 0x6fd8ee, transparent: true, opacity: .16, blending: THREE.AdditiveBlending, depthWrite: false, wireframe: true });
  const parts = [];
  for (let i = 0; i < 26; i++) {
    parts.push({
      geo: boxGeo(rnd(.2, 1.6), rnd(.15, .7), rnd(.2, 1.4), 1),
      pos: [rnd(-1.6, 1.6), rnd(-.5, .5), rnd(-1.6, 1.6)],
    });
  }
  proj.add(mergeParts(parts, hm));
  const hring = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.03, 6, 48), hm);
  hring.rotation.x = Math.PI / 2;
  proj.add(hring);
  holo.add(proj);
  const cone = new THREE.Mesh(new THREE.ConeGeometry(2.3, 1.9, 20, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: .028, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
  cone.position.y = 1.9;
  holo.add(cone);
  g.add(holo);
  W.onUpdate((dt, t) => { proj.rotation.y = t * 0.18; hring.rotation.z = -t * 0.4; });
  lamp(g, 0, 2.6, 0, 0x67e8f9, 8, 20);

  W.addInteractable({
    // the table is 2.8 m in radius and its origin sits on the floor, so the
    // reach has to clear both the plinth and the 1.64 m eye height
    object: holo, radius: 5.8, label: 'Inspect station schematic',
    onUse: () => W.emit('screen', {
      title: 'KESTREL STATION — STRUCTURAL SCHEMATIC',
      sub: 'Hull integrity 98.4%  ·  Pressurised volume 214 640 m³  ·  Crew 84 / 220',
      body: [
        'PRIMARY DECK — the cruciform you are standing in. Central hub (atrium, deck 1–2),',
        'four radial trunk corridors, twelve compartments. Rated for 2.1 atmospheres',
        'overpressure; every trunk can be isolated at the pressure doors in under 900 ms.',
        '',
        'DORSAL SPINE — comms mast, primary radiator fins, long-baseline interferometer.',
        'VENTRAL — reactor hall, coolant loops, cargo bay 1, tug cradle.',
        'HABITAT RING — 0.38 g at the rim, 4.1 rpm. Currently spinning nominal.',
        'SOLAR WINGS — 6 × 11 400 m² gallium-arsenide arrays, gimballed sunward.',
        '',
        'ANOMALY: station-keeping burn budget is 18% above projection. The Cygnus X-1',
        'halo orbit is noisier than the survey model predicted. Flight ops are aware.',
      ].join('\n'),
    }),
  });

  // ---- ground-floor furniture --------------------------------------------
  for (let i = 0; i < 4; i++) {
    const a = i / 4 * Math.PI * 2 + 0.4;
    const s = sofa(2.6);
    s.position.set(Math.cos(a) * 7.6, 0, Math.sin(a) * 7.6);
    s.rotation.y = -a + Math.PI / 2;
    g.add(s);
    const p = plant(1.2 + rand() * .5);
    p.position.set(Math.cos(a + .45) * 9.4, 0, Math.sin(a + .45) * 9.4);
    g.add(p);
  }
  const t1 = table(1.4, 1.4, 0.5); t1.position.set(6.4, 0, 6.4); g.add(t1);
  pickup(g, mug(0xe8e2d4), 6.4, 0.5, 6.4, 'ceramic mug');
  pickup(g, tablet('orbit'), 6.9, 0.51, 6.0, 'data slate');

  const t2 = table(1.4, 1.4, 0.5); t2.position.set(-6.4, 0, 6.4); g.add(t2);
  // chess-ish board
  const bd = box(0.7, 0.03, 0.7, A.mat.black, -6.4, 0.52, 6.4); g.add(bd);
  const pcs = [];
  for (let i = 0; i < 14; i++) {
    pcs.push({ geo: new THREE.CylinderGeometry(0.028, 0.036, 0.09, 8), pos: [rnd(-.3, .3), 0.045, rnd(-.3, .3)] });
  }
  const pm = mergeParts(pcs, A.mat.plasticW); pm.position.set(-6.4, 0.53, 6.4); g.add(pm);

  // directory kiosk + notice wall
  terminal(g, -13.6, 1.7, -8, Math.PI / 2, 'STATION DIRECTORY',
    'Deck 1 · Central Hub · Node A0',
    [
      'WEST TRUNK  →  Observation Lounge "The Long Window"',
      'EAST TRUNK  →  Command Bridge (restricted, badge tier 2)',
      'NORTH TRUNK →  Medbay · Server Farm · North Hall · Hydroponics · Crew Quarters',
      'SOUTH TRUNK →  EVA Bay · Workshop · South Hall · Reactor Hall · Cargo Bay 1',
      '',
      'NOTICES',
      '· Ring spin-down drill Thursday 0600. Secure loose objects on decks 3–5.',
      '· Hydroponics reports the second cherry-tomato cultivar has actually fruited.',
      '  Sign-up sheet is by the airlock. One each. Rana is counting them.',
      '· Someone keeps leaving mugs on the holotable. The holotable is not a table.',
      '· Reactor hall walkway 2 is closed pending a vibration survey.',
    ].join('\n'), 'log');

  label(g, 'CENTRAL HUB · A0', 0, 6.2, -13.7, 0, 6, 0.9, '#ffb347');
  label(g, 'DECK 1', -13.7, 3.4, 4, Math.PI / 2, 2.2, 0.5);
  floorText(g, 'W  ←  LOUNGE', -8.5, 0, 5.5, -Math.PI / 2);
  floorText(g, 'E  →  BRIDGE', 8.5, 0, 5.5, Math.PI / 2);
  floorText(g, 'N ↑ HAB', 0, 8.5, 4.4, 0);
  floorText(g, 'S ↓ ENG', 0, -8.5, 4.4, Math.PI);

  // hanging banners
  for (const [x, z, txt] of [[-6, -12.5, 'SURVEY'], [6, -12.5, 'APHELION'], [-6, 12.5, 'KX-9'], [6, 12.5, 'DEEP FIELD']]) {
    const b = decal(txt, 1.6, 3.6, '#67e8f9', .35, 0);
    b.position.set(x, 6.4, z); g.add(b);
    const bb = box(1.7, 0.06, 0.06, A.mat.steel, x, 8.25, z); g.add(bb);
  }

  // vending + coffee
  const vend = new THREE.Group();
  vend.position.set(12.4, 0, -11.6);
  vend.add(box(1.2, 2.1, 0.8, A.mat.hullMid, 0, 1.05, 0, { collider: true }));
  const vs = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 1.2),
    new THREE.MeshBasicMaterial({ map: S('bars', 128, 176).tex, toneMapped: false }));
  vs.position.set(0, 1.35, 0.41); vend.add(vs);
  vend.add(box(0.9, 0.35, 0.1, A.mat.black, 0, 0.5, 0.4));
  g.add(vend);
  W.addInteractable({
    object: vend, radius: 2.4, label: 'Use ration dispenser',
    onUse: () => {
      const m = mug(pick([0xd8dde2, 0xc7a17a, 0x8fbcd4]));
      pickup(g, m, 12.4, 0.62, -10.9, 'hot drink');
      W.emit('toast', { text: 'Dispenser: ration credit deducted. Careful, it is hot.', kind: 'green' });
    },
  });

  // ceiling / mezzanine lighting
  for (let i = 0; i < 4; i++) {
    const a = i / 4 * Math.PI * 2;
    const s = ceilingStrip(6, A.mat.lampWhite);
    s.position.set(Math.cos(a) * 11.2, my + 3.2, Math.sin(a) * 11.2);
    s.rotation.y = a;
    g.add(s);
  }
  lamp(g, 0, 7.6, 0, 0xbcd8ff, 22, 40);
  lamp(g, -10, 4.2, -10, 0xffd7a0, 8, 20);
  lamp(g, 10, 4.2, 10, 0xffd7a0, 8, 20);

  // mezzanine props
  for (let i = 0; i < 6; i++) {
    const c = crate(0.8, pick([A.mat.hullWarm, A.mat.hullMid]));
    c.position.set(rnd(10, 13), my + 0.34, rnd(-12, 12));
    c.rotation.y = rnd(0, 3);
    g.add(c);
  }
  const mt = table(2.0, 0.9, 0.78); mt.position.set(-11.5, my, 11.5); g.add(mt);
  const mc = chair(); mc.position.set(-11.5, my, 10.3); mc.rotation.y = Math.PI; g.add(mc);
  W.addInteractable({ object: mc, radius: 2, label: 'Sit', onUse: () => W.emit('sit', { pos: new THREE.Vector3(-11.5, my + 1.0, 10.3), yaw: Math.PI }) });
  pickup(g, tablet('log'), -11.5, my + 0.8, 11.5, 'crew slate');

  // structural columns
  for (const [x, z] of [[-9.3, -9.3], [9.3, -9.3], [-9.3, 9.3], [9.3, 9.3]]) {
    g.add(box(0.9, 9, 0.9, A.mat.hullMid, x, 4.5, z, { collider: true, tex: .5 }));
    g.add(box(1.3, 0.3, 1.3, A.mat.darkSteel, x, 4.9, z));
  }
}

/* ------------------------------------------------------------------ */
/* TRUNK CORRIDORS                                                     */
/* ------------------------------------------------------------------ */

function corridors(g) {
  // ---- west / east: glazed on both sides, they cross open structure -------
  for (const [key, sgn] of [['W_COR', -1], ['E_COR', 1]]) {
    const R = ROOMS[key];
    const opsN = winRun(g, { axis: 'z', at: R.z1, from: R.x0 + 5, to: R.x1 - 5, count: 4, w: 3.0, h: 2.0, b: 1.0, cols: 3, rows: 1, faceIn: -1 });
    const opsS = winRun(g, { axis: 'z', at: R.z0, from: R.x0 + 5, to: R.x1 - 5, count: 4, w: 3.0, h: 2.0, b: 1.0, cols: 3, rows: 1, faceIn: 1 });
    g.add(buildRoom({
      ...R, walls: { n: 1, s: 1, e: 0, w: 0 },
      wallMat: A.mat.hullMid, openings: { n: opsN, s: opsS },
    }));
    ceilLights(g, R.x0, R.x1, R.z0, R.z1, R.h, 1, A.mat.lampWhite);
    serviceRun(g, 'x', (R.x0 + R.x1) / 2, 0, R.x1 - R.x0 - 1, R.h);
    lamp(g, (R.x0 + R.x1) / 2, 3.4, 0, 0xcfe6ff, 6, 22);
    label(g, sgn < 0 ? 'OBSERVATION LOUNGE  ←' : '→  COMMAND BRIDGE', (R.x0 + R.x1) / 2, 3.6, 0, sgn < 0 ? -Math.PI / 2 : Math.PI / 2, 4, 0.5);
    for (let i = 0; i < 5; i++) {
      const x = R.x0 + (R.x1 - R.x0) * (i + .5) / 5;
      g.add(box(0.28, 4.2, 0.5, A.mat.hullDark, x, 2.1, R.z0 + .2, { collider: true }));
      g.add(box(0.28, 4.2, 0.5, A.mat.hullDark, x, 2.1, R.z1 - .2, { collider: true }));
    }
    stripe(g, (R.x0 + R.x1) / 2, 0, R.x1 - R.x0, 0.5);
  }

  // ---- north / south: service trunks with doors into the side rooms -------
  const N = ROOMS.N_COR;
  g.add(buildRoom({
    ...N, walls: { n: 0, s: 0, e: 1, w: 1 }, wallMat: A.mat.wall,
    openings: { w: [op(26)], e: [op(26)] },
  }));
  const Sc = ROOMS.S_COR;
  g.add(buildRoom({
    ...Sc, walls: { n: 0, s: 0, e: 1, w: 1 }, wallMat: A.mat.wall,
    openings: { w: [op(-26)], e: [op(-26)] },
  }));

  for (const [R, dir] of [[N, 1], [Sc, -1]]) {
    ceilLights(g, R.x0 - 1, R.x1 + 1, R.z0, R.z1, R.h, 3, A.mat.lampWhite);
    serviceRun(g, 'z', 0, (R.z0 + R.z1) / 2, R.z1 - R.z0 - 1, R.h);
    lamp(g, 0, 3.4, (R.z0 + R.z1) / 2, 0xcfe6ff, 6, 20);
    sconces(g, 'x', R.x0 + .25, R.z0, R.z1, 2.6, 4, Math.PI / 2);
    sconces(g, 'x', R.x1 - .25, R.z0, R.z1, 2.6, 4, -Math.PI / 2);
    stripe(g, 0, (R.z0 + R.z1) / 2, 0.5, R.z1 - R.z0);
    for (let i = 0; i < 6; i++) {
      const z = R.z0 + (R.z1 - R.z0) * (i + .5) / 6;
      g.add(box(0.5, 4.2, 0.28, A.mat.hullDark, R.x0 + .2, 2.1, z, { collider: true }));
      g.add(box(0.5, 4.2, 0.28, A.mat.hullDark, R.x1 - .2, 2.1, z, { collider: true }));
    }
    label(g, dir > 0 ? 'MEDBAY' : 'EVA / AIRLOCK', R.x0 + .3, 3.5, dir > 0 ? 22 : -22, Math.PI / 2, 2.6, 0.45);
    label(g, dir > 0 ? 'SERVER FARM' : 'WORKSHOP', R.x1 - .3, 3.5, dir > 0 ? 22 : -22, -Math.PI / 2, 2.6, 0.45);
  }

  // fire-suppression / emergency lockers along the north trunk
  for (let i = 0; i < 3; i++) {
    const z = 16 + i * 5.5;
    const l = locker(0.8, 1.9); l.position.set(-2.05, 0.95, z); l.rotation.y = Math.PI / 2; g.add(l);
    const s = statusLight(0xff3b30); s.position.set(-1.7, 2.2, z); W.blinkers.push(s); s.userData.blink = 1.6; g.add(s);
  }

  // ---- the eight doors ----------------------------------------------------
  door(g, -14, 0, Math.PI / 2, 'West Trunk');
  door(g, 14, 0, Math.PI / 2, 'East Trunk');
  door(g, 0, 14, 0, 'North Trunk');
  door(g, 0, -14, 0, 'South Trunk');
  door(g, -40, 0, Math.PI / 2, 'Lounge Hatch');
  door(g, 40, 0, Math.PI / 2, 'Bridge Hatch', { locked: false });
  door(g, -2.6, 26, Math.PI / 2, 'Medbay');
  door(g, 2.6, 26, Math.PI / 2, 'Server Farm');
  door(g, -2.6, -26, Math.PI / 2, 'EVA Bay');
  door(g, 2.6, -26, Math.PI / 2, 'Workshop');
  door(g, 0, 34, 0, 'North Hall');
  door(g, 0, -34, 0, 'South Hall');
  door(g, -18, 40, 0, 'Hydroponics');
  door(g, 16, 40, 0, 'Crew Quarters');
  door(g, -19, -40, 0, 'Reactor Hall', { w: 3.0, h: 3.2 });
  door(g, 17, -40, 0, 'Cargo Bay 1', { w: 3.0, h: 3.2 });
}

/* ------------------------------------------------------------------ */
/* OBSERVATION LOUNGE — the long window                                */
/* ------------------------------------------------------------------ */

function lounge(g) {
  const R = ROOMS.LOUNGE;
  // the headline feature: a 7-bay floor-to-near-ceiling window wall facing the hole
  const opsW = winRun(g, { axis: 'x', at: R.x0, from: -18, to: 18, count: 7, w: 4.4, h: 4.6, b: 0.9, cols: 3, rows: 3, faceIn: 1 });
  const opsN = winRun(g, { axis: 'z', at: R.z1, from: -66, to: -50, count: 3, w: 3.4, h: 3.0, b: 1.1, cols: 2, rows: 2, faceIn: -1 });
  const opsS = winRun(g, { axis: 'z', at: R.z0, from: -66, to: -50, count: 3, w: 3.4, h: 3.0, b: 1.1, cols: 2, rows: 2, faceIn: 1 });
  const opsE = [op(0)];

  g.add(buildRoom({
    ...R, wallMat: A.mat.hullMid, floorMat: A.mat.floor, ceilMat: A.mat.ceiling,
    openings: { w: opsW, n: opsN, s: opsS, e: opsE },
  }));

  // structural ribs between the window bays
  for (let i = 0; i < 8; i++) {
    const z = -21 + i * 6;
    g.add(box(1.1, 7, 0.7, A.mat.hullDark, R.x0 + 0.75, 3.5, z, { collider: true }));
  }
  // upper technical band + downlights
  g.add(box(0.5, 1.0, 44, A.mat.hullDark, R.x0 + 1.0, 6.4, 0, { collider: true }));
  for (let i = 0; i < 12; i++) {
    const s = ceilingStrip(3.0, A.mat.lampWhite);
    s.position.set(R.x0 + 4, R.h - 0.15, -20 + i * 3.7);
    s.rotation.y = Math.PI / 2;
    g.add(s);
  }
  ceilLights(g, R.x0 + 10, R.x1 - 2, R.z0, R.z1, R.h, 4, A.mat.lampWhite);
  lamp(g, -60, 4.2, 0, 0x9fc8e8, 16, 46);
  lamp(g, -46, 4.2, -12, 0xffd7a0, 10, 30);
  lamp(g, -46, 4.2, 12, 0xffd7a0, 10, 30);

  // ---- stepped viewing terrace facing the window -------------------------
  for (let i = 0; i < 3; i++) {
    const y = 0.36 * (2 - i);
    const x0 = R.x0 + 4 + i * 3.4;
    g.add(box(3.4, 0.36 + y, 40, A.mat.floor, x0 + 1.7, (0.36 + y) / 2, 0, { collider: true, tex: .4 }));
  }
  for (let i = 0; i < 5; i++) {
    const s = sofa(3.0);
    s.position.set(R.x0 + 7.5, 0.72, -16 + i * 8);
    s.rotation.y = -Math.PI / 2;
    g.add(s);
    const t = table(1.2, 1.2, 0.5);
    t.position.set(R.x0 + 10.4, 0.72, -16 + i * 8);
    g.add(t);
  }
  pickup(g, mug(0xe8e2d4), R.x0 + 10.4, 1.24, -16, 'cold coffee');
  pickup(g, mug(0xb9c6cf), R.x0 + 10.4, 1.24, 0, 'thermos cup');
  pickup(g, tablet('bh'), R.x0 + 10.4, 1.25, 8, 'observation log');

  // ---- the telescope -----------------------------------------------------
  const tel = new THREE.Group();
  tel.position.set(R.x0 + 6.0, 0.72, -22 + 22);
  tel.position.z = 20;
  tel.add(cyl(0.28, 0.42, 1.2, 12, A.mat.darkSteel, 0, 0.6, 0, { collider: true }));
  const barrel = new THREE.Group();
  barrel.position.y = 1.3;
  barrel.add(cyl(0.3, 0.34, 2.4, 14, A.mat.hullLight, 0, 0, 0, { rz: Math.PI / 2 }));
  barrel.add(cyl(0.36, 0.36, 0.2, 14, A.mat.darkSteel, -1.2, 0, 0, { rz: Math.PI / 2 }));
  barrel.add(box(0.24, 0.24, 0.5, A.mat.black, 1.3, 0.1, 0));
  barrel.rotation.z = 0.18;
  barrel.rotation.y = 0.1;
  tel.add(barrel);
  g.add(tel);
  W.addInteractable({
    object: tel, radius: 2.8, label: 'Look through the survey scope',
    onUse: () => W.emit('scope', tel),
  });
  label(g, 'SURVEY SCOPE · 1.2 m', R.x0 + 6.0, 2.9, 20, Math.PI / 2, 2.6, 0.4, '#ffb347');

  // ---- bar / galley counter at the inboard end ---------------------------
  const bar = new THREE.Group();
  bar.position.set(R.x1 - 6, 0, 0);
  bar.add(box(1.4, 1.1, 14, A.mat.hullWarm, 0, 0.55, 0, { collider: true, tex: .5 }));
  bar.add(box(1.7, 0.12, 14.4, A.mat.darkSteel, 0, 1.16, 0, { collider: true }));
  for (let i = 0; i < 7; i++) {
    const st = cyl(0.24, 0.2, 0.75, 10, A.mat.steel, -1.6, 0.38, -6 + i * 2);
    bar.add(st);
    bar.add(cyl(0.26, 0.26, 0.1, 10, A.mat.fabricWarm, -1.6, 0.79, -6 + i * 2));
  }
  bar.add(box(0.7, 1.6, 1.2, A.mat.hullDark, 0.9, 0.8, -5.5, { collider: true }));
  bar.add(box(0.7, 1.6, 1.2, A.mat.hullDark, 0.9, 0.8, 5.5, { collider: true }));
  g.add(bar);
  for (let i = 0; i < 6; i++) pickup(g, mug(pick([0xe8e2d4, 0xc7a17a, 0x8fbcd4])), R.x1 - 5.4, 1.28, -5 + i * 2, 'mug');
  label(g, 'GALLEY 2', R.x1 - 5, 3.0, 7.4, -Math.PI / 2, 2.0, 0.45, '#7bf7a0');

  // ---- planting beds and clutter -----------------------------------------
  for (let i = 0; i < 10; i++) {
    const p = plant(rnd(0.9, 1.7));
    p.position.set(rnd(R.x0 + 14, R.x1 - 9), 0, rnd(-20, 20));
    g.add(p);
  }
  for (let i = 0; i < 4; i++) {
    const b = box(3.0, 0.7, 1.2, A.mat.hullWarm, R.x0 + 16, 0.35, -15 + i * 10, { collider: true });
    g.add(b);
    const soil = box(2.8, 0.1, 1.0, A.mat.soil, R.x0 + 16, 0.72, -15 + i * 10);
    g.add(soil);
  }

  // ---- interpretation panels ---------------------------------------------
  terminal(g, R.x1 - 0.35, 1.7, -12, -Math.PI / 2, 'CYGNUS X-1 — FIELD NOTES',
    'Observation Lounge · panel 3 of 4',
    [
      'What you are looking at is not the black hole. Nothing is looking at the black hole.',
      'You are looking at the last 300 km of an accretion stream tearing itself apart',
      'as it spirals in, heated to roughly 10⁷ K by nothing more exotic than friction.',
      '',
      'The bright edge is not brighter because it is hotter. It is approaching you at a',
      'sizeable fraction of c, so its light is beamed forward and blue-shifted — relativistic',
      'Doppler boosting. The dim edge is receding. Same gas, same temperature, different',
      'reference frame.',
      '',
      'The thin arc standing above and below the disc is the far side of that same disc,',
      'lensed over the top of the hole by its own gravity. There is no second ring.',
      'You are seeing the underside of the object you are already looking at.',
      '',
      'The event horizon itself is 2 600 km across and perfectly, absolutely dark.',
      'Everything you can see is the queue.',
    ].join('\n'), 'bh');

  terminal(g, R.x1 - 0.35, 1.7, 12, -Math.PI / 2, 'STATION LOG — LOUNGE',
    'Rolling public log · unrestricted',
    [
      '05:12  Ring bearing 4 within tolerance after re-shim. Vibration down 40%.',
      '06:40  Hydroponics bay 2 humidity climbing. Rana investigating a seal.',
      '09:03  Long-baseline run 411 complete. 6.2 hours on target, no dropouts.',
      '11:55  Tug KX-9-T2 departed for the belt anchor. ETA back 19:20.',
      '13:30  Someone has again placed a mug on the holotable in the hub.',
      '        The holotable is a 400 kilocredit projection stage. It is not a table.',
      '16:02  Reactor loop B trim adjusted -0.4%. Coolant delta nominal.',
      '18:44  Unscheduled attitude correction, 0.9 m/s. Third this week.',
      '        Flight ops attribute it to halo-orbit drift. Nav is not convinced.',
      '21:10  Lights to night cycle. Lounge remains open. It always remains open.',
    ].join('\n'), 'log');

  label(g, 'THE LONG WINDOW', R.x0 + 1.4, 6.0, 0, Math.PI / 2, 9, 1.1, '#ffb347');
  floorText(g, 'MIND THE STEP', R.x0 + 12.5, 0, 4.0, Math.PI / 2);
}

/* ------------------------------------------------------------------ */
/* COMMAND BRIDGE                                                      */
/* ------------------------------------------------------------------ */

function bridge(g) {
  const R = ROOMS.BRIDGE;
  const opsE = winRun(g, { axis: 'x', at: R.x1, from: -13, to: 13, count: 6, w: 3.6, h: 3.4, b: 1.0, cols: 3, rows: 2, faceIn: -1 });
  const opsN = winRun(g, { axis: 'z', at: R.z1, from: 48, to: 68, count: 3, w: 3.2, h: 2.6, b: 1.2, cols: 2, rows: 2, faceIn: -1 });
  const opsS = winRun(g, { axis: 'z', at: R.z0, from: 48, to: 68, count: 3, w: 3.2, h: 2.6, b: 1.2, cols: 2, rows: 2, faceIn: 1 });

  g.add(buildRoom({
    ...R, wallMat: A.mat.hullMid,
    openings: { e: opsE, n: opsN, s: opsS, w: [op(0)] },
  }));

  // sunken command pit
  g.add(box(16, 0.36, 16, A.mat.floor, 58, 0.5, 0, { collider: true, tex: .4 }));
  for (let i = 0; i < 3; i++) {
    g.add(box(0.6, 0.24, 16, A.mat.floor, 50.2 - i * 0.6, 0.12 + i * 0.12, 0, { collider: true }));
  }

  // console arc facing the window wall
  const screens = ['radar', 'orbit', 'wave', 'bars', 'vitals', 'log'];
  for (let i = 0; i < 7; i++) {
    const a = -0.9 + i * 0.3;
    const x = 62 - Math.cos(a) * 5.5;
    const z = Math.sin(a) * 9.5;
    const c = console_(2.0, [
      { tex: S(pick(screens), 200, 150).tex, w: .62, h: .46, x: -0.42, y: 1.5, z: -0.24 },
      { tex: S(pick(screens), 200, 150).tex, w: .62, h: .46, x: 0.42, y: 1.5, z: -0.24 },
    ]);
    c.position.set(x, 0.68, z);
    c.rotation.y = -Math.PI / 2 - a * 0.7;
    g.add(c);
    const ch = chair();
    ch.position.set(x - 1.5, 0.68, z);
    ch.rotation.y = Math.PI / 2 - a * 0.7;
    g.add(ch);
    W.addInteractable({
      object: ch, radius: 2.0, label: 'Take the station',
      onUse: () => W.emit('sit', { pos: new THREE.Vector3(x - 1.5, 1.68, z), yaw: -Math.PI / 2 - a * 0.7 }),
    });
  }

  // command chair on a plinth
  const plinth = box(3.0, 0.5, 3.0, A.mat.hullDark, 48, 0.93, 0, { collider: true });
  g.add(plinth);
  const cc = chair(false);
  cc.scale.set(1.35, 1.35, 1.35);
  cc.position.set(48, 1.18, 0);
  cc.rotation.y = -Math.PI / 2;
  g.add(cc);
  W.addInteractable({
    object: cc, radius: 2.6, label: 'Sit in the command chair',
    onUse: () => W.emit('sit', { pos: new THREE.Vector3(48, 2.35, 0), yaw: -Math.PI / 2 }),
  });
  for (const s of [-1, 1]) {
    const arm = monitorArm(S('vitals', 128, 96).tex, 0.5, 0.34);
    arm.position.set(48 + 0.1, 2.05, s * 1.0);
    arm.rotation.y = -Math.PI / 2 + s * 0.5;
    g.add(arm);
  }

  // status wall behind
  const wall = new THREE.Group();
  wall.position.set(R.x0 + 0.45, 0, 0);
  wall.rotation.y = Math.PI / 2;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) {
    const t = S(pick(screens), 220, 160).tex;
    const p = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.5), new THREE.MeshBasicMaterial({ map: t, toneMapped: false }));
    p.position.set(-9 + i * 3.2, 3.6 - j * 1.8, 0.02);
    wall.add(p);
    wall.add(box(2.55, 1.65, 0.1, A.mat.black, -9 + i * 3.2, 3.6 - j * 1.8, -0.03));
  }
  g.add(wall);
  label(g, 'FLIGHT OPS · KESTREL ACTUAL', R.x0 + 0.5, 5.0, 0, Math.PI / 2, 7, 0.8, '#ffb347');

  // overhead rig
  for (let i = 0; i < 5; i++) {
    const s = ceilingStrip(20, A.mat.lampCyan);
    s.position.set(57, R.h - 0.2, -12 + i * 6);
    s.rotation.y = Math.PI / 2;
    s.scale.z = 1;
    g.add(s);
  }
  lamp(g, 58, 4.2, 0, 0x9fd8ff, 16, 40);
  lamp(g, 45, 3.8, 0, 0xffb347, 8, 24);

  // side stations, cabinets, clutter
  for (let i = 0; i < 4; i++) {
    const l = locker(1.0, 2.1); l.position.set(43, 1.05, -13 + i * 8.5); l.rotation.y = Math.PI / 2; g.add(l);
  }
  for (let i = 0; i < 6; i++) {
    const c = crate(0.7, A.mat.hullDark);
    c.position.set(rnd(43, 47), 0.3, rnd(-15, 15));
    c.rotation.y = rnd(0, 3);
    g.add(c);
  }
  pickup(g, tablet('orbit'), 48, 1.44, 1.2, 'flight slate');
  pickup(g, helmetProp(), 44.5, 0.24, 8, 'flight helmet');

  terminal(g, 41.6, 1.7, -8, Math.PI / 2, 'NAVIGATION — HALO STATION KEEPING',
    'Restricted · badge tier 2 · session read-only',
    [
      'ORBIT      Cygnus X-1 halo, semi-major 41.6 Gm, period 118 d 04 h',
      'DRIFT      +18.4% over projection, secular, direction anti-sunward',
      'BUDGET     Δv remaining 411 m/s. At current burn rate: 260 days.',
      '',
      'ASSESSMENT (Nav, unsigned)',
      'Flight ops calls this halo-orbit noise. It is not noise. Noise is not secular.',
      'The correction vector has pointed within 4° of the same bearing for eleven weeks.',
      'Something with mass is out there and it is not on the survey plate.',
      '',
      'Requested: 40 hours of long-baseline time to image the anti-sunward quadrant.',
      'Status: DENIED — instrument committed to the primary survey through day 340.',
      '',
      'Resubmitted. Status: DENIED.',
      'Resubmitted. Status: pending.',
    ].join('\n'), 'orbit');

  terminal(g, 41.6, 1.7, 8, Math.PI / 2, 'REACTOR & POWER SUMMARY',
    'Bus A/B nominal · draw 41.2 MW of 60 MW',
    [
      'LOOP A   coolant Δ 41 K   pump 1 nominal   pump 2 nominal',
      'LOOP B   coolant Δ 44 K   pump 1 nominal   pump 2 TRIM -0.4%',
      'SHIELD   neutron flux 0.02 mSv/h at hall floor. Within limits.',
      '',
      'LOAD BY DECK',
      '  Habitat ring ................ 8.1 MW',
      '  Hydroponics lamps ........... 6.4 MW   ← largest single consumer',
      '  Long-baseline array ......... 5.9 MW',
      '  Life support & thermal ...... 11.2 MW',
      '  Everything else ............. 9.6 MW',
      '',
      'The reactor hall master cut-off is on the hall floor, south side. It is not a',
      'drill switch. Pulling it drops the ring to battery and you get to explain why.',
    ].join('\n'), 'bars');

  floorText(g, 'BRIDGE — AUTHORISED CREW ONLY', 44, 0, 6.0, Math.PI / 2, '#ffb347');
  stripe(g, 41.5, 0, 1.0, 34);
}

/* ------------------------------------------------------------------ */
/* MEDBAY                                                              */
/* ------------------------------------------------------------------ */

function medbay(g) {
  const R = ROOMS.MED;
  const opsW = portRun(g, { axis: 'x', at: R.x0, from: 21, to: 31, count: 3, r: 0.6, y: 1.9 });
  g.add(buildRoom({ ...R, walls: { n: 0, s: 1, e: 0, w: 1 }, wallMat: A.mat.wall, openings: { w: opsW, s: [] } }));
  ceilLights(g, R.x0, R.x1, R.z0, R.z1, R.h, 3, A.mat.lampWhite);
  lamp(g, -17, 3.4, 26, 0xe8f4ff, 12, 26);

  // four beds with monitors
  for (let i = 0; i < 4; i++) {
    const x = -28 + i * 6.4;
    const bed = new THREE.Group();
    bed.position.set(x, 0, 30.5);
    bed.add(box(0.9, 0.55, 2.1, A.mat.hullLight, 0, 0.28, 0, { collider: true }));
    bed.add(box(0.94, 0.14, 2.0, A.mat.plasticW, 0, 0.62, 0, { collider: true }));
    bed.add(box(0.8, 0.1, 0.5, A.mat.fabric, 0, 0.7, -0.7));
    bed.add(cyl(0.05, 0.05, 1.6, 8, A.mat.steel, 0.55, 0.8, -0.9));
    g.add(bed);
    const m = monitorArm(S('vitals', 128, 96).tex, 0.56, 0.4);
    m.position.set(x + 0.62, 1.7, 29.6);
    m.rotation.y = -0.4;
    g.add(m);
    const cur = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 2.4),
      new THREE.MeshStandardMaterial({ color: 0x2c4450, roughness: .95, transparent: true, opacity: .55, side: THREE.DoubleSide }));
    cur.position.set(x + 3.2, 1.6, 30.5); cur.rotation.y = Math.PI / 2;
    g.add(cur);
    W.addInteractable({
      object: bed, radius: 2.2, label: 'Lie down',
      onUse: () => W.emit('sit', { pos: new THREE.Vector3(x, 1.35, 30.5), yaw: 0 }),
    });
  }

  // surgical bay
  const surg = new THREE.Group();
  surg.position.set(-8, 0, 22);
  surg.add(cyl(0.5, 0.7, 0.9, 12, A.mat.darkSteel, 0, 0.45, 0, { collider: true }));
  surg.add(box(0.85, 0.16, 2.2, A.mat.plasticW, 0, 0.98, 0, { collider: true }));
  g.add(surg);
  const rig = new THREE.Group();
  rig.position.set(-8, 3.1, 22);
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * Math.PI * 2;
    const l = cyl(0.26, 0.3, 0.16, 12, A.mat.lampWhite, Math.cos(a) * 0.55, -0.1, Math.sin(a) * 0.55);
    l.userData.lamp = true;
    rig.add(l);
  }
  rig.add(cyl(0.1, 0.1, 0.9, 8, A.mat.steel, 0, 0.45, 0));
  g.add(rig);
  lamp(g, -8, 2.6, 22, 0xffffff, 8, 12);

  // cabinets, trolleys, sample racks
  for (let i = 0; i < 7; i++) {
    const l = locker(0.9, 2.0);
    l.position.set(-31.2, 1.0, 20 + i * 2.0);
    l.rotation.y = Math.PI / 2;
    g.add(l);
  }
  for (let i = 0; i < 3; i++) {
    const tr = new THREE.Group();
    tr.position.set(-24 + i * 7, 0, 24.5);
    tr.add(box(0.7, 0.06, 1.0, A.mat.steel, 0, 0.85, 0, { collider: true }));
    tr.add(box(0.66, 0.06, 0.96, A.mat.steel, 0, 0.45, 0));
    for (const [dx, dz] of [[-.3, -.44], [.3, -.44], [-.3, .44], [.3, .44]])
      tr.add(cyl(0.03, 0.03, 0.85, 6, A.mat.steel, dx, 0.42, dz));
    g.add(tr);
    pickup(g, toolProp(), -24 + i * 7, 0.9, 24.5, 'surgical probe');
  }
  const rack = [];
  for (let i = 0; i < 60; i++) {
    rack.push({ geo: new THREE.CylinderGeometry(0.035, 0.035, 0.14, 6), pos: [-1 + (i % 20) * 0.1, 0.07 + Math.floor(i / 20) * 0.45, 0] });
  }
  const rm = mergeParts(rack, A.mat.glassTint);
  rm.position.set(-14, 1.0, 33.4);
  g.add(rm);
  g.add(box(2.4, 1.5, 0.6, A.mat.hullLight, -14, 0.75, 33.4, { collider: true }));

  terminal(g, -4.0, 1.7, 21, -Math.PI / 2, 'MEDICAL — DUTY LOG',
    'Medbay · Deck 1 · Dr. Okonjo, Dr. Haas',
    [
      'CREW 84 aboard. 3 on light duty. 0 in isolation.',
      '',
      '· EVA crew 4 and 7: cumulative dose 41% of annual. Rotate them off the hull.',
      '· Radiation badges from the reactor hall read normal. Badges from the DORSAL',
      '  spine read 3× normal but still trivially low. The shielding up there is thin',
      '  and everyone already knows it.',
      '· Sleep quality across the ring is down since the vibration started. It is not',
      '  psychosomatic — the accelerometers agree with the complaints.',
      '· Reminder: the cherry tomatoes from hydroponics are food. They are not',
      '  a controlled substance and you do not need to smuggle them past medbay.',
      '',
      'Standing order: anyone who has been staring out of the lounge window for more',
      'than four hours gets walked back to their bunk. This is not a joke order.',
    ].join('\n'), 'vitals');

  label(g, 'MEDBAY', -17, 3.4, 33.6, Math.PI, 4, 0.7, '#7bf7a0');
  floorText(g, 'MEDICAL', -17, 20, 4.0, 0, '#7bf7a0');
  sconces(g, 'z', R.z0 + .25, R.x0, R.x1, 2.7, 5, 0);
  pickup(g, tablet('vitals'), -8, 1.1, 20.5, 'patient chart');
}

/* ------------------------------------------------------------------ */
/* SERVER FARM                                                         */
/* ------------------------------------------------------------------ */

function serverFarm(g) {
  const R = ROOMS.SERVER;
  const opsE = portRun(g, { axis: 'x', at: R.x1, from: 21, to: 31, count: 3, r: 0.6, y: 1.9 });
  g.add(buildRoom({ ...R, walls: { n: 0, s: 1, e: 1, w: 0 }, wallMat: A.mat.wall, openings: { e: opsE } }));
  lamp(g, 17, 3.4, 26, 0x67e8f9, 8, 26);

  // rack rows
  const rackLights = [];
  for (let row = 0; row < 4; row++) {
    const z = 20.5 + row * 4.0;
    for (let i = 0; i < 9; i++) {
      const x = 6 + i * 2.7;
      const r = new THREE.Group();
      r.position.set(x, 0, z);
      r.add(box(1.0, 2.4, 1.1, A.mat.hullDark, 0, 1.2, 0, { collider: true, tex: .55 }));
      const slots = [];
      for (let j = 0; j < 14; j++) slots.push({ geo: boxGeo(0.9, 0.11, 0.06, 1), pos: [0, 0.35 + j * 0.14, 0.56] });
      r.add(mergeParts(slots, A.mat.darkSteel));
      for (let j = 0; j < 14; j++) {
        const l = statusLight(rand() > .12 ? 0x39ff88 : 0xffb347);
        l.scale.setScalar(0.7);
        l.position.set(0.36, 0.35 + j * 0.14, 0.6);
        l.userData.blink = rand() > .55 ? rnd(.15, 1.6) : 0;
        if (l.userData.blink) rackLights.push(l);
        r.add(l);
      }
      const fan = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9),
        new THREE.MeshBasicMaterial({ map: S('bars', 96, 96).tex, toneMapped: false, transparent: true, opacity: .6 }));
      fan.position.set(0, 2.05, 0.57);
      r.add(fan);
      g.add(r);
    }
    // cold aisle floor strip
    stripe(g, 18, z + 2.0, 26, 0.4, A.mat.grate ? new THREE.MeshStandardMaterial({ map: A.tex.grate, roughness: .8, metalness: .6 }) : A.mat.hazard);
  }
  W.blinkers.push(...rackLights);

  // overhead cable trays
  for (let row = 0; row < 5; row++) {
    const z = 19 + row * 3.6;
    const tray = box(26, 0.1, 0.6, A.mat.steel, 18, 3.7, z, { collider: false });
    g.add(tray);
    const bundle = [];
    for (let i = 0; i < 6; i++) bundle.push({ geo: new THREE.CylinderGeometry(0.05, 0.05, 26, 6), pos: [0, 0.1, -0.22 + i * 0.09], rot: [0, 0, Math.PI / 2] });
    const bm = mergeParts(bundle, pick([A.mat.plasticB, A.mat.plasticR, A.mat.plasticY]));
    bm.position.set(18, 3.7, z);
    g.add(bm);
  }
  for (let i = 0; i < 5; i++) {
    const s = ceilingStrip(24, A.mat.lampCyan);
    s.position.set(18, R.h - 0.2, 19 + i * 3.5);
    g.add(s);
  }

  // ---- the one interesting machine ---------------------------------------
  const core = new THREE.Group();
  core.position.set(4.6, 0, 31);
  core.add(cyl(0.9, 1.1, 3.2, 12, A.mat.hullDark, 0, 1.6, 0, { collider: true }));
  const glow = cyl(0.75, 0.75, 2.6, 12, A.emisBasic(0x67e8f9, .9), 0, 1.6, 0, { open: true });
  core.add(glow);
  for (let i = 0; i < 3; i++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.05, 8, 28), A.mat.steel);
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.6 + i * 1.0;
    core.add(ring);
  }
  g.add(core);
  W.onUpdate((dt, t) => { glow.material.opacity = 0.55 + Math.sin(t * 3.1) * 0.2; });
  glow.material.transparent = true;
  lamp(g, 4.6, 2.4, 31, 0x67e8f9, 10, 14);

  terminal(g, 4.0, 1.7, 21, Math.PI / 2, 'SURVEY DATA CORE — STATUS',
    'Server Farm · 41 PB online · 12 PB queued for downlink',
    [
      'The long-baseline interferometer produces 8.4 TB per hour on target. The',
      'downlink to Kepler Relay 3 manages 190 GB per hour when the geometry is good.',
      'We are, structurally, forty-one petabytes behind and falling further behind',
      'every single day the survey runs. This is expected. This is the design.',
      '',
      'Everything is stored twice, on opposite sides of the station, because a single',
      'unlucky micrometeorite through this compartment would cost eleven months.',
      '',
      'CURRENT JOBS',
      '  run/411/correlate ............. 62%  (14 h remaining)',
      '  run/409/rfi-excise ............ done',
      '  nav/anti-sunward/stack ........ QUEUED — no instrument time allocated',
      '  hydro/growth-model/2 .......... 100%  (Rana is winning her argument)',
      '',
      'Do not power-cycle anything in this room. Ask. Someone will say no, politely.',
    ].join('\n'), 'wave');

  label(g, 'DATA CORE · KEEP AISLES CLEAR', 18, 3.5, 33.6, Math.PI, 6, 0.6);
  floorText(g, 'COLD AISLE', 18, 20, 5.0, 0);
}

/* ------------------------------------------------------------------ */
/* EVA / AIRLOCK BAY                                                   */
/* ------------------------------------------------------------------ */

function evaBay(g) {
  const R = ROOMS.AIRLOCK;
  const opsW = winRun(g, { axis: 'x', at: R.x0, from: -31, to: -21, count: 2, w: 3.2, h: 2.2, b: 1.2, cols: 2, rows: 1, faceIn: 1 });
  g.add(buildRoom({ ...R, walls: { n: 1, s: 0, e: 0, w: 1 }, wallMat: A.mat.wall, openings: { w: opsW, n: [] } }));
  ceilLights(g, R.x0, R.x1, R.z0, R.z1, R.h, 3, A.mat.lampAmber);
  lamp(g, -17, 3.4, -26, 0xffd7a0, 12, 26);

  // suit racks
  for (let i = 0; i < 8; i++) {
    const x = -30 + i * 3.4;
    const bay = new THREE.Group();
    bay.position.set(x, 0, -19.4);
    bay.add(box(1.5, 2.6, 0.9, A.mat.hullDark, 0, 1.3, 0, { collider: true, tex: .5 }));
    const filled = rand() > 0.3;
    if (filled) {
      const suit = new THREE.Group();
      suit.position.set(0, 0, 0.15);
      suit.add(box(0.72, 1.0, 0.44, A.mat.plasticW, 0, 1.42, 0));
      suit.add(box(0.26, 0.9, 0.3, A.mat.plasticW, -0.5, 1.35, 0));
      suit.add(box(0.26, 0.9, 0.3, A.mat.plasticW, 0.5, 1.35, 0));
      suit.add(box(0.3, 1.0, 0.34, A.mat.plasticW, -0.19, 0.5, 0));
      suit.add(box(0.3, 1.0, 0.34, A.mat.plasticW, 0.19, 0.5, 0));
      suit.add(sph(0.24, A.mat.plasticW, 0, 2.08, 0, 12));
      const v = new THREE.Mesh(new THREE.SphereGeometry(0.235, 14, 10, -0.9, 1.8, 0.7, 1.0), A.mat.glassTint);
      v.position.set(0, 2.08, 0); suit.add(v);
      suit.add(box(0.5, 0.7, 0.28, A.mat.hullWarm, 0, 1.45, -0.32));
      const st = statusLight(0x39ff88); st.position.set(0.28, 1.75, 0.24);
      st.userData.blink = rnd(1, 3); W.blinkers.push(st);
      suit.add(st);
      bay.add(suit);
    }
    bay.add(box(1.6, 0.1, 1.0, A.mat.grate ? A.mat.steel : A.mat.steel, 0, 0.05, 0.2));
    const nm = decal(`EVA-${(i + 1).toString().padStart(2, '0')}`, 0.7, 0.18, '#ffb347', .8);
    nm.position.set(0, 2.72, 0.46); bay.add(nm);
    g.add(bay);
    W.addInteractable({
      object: bay, radius: 2.2,
      label: filled ? `Inspect suit EVA-${(i + 1).toString().padStart(2, '0')}` : 'Empty suit bay',
      onUse: () => W.emit('toast', {
        text: filled
          ? `EVA-${(i + 1).toString().padStart(2, '0')}: pressure 4.3 psi · O₂ 96% · scrubber 780 min · last cycle 6 d ago`
          : 'Bay empty — suit signed out to the hull team.',
        kind: filled ? 'green' : 'amber',
      }),
    });
  }

  // the actual airlock chamber, punched through the south hull
  const cham = new THREE.Group();
  cham.position.set(-8, 0, -31.5);
  cham.add(box(4.4, 3.6, 0.4, A.mat.hullDark, 0, 1.8, -2.4, { collider: true }));
  cham.add(box(0.4, 3.6, 4.8, A.mat.hullDark, -2.2, 1.8, 0, { collider: true }));
  cham.add(box(0.4, 3.6, 4.8, A.mat.hullDark, 2.2, 1.8, 0, { collider: true }));
  cham.add(box(4.4, 0.3, 4.8, A.mat.hullDark, 0, 3.65, 0, { collider: true }));
  g.add(cham);
  const outerGlass = new THREE.Mesh(new THREE.CircleGeometry(0.9, 24), A.mat.glassTint);
  outerGlass.position.set(-8, 1.9, -33.68);
  g.add(outerGlass);
  const ph = porthole(0.9); ph.position.set(-8, 1.9, -33.7); g.add(ph);

  const inner = pressureDoor(2.6, 3.0, S('door', 128, 96).tex);
  inner.group.position.set(-8, 0, -29.2);
  g.add(inner.group);
  const anchor = new THREE.Object3D(); anchor.position.set(0, 1.5, 0);
  inner.group.add(anchor);
  W.collider.addDynamic(anchor, new THREE.Vector3(2.9, 3.0, 0.6), () => inner.t < 0.55);
  inner.label = 'Airlock inner hatch';
  inner.pos = new THREE.Vector3(-8, 1.3, -29.2);
  inner.auto = false;
  W.doors.push(inner);

  const cycleLight = statusLight(0x39ff88);
  cycleLight.scale.setScalar(2.2);
  cycleLight.position.set(-8, 3.4, -29.6);
  g.add(cycleLight);
  let cycling = 0;
  W.addInteractable({
    object: cham, radius: 3.4, label: 'Cycle airlock',
    onUse: () => {
      if (cycling) return;
      cycling = 1;
      W.emit('toast', { text: 'Airlock: depressurisation cycle started. Inner hatch sealing.', kind: 'amber' });
      inner.target = 0;
      cycleLight.material.color.set(0xffb347);
      setTimeout(() => {
        cycleLight.material.color.set(0xff3b30);
        W.emit('toast', { text: 'Airlock: chamber at vacuum. Outer hatch is under manual control only.', kind: 'red' });
      }, 3200);
      setTimeout(() => {
        cycleLight.material.color.set(0x39ff88);
        inner.target = 1;
        W.emit('toast', { text: 'Airlock: repressurised to 1.0 atm. Inner hatch released.', kind: 'green' });
        cycling = 0;
      }, 9000);
    },
  });

  // tool wall, benches, tethers
  const bench = box(0.9, 0.5, 8, A.mat.hullMid, -30.8, 0.25, -26, { collider: true });
  g.add(bench);
  for (let i = 0; i < 5; i++) pickup(g, toolProp(), -30.8, 0.56, -29 + i * 1.6, 'EVA multitool');
  for (let i = 0; i < 3; i++) pickup(g, helmetProp(), -27.5, 0.22, -28 + i * 2.4, 'EVA helmet');
  const coil = [];
  for (let i = 0; i < 5; i++) coil.push({ geo: new THREE.TorusGeometry(0.35, 0.05, 6, 20), pos: [0, 1.9 + i * 0.02, -24 + i * 1.5], rot: [0, Math.PI / 2, 0] });
  const cm = mergeParts(coil, A.mat.plasticY); cm.position.set(-31.0, 0, 0); g.add(cm);

  terminal(g, -4.0, 1.7, -22, -Math.PI / 2, 'EVA OPERATIONS — PRE-BREATHE',
    'Airlock A · 4.3 psi suit pressure · N₂ washout 45 min',
    [
      'CHECKLIST — do not skip items because you have done this eighty times.',
      '  1. Buddy check seals, gloves, visor latch. Both of you. Out loud.',
      '  2. Pre-breathe 45 minutes. The bends do not care about your schedule.',
      '  3. Tether short to the rail, long to the work site. Two points, always.',
      '  4. Confirm suit telemetry on the bay wall before you touch the outer hatch.',
      '  5. Sun angle: the array face is 380 K in direct light. Nothing is friendly.',
      '',
      'HAZARD BRIEF — CURRENT',
      'Debris flux from the belt anchor is elevated after the tug run. Keep the',
      'dorsal spine to your back when working the radiator faces.',
      '',
      'And do not look at the hole for more than a few seconds at a time. Not for any',
      'physical reason. People come back from that walk quiet, and we would rather',
      'they came back the way they left.',
    ].join('\n'), 'log');

  label(g, 'EVA BAY · AIRLOCK A', -17, 3.4, -33.6, 0, 5, 0.7, '#ffb347');
  stripe(g, -8, -31.5, 4.4, 4.8);
  floorText(g, 'VACUUM HAZARD', -8, -27.5, 4.2, 0, '#ffb347');
}

/* ------------------------------------------------------------------ */
/* WORKSHOP                                                            */
/* ------------------------------------------------------------------ */

function workshop(g) {
  const R = ROOMS.WORKSHOP;
  const opsE = winRun(g, { axis: 'x', at: R.x1, from: -31, to: -21, count: 2, w: 3.2, h: 2.2, b: 1.2, cols: 2, rows: 1, faceIn: -1 });
  g.add(buildRoom({ ...R, walls: { n: 1, s: 0, e: 1, w: 0 }, wallMat: A.mat.wall, openings: { e: opsE, n: [] } }));
  ceilLights(g, R.x0, R.x1, R.z0, R.z1, R.h, 3, A.mat.lampWhite);
  lamp(g, 17, 3.4, -26, 0xffe8c8, 12, 26);

  // benches with tool boards
  for (let i = 0; i < 3; i++) {
    const z = -32 + i * 6;
    g.add(box(16, 0.9, 1.0, A.mat.hullMid, 14, 0.45, z, { collider: true, tex: .5 }));
    g.add(box(16.2, 0.1, 1.2, A.mat.steel, 14, 0.94, z, { collider: true }));
    const boardParts = [];
    for (let j = 0; j < 26; j++) {
      boardParts.push({ geo: boxGeo(rnd(.1, .3), rnd(.2, .6), 0.05, 1), pos: [rnd(-7, 7), rnd(0.3, 1.0), 0] });
    }
    const bp = mergeParts(boardParts, A.mat.steel);
    bp.position.set(14, 1.6, z - 0.55);
    g.add(bp);
    for (let j = 0; j < 3; j++) pickup(g, toolProp(), 8 + j * 5.5, 1.02, z, 'hand tool');
  }

  // fabricator
  const fab = new THREE.Group();
  fab.position.set(28, 0, -22);
  fab.add(box(2.6, 2.4, 2.6, A.mat.hullDark, 0, 1.2, 0, { collider: true, tex: .5 }));
  fab.add(box(2.0, 1.2, 0.1, A.mat.glassTint, 0, 1.3, 1.31));
  const fabGlow = box(1.6, 0.06, 1.6, A.emisBasic(0xffb347, .8), 0, 0.6, 0);
  fab.add(fabGlow);
  const head = box(0.3, 0.3, 0.3, A.mat.steel, 0, 1.6, 0);
  fab.add(head);
  g.add(fab);
  W.onUpdate((dt, t) => {
    head.position.x = Math.sin(t * 2.2) * 0.7;
    head.position.z = Math.cos(t * 1.7) * 0.7;
    head.position.y = 0.75 + (Math.sin(t * 0.3) * 0.5 + 0.5) * 0.9;
  });
  lamp(g, 28, 1.6, -22, 0xffb347, 5, 8);
  W.addInteractable({
    object: fab, radius: 2.8, label: 'Query fabricator',
    onUse: () => W.emit('toast', { text: 'FAB-1: printing bracket set 41-C, layer 2 214 of 3 900. ETA 6 h 12 m.', kind: 'amber' }),
  });

  // parts crates and a half-dismantled drone
  for (let i = 0; i < 16; i++) {
    const c = crate(rnd(0.6, 1.1), pick([A.mat.hullWarm, A.mat.hullMid, A.mat.hullDark]));
    c.position.set(rnd(5, 30), 0.35, rnd(-33, -19));
    c.rotation.y = rnd(0, 3);
    g.add(c);
  }
  const drone = new THREE.Group();
  drone.position.set(9, 0.95, -26);
  drone.add(box(1.4, 0.5, 1.0, A.mat.hullLight, 0, 0, 0, { collider: true }));
  for (const [dx, dz] of [[-.9, -.7], [.9, -.7], [-.9, .7], [.9, .7]]) {
    drone.add(cyl(0.26, 0.26, 0.16, 10, A.mat.darkSteel, dx, 0.1, dz));
    drone.add(box(0.5, 0.08, 0.12, A.mat.steel, dx * .5, 0.05, dz * .6));
  }
  drone.add(sph(0.2, A.mat.glassTint, 0.6, 0.05, 0, 12));
  g.add(drone);
  W.addInteractable({
    object: drone, radius: 2.2, label: 'Inspect survey drone',
    onUse: () => W.emit('toast', { text: 'DRONE-04: thruster quad 3 replaced. Awaiting bench test. Do not power up indoors.', kind: 'amber' }),
  });

  // welding flicker
  const weld = new THREE.PointLight(0x9fd8ff, 0, 9, 2);
  weld.position.set(20, 1.4, -31);
  g.add(weld);
  const sparkMat = new THREE.SpriteMaterial({ map: A.tex.glowBlue, color: 0xbfe8ff, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
  const spark = new THREE.Sprite(sparkMat);
  spark.scale.setScalar(0.8);
  spark.position.set(20, 1.1, -31);
  spark.visible = false;
  g.add(spark);
  W.onUpdate((dt, t) => {
    const on = (Math.sin(t * 9) > 0.3) && (Math.sin(t * 0.7) > -0.2);
    weld.intensity = on ? rnd(6, 14) : 0;
    spark.visible = on;
    spark.scale.setScalar(rnd(0.5, 1.1));
  });

  terminal(g, 4.0, 1.7, -22, Math.PI / 2, 'WORKSHOP — JOB BOARD',
    'Fabrication & repair · 11 open jobs',
    [
      'OPEN',
      '  41-C  Ring bearing shim brackets, set of 8 ............ printing',
      '  38-A  Radiator panel 6 micrometeorite patch ........... needs EVA slot',
      '  52-F  Hydroponics pump impeller, bay 2 ................ waiting on stock',
      '  17-B  Lounge sofa 3 frame weld ........................ low priority',
      '  09-D  Drone 04 thruster quad ........................... bench test due',
      '',
      'CLOSED THIS WEEK',
      '  40-C  Comms mast guy tension, dorsal .................. done, retorqued',
      '  36-E  Cargo bay field emitter 2 ....................... done',
      '',
      'NOTE FROM FABRICATION',
      'Stock of 6061 stringer is down to eleven metres. The next resupply is in',
      'sixty-two days. Until then every bracket you print is a bracket someone',
      'else does not get. Think before you queue a job.',
    ].join('\n'), 'bars');

  label(g, 'WORKSHOP · FAB 1', 17, 3.4, -33.6, 0, 5, 0.7, '#ffb347');
  floorText(g, 'EYE PROTECTION REQUIRED', 20, -29, 5.0, 0, '#ffb347');
  stripe(g, 20, -31, 3.0, 3.0);
}

/* ------------------------------------------------------------------ */
/* NORTH / SOUTH HALLS                                                 */
/* ------------------------------------------------------------------ */

function halls(g) {
  const N = ROOMS.N_HALL;
  g.add(buildRoom({
    ...N, walls: { n: 0, s: 1, e: 1, w: 1 }, wallMat: A.mat.wall,
    openings: { s: [op(0)], e: [op(37)] },   // east: through to the civic quarter
  }));
  const S_ = ROOMS.S_HALL;
  g.add(buildRoom({
    ...S_, walls: { n: 1, s: 0, e: 1, w: 1 }, wallMat: A.mat.wall,
    openings: { n: [op(0)] },
  }));

  for (const [R, dir] of [[N, 1], [S_, -1]]) {
    const cz = (R.z0 + R.z1) / 2;
    ceilLights(g, R.x0, R.x1, R.z0, R.z1, R.h, 1, A.mat.lampWhite);
    serviceRun(g, 'x', 0, cz, 64, R.h);
    lamp(g, -22, 3.4, cz, 0xcfe6ff, 7, 26);
    lamp(g, 22, 3.4, cz, 0xcfe6ff, 7, 26);
    stripe(g, 0, cz, 66, 0.5);
    for (let i = 0; i < 10; i++) {
      const x = -30 + i * 6.7;
      g.add(box(0.4, 4.2, 0.5, A.mat.hullDark, x, 2.1, R.z0 + .25, { collider: true }));
      g.add(box(0.4, 4.2, 0.5, A.mat.hullDark, x, 2.1, R.z1 - .25, { collider: true }));
    }
    sconces(g, 'z', dir > 0 ? R.z0 + .3 : R.z1 - .3, R.x0, R.x1, 2.7, 8, dir > 0 ? 0 : Math.PI);

    for (let i = 0; i < 6; i++) {
      const l = locker(0.9, 2.0);
      l.position.set(-26 + i * 2.0, 1.0, dir > 0 ? R.z1 - 0.6 : R.z0 + 0.6);
      l.rotation.y = dir > 0 ? Math.PI : 0;
      g.add(l);
    }
    for (let i = 0; i < 4; i++) {
      const b = box(2.2, 0.45, 0.6, A.mat.hullWarm, 12 + i * 4.5, 0.22, dir > 0 ? R.z1 - 0.6 : R.z0 + 0.6, { collider: true });
      g.add(b);
    }
  }

  label(g, 'HYDROPONICS  ←', -18, 3.5, 39.6, Math.PI, 5, 0.6, '#7bf7a0');
  label(g, '→  CREW QUARTERS', 16, 3.5, 39.6, Math.PI, 5, 0.6);
  label(g, 'REACTOR HALL  ←', -19, 3.5, -39.6, 0, 5, 0.6, '#ffb347');
  label(g, '→  CARGO BAY 1', 17, 3.5, -39.6, 0, 5, 0.6);
  floorText(g, 'NORTH HALL', 0, 37, 6.0, 0);
  floorText(g, 'SOUTH HALL', 0, -37, 6.0, 0);

  terminal(g, -33.6, 1.7, 37, Math.PI / 2, 'LIFE SUPPORT — ENVIRONMENT',
    'North Hall · atmosphere loop 1',
    [
      'PRESSURE   101.1 kPa    O₂ 21.0%    CO₂ 0.31%    humidity 44%',
      'TEMP       21.4 °C mean, 19.8 °C ring rim, 24.9 °C reactor hall floor',
      'SCRUBBERS  4 of 4 online. Bed 2 due for regeneration in 60 h.',
      '',
      'Hydroponics contributes roughly 19% of oxygen production. The rest is',
      'electrolysis, which is to say: the rest is the reactor. If the reactor goes',
      'down, the plants alone buy the station about eleven days of breathing.',
      '',
      'This is why the reactor hall has a hard master cut-off and why the drill runs',
      'every quarter and why nobody rolls their eyes about it any more.',
    ].join('\n'), 'wave');

  terminal(g, 33.6, 1.7, -37, -Math.PI / 2, 'CARGO MANIFEST — INBOUND / OUTBOUND',
    'South Hall · Bay 1 traffic',
    [
      'OUTBOUND  KX-9-T2 → belt anchor      departed 11:55   return 19:20',
      '          Payload: anchor shim set, 2 spare thruster quads, 400 L water',
      '',
      'INBOUND   Kepler Relay tender        day 62',
      '          6061 stringer stock, scrubber bed 2 replacement, mail,',
      '          and — allegedly — actual coffee rather than the substitute.',
      '',
      'HOLD      Container 14 (sealed, survey samples, do not open in pressure)',
      '          Container 22 (empty, awaiting return)',
      '          Container 31 (reactor spares — DO NOT MOVE, chained to the deck)',
      '',
      'Bay 1 operates at vacuum behind the containment field when the outer door is',
      'open. The field is not a wall. Do not lean on it. Ask the workshop what',
      'happened to the second field emitter if you want the long version.',
    ].join('\n'), 'radar');
}

/* ------------------------------------------------------------------ */
/* HYDROPONICS                                                         */
/* ------------------------------------------------------------------ */

function hydroponics(g) {
  const R = ROOMS.HYDRO;
  const opsN = winRun(g, { axis: 'z', at: R.z1, from: -30, to: -6, count: 5, w: 3.4, h: 3.2, b: 1.2, cols: 2, rows: 2, faceIn: -1 });
  const opsW = winRun(g, { axis: 'x', at: R.x0, from: 45, to: 65, count: 4, w: 3.4, h: 3.2, b: 1.2, cols: 2, rows: 2, faceIn: 1 });
  g.add(buildRoom({
    ...R, noCeiling: true, walls: { n: 1, s: 1, e: 1, w: 1 },
    wallMat: A.mat.hullMid,
    openings: { n: opsN, w: opsW, s: [op(-18)] },
  }));

  // glazed roof
  const yC = R.h;
  const rw = R.x1 - R.x0, rd = R.z1 - R.z0;
  const roof = new THREE.Mesh(new THREE.PlaneGeometry(rw, rd), A.mat.glass);
  roof.rotation.x = -Math.PI / 2;
  roof.position.set((R.x0 + R.x1) / 2, yC + 0.1, (R.z0 + R.z1) / 2);
  roof.renderOrder = 3;
  g.add(roof);
  const mull = [];
  for (let i = 0; i <= 8; i++) mull.push({ geo: boxGeo(0.2, 0.35, rd, 1), pos: [-rw / 2 + i * rw / 8, 0, 0] });
  for (let j = 0; j <= 8; j++) mull.push({ geo: boxGeo(rw, 0.35, 0.2, 1), pos: [0, 0, -rd / 2 + j * rd / 8] });
  const mm = mergeParts(mull, A.mat.darkSteel, true);
  mm.position.set((R.x0 + R.x1) / 2, yC + 0.16, (R.z0 + R.z1) / 2);
  g.add(mm);
  // truss arches
  for (let i = 0; i <= 4; i++) {
    const z = R.z0 + i * rd / 4;
    const tr = [];
    for (let j = 0; j < 12; j++) {
      tr.push({ geo: boxGeo(rw / 12, 0.12, 0.12, 1), pos: [-rw / 2 + (j + .5) * rw / 12, -0.5, 0] });
      tr.push({ geo: boxGeo(0.16, 0.5, 0.12, 1), pos: [-rw / 2 + j * rw / 12, -0.25, 0], rot: [0, 0, j % 2 ? .5 : -.5] });
    }
    const tm = mergeParts(tr, A.mat.steel, true);
    tm.position.set((R.x0 + R.x1) / 2, yC, z);
    g.add(tm);
  }
  W.windowCount += 12;

  // grow racks
  const growLamps = [];
  for (let row = 0; row < 5; row++) {
    const z = 44 + row * 5.5;
    for (let col = 0; col < 3; col++) {
      const x = -30 + col * 9.5;
      const rack = new THREE.Group();
      rack.position.set(x, 0, z);
      for (let lvl = 0; lvl < 3; lvl++) {
        const y = 0.7 + lvl * 1.15;
        rack.add(box(8.0, 0.12, 1.5, A.mat.steel, 0, y, 0, { collider: true }));
        rack.add(box(7.8, 0.22, 1.3, A.mat.soil, 0, y + 0.16, 0));
        // canopy
        const leaves = [];
        for (let k = 0; k < 30; k++) {
          leaves.push({
            geo: boxGeo(rnd(.2, .5), rnd(.15, .45), rnd(.2, .5), 1),
            pos: [rnd(-3.7, 3.7), y + 0.3 + rnd(0, .3), rnd(-.55, .55)],
            rot: [rnd(0, 3), rnd(0, 3), rnd(0, 3)],
          });
        }
        rack.add(mergeParts(leaves, lvl === 1 ? A.mat.leafDark : A.mat.leaf));
        const gl = box(7.6, 0.08, 0.9, A.mat.lampGrow, 0, y + 1.0, 0);
        gl.userData.lamp = true;
        growLamps.push(gl);
        rack.add(gl);
      }
      for (const dx of [-3.9, 0, 3.9]) for (const dz of [-0.7, 0.7])
        rack.add(box(0.14, 4.0, 0.14, A.mat.steel, dx, 2.0, dz, { collider: true }));
      g.add(rack);
    }
  }
  lamp(g, -18, 4.0, 48, 0xff86d8, 12, 30);
  lamp(g, -18, 4.0, 62, 0xff86d8, 12, 30);
  lamp(g, -18, 6.5, 55, 0xbcd8ff, 10, 34);

  // water tanks + pumps
  for (let i = 0; i < 4; i++) {
    const x = -6.5;
    const z = 44 + i * 6.5;
    g.add(cyl(1.1, 1.1, 3.4, 14, A.mat.hullLight, x, 1.7, z, { collider: true }));
    const wl = cyl(1.02, 1.02, 2.4, 14, new THREE.MeshStandardMaterial({ color: 0x2f7f96, transparent: true, opacity: .55, roughness: .2 }), x, 1.4, z);
    g.add(wl);
    g.add(cyl(1.2, 1.2, 0.2, 14, A.mat.darkSteel, x, 3.45, z));
    const p = pipeRun(6.0, 0.12, A.mat.copper);
    p.position.set(x - 3, 3.7, z); p.rotation.y = 0;
    g.add(p);
    const v = valve(0.3); v.position.set(x - 1.4, 2.3, z + 1.15); g.add(v);
  }
  for (let i = 0; i < 3; i++) {
    const pump = new THREE.Group();
    pump.position.set(-4.5, 0, 46 + i * 8);
    pump.add(box(1.2, 1.0, 0.9, A.mat.hullDark, 0, 0.5, 0, { collider: true }));
    pump.add(cyl(0.35, 0.35, 0.8, 12, A.mat.steel, 0, 1.2, 0, { rz: Math.PI / 2 }));
    const st = statusLight(0x39ff88); st.position.set(0.5, 1.1, 0.5); st.userData.blink = 2.2;
    W.blinkers.push(st); pump.add(st);
    g.add(pump);
  }

  // loose produce + potting bench
  const bench2 = box(3.0, 0.9, 1.0, A.mat.hullWarm, -30, 0.45, 41.8, { collider: true });
  g.add(bench2);
  for (let i = 0; i < 6; i++) {
    const tom = sph(0.055, new THREE.MeshStandardMaterial({ color: 0xd8452e, roughness: .5 }), 0, 0, 0, 10);
    pickup(g, tom, -31 + i * 0.4, 0.95, 41.8, 'cherry tomato');
  }
  for (let i = 0; i < 5; i++) {
    const p = plant(rnd(1.2, 2.0));
    p.position.set(rnd(-33, -20), 0, rnd(66, 69));
    g.add(p);
  }
  pickup(g, tablet('bars'), -30, 0.96, 43.2, 'growth log');

  // grow-lamp switch
  const sw = box(0.5, 0.7, 0.2, A.mat.hullDark, -2.4, 1.6, 44, { collider: true });
  g.add(sw);
  const swl = statusLight(0xff86d8); swl.position.set(-2.28, 1.85, 44); g.add(swl);
  let grow = true;
  W.addInteractable({
    object: sw, radius: 2.2, label: 'Toggle grow lamps',
    onUse: () => {
      grow = !grow;
      A.mat.lampGrow.emissiveIntensity = grow ? 3.0 : 0.0;
      growLamps.forEach(l => l.visible = grow);
      swl.material.color.set(grow ? 0xff86d8 : 0x223038);
      W.emit('toast', { text: grow ? 'Hydroponics: photoperiod lamps ON — 6.4 MW draw' : 'Hydroponics: lamps OFF — dark cycle', kind: grow ? 'green' : 'amber' });
    },
  });

  terminal(g, -2.9, 1.7, 52, -Math.PI / 2, 'HYDROPONICS — BAY 2',
    '15 racks · 45 trays · 6.4 MW photoperiod load',
    [
      'YIELD (rolling 30 d, kg)',
      '  Leaf greens ........ 214    Legumes ........... 61',
      '  Root ............... 88     Cereal (trial) .... 4',
      '  Solanum (trial) .... 2.1    ← the tomatoes. Yes, really.',
      '',
      'The trial cultivar fruited on day 96, twenty-two days later than the model',
      'predicted, at about a third of the projected mass. That is still the first',
      'fruiting body grown outside a planetary gravity well in this survey programme,',
      'and it happened in bay 2, on rack 7, under lamps we rebuilt ourselves.',
      '',
      'One each. I am counting them. I will know.',
      '                                                             — R. Adeyemi',
      '',
      'MAINTENANCE: bay 2 pump impeller cavitating under load. Job 52-F filed.',
      'Humidity excursion traced to the rack 11 seal. Patched, monitoring.',
    ].join('\n'), 'bars');

  label(g, 'HYDROPONICS · BAY 2', -18, 4.6, 69.6, Math.PI, 7, 0.8, '#7bf7a0');
  floorText(g, 'NO EVA BOOTS PAST THIS LINE', -18, 42.5, 6.0, 0, '#7bf7a0');
  stripe(g, -18, 41.5, 30, 0.4);
}

/* ------------------------------------------------------------------ */
/* CREW QUARTERS                                                       */
/* ------------------------------------------------------------------ */

function quarters(g) {
  const R = ROOMS.QUARTERS;
  const opsN = portRun(g, { axis: 'z', at: R.z1, from: 2, to: 30, count: 6, r: 0.55, y: 2.0 });
  const opsE = winRun(g, { axis: 'x', at: R.x1, from: 46, to: 64, count: 4, w: 2.8, h: 2.0, b: 1.1, cols: 2, rows: 1, faceIn: -1 });
  g.add(buildRoom({
    ...R, walls: { n: 1, s: 1, e: 1, w: 0 }, wallMat: A.mat.wall,
    openings: { n: opsN, e: opsE, s: [op(16)] },
  }));
  ceilLights(g, R.x0, R.x1, R.z0, R.z1, R.h, 2, A.mat.lampWhite);
  lamp(g, 16, 3.4, 46, 0xffd7a0, 9, 26);
  lamp(g, 16, 3.4, 62, 0xffd7a0, 9, 26);

  // spine corridor down the middle at z = 55, cabins either side
  const names = ['ADEYEMI', 'OKONJO', 'VASQUEZ', 'HAAS', 'LIN', 'MARCHETTI', 'SOARES', 'KOVÁCS'];
  for (let i = 0; i < 4; i++) {
    for (const side of [-1, 1]) {
      const x = 1.5 + i * 8.0;
      const z = side < 0 ? 47.5 : 62.5;
      const idx = i + (side < 0 ? 0 : 4);
      const cab = new THREE.Group();
      cab.position.set(x, 0, z);

      // partitions: back + two sides, open toward the middle corridor
      const back = side < 0 ? -5.5 : 5.5;
      cab.add(box(7.0, 4.2, 0.3, A.mat.wallAccent, 0, 2.1, back, { collider: true, tex: .45 }));
      cab.add(box(0.3, 4.2, 11.0, A.mat.wallAccent, -3.5, 2.1, 0, { collider: true, tex: .45 }));
      cab.add(box(0.3, 4.2, 11.0, A.mat.wallAccent, 3.5, 2.1, 0, { collider: true, tex: .45 }));
      // front wall with a doorway
      const fw = panelWall(7.0, 4.2, 0.3, [{ u0: 2.2, u1: 4.8, v0: 0, v1: 2.4 }], A.mat.wallAccent, .45);
      fw.position.set(0, 0, -back);
      cab.add(fw);

      const b = bunk();
      b.position.set(-2.2, 0, side < 0 ? -3.0 : 3.0);
      b.rotation.y = Math.PI / 2;
      cab.add(b);

      const lk = locker(0.9, 2.0);
      lk.position.set(2.6, 1.0, side < 0 ? -4.6 : 4.6);
      cab.add(lk);

      const dk = table(1.6, 0.7, 0.74);
      dk.position.set(1.6, 0, side < 0 ? -1.4 : 1.4);
      cab.add(dk);
      const ch2 = chair();
      ch2.position.set(1.6, 0, side < 0 ? -0.4 : 0.4);
      ch2.rotation.y = side < 0 ? Math.PI : 0;
      cab.add(ch2);

      const ma = monitorArm(S(pick(['log', 'orbit', 'wave']), 128, 96).tex, 0.5, 0.34);
      ma.position.set(1.6, 1.5, side < 0 ? -2.0 : 2.0);
      ma.rotation.y = side < 0 ? 0 : Math.PI;
      cab.add(ma);

      const s = ceilingStrip(4.0, A.mat.lampAmber);
      s.position.set(0, 4.0, side < 0 ? -2.5 : 2.5);
      s.rotation.y = Math.PI / 2;
      cab.add(s);

      const nm = sign(names[idx], 1.4, 0.32, '#ffb347');
      nm.position.set(0.4, 2.7, -back + (side < 0 ? -0.17 : 0.17));
      nm.rotation.y = side < 0 ? Math.PI : 0;
      cab.add(nm);

      g.add(cab);

      W.addInteractable({
        object: b, radius: 2.2, label: `Rest in ${names[idx]}'s bunk`,
        onUse: () => W.emit('sit', {
          pos: new THREE.Vector3(x - 2.2, 1.35, z + (side < 0 ? -3.0 : 3.0)),
          yaw: side < 0 ? Math.PI / 2 : -Math.PI / 2,
        }),
      });
      pickup(g, mug(pick([0xe8e2d4, 0xc7a17a])), x + 1.6, 0.78, z + (side < 0 ? -1.4 : 1.4), 'personal mug');
      if (idx % 2 === 0) pickup(g, tablet('log'), x + 1.9, 0.76, z + (side < 0 ? -1.0 : 1.0), 'personal slate');
    }
  }

  // common area at the west end
  const t = table(2.4, 1.2, 0.78); t.position.set(-0.2, 0, 55); g.add(t);
  for (let i = 0; i < 4; i++) {
    const c = chair();
    c.position.set(-1.2 + (i % 2) * 2.0, 0, 54 + Math.floor(i / 2) * 2);
    c.rotation.y = Math.floor(i / 2) ? 0 : Math.PI;
    g.add(c);
  }
  const sf = sofa(2.6); sf.position.set(32, 0, 55); sf.rotation.y = -Math.PI / 2; g.add(sf);
  for (let i = 0; i < 4; i++) { const p = plant(1.2); p.position.set(rnd(28, 33), 0, rnd(44, 66)); g.add(p); }

  terminal(g, 33.6, 1.7, 55, -Math.PI / 2, 'CREW NOTICES — HABITAT 1',
    'Deck 1 · 8 cabins · quiet hours 22:00–06:00',
    [
      'ROTA',
      '  Ring maintenance ......... Vasquez / Lin      (Tue, Fri)',
      '  Galley 2 ................. Marchetti          (all week, again)',
      '  Hull inspection EVA ...... Soares / Kovács    (Thu, if the flux drops)',
      '  Reactor watch ............ Haas               (nights)',
      '',
      'FOUND: one grey mug, chipped, in the hub. Third time. It is going in a locker.',
      '',
      'ARGUMENT OF THE WEEK, resolved: yes, the ring vibration you can feel in the',
      'bunks is real; no, it is not getting worse; yes, the shims are printing.',
      '',
      'From Nav, posted without comment: "If anyone has spare instrument time on the',
      'long baseline, I would like forty hours pointed anti-sunward. Ask me why."',
      '',
      'Quiet hours are enforced by everyone else being tired, not by regulation.',
    ].join('\n'), 'log');

  label(g, 'HABITAT 1 · CABINS 1–8', 16, 3.5, 40.4, 0, 6, 0.7);
  floorText(g, 'QUIET HOURS 22:00 – 06:00', 16, 55, 6.0, Math.PI / 2);
}

/* ------------------------------------------------------------------ */
/* REACTOR HALL                                                        */
/* ------------------------------------------------------------------ */

function reactor(g) {
  const R = ROOMS.ENGINE;
  const opsW = portRun(g, { axis: 'x', at: R.x0, from: -70, to: -46, count: 5, r: 0.55, y: 2.2 });
  g.add(buildRoom({
    ...R, walls: { n: 1, s: 1, e: 1, w: 1 }, wallMat: A.mat.hullMid,
    openings: { n: [op(-19, 3.6, 0, 3.5)], w: opsW },
  }));

  // ---- the core ----------------------------------------------------------
  const cx = -19, cz = -58;
  const coreG = new THREE.Group();
  coreG.position.set(cx, 0, cz);
  coreG.add(cyl(3.6, 4.4, 1.0, 16, A.mat.hullDark, 0, 0.5, 0, { collider: true }));
  coreG.add(cyl(2.9, 2.9, 8.0, 16, A.mat.hullLight, 0, 5.0, 0, { collider: true }));
  const glowCol = cyl(2.55, 2.55, 7.4, 16, A.mat.reactor, 0, 5.0, 0, { open: true });
  coreG.add(glowCol);
  for (let i = 0; i < 6; i++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.15, 0.16, 8, 30), A.mat.darkSteel);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 1.5 + i * 1.3;
    coreG.add(ring);
  }
  coreG.add(cyl(3.4, 2.6, 1.6, 16, A.mat.hullDark, 0, 9.6, 0, { collider: true }));
  // radial coolant arms
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * Math.PI * 2;
    const p = pipeRun(5.0, 0.22, A.mat.copper);
    p.position.set(Math.cos(a) * 5.4, 1.4, Math.sin(a) * 5.4);
    p.rotation.y = -a;
    coreG.add(p);
    coreG.add(cyl(0.45, 0.5, 1.2, 10, A.mat.steel, Math.cos(a) * 7.9, 1.4, Math.sin(a) * 7.9));
  }
  g.add(coreG);
  const coreLight = lamp(g, cx, 5.0, cz, 0x6fd8ff, 40, 46);

  // pulsing
  W.onUpdate((dt, t) => {
    const p = 0.85 + Math.sin(t * 1.6) * 0.1 + Math.sin(t * 4.3) * 0.05;
    A.mat.reactor.emissiveIntensity = W.flags.power ? 3.4 * p : 0.25;
    coreLight.intensity = W.flags.power ? 40 * p : 2;
  });

  // ---- catwalk level -----------------------------------------------------
  const cy = 5.6;
  const cw1 = catwalk(30, 2.0); cw1.position.set(-19, cy, -48); g.add(cw1);
  const cw2 = catwalk(30, 2.0); cw2.position.set(-19, cy, -68); g.add(cw2);
  const cw3 = catwalk(20, 2.0); cw3.position.set(-30, cy, -58); cw3.rotation.y = Math.PI / 2; g.add(cw3);
  const st = stairs(9.0, cy, 2.0, 18);
  st.position.set(-33, 0, -43.5);
  st.rotation.y = Math.PI;
  g.add(st);
  const ld = ladder(cy + 1.2); ld.position.set(-5.5, 0, -68); ld.rotation.y = Math.PI; g.add(ld);

  // ---- coolant tanks, pumps, pipework ------------------------------------
  for (let i = 0; i < 4; i++) {
    const x = -33 + i * 2.6;
    g.add(cyl(1.15, 1.15, 5.0, 14, A.mat.hullLight, x, 2.5, -73, { collider: true }));
    g.add(cyl(1.25, 1.25, 0.25, 14, A.mat.darkSteel, x, 5.1, -73));
    const s = statusLight(0x39ff88); s.position.set(x, 5.4, -72.2); s.userData.blink = rnd(1, 3);
    W.blinkers.push(s); g.add(s);
  }
  for (let i = 0; i < 5; i++) {
    const p = pipeRun(30, rnd(0.16, 0.26), pick([A.mat.copper, A.mat.steel, A.mat.brass]));
    p.position.set(-19, 8.0 + i * 0.15, -74 + i * 0.6);
    g.add(p);
  }
  for (let i = 0; i < 6; i++) {
    const v = valve(0.34);
    v.position.set(-34.6, 1.6 + (i % 2) * 1.4, -66 + Math.floor(i / 2) * 4);
    v.rotation.y = Math.PI / 2;
    g.add(v);
  }
  for (let i = 0; i < 4; i++) {
    const c = pipeWallCluster(14, A.mat.steel);
    c.position.set(-19, 3.4 + i * 0.9, -41.2);
    g.add(c);
  }

  // ---- control station ---------------------------------------------------
  const ctl = console_(3.2, [
    { tex: S('bars', 220, 160).tex, w: .8, h: .56, x: -0.9, y: 1.55, z: -0.24 },
    { tex: S('wave', 220, 160).tex, w: .8, h: .56, x: 0.0, y: 1.55, z: -0.24 },
    { tex: S('radar', 220, 160).tex, w: .8, h: .56, x: 0.9, y: 1.55, z: -0.24 },
  ]);
  ctl.position.set(-8.5, 0, -46);
  ctl.rotation.y = -0.7;
  g.add(ctl);
  const ch3 = chair(); ch3.position.set(-9.6, 0, -44.9); ch3.rotation.y = -0.7 + Math.PI; g.add(ch3);
  W.addInteractable({ object: ch3, radius: 2, label: 'Sit at reactor control', onUse: () => W.emit('sit', { pos: new THREE.Vector3(-9.6, 1.0, -44.9), yaw: -0.7 + Math.PI }) });

  // ---- master cut-off ----------------------------------------------------
  const cut = new THREE.Group();
  cut.position.set(-5.0, 0, -52);
  cut.add(box(1.1, 1.6, 0.5, A.mat.hullDark, 0, 1.4, 0, { collider: true }));
  cut.add(box(1.25, 0.14, 0.6, A.mat.hazard, 0, 2.26, 0.01));
  const handle = box(0.16, 0.7, 0.16, A.mat.plasticR, 0, 1.55, 0.3);
  handle.rotation.x = -0.5;
  cut.add(handle);
  const cutL = statusLight(0x39ff88); cutL.scale.setScalar(1.6); cutL.position.set(0.36, 2.05, 0.28); cut.add(cutL);
  g.add(cut);
  label(g, 'REACTOR MASTER CUT-OFF', -5.0, 3.1, -52, 0, 2.6, 0.4, '#ff6b6b');
  W.addInteractable({
    object: cut, radius: 2.6,
    label: () => W.flags.power ? 'Pull master cut-off' : 'Restore reactor bus',
    onUse: () => {
      W.flags.power = !W.flags.power;
      handle.rotation.x = W.flags.power ? -0.5 : 0.9;
      cutL.material.color.set(W.flags.power ? 0x39ff88 : 0xff3b30);
      W.emit('power', W.flags.power);
      W.emit('toast', {
        text: W.flags.power
          ? 'Reactor bus restored. Loops A and B spinning up. Lighting to normal.'
          : 'MASTER CUT-OFF PULLED — bus A/B open. Station on battery. You will be asked about this.',
        kind: W.flags.power ? 'green' : 'red',
      });
    },
  });

  // ---- lighting & signage ------------------------------------------------
  for (let i = 0; i < 6; i++) {
    const s = ceilingStrip(26, A.mat.lampAmber);
    s.position.set(-19, R.h - 0.3, -73 + i * 6);
    g.add(s);
  }
  lamp(g, -30, 8.0, -46, 0xffb347, 12, 30);
  lamp(g, -8, 8.0, -70, 0xffb347, 12, 30);
  label(g, 'REACTOR HALL — DECK 0', -19, 8.6, -75.6, 0, 10, 1.1, '#ffb347');
  floorText(g, 'RADIATION MONITORED AREA', -19, -44, 8.0, 0, '#ffb347');
  for (let i = 0; i < 4; i++) stripe(g, cx, cz, 12 - i * 0.1, 12 - i * 0.1);
  stripe(g, -19, -44, 30, 0.5);

  terminal(g, -35.6, 1.7, -50, Math.PI / 2, 'REACTOR — OPERATIONS BRIEF',
    'Deck 0 · 60 MW thermal · loops A/B independent',
    [
      'It is a compact fast reactor with two fully independent coolant loops and a',
      'passive shutdown that does not require power, operator action, or luck. If',
      'everything in this hall fails at once the core still stops. That is the design.',
      '',
      'What is NOT passive: the pumps, the lighting, the ring drive, the scrubbers,',
      'the hydroponics lamps, and the 41 petabytes of survey data in the server farm',
      'that need continuous cooling to stay readable.',
      '',
      'LOOP A   Δ 41 K   flow 100%   pumps 1/2 nominal',
      'LOOP B   Δ 44 K   flow  98%   pump 2 trimmed -0.4% (bearing wear, job filed)',
      'FLUX     0.02 mSv/h at the floor. Your badge will read less than a flight home.',
      '',
      'Walkway 2 is closed. The vibration survey is not finished. The handrail is fine;',
      'it is the mounting we are unsure about, which is a worse sentence than it sounds.',
    ].join('\n'), 'bars');

  // clutter
  for (let i = 0; i < 10; i++) {
    const c = crate(rnd(0.7, 1.2), A.mat.hullDark);
    c.position.set(rnd(-34, -6), 0.4, rnd(-74, -43));
    c.rotation.y = rnd(0, 3);
    g.add(c);
  }
  for (let i = 0; i < 4; i++) pickup(g, toolProp(), -8.5 + i * 0.4, 1.02, -47.2, 'torque wrench');
}

/* ------------------------------------------------------------------ */
/* CARGO BAY 1                                                         */
/* ------------------------------------------------------------------ */

function cargo(g) {
  const R = ROOMS.CARGO;
  const opsE = winRun(g, { axis: 'x', at: R.x1, from: -70, to: -46, count: 4, w: 3.4, h: 3.0, b: 4.2, cols: 2, rows: 2, faceIn: -1 });
  // the bay door: a 20 × 7 opening in the south wall, closed only by a containment field
  const bayOp = { a0: -12, a1: 8, v0: 0.0, v1: 7.0 };
  g.add(buildRoom({
    ...R, walls: { n: 1, s: 1, e: 1, w: 0 }, wallMat: A.mat.hullMid,
    openings: { n: [op(17, 3.6, 0, 3.5)], e: opsE, s: [bayOp] },
  }));

  // containment field across the bay door
  const field = new THREE.Mesh(new THREE.PlaneGeometry(20, 7), A.mat.forceField);
  field.position.set(-2, 3.5, R.z0);
  field.renderOrder = 5;
  g.add(field);
  const fieldFrame = [];
  for (let i = 0; i <= 8; i++) fieldFrame.push({ geo: boxGeo(0.3, 7.4, 0.7, 1), pos: [-10 + i * 2.5, 3.5, 0] });
  fieldFrame.push({ geo: boxGeo(21, 0.6, 0.9, 1), pos: [0, 7.2, 0] });
  const ff = mergeParts(fieldFrame, A.mat.darkSteel, true);
  ff.position.set(-2, 0, R.z0 + 0.35);
  g.add(ff);
  const emit = [];
  for (let i = 0; i <= 8; i++) {
    const e = statusLight(0x67e8f9);
    e.scale.setScalar(1.6);
    e.position.set(-12 + i * 2.5, 7.0, R.z0 + 0.35);
    g.add(e); emit.push(e);
  }
  W.onUpdate((dt, t) => {
    if (field.material.map) { field.material.map.offset.y = (t * 0.06) % 1; }
    field.material.opacity = W.flags.shutters ? 0.0 : 0.16 + Math.sin(t * 2.0) * 0.03;
    field.visible = !W.flags.shutters;
    emit.forEach((e, i) => e.visible = !W.flags.shutters && (Math.sin(t * 6 + i) > -0.6));
  });
  lamp(g, -2, 5.0, R.z0 + 3, 0x67e8f9, 10, 26);

  const fieldCtl = box(1.0, 1.4, 0.5, A.mat.hullDark, 8, 0.9, -68, { collider: true });
  g.add(fieldCtl);
  W.addInteractable({
    object: fieldCtl, radius: 2.4,
    label: () => W.flags.shutters ? 'Re-energise containment field' : 'Drop containment field',
    onUse: () => {
      W.flags.shutters = !W.flags.shutters;
      W.emit('toast', {
        text: W.flags.shutters
          ? 'CONTAINMENT FIELD DOWN — bay 1 open to vacuum. This is a very bad idea.'
          : 'Containment field re-energised. Bay 1 holding 1.0 atm.',
        kind: W.flags.shutters ? 'red' : 'green',
      });
    },
  });

  // ---- containers --------------------------------------------------------
  const contMats = [A.mat.hullWarm, A.mat.hullMid, A.mat.hullDark, A.mat.plasticB];
  for (let i = 0; i < 18; i++) {
    const w = rnd(2.4, 3.4), h = rnd(2.0, 2.6), d = rnd(4.0, 6.0);
    const stackY = rand() > .55 ? h : 0;
    const x = rnd(2, 33), z = rnd(-72, -46);
    const m = pick(contMats);
    g.add(box(w, h, d, m, x, h / 2, z, { collider: true, tex: .5 }));
    // ribs
    const ribs = [];
    for (let j = 0; j < 6; j++) ribs.push({ geo: boxGeo(0.12, h, d + .04, 1), pos: [-w / 2 + (j + .5) * w / 6, 0, 0] });
    const rm = mergeParts(ribs, A.mat.darkSteel, false);
    rm.position.set(x, h / 2, z);
    g.add(rm);
    const num = decal(`C-${(10 + i)}`, 1.4, 0.4, '#e6eef2', .6);
    num.position.set(x, h * .6, z + d / 2 + 0.03);
    g.add(num);
    if (stackY) {
      g.add(box(w * .9, h * .8, d * .8, pick(contMats), x, h + h * .4, z, { collider: true, tex: .5 }));
    }
  }
  for (let i = 0; i < 20; i++) {
    const c = crate(rnd(0.7, 1.3), pick(contMats));
    c.position.set(rnd(1, 34), 0.45, rnd(-74, -42));
    c.rotation.y = rnd(0, 3);
    g.add(c);
  }

  // ---- gantry crane ------------------------------------------------------
  const gantry = new THREE.Group();
  const gy = 7.6;
  gantry.add(box(38, 0.6, 1.2, A.mat.steel, 17, gy, 0, { collider: true }));
  gantry.add(box(38, 0.3, 0.4, A.mat.darkSteel, 17, gy - 0.4, 0));
  const trolley = new THREE.Group();
  trolley.add(box(1.6, 0.8, 1.8, A.mat.hullWarm, 0, -0.8, 0, { collider: true }));
  trolley.add(cyl(0.06, 0.06, 3.4, 6, A.mat.steel, 0, -2.9, 0));
  trolley.add(box(1.4, 0.5, 1.4, A.mat.darkSteel, 0, -4.7, 0, { collider: true }));
  gantry.add(trolley);
  gantry.position.set(0, 0, -58);
  g.add(gantry);
  W.onUpdate((dt, t) => {
    trolley.position.x = 17 + Math.sin(t * 0.22) * 15;
    gantry.position.z = -58 + Math.sin(t * 0.13) * 11;
  });
  for (const x of [-1, 35]) {
    g.add(box(0.8, gy, 0.8, A.mat.steel, x, gy / 2, -46, { collider: true }));
    g.add(box(0.8, gy, 0.8, A.mat.steel, x, gy / 2, -70, { collider: true }));
    g.add(box(0.6, 0.4, 24, A.mat.darkSteel, x, gy + 0.5, -58, { collider: true }));
  }

  // ---- catwalk along the east wall ---------------------------------------
  const cwk = catwalk(28, 1.8);
  cwk.position.set(33.6, 5.4, -58);
  cwk.rotation.y = Math.PI / 2;
  g.add(cwk);
  const st2 = stairs(8.6, 5.4, 1.8, 16);
  st2.position.set(30.5, 0, -43.5);
  st2.rotation.y = Math.PI;
  g.add(st2);

  // ---- lighting & markings -----------------------------------------------
  for (let i = 0; i < 6; i++) {
    const s = ceilingStrip(34, A.mat.lampWhite);
    s.position.set(17, R.h - 0.3, -73 + i * 6);
    g.add(s);
  }
  lamp(g, 10, 6.5, -50, 0xdfeaff, 16, 34);
  lamp(g, 26, 6.5, -66, 0xdfeaff, 16, 34);
  label(g, 'CARGO BAY 1', 17, 7.0, -41.6, Math.PI, 10, 1.2, '#ffb347');
  floorText(g, 'KEEP CLEAR — MOVING GANTRY', 17, -44, 8.0, 0, '#ffb347');
  stripe(g, -2, -74, 20, 3.0);
  for (let i = 0; i < 6; i++) stripe(g, 6 + i * 5, -58, 0.4, 26);

  terminal(g, 34.0, 1.7, -48, -Math.PI / 2, 'BAY 1 — CONTAINMENT FIELD',
    'Emitter array 9 elements · 340 kW standby',
    [
      'The field holds one atmosphere against vacuum across a 20 × 7 m aperture.',
      'It does this by being a very strong, very thin standing pressure gradient,',
      'and it will hold a fully-loaded tug against a 0.4 m/s nudge without rippling.',
      '',
      'IT WILL NOT HOLD YOU.',
      '',
      'The field is transparent to matter above about 40 kg moving faster than',
      '1.2 m/s. That threshold exists so cargo can pass through it. You are cargo',
      'by that definition. Every year someone finds this out somewhere in the fleet.',
      '',
      'Emitter 2 was replaced in week 30 after a debris strike. Workshop kept the',
      'old one. Ask them to show you what a 4 mm rock does at orbital closing speed;',
      'it is genuinely worth the walk.',
    ].join('\n'), 'radar');

  // a parked tug, half in shadow
  const tug = new THREE.Group();
  tug.position.set(-2, 1.4, -68);
  tug.add(box(3.0, 1.6, 6.0, A.mat.hullLight, 0, 0, 0, { collider: true, tex: .5 }));
  tug.add(box(2.2, 1.2, 1.8, A.mat.hullMid, 0, 1.2, -1.6, { collider: true }));
  tug.add(box(1.6, 0.7, 0.1, A.mat.glassTint, 0, 1.35, -2.52));
  for (const s of [-1, 1]) {
    tug.add(cyl(0.5, 0.55, 1.2, 12, A.mat.darkSteel, s * 1.7, -0.2, 2.6, { rx: Math.PI / 2 }));
    tug.add(box(0.4, 0.3, 3.0, A.mat.hullDark, s * 1.7, -0.2, 0.4, { collider: true }));
  }
  tug.add(box(2.4, 0.2, 0.2, A.mat.hazard, 0, -0.9, 2.9));
  g.add(tug);
  W.addInteractable({
    object: tug, radius: 3.4, label: 'Inspect tug KX-9-T1',
    onUse: () => W.emit('toast', { text: 'KX-9-T1: cold, safed, tanks at 12%. T2 is out at the belt anchor until 19:20.', kind: 'amber' }),
  });
}

/* ------------------------------------------------------------------ */
/* systems wiring: doors, screens, blinkers, power                     */
/* ------------------------------------------------------------------ */

function wireSystems(g) {
  const w = W;

  // Animated screens.
  //
  // Each of these repaints a whole canvas and re-uploads it to the GPU, and
  // there are a great many of them.  Doing that for every screen on the
  // station, every frame, was costing more than the entire population of NPCs
  // put together.  So: find out where each screen physically hangs, then only
  // redraw the ones the player is anywhere near, and redraw those in rotating
  // slices.  A readout ticking twelve times a second is indistinguishable from
  // one ticking sixty times, and the fifty-nine you cannot see cost nothing.
  {
    const byTex = new Map();
    for (const s of w.screens) byTex.set(s.tex, s);
    const wp = new THREE.Vector3();
    g.traverse(o => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        const s = m && m.map && byTex.get(m.map);
        if (s && !s.anchor) s.anchor = o.getWorldPosition(new THREE.Vector3()).clone();
      }
    });

    // Three gates, cheapest first.
    //   1. rotating slice   — only a fifth of the list is even looked at
    //   2. distance + facing — a panel behind your head is not a panel
    //   3. tiered rate       — close ones tick at 12 Hz, distant ones at 3 Hz
    // Each screen is handed the real elapsed time since *it* last drew, so a
    // readout that has been asleep for a minute picks up where the clock is,
    // not where it left off, and nothing runs in slow motion.
    const SLICES = 5;
    const NEAR2 = 10 * 10, MID2 = 18 * 18, FAR2 = 26 * 26;
    const fwd = new THREE.Vector3();
    let turn = 0;
    w.onUpdate((dt, t) => {
      const list = w.screens;
      const eye = w.rig.position;
      w.camNear.getWorldDirection(fwd);
      turn = (turn + 1) % SLICES;
      for (let i = turn; i < list.length; i += SLICES) {
        const s = list[i];
        if (s.anchor) {
          wp.copy(s.anchor).sub(eye);
          const d2 = wp.lengthSq();
          if (d2 > FAR2) continue;
          // behind the camera, and not close enough to be in peripheral vision
          if (d2 > 9 && wp.dot(fwd) < 0) continue;
          const every = d2 < NEAR2 ? 1 : d2 < MID2 ? 2 : 4;
          if (every > 1) {
            s._n = (s._n || 0) + 1;
            if (s._n % every) continue;
          }
        }
        const last = s._t || 0;
        s.update(Math.min(t - last, 0.5));
        s._t = t;
      }
    });
  }

  // door proximity + animation
  const tmp = new THREE.Vector3();
  w.onUpdate(dt => {
    const p = w.playerPos;
    const openers = w.doorOpeners;          // NPCs walking up to a hatch
    for (const d of w.doors) {
      if (d.auto) {
        let near = false;
        if (p) { tmp.copy(d.pos).sub(p); near = tmp.lengthSq() < 16; }
        if (!near && openers) {
          for (let i = 0; i < openers.length; i++) {
            tmp.copy(d.pos).sub(openers[i]);
            // Wider than the player's four metres on purpose: an NPC walking
            // a corridor at full stride needs the hatch already moving when
            // it arrives, or it scrapes the panel and has to go round itself.
            if (tmp.lengthSq() < 34) { near = true; break; }
          }
        }
        d.target = (!d.locked && near) ? 1 : 0;
      }
      const speed = dt * 2.6;
      if (d.t < d.target) d.set(Math.min(d.target, d.t + speed));
      else if (d.t > d.target) d.set(Math.max(d.target, d.t - speed));
    }
  });

  // blinking indicators
  w.onUpdate((dt, t) => {
    for (let i = 0; i < w.blinkers.length; i++) {
      const b = w.blinkers[i];
      const r = b.userData.blink || 1;
      b.visible = w.flags.power && (Math.sin(t / r * 6.2 + i) > -0.2);
    }
  });

  // ---- lamp brightness: one writer, two inputs --------------------------
  // the reactor cut-off and the shipboard day/night cycle both scale the same
  // materials and lights.  They each own a factor; this multiplies them, so
  // neither can clobber the other by writing an absolute value.
  const baseEmis = new Map();
  for (const m of w.lampMats) baseEmis.set(m, m.emissiveIntensity);
  w.powerFactor = 1;
  w.dayLampFactor = 1;
  w.applyLighting = () => {
    const f = w.powerFactor * w.dayLampFactor;
    for (const m of w.lampMats) m.emissiveIntensity = baseEmis.get(m) * f;
    for (const l of w.lights) l.intensity = l.userData.base * f;
  };
  w.on('power', on => {
    w.powerFactor = on ? 1 : 0;
    w.flags.lightsOn = on;
    w.applyLighting();
  });

  // emergency lighting when the bus is open
  const emerg = [];
  for (const [x, z] of [[0, 0], [-58, 0], [57, 0], [-19, -58], [17, -58], [-18, 55], [16, 55], [0, 26], [0, -26], [0, 37], [0, -37]]) {
    const l = new THREE.PointLight(0xff5a3c, 0, 40, 2);
    l.position.set(x, 3.6, z);
    g.add(l);
    emerg.push(l);
  }
  w.onUpdate((dt, t) => {
    const on = !w.flags.power;
    const f = on ? (0.6 + Math.sin(t * 3.2) * 0.4) : 0;
    for (const l of emerg) l.intensity = 5 * f;
  });
}
