// civic.js — the Kestrel's civilian quarter.
//
// Everything forward of the North Gallery is a place people *work*.  Everything
// east of it is where they live.  The brief was "cyberpunk, but not neon" — so
// the light here is warm and mostly indirect, the signage is lit but small, and
// the palette leans on brass, stained composite and painted canvas rather than
// on saturated tubing.  The one big theatrical move is the Concourse ceiling:
// a backlit coffer field that carries the station's artificial day.
//
// Layout, west to east then north:
//
//   E_LINK   the connector off the North Gallery — planters, vending, directory
//   PROM     the Concourse: two levels of shopfronts around an open atrium,
//            a plaza with a water feature, and a 10 m glass wall onto space
//   MARKET   the Arcade: two rows of canvas-awning stalls either side of an aisle
//   HAB      Terrace Four: eight residences and two community rooms, stacked
//            two levels deep around a double-height entry lobby
//
// Nothing in here is a one-off mesh if it can help it.  Every static surface is
// funnelled into one batch and merged per material at the end of the build, so
// the whole quarter costs on the order of twenty draw calls.
//
import * as THREE from 'three';
import { A, rand, rnd, pick } from './assets.js';
import {
  boxGeo, mergeParts, buildRoom, windowUnit, sign, decal, stairs,
} from './props.js';

/* ------------------------------------------------------------------ */
/* deck plan                                                           */
/* ------------------------------------------------------------------ */
//
// Merged into interior.js's ROOMS at import time.  Wall ownership follows the
// same rule as the rest of the ship: the taller room builds the shared wall.
//
export const CIVIC_ROOMS = {
  E_LINK: { x0: 34, x1: 50, z0: 34, z1: 40, h: 4.6 },
  PROM: { x0: 50, x1: 94, z0: 22, z1: 74, h: 13.0 },
  MARKET: { x0: 50, x1: 94, z0: 74, z1: 92, h: 5.4 },
  HAB: { x0: 50, x1: 94, z0: 92, z1: 118, h: 8.6 },
};

const MEZZ = 6.4;          // promenade mezzanine deck height
const HAB_UP = 4.3;        // habitat upper gallery height

/* ------------------------------------------------------------------ */
/* batching                                                            */
/* ------------------------------------------------------------------ */

function Batch() {
  const buckets = new Map();
  const bucket = (mat) => {
    let b = buckets.get(mat);
    if (!b) buckets.set(mat, b = { c: [], n: [] });
    return b;
  };
  return {
    geo(mat, geo, pos, rot, collide = true) {
      bucket(mat)[collide ? 'c' : 'n'].push({ geo, pos, rot });
    },
    /** axis-aligned box in world space */
    b(mat, w, h, d, x, y, z, o = {}) {
      this.geo(mat, boxGeo(w, h, d, o.tex ?? 0.5), [x, y, z], o.rot, o.collide !== false);
    },
    /** cylinder in world space */
    cy(mat, rt, rb, h, seg, x, y, z, o = {}) {
      this.geo(mat, new THREE.CylinderGeometry(rt, rb, h, seg), [x, y, z], o.rot, o.collide !== false);
    },
    /** box placed in a local frame f (see frame()) */
    f(fr, mat, w, h, d, x, y, z, o = {}) {
      const p = fr.p(x, y, z);
      this.geo(mat, boxGeo(w, h, d, o.tex ?? 0.5), p, [0, fr.yaw, 0], o.collide !== false);
    },
    flush(g) {
      let calls = 0;
      for (const [mat, b] of buckets) {
        if (b.c.length) { g.add(mergeParts(b.c, mat, true)); calls++; }
        if (b.n.length) { g.add(mergeParts(b.n, mat, false)); calls++; }
      }
      buckets.clear();
      return calls;
    },
  };
}

/** Local coordinate frame: +Z is "the way this thing faces". */
function frame(ox, oy, oz, yaw) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return {
    yaw, ox, oy, oz,
    p(x, y, z) { return [ox + x * c + z * s, oy + y, oz - x * s + z * c]; },
    v(x, y, z) { const q = this.p(x, y, z); return new THREE.Vector3(q[0], q[1], q[2]); },
  };
}

/* ------------------------------------------------------------------ */
/* the businesses                                                      */
/* ------------------------------------------------------------------ */
//
// Each entry drives a shopfront, a sign, a proprietor NPC and the flavour text
// you get for browsing it.  Kept as data so the geometry code stays generic.
//
const AWN = ['awnA', 'awnB', 'awnC', 'awnD'];

const SHOPS = [
  { key: 'ARDENT', name: 'ARDENT OUTFITTERS', trade: 'clothier', awn: 0, hue: '#ff9d5c',
    blurb: 'Pressure-rated coveralls, shore-leave jackets, and a tailor who will tell you what you actually need.' },
  { key: 'KESSLER', name: 'KESSLER & DAUGHTER', trade: 'chandler', awn: 2, hue: '#ffc463',
    blurb: 'Fittings, seals, torque drivers. A hand-painted board reads: NO CREDIT. NO EXCEPTIONS. NO, NOT EVEN YOU.' },
  { key: 'GREENLINE', name: 'THE GREEN LINE', trade: 'grocer', awn: 1, hue: '#6ee7c4',
    blurb: 'Everything here was cut in Hydroponics this morning. The lettuce still has deck lights in its colour.' },
  { key: 'SALVAGE', name: 'SALVAGE ROW', trade: 'curios', awn: 3, hue: '#9fb6ff',
    blurb: 'Ship name plates, dead transponders, a cracked helmet visor with someone else’s reflection burned into it.' },
  { key: 'BELLS', name: 'NINE BELLS', trade: 'bar', awn: 0, hue: '#ffa851',
    blurb: 'The long bar faces the glass. Nine bells is the old watch change; the barman still rings it out of habit.' },
  { key: 'PAPERMOON', name: 'PAPER MOON', trade: 'books', awn: 1, hue: '#7fd8ff',
    blurb: 'Actual paper, most of it water-damaged, all of it catalogued by a woman who refuses to explain her system.' },
  { key: 'ORBITINK', name: 'ORBIT INK', trade: 'studio', awn: 3, hue: '#ff7f9e',
    blurb: 'Flash sheets on the wall: hull numbers, orbital paths, the Kestrel’s silhouette. Half the crew has that last one.' },
  { key: 'SUNDRIES', name: 'STARBOARD SUNDRIES', trade: 'general', awn: 2, hue: '#ffd27f',
    blurb: 'Soap, batteries, thread, painkillers, playing cards. The shop that saves you a two-hour walk aft.' },
  { key: 'AMARANTH', name: 'AMARANTH FLORAL', trade: 'florist', awn: 1, hue: '#ff9ec4',
    blurb: 'Cut flowers on a station is an absurd luxury and everyone here knows it. There is a queue anyway.' },
  { key: 'DEEPFIELD', name: 'DEEP FIELD OPTICS', trade: 'optics', awn: 3, hue: '#9fe8ff',
    blurb: 'Lenses, filters, a mounted refractor pointed permanently at the singularity. Ten credits for five minutes.' },
  { key: 'VETLA', name: 'MAMA VETLA’S', trade: 'noodles', awn: 0, hue: '#ffb347',
    blurb: 'Six stools, one pot, no menu. You get what is in the pot. What is in the pot is very good.' },
];

const STALLS = [
  ['PRODUCE', 'greens & roots'], ['TEXTILES', 'woven & mended'],
  ['SPICE', 'traded up the line'], ['NOODLE BAR', 'two credits a bowl'],
  ['SHIP PARTS', 'mostly honest'], ['TOOLS', 'sharpened while you wait'],
  ['VAT FISH', 'cut this morning'], ['FRUIT', 'deck-grown, deck-priced'],
  ['TEA HOUSE', 'sit as long as you like'], ['CERAMICS', 'thrown on Deck 3'],
  ['SALVAGE ELEC', 'no warranty'], ['FLOWERS', 'cash only'],
];

const RESIDENTS = [
  'OYELARAN', 'BRENNAN-VOSS', 'IKEDA', 'MARCHETTI', 'ABIOLA', 'STRAND',
  'NWACHUKWU', 'PETROSYAN', 'DELACROIX', 'HALVORSEN', 'RAMASWAMY', 'OKONKWO',
];

/* ------------------------------------------------------------------ */
/* build                                                               */
/* ------------------------------------------------------------------ */

let W = null, B = null, api = null;
let SPOTS = null, NAV = null;

/** Register a place an NPC can stand, sit, work or sleep. */
function spot(kind, x, y, z, yaw, tag = '') {
  const s = { kind, pos: new THREE.Vector3(x, y, z), yaw, tag, taken: null };
  SPOTS.push(s);
  return s;
}

/** Register a navigation waypoint.  Links are added later by name. */
function node(id, x, y, z) {
  const n = { id, pos: new THREE.Vector3(x, y, z), links: [] };
  NAV.nodes.push(n);
  NAV.by[id] = n;
  return n;
}
// Links are queued and resolved in wireNav(), so a room may link forward to
// waypoints another room has not declared yet.
function link(...ids) {
  for (let i = 0; i < ids.length - 1; i++) NAV.pending.push([ids[i], ids[i + 1]]);
}
function resolveLinks() {
  for (const [ia, ib] of NAV.pending) {
    const a = NAV.by[ia], b = NAV.by[ib];
    if (!a || !b) { console.warn('civic: bad link', ia, ib); continue; }
    if (!a.links.includes(b.id)) a.links.push(b.id);
    if (!b.links.includes(a.id)) b.links.push(a.id);
  }
  NAV.pending.length = 0;
}

export function buildCivic(g, _api) {
  api = _api;
  W = api.world;
  B = Batch();
  SPOTS = [];
  NAV = { nodes: [], by: {}, pending: [] };
  W.civic = { signs: [], spots: SPOTS, nav: NAV, shops: [] };

  eastLink(g);
  concourse(g);
  arcade(g);
  habitat(g);

  wireNav();
  B.flush(g);
  return g;
}

/* ------------------------------------------------------------------ */
/* shared furniture                                                    */
/* ------------------------------------------------------------------ */

/** Warm ceiling cove — an emissive strip recessed into a bronze channel. */
function cove(mat, x, y, z, len, alongX = true, glow = A.mat.lampWarm) {
  const w = alongX ? len : 0.34, d = alongX ? 0.34 : len;
  B.b(mat, w + 0.16, 0.22, d + 0.16, x, y + 0.11, z, { collide: false });
  B.b(glow, w, 0.06, d, x, y, z, { collide: false });
}

/** Free-standing planter with a small tree.  Reads as "someone maintains this". */
function planter(x, z, r = 1.5, h = 0.55) {
  B.cy(A.mat.stoneWarm, r, r * 1.06, h, 12, x, h / 2, z);
  B.cy(A.mat.bronze, r + 0.06, r + 0.06, 0.1, 12, x, h + 0.02, z, { collide: false });
  B.cy(A.mat.soil, r - 0.14, r - 0.14, 0.1, 10, x, h + 0.02, z, { collide: false });
  const th = rnd(2.2, 3.4);
  B.cy(A.mat.woodDark, 0.11, 0.16, th, 6, x, h + th / 2, z);
  for (let i = 0; i < 5; i++) {
    const a = rand() * 6.28, rr = rnd(0.3, 1.0);
    B.geo(rand() > .5 ? A.mat.leaf : A.mat.leafDark,
      new THREE.SphereGeometry(rnd(0.55, 0.95), 7, 5),
      [x + Math.cos(a) * rr, h + th * rnd(.72, 1.05), z + Math.sin(a) * rr], null, false);
  }
}

/** Bench: slats on a bronze frame.  Returns the sit spot so callers can register it. */
function bench(x, y, z, yaw, len = 2.4) {
  const f = frame(x, y, z, yaw);
  for (let i = 0; i < 3; i++) B.f(f, A.mat.wood, len, 0.07, 0.14, 0, 0.46, -0.22 + i * 0.19);
  for (let i = 0; i < 3; i++) B.f(f, A.mat.wood, len, 0.14, 0.06, 0, 0.66 + i * 0.17, -0.3);
  for (const s of [-1, 1]) {
    B.f(f, A.mat.bronze, 0.09, 0.46, 0.5, s * (len / 2 - 0.2), 0.23, -0.08);
    B.f(f, A.mat.bronze, 0.07, 0.62, 0.07, s * (len / 2 - 0.2), 0.66, -0.3);
  }
  return f;
}

/** Bistro table with stools — the cafeteria and plaza are full of these. */
function bistro(x, z, r = 0.55, stools = 3, y = 0) {
  B.cy(A.mat.bronze, 0.06, 0.06, 0.74, 8, x, y + 0.37, z);
  B.cy(A.mat.bronze, 0.35, 0.35, 0.05, 10, x, y + 0.03, z);
  B.cy(A.mat.wood, r, r, 0.06, 14, x, y + 0.77, z);
  const out = [];
  for (let i = 0; i < stools; i++) {
    const a = i / stools * 6.283 + 0.4;
    const sx = x + Math.cos(a) * (r + 0.62), sz = z + Math.sin(a) * (r + 0.62);
    B.cy(A.mat.bronze, 0.05, 0.05, 0.46, 8, sx, y + 0.23, sz);
    B.cy(A.mat.fabricWarm, 0.21, 0.21, 0.09, 12, sx, y + 0.5, sz);
    out.push({ x: sx, z: sz, y, yaw: Math.atan2(x - sx, z - sz) });
  }
  // something on the table, always
  if (rand() > .35) B.cy(A.mat.plasticW, 0.05, 0.045, 0.1, 8, x + rnd(-.2, .2), y + 0.85, z + rnd(-.2, .2), { collide: false });
  return out;
}

/** Railing: visible posts and rails, plus one invisible slab that actually stops you. */
function railing(x0, z0, x1, z1, y, h = 1.08) {
  const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz);
  const yaw = Math.atan2(dx, dz);
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const rot = [0, yaw, 0];
  B.b(A.mat.bronze, 0.07, 0.07, len, cx, y + h, cz, { rot, collide: false });
  B.b(A.mat.bronze, 0.05, 0.05, len, cx, y + h * 0.52, cz, { rot, collide: false });
  const n = Math.max(2, Math.round(len / 1.5));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    B.b(A.mat.bronze, 0.06, h, 0.06, x0 + dx * t, y + h / 2, z0 + dz * t, { rot, collide: false });
  }
  // glass infill — this is what makes a balcony read as civic rather than industrial
  B.geo(A.mat.shopGlass, new THREE.BoxGeometry(0.03, h * 0.86, len), [cx, y + h * 0.47, cz], rot, false);
  // the collider: one thin slab, no per-post triangles
  B.b(A.mat.black, 0.14, h, len, cx, y + h / 2, cz, { rot });
}

/* ------------------------------------------------------------------ */
/* shopfronts                                                          */
/* ------------------------------------------------------------------ */

/**
 * A unit in a shop row.  Built in a local frame whose +Z faces the walkway,
 * so the same code serves the west row, the mezzanine and the south wall.
 *   ox,oy,oz  world position of the centre of the shop's threshold
 *   w         frontage, d depth, hh interior height
 */
function shopfront(g, sh, ox, oy, oz, yaw, w, d, hh = 3.5) {
  const f = frame(ox, oy, oz, yaw);
  const awnMat = A.mat[AWN[sh.awn]];

  // floor: a different material inside the shop line, so the threshold reads
  B.f(f, A.mat.wood, w - 0.5, 0.08, d - 0.3, 0, 0.045, -d / 2 - 0.05, { tex: .3 });
  // side partitions
  for (const s of [-1, 1]) B.f(f, A.mat.civicWall, 0.26, hh, d, s * (w / 2 - 0.13), hh / 2, -d / 2);
  // ceiling + transom over the front
  B.f(f, A.mat.civicWall, w, 0.24, d, 0, hh + 0.12, -d / 2, { tex: .35 });
  B.f(f, A.mat.civicWarm, w, hh - 2.9, 0.3, 0, hh - (hh - 2.9) / 2, 0);

  // storefront glazing either side of a 1.8 m opening
  const pane = (w - 1.8) / 2;
  for (const s of [-1, 1]) {
    const cx = s * (1.8 / 2 + pane / 2);
    B.geo(A.mat.shopGlass, new THREE.BoxGeometry(pane - 0.14, 2.7, 0.05), f.p(cx, 1.45, 0), [0, yaw, 0], false);
    B.f(f, A.mat.bronze, pane, 0.1, 0.16, cx, 0.06, 0);
    B.f(f, A.mat.bronze, pane, 0.1, 0.16, cx, 2.86, 0, { collide: false });
    B.f(f, A.mat.bronze, 0.1, 2.9, 0.16, cx + s * (pane / 2 - 0.05), 1.45, 0);
    B.f(f, A.mat.bronze, 0.1, 2.9, 0.16, cx - s * (pane / 2 - 0.05), 1.45, 0);
  }

  // awning — canvas on two struts, the single strongest "market street" cue
  B.geo(awnMat, new THREE.BoxGeometry(w - 0.3, 0.05, 1.75),
    f.p(0, 3.18, 0.86), [-0.26, yaw, 0], false);
  B.f(f, awnMat, w - 0.3, 0.34, 0.05, 0, 2.78, 1.66, { collide: false });
  for (const s of [-1, 1]) B.f(f, A.mat.bronze, 0.05, 0.05, 1.8, s * (w / 2 - 0.28), 3.28, 0.85, { rot: null, collide: false });

  // counter and back shelving
  B.f(f, A.mat.wood, w - 1.6, 0.94, 0.72, 0, 0.47, -1.35);
  B.f(f, A.mat.bronze, w - 1.5, 0.07, 0.82, 0, 0.97, -1.35);
  for (let i = 0; i < 4; i++) {
    B.f(f, A.mat.woodDark, w - 0.8, 0.06, 0.42, 0, 0.55 + i * 0.62, -d + 0.35);
    // goods
    const n = Math.floor((w - 1.2) / 0.42);
    for (let k = 0; k < n; k++) {
      if (rand() > .82) continue;
      const bw = rnd(0.16, 0.34), bh = rnd(0.16, 0.4);
      B.f(f, pick([A.mat.plasticW, A.mat.plasticR, A.mat.plasticY, A.mat.plasticB, A.mat.wood, A.mat.brass]),
        bw, bh, rnd(0.16, 0.3), -w / 2 + 0.6 + k * 0.42 + rnd(-.05, .05), 0.58 + i * 0.62 + bh / 2, -d + 0.35 + rnd(-.06, .06),
        { collide: false });
    }
  }
  // stock crates on the floor, because shops are never tidy
  for (let i = 0; i < 3; i++) {
    const s = rnd(0.4, 0.7);
    B.f(f, pick([A.mat.hullWarm, A.mat.wood, A.mat.plasticB]), s, s, s,
      rnd(-w / 2 + 1, w / 2 - 1), s / 2 + 0.09, rnd(-d + 1, -2.1), { collide: false });
  }
  // interior glow: emissive only, no point light — this is repeated a dozen times
  cove(A.mat.bronze, ...trimXZ(f.p(0, hh - 0.24, -d / 2)), w - 1.0, Math.abs(Math.cos(yaw)) > .5, A.mat.lampSoft);

  // sign, hung off the transom
  const sg = sign(sh.name, Math.min(w - 0.9, 4.6), 0.58, sh.hue, '#191410');
  const sp = f.p(0, hh - 0.22, 0.22);
  sg.position.set(sp[0], sp[1], sp[2]);
  sg.rotation.y = yaw;
  g.add(sg);
  W.civic.signs.push(sg);

  // a smaller trade label under the counter line
  const tl = sign(sh.trade.toUpperCase(), 1.5, 0.24, '#cbbfae', '#100d0a');
  const tp = f.p(-w / 2 + 1.1, 2.3, 0.12);
  tl.position.set(tp[0], tp[1], tp[2]); tl.rotation.y = yaw;
  g.add(tl);
  W.civic.signs.push(tl);

  // NPC posts: the proprietor behind the counter, two browsing spots in front
  spot('work', ...trimXZ(f.p(0, 0, -2.1)), yaw + Math.PI, sh.key);
  spot('shop', ...trimXZ(f.p(-0.7, 0, -0.5)), yaw + Math.PI, sh.key);
  spot('shop', ...trimXZ(f.p(0.9, 0, 0.9)), yaw + Math.PI, sh.key);

  // browse interaction
  const hit = new THREE.Object3D();
  hit.position.set(...f.p(0, 1.2, -0.4));
  g.add(hit);
  W.addInteractable({
    object: hit, radius: 3.0,
    label: `Browse ${sh.name}`,
    onUse: () => W.emit('screen', {
      title: sh.name,
      sub: `${sh.trade.toUpperCase()} · CONCOURSE · TRADING ${W.clock ? W.clock.openLabel(sh) : ''}`,
      body: sh.blurb,
    }),
  });
  W.civic.shops.push(sh);
  return f;
}

/** helper: [x,y,z] array from p() but with y dropped to floor level for spots */
function trimXZ(p) { return [p[0], p[1], p[2]]; }

/* ------------------------------------------------------------------ */
/* 1 — E_LINK: the connector                                           */
/* ------------------------------------------------------------------ */

function eastLink(g) {
  const R = CIVIC_ROOMS.E_LINK;
  g.add(buildRoom({
    ...R, walls: { n: 1, s: 1, e: 0, w: 0 },
    wallMat: A.mat.civicWall, floorMat: A.mat.civicFloor, ceilMat: A.mat.ceiling,
  }));

  // glazing on both flanks — you get your first look at the Concourse light
  // spilling out before you are even inside it
  for (const [zAt, ry] of [[R.z1, Math.PI], [R.z0, 0]]) {
    for (let i = 0; i < 2; i++) {
      const u = windowUnit(4.4, 2.2, 3, 2, { glassMat: A.mat.glass });
      u.position.set(38.5 + i * 7.5, 1.3, zAt + (ry === 0 ? 0.02 : -0.02));
      u.rotation.y = ry;
      g.add(u);
      W.windowCount++;
    }
  }

  cove(A.mat.bronze, 42, 4.3, 37, 14, true);
  api.lamp(g, 42, 3.9, 37, 0xffd9a0, 16, 22);

  // planters flanking the walk
  planter(36.6, 36.0, 0.9, 0.5);
  planter(47.4, 38.0, 0.9, 0.5);

  // vending bank — the classic "someone put this in the corridor" fixture
  for (let i = 0; i < 3; i++) {
    const x = 43.2 + i * 1.45;
    B.b(A.mat.civicWarm, 1.3, 2.3, 0.75, x, 1.15, 34.55);
    B.b(A.mat.black, 1.1, 1.2, 0.06, x, 1.55, 34.95, { collide: false });
    B.b([A.mat.signWarm, A.mat.signTeal, A.mat.signRose][i], 1.0, 0.09, 0.05, x, 0.82, 34.96, { collide: false });
    const vs = sign(['HOT DRINKS', 'RATION BARS', 'SUNDRIES'][i], 1.0, 0.2, '#e8d7bd', '#151109');
    vs.position.set(x, 2.28, 34.97); g.add(vs);
    W.civic.signs.push(vs);
  }
  const vend = new THREE.Object3D(); vend.position.set(44.6, 1.4, 35.1); g.add(vend);
  W.addInteractable({
    object: vend, radius: 2.6, label: 'Use vending bank',
    onUse: () => {
      const m = api.mug(0xb8763a);
      api.pickup(g, m, 44.6, 1.05, 35.6, 'cup of station coffee');
      W.emit('toast', { text: 'Vending: one coffee, black, allegedly. Cup dispensed.', kind: 'green' });
    },
  });

  api.terminal(g, 40.0, 1.6, 39.75, Math.PI, 'CONCOURSE DIRECTORY',
    'EAST LINK · DECK 2',
    'THE CONCOURSE — two levels. Ground: outfitters, chandler, grocer, curios, ' +
    'the Long Watch canteen, the plaza. Mezzanine: Nine Bells, Paper Moon, Orbit Ink, ' +
    'Starboard Sundries, Amaranth Floral, Deep Field Optics, Mama Vetla’s.\n\n' +
    'THE ARCADE — twelve stalls, north through the Concourse.\n\n' +
    'TERRACE FOUR — residences. Please respect quiet hours, 22:00 to 06:00 shipboard.\n\n' +
    'Shipboard time governs everything on this deck. The Concourse ceiling follows it; ' +
    'so does almost everybody who lives under it.', 'log');

  api.floorText(g, 'CONCOURSE  →', 44, 38.6, 7, 0, '#a8916d');

  node('link_w', 35.5, 0, 37);
  node('link_e', 49.0, 0, 37);
  link('link_w', 'link_e');

  api.door(g, 34.2, 37, Math.PI / 2, 'North Gallery Hatch', { w: 3.0, h: 3.1 });
  api.door(g, 49.9, 37, Math.PI / 2, 'Concourse Doors', { w: 3.0, h: 3.1 });
}

/* ------------------------------------------------------------------ */
/* 2 — PROM: the Concourse                                             */
/* ------------------------------------------------------------------ */

function concourse(g) {
  const R = CIVIC_ROOMS.PROM;

  // east wall glazing: six bays, ten metres tall
  const bays = [];
  for (let i = 0; i < 6; i++) { const z = 24 + i * 8; bays.push({ a0: z, a1: z + 7, v0: 1.0, v1: 11.0 }); }

  g.add(buildRoom({
    ...R, noCeiling: true,
    walls: { n: 1, s: 1, e: 1, w: 1 },
    wallMat: A.mat.civicWall, floorMat: A.mat.civicFloor,
    floorTex: 0.14, wallTex: 0.3,
    openings: {
      w: [{ a0: 34.4, a1: 39.6, v0: 0, v1: 3.4 }],
      n: [{ a0: 60, a1: 65, v0: 0, v1: 3.4 }, { a0: 79, a1: 84, v0: 0, v1: 3.4 }],
      e: bays,
    },
  }));

  for (const b of bays) {
    const u = windowUnit(7, 10, 3, 5, { glassMat: A.mat.glass, depth: 0.5, bar: 0.13 });
    u.position.set(R.x1 - 0.02, 1.0, (b.a0 + b.a1) / 2);
    u.rotation.y = -Math.PI / 2;
    g.add(u);
    W.windowCount++;
  }
  // heavy mullions between the bays, inside — sells the 13 m ceiling
  for (let i = 0; i <= 6; i++) {
    const z = 23.5 + i * 8;
    B.b(A.mat.bronze, 0.5, 12.6, 0.7, R.x1 - 0.5, 6.3, z);
  }
  B.b(A.mat.bronze, 1.0, 0.6, R.z1 - R.z0, R.x1 - 0.6, 11.6, (R.z0 + R.z1) / 2);

  /* ---- the sky ---- */
  //
  // A coffered light field over the whole footprint.  This is the fixture the
  // day/night cycle actually drives; everything else follows its lead.
  const skyGeo = new THREE.PlaneGeometry(R.x1 - R.x0 - 1, R.z1 - R.z0 - 1);
  const sky = new THREE.Mesh(skyGeo, A.mat.skyPanel);
  sky.rotation.x = Math.PI / 2;
  sky.position.set((R.x0 + R.x1) / 2, R.h - 0.55, (R.z0 + R.z1) / 2);
  g.add(sky);
  // structural trusses hung just below it
  for (let i = 0; i < 9; i++) {
    const z = R.z0 + 3 + i * 6;
    B.b(A.mat.darkSteel, R.x1 - R.x0 - 1, 0.34, 0.34, (R.x0 + R.x1) / 2, R.h - 1.1, z, { collide: false });
    B.b(A.mat.darkSteel, R.x1 - R.x0 - 1, 0.16, 0.16, (R.x0 + R.x1) / 2, R.h - 1.9, z, { collide: false });
    for (let k = 0; k < 7; k++)
      B.b(A.mat.darkSteel, 0.12, 0.9, 0.12, R.x0 + 4 + k * 6, R.h - 1.5, z, { collide: false });
  }
  for (let i = 0; i < 7; i++)
    B.b(A.mat.darkSteel, 0.3, 0.3, R.z1 - R.z0 - 1, R.x0 + 4 + i * 6, R.h - 0.95, (R.z0 + R.z1) / 2, { collide: false });

  /* ---- ground floor: shop row along the west wall ---- */
  const groundShops = [SHOPS[0], SHOPS[1], SHOPS[2], SHOPS[3]];
  const zs = [27.5, 45.5, 54.5, 64.5];
  groundShops.forEach((sh, i) => shopfront(g, sh, 57, 0, zs[i], Math.PI / 2, 8.4, 6.6, 3.9));

  /* ---- the Long Watch: canteen along the south wall ---- */
  cafeteria(g);

  /* ---- the plaza ---- */
  const px = 74, pz = 44;
  // stepped basin: two rings of stone, water inside, a light under the water
  B.cy(A.mat.stoneWarm, 4.6, 4.9, 0.34, 24, px, 0.17, pz);
  B.cy(A.mat.stoneWarm, 3.8, 3.9, 0.62, 24, px, 0.31, pz);
  B.geo(A.mat.water, new THREE.CylinderGeometry(3.62, 3.62, 0.06, 24), [px, 0.58, pz], null, false);
  B.cy(A.mat.bronze, 0.3, 0.5, 2.4, 10, px, 1.2, pz);
  B.cy(A.mat.bronze, 1.1, 0.2, 0.3, 12, px, 2.5, pz);
  api.lamp(g, px, 1.1, pz, 0x6fd0e0, 9, 16);
  {
    const fs = decal('QUIET WATER · GIFT OF THE HYDROPONICS SECTION, YEAR 6', 5.0, 0.32, '#d8c9ac', .5);
    fs.rotation.x = -Math.PI / 2; fs.position.set(px, 0.36, pz + 4.2); g.add(fs);
  }
  W.addInteractable({
    object: (() => { const o = new THREE.Object3D(); o.position.set(px, 1.2, pz); g.add(o); return o; })(),
    radius: 4.6, label: 'Look into the basin',
    onUse: () => W.emit('toast', { text: 'Coins on the bottom. Nobody has spent hard currency in nine years.', kind: '' }),
  });

  // benches ring the basin outside the nav ring; the south-east diagonal is
  // left empty because the south atrium stair lands there
  const D = 6.5;    // 9.2 m out, at 45 degrees
  for (const [sx, sz, byaw] of [
    [1, 1, -Math.PI * 0.75], [-1, 1, Math.PI * 0.75], [-1, -1, Math.PI * 0.25],
  ]) {
    const bx = px + sx * D, bz = pz + sz * D;
    bench(bx, 0, bz, byaw, 2.8);
    spot('sit', bx, 0, bz, byaw, 'plaza');
  }
  planter(px - 8.49, pz - 8.49, 1.6);
  planter(px + 8.49, pz + 8.49, 1.6);

  /* ---- east terrace: the view ---- */
  // one step up, benches and tables facing ten metres of glass
  B.b(A.mat.civicFloor, 8.0, 0.4, 44, 88.5, 0.2, 48, { tex: .16 });
  // two treads climbing east onto the deck, the full length of the edge
  B.b(A.mat.stoneWarm, 0.7, 0.14, 44, 83.75, 0.07, 48, { tex: .3 });
  B.b(A.mat.stoneWarm, 0.7, 0.27, 44, 84.45, 0.135, 48, { tex: .3 });
  for (let i = 0; i < 6; i++) {
    const z = 27 + i * 8;
    bench(88.4, 0.4, z, Math.PI / 2, 2.6);
    spot('view', 88.4, 0.4, z, Math.PI / 2, 'terrace');
    if (i % 2 === 0) bistro(90.4, z + 3.4, 0.5, 2, 0.4).forEach(s => spot('sit', s.x, s.y, s.z, s.yaw, 'terrace'));
  }
  api.lamp(g, 88, 3.2, 34, 0xffd0a0, 12, 20);
  api.lamp(g, 88, 3.2, 62, 0xffd0a0, 12, 20);
  {
    const t = decal('OBSERVATION TERRACE', 6.0, 0.5, '#c9bda8', .45);
    t.rotation.x = -Math.PI / 2; t.position.set(88.5, 0.42, 70.5); g.add(t);
  }

  /* ---- freestanding kiosks down the middle ---- */
  const kiosks = [
    ['TIDE & TONIC', 'drinks', '#7fd8ff'],
    ['CIRCUIT CITY', 'repairs', '#ffc463'],
    ['THE KESTREL DAILY', 'news', '#ff9d5c'],
  ];
  kiosks.forEach((k, i) => {
    const kx = 64.5, kz = 46 + i * 6;
    B.cy(A.mat.civicWarm, 1.9, 1.9, 2.5, 8, kx, 1.25, kz);
    B.cy(A.mat.bronze, 2.35, 2.35, 0.16, 8, kx, 2.62, kz, { collide: false });
    B.cy(A.mat.wood, 2.15, 2.15, 0.12, 8, kx, 1.1, kz, { collide: false });
    B.cy(A.mat.lampWarm, 1.7, 1.7, 0.06, 8, kx, 2.5, kz, { collide: false });
    for (let s = 0; s < 4; s++) {
      const a = s / 4 * 6.283;
      const sg = sign(k[0], 2.2, 0.36, k[2], '#160f0a');
      sg.position.set(kx + Math.sin(a) * 1.96, 2.15, kz + Math.cos(a) * 1.96);
      sg.rotation.y = a; g.add(sg); W.civic.signs.push(sg);
    }
    spot('work', kx, 0, kz - 0.1, 0, 'kiosk');
    spot('shop', kx + 2.6, 0, kz, -Math.PI / 2, 'kiosk');
    const o = new THREE.Object3D(); o.position.set(kx, 1.4, kz); g.add(o);
    W.addInteractable({
      object: o, radius: 3.2, label: `Use ${k[0]} kiosk`,
      onUse: () => W.emit('screen', {
        title: k[0], sub: `CONCOURSE KIOSK · ${k[1].toUpperCase()}`,
        body: i === 2
          ? 'THE KESTREL DAILY — Shift rota amended: Hydroponics B moves to second watch. ' +
            'Arcade licence renewals due. Lost: one grey cat, answers to nothing. ' +
            'Reminder from Environmental: the Concourse ceiling is not a window, and the stars ' +
            'painted on it at night are not real. We have had questions.'
          : i === 0
            ? 'Cold press, hot press, two kinds of tea, and something the proprietor will only call "the green one".'
            : 'Tablet screens, suit seals, boot treads, and a hand-lettered card reading BRING IT IN, I WILL LOOK AT IT.',
      }),
    });
  });

  /* ---- mezzanine ---- */
  mezzanine(g);

  /* ---- floor graphics + wayfinding ---- */
  api.floorText(g, 'THE CONCOURSE', 66, 24.5, 12, 0, '#b6a88f');
  {
    const w1 = decal('← ARCADE   ·   TERRACE FOUR', 8, 0.6, '#cdbfa6', .5);
    w1.rotation.x = -Math.PI / 2; w1.position.set(70, 0.03, 71); g.add(w1);
    const w2 = decal('COMMAND · HYDROPONICS →', 8, 0.6, '#cdbfa6', .5);
    w2.rotation.x = -Math.PI / 2; w2.rotation.z = Math.PI; w2.position.set(56, 0.03, 41); g.add(w2);
  }

  /* ---- hanging banners in the atrium void ---- */
  for (let i = 0; i < 5; i++) {
    const bx = 66 + (i % 2) * 12, bz = 34 + i * 7;
    const mat = A.mat[AWN[i % 4]];
    B.b(mat, 0.06, 5.2, 2.2, bx, 8.4, bz, { collide: false });
    B.b(A.mat.bronze, 0.1, 0.1, 2.5, bx, 11.05, bz, { collide: false });
  }

  /* ---- nav ---- */
  node('prom_w', 61.5, 0, 37);
  // an eight-node ring around the basin, threaded between the fountain,
  // the kiosk row on the west and both atrium stairs
  node('prom_plaza_w', 67.4, 0, 44);
  node('prom_plaza_e', 80.6, 0, 44);
  node('prom_plaza_s', 74, 0, 37.4);
  node('prom_plaza_n', 74, 0, 50.6);
  node('prom_plaza_sw', 69.33, 0, 39.33);
  node('prom_plaza_se', 78.67, 0, 39.33);
  node('prom_plaza_nw', 69.33, 0, 48.67);
  node('prom_plaza_ne', 78.67, 0, 48.67);
  link('prom_plaza_w', 'prom_plaza_nw', 'prom_plaza_n', 'prom_plaza_ne', 'prom_plaza_e');
  link('prom_plaza_w', 'prom_plaza_sw', 'prom_plaza_s', 'prom_plaza_se', 'prom_plaza_e');
  node('prom_shopw1', 61, 0, 27.5);
  node('prom_shopw2', 61, 0, 50);
  node('prom_shopw3', 61, 0, 64.5);
  node('prom_mid', 78, 0, 52.5);
  node('prom_n', 74, 0, 68);
  node('prom_terr_s', 88, 0.4, 30);
  node('prom_terr_m', 88, 0.4, 48);
  node('prom_terr_n', 88, 0.4, 66);
  node('prom_cafe', 78, 0, 29);       // the clear lane east of the canteen's long tables
  node('prom_gate_w', 64.4, 0, 72);   // lines up with the west arcade door
  node('prom_gate_e', 79.6, 0, 72);   // lines up with the east arcade door
  link('link_e', 'prom_w', 'prom_plaza_sw');
  link('prom_plaza_ne', 'prom_mid'); link('prom_mid', 'prom_n');
  link('prom_w', 'prom_shopw1');
  link('prom_w', 'prom_shopw2', 'prom_shopw3', 'prom_n');
  link('prom_plaza_s', 'prom_cafe'); link('prom_cafe', 'prom_shopw1');
  // the terrace sits one step up, so every approach crosses the treads at a
  // right angle over a short span — otherwise a walker floats up the ramp.
  for (const [tag, z] of [['s', 30], ['m', 48], ['n', 66]]) {
    node('terr_lo_' + tag, 83.2, 0, z);
    node('terr_hi_' + tag, 85.0, 0.4, z);
    link('terr_lo_' + tag, 'terr_hi_' + tag, 'prom_terr_' + tag);
  }
  link('prom_cafe', 'terr_lo_s');
  link('prom_plaza_e', 'terr_lo_m');
  link('prom_mid', 'terr_lo_m');
  link('prom_terr_s', 'prom_terr_m', 'prom_terr_n');
  link('terr_lo_n', 'prom_n');
  link('prom_n', 'prom_gate_w'); link('prom_n', 'prom_gate_e');
}

/* ---- the canteen ------------------------------------------------- */

function cafeteria(g) {
  const y = 0, z0 = 22.4;
  // servery along the south wall
  B.b(A.mat.civicWarm, 22, 3.6, 0.5, 73, 1.8, z0 + 0.25);
  B.b(A.mat.wood, 21, 1.02, 1.5, 73, 0.51, z0 + 1.4);
  B.b(A.mat.steel, 21, 0.06, 1.6, 73, 1.05, z0 + 1.4, { collide: false });
  // hot counter wells
  for (let i = 0; i < 7; i++) {
    B.b(A.mat.darkSteel, 1.9, 0.16, 1.0, 64 + i * 2.9, 1.12, z0 + 1.5, { collide: false });
    B.b(A.mat.lampWarm, 1.7, 0.03, 0.8, 64 + i * 2.9, 1.2, z0 + 1.5, { collide: false });
  }
  // heat lamps and the menu board
  for (let i = 0; i < 7; i++) cove(A.mat.bronze, 64 + i * 2.9, 2.5, z0 + 1.5, 1.6, true, A.mat.signWarm);
  const menu = sign('THE LONG WATCH  ·  ALL HOURS  ·  NO CHARGE TO CREW', 12.5, 0.8, '#ffb066', '#171009');
  menu.position.set(73, 3.15, z0 + 0.55); g.add(menu);
  W.civic.signs.push(menu);
  const menu2 = sign('SOUP · FLATBREAD · VAT FISH · GREENS · THE GREEN ONE', 10.0, 0.42, '#d9c8a8', '#120d08');
  menu2.position.set(73, 2.45, z0 + 0.55); g.add(menu2);
  W.civic.signs.push(menu2);

  api.lamp(g, 68, 3.4, 26, 0xffc98a, 16, 22);
  api.lamp(g, 79, 3.4, 26, 0xffc98a, 16, 22);

  // three servery work posts
  for (let i = 0; i < 3; i++) spot('work', 66 + i * 7, 0, z0 + 0.9, 0, 'canteen');

  // dining: long communal tables plus bistro rounds
  for (let i = 0; i < 2; i++) {
    const tz = 27.4 + i * 3.6;
    B.b(A.mat.wood, 11, 0.09, 1.1, 70, 0.78, tz);
    for (const sx of [-5.0, 5.0]) B.b(A.mat.bronze, 0.12, 0.74, 0.9, 70 + sx, 0.37, tz);
    for (const s of [-1, 1]) {
      B.b(A.mat.wood, 11, 0.08, 0.36, 70, 0.46, tz + s * 0.92);
      for (const sx of [-4.6, 4.6]) B.b(A.mat.bronze, 0.09, 0.44, 0.3, 70 + sx, 0.23, tz + s * 0.92);
      for (let k = 0; k < 5; k++) spot('eat', 66 + k * 2.2, 0, tz + s * 0.92, s > 0 ? Math.PI : 0, 'canteen');
    }
    // trays and cups left on the table
    for (let k = 0; k < 6; k++) {
      if (rand() > .6) continue;
      B.b(A.mat.plasticW, 0.42, 0.03, 0.3, 65.5 + k * 1.8, 0.84, tz + rnd(-.3, .3), { collide: false });
      B.cy(A.mat.plasticW, 0.05, 0.045, 0.1, 8, 65.5 + k * 1.8 + 0.3, 0.87, tz + rnd(-.3, .3), { collide: false });
    }
  }
  for (let i = 0; i < 4; i++) {
    bistro(83.5, 26 + i * 3.4, 0.6, 3).forEach(s => spot('eat', s.x, s.y, s.z, s.yaw, 'canteen'));
  }

  // drinks station you can actually use
  B.b(A.mat.steel, 1.5, 1.1, 0.7, 61.5, 0.55, 25.2);
  B.b(A.mat.darkSteel, 1.3, 0.9, 0.5, 61.5, 1.55, 25.2);
  B.b(A.mat.lampSoft, 1.0, 0.05, 0.02, 61.5, 1.94, 24.94, { collide: false });
  const disp = new THREE.Object3D(); disp.position.set(61.5, 1.4, 24.8); g.add(disp);
  W.addInteractable({
    object: disp, radius: 2.4, label: 'Draw a cup at the Long Watch',
    onUse: () => {
      api.pickup(g, api.mug(pick([0xd8dde2, 0xb8763a, 0x3f6f5a])), 61.5, 1.2, 24.6, 'cup of tea');
      W.emit('toast', { text: 'The Long Watch: no charge to crew. Mind the rim, it is hot.', kind: 'green' });
    },
  });

  api.terminal(g, 88.2, 1.7, 22.7, 0, 'THE LONG WATCH', 'CANTEEN · CONCOURSE SOUTH',
    'Open every hour of every watch, because there is always a watch. ' +
    'Busiest at 07:30, 12:30 and 19:00 shipboard; dead quiet at 03:00, which is when ' +
    'the night shift comes down and sits by themselves in the corner.\n\n' +
    'The cook, Vetla Orsann, also runs the noodle counter on the mezzanine. She has ' +
    'been aboard longer than the reactor.');
}

/* ---- the mezzanine ------------------------------------------------ */

function mezzanine(g) {
  const R = CIVIC_ROOMS.PROM;
  const y = MEZZ;
  const deck = (x0, x1, z0, z1) => {
    B.b(A.mat.civicFloor, x1 - x0, 0.4, z1 - z0, (x0 + x1) / 2, y - 0.2, (z0 + z1) / 2, { tex: .16 });
    // soffit underneath, so the ground floor gets a finished ceiling
    B.b(A.mat.civicWall, x1 - x0, 0.14, z1 - z0, (x0 + x1) / 2, y - 0.47, (z0 + z1) / 2, { tex: .3, collide: false });
  };
  // three arms around an open atrium (void = x 62..94, z 34..62)
  deck(R.x0, 62, R.z0, R.z1);            // west
  deck(62, R.x1, R.z0, 34);              // south
  deck(62, R.x1, 62, R.z1);              // north

  // shops: mezzanine west (3), south (2), north (2)
  shopfront(g, SHOPS[4], 57, y, 30.0, Math.PI / 2, 9.5, 6.6, 3.9);   // Nine Bells
  shopfront(g, SHOPS[5], 57, y, 45.0, Math.PI / 2, 8.0, 6.6, 3.9);   // Paper Moon
  shopfront(g, SHOPS[6], 57, y, 62.0, Math.PI / 2, 8.0, 6.6, 3.9);   // Orbit Ink
  shopfront(g, SHOPS[7], 68.5, y, 28.6, 0, 9.0, 6.0, 3.9);           // Starboard Sundries
  shopfront(g, SHOPS[8], 80.0, y, 28.6, 0, 8.0, 6.0, 3.9);           // Amaranth Floral
  shopfront(g, SHOPS[9], 68.5, y, 67.4, Math.PI, 9.0, 6.0, 3.9);     // Deep Field Optics
  shopfront(g, SHOPS[10], 80.0, y, 67.4, Math.PI, 8.0, 6.0, 3.9);    // Mama Vetla's

  // Nine Bells spills onto the balcony — the best seats in the quarter
  for (let i = 0; i < 4; i++) {
    bistro(58.6, 27 + i * 3.2, 0.5, 2, y).forEach(s => spot('drink', s.x, s.y, s.z, s.yaw, 'bells'));
  }
  // Mama Vetla's stools — a five-seat counter facing her hatch at z 67.4
  for (let i = 0; i < 5; i++) {
    const sx = 76.4 + i * 1.1;
    B.cy(A.mat.bronze, 0.05, 0.05, 0.62, 8, sx, y + 0.31, 66.0);
    B.cy(A.mat.fabricWarm, 0.2, 0.2, 0.09, 12, sx, y + 0.66, 66.0);
    spot('eat', sx, y, 66.0, 0, 'vetla');
  }

  // balcony railings around the void, with a gap left at each stair head
  railing(62, 34, 62, 62, y);              // west edge of the void
  railing(62, 34, 79.7, 34, y);            // south edge, west of the stair
  railing(84.3, 34, R.x1 - 0.4, 34, y);    // south edge, east of the stair
  railing(62, 62, 71.7, 62, y);            // north edge, west of the stair
  railing(76.3, 62, R.x1 - 0.4, 62, y);    // north edge, east of the stair

  // leaning spots along the rail — where people watch the plaza
  for (let i = 0; i < 5; i++) spot('lean', 61.2, y, 36 + i * 6, Math.PI / 2, 'rail');
  for (const lx of [66, 70, 74, 78, 86, 90]) spot('lean', lx, y, 33.3, 0, 'rail');
  for (const lx of [64, 68, 80, 84, 88]) spot('lean', lx, y, 62.7, Math.PI, 'rail');

  // benches along the mezzanine walk
  // benches sit between the walking lane and the rail, never on it
  for (const [bx, bz, byaw] of [[65, 31.4, 0], [86, 31.4, 0], [66.5, 64.0, Math.PI], [88, 64.0, Math.PI]]) {
    bench(bx, y, bz, byaw, 2.4);
    spot('sit', bx, y, bz, byaw, 'mezz');
  }
  planter(63.6, 32.4, 1.0, 0.5);
  planter(63.6, 63.0, 1.0, 0.5);

  // cove lighting under the mezzanine lip — indirect, warm, no point lights
  cove(A.mat.bronze, 61.9, y - 0.62, 48, 50, false);
  cove(A.mat.bronze, 78, y - 0.62, 34.1, 32, true);
  cove(A.mat.bronze, 78, y - 0.62, 61.9, 32, true);
  api.lamp(g, 66, y + 3.4, 44, 0xffcf9c, 13, 20);
  api.lamp(g, 82, y + 3.4, 30, 0xffcf9c, 11, 18);

  // stairs, both standing in the open atrium so you can watch people use them
  // (top step lands flush on the balcony lip: run/2 = 4.5 from the centre)
  const s1 = stairs(9.0, MEZZ, 4.0, 16);
  s1.rotation.y = Math.PI;              // climbs toward -Z, onto the south arm
  s1.position.set(82, 0, 38.5);         // footprint x 80..84, z 34..43
  g.add(s1);
  const s2 = stairs(9.0, MEZZ, 4.0, 16);
  s2.rotation.y = 0;                    // climbs toward +Z, onto the north arm
  s2.position.set(74, 0, 57.5);         // footprint x 72..76, z 53..62
  g.add(s2);

  // nav: the deck is a U — south arm, west arm, north arm.  There is no east
  // arm (that is the void), so the two ends must never be linked to each other.
  node('mez_sw', 60.2, MEZZ, 30.2);
  node('mez_w1', 60.2, MEZZ, 45);
  node('mez_w2', 60.2, MEZZ, 58);
  node('mez_nw', 60.2, MEZZ, 65.0);
  node('mez_s', 70, MEZZ, 30.2);
  node('mez_n', 68, MEZZ, 65.0);
  node('mez_se', 90, MEZZ, 30.2);
  node('mez_ne', 90, MEZZ, 65.0);
  node('stair_s_top', 82, MEZZ, 32.6);
  node('stair_s_bot', 82, 0, 44.5);
  node('stair_n_top', 74, MEZZ, 63.4);
  node('stair_n_bot', 74, 0, 52.0);
  link('mez_sw', 'mez_w1', 'mez_w2', 'mez_nw', 'mez_n', 'mez_ne');
  link('mez_sw', 'mez_s', 'mez_se');
  link('mez_s', 'stair_s_top');
  link('stair_s_top', 'stair_s_bot'); link('stair_s_bot', 'prom_plaza_e');
  link('mez_n', 'stair_n_top');
  link('stair_n_top', 'stair_n_bot');
  link('stair_n_bot', 'prom_plaza_n'); link('stair_n_bot', 'prom_mid');
}

/* ------------------------------------------------------------------ */
/* 3 — MARKET: the Arcade                                              */
/* ------------------------------------------------------------------ */

function arcade(g) {
  const R = CIVIC_ROOMS.MARKET;
  const eBays = [{ a0: 78, a1: 82, v0: 1.2, v1: 3.6 }, { a0: 84, a1: 88, v0: 1.2, v1: 3.6 }];
  g.add(buildRoom({
    ...R, walls: { n: 0, s: 0, e: 1, w: 1 },
    wallMat: A.mat.civicWarm, floorMat: A.mat.civicFloor,
    floorTex: 0.14, wallTex: 0.3,
    ceilMat: A.mat.ceiling,
    openings: { e: eBays, w: [{ a0: 78, a1: 82, v0: 1.2, v1: 3.6 }] },
  }));
  for (const b of eBays) {
    const u = windowUnit(4, 2.4, 3, 2, { glassMat: A.mat.glass });
    u.position.set(R.x1 - 0.02, 1.2, (b.a0 + b.a1) / 2); u.rotation.y = -Math.PI / 2;
    g.add(u); W.windowCount++;
  }
  {
    const u = windowUnit(4, 2.4, 3, 2, { glassMat: A.mat.glass });
    u.position.set(R.x0 + 0.02, 1.2, 80); u.rotation.y = Math.PI / 2;
    g.add(u); W.windowCount++;
  }

  // the aisle: strung lights the whole length, the one place a little glare is allowed
  for (let i = 0; i < 22; i++) {
    const x = 51.5 + i * 2.0;
    B.cy(A.mat.darkSteel, 0.03, 0.03, 0.3, 5, x, R.h - 0.5, 83, { collide: false });
    B.geo(A.mat.lampWarm, new THREE.SphereGeometry(0.11, 7, 5), [x, R.h - 0.72, 83], null, false);
  }
  B.b(A.mat.darkSteel, 44, 0.06, 0.06, 72, R.h - 0.34, 83, { collide: false });
  api.lamp(g, 60, 4.4, 83, 0xffca92, 14, 22);
  api.lamp(g, 84, 4.4, 83, 0xffca92, 14, 22);

  // twelve stalls, six a side
  STALLS.forEach((st, i) => {
    const side = i < 6 ? -1 : 1;               // -1 = south row, +1 = north row
    const k = i % 6;
    const x = 54 + k * 7.2;
    const z = side < 0 ? 78.6 : 87.4;
    stall(g, st, x, z, side < 0 ? 0 : Math.PI, i);
  });

  // crates stacked against the end walls, clear of the aisle itself
  for (let i = 0; i < 8; i++) {
    const s = rnd(0.5, 0.85);
    B.b(pick([A.mat.hullWarm, A.mat.wood, A.mat.plasticB, A.mat.plasticY]), s, s, s,
      i < 4 ? rnd(50.8, 51.3) : rnd(92.7, 93.2), s / 2, rnd(76.5, 89.5));
  }

  {
    const t = decal('THE ARCADE', 9, 0.8, '#d2c3a6', .5);
    t.rotation.x = -Math.PI / 2; t.position.set(60, 0.03, 75.8); g.add(t);
  }
  api.terminal(g, 50.35, 1.7, 76.5, Math.PI / 2, 'ARCADE TRADING NOTICE',
    'MARKET DECK · STALLS 1–12',
    'Stall licences are granted by lot each quarter and are not transferable, ' +
    'a rule broken constantly and enforced never.\n\n' +
    'Trading hours 06:00–22:00 shipboard. After hours the awnings come down, the ' +
    'strung lights stay on, and the arcade becomes the shortest way from the ' +
    'Concourse to Terrace Four — which is why the tea house never actually closes.');

  // nav: the aisle runs the length of the deck; the two gates and the habitat
  // spur thread through the 2.2 m gaps between stalls
  node('arc_gate_w', 64.4, 0, 75.8);
  node('arc_gate_e', 79.6, 0, 75.8);
  node('arc_w', 54, 0, 83);
  node('arc_cw', 64.8, 0, 83);
  node('arc_m', 72, 0, 83);
  node('arc_ce', 79.6, 0, 83);
  node('arc_e', 90, 0, 83);
  node('arc_n', 72, 0, 90);
  link('arc_w', 'arc_cw', 'arc_m', 'arc_ce', 'arc_e');
  link('arc_gate_w', 'arc_cw'); link('arc_gate_e', 'arc_ce');
  link('arc_gate_w', 'arc_gate_e');
  link('arc_m', 'arc_n');
  link('prom_gate_w', 'arc_gate_w'); link('prom_gate_e', 'arc_gate_e');
}

function stall(g, st, x, z, yaw, idx) {
  const f = frame(x, 0, z, yaw);
  const mat = A.mat[AWN[idx % 4]];
  // trestle counter — 5 m, which leaves a 2.2 m lane between neighbouring stalls
  B.f(f, A.mat.wood, 5.0, 0.1, 1.5, 0, 0.94, 0);
  B.f(f, A.mat.woodDark, 4.8, 0.86, 1.3, 0, 0.46, -0.05);
  // frame + awning
  for (const s of [-1, 1]) {
    B.f(f, A.mat.darkSteel, 0.08, 3.2, 0.08, s * 2.4, 1.6, 0.6);
    B.f(f, A.mat.darkSteel, 0.08, 3.2, 0.08, s * 2.4, 1.6, -1.4);
  }
  B.f(f, A.mat.darkSteel, 5.0, 0.08, 0.08, 0, 3.18, 0.6, { collide: false });
  B.geo(mat, new THREE.BoxGeometry(5.0, 0.04, 2.3), f.p(0, 3.05, -0.3), [0.1, yaw, 0], false);
  B.f(f, mat, 5.0, 0.32, 0.04, 0, 2.86, 0.72, { collide: false });
  // goods heaped on the counter
  for (let i = 0; i < 14; i++) {
    const s = rnd(0.1, 0.26);
    B.f(f, pick([A.mat.plasticR, A.mat.plasticY, A.mat.plasticB, A.mat.leaf, A.mat.wood, A.mat.brass, A.mat.plasticW]),
      s, s * rnd(.6, 1.2), s, rnd(-2.1, 2.1), 1.0 + s / 2, rnd(-0.5, 0.5), { collide: false });
  }
  // hanging stock
  for (let i = 0; i < 6; i++) {
    const s = rnd(0.12, 0.3);
    B.f(f, pick([A.mat.awnA, A.mat.awnB, A.mat.awnC, A.mat.wood, A.mat.brass]),
      s, rnd(0.3, 0.7), 0.06, -2.1 + i * 0.84, 2.3, -1.35, { collide: false });
  }
  // stock crates behind
  for (let i = 0; i < 3; i++) {
    const s = rnd(0.45, 0.7);
    B.f(f, pick([A.mat.hullWarm, A.mat.wood]), s, s, s, rnd(-1.9, 1.9), s / 2, rnd(-2.4, -1.7), { collide: false });
  }
  const sg = sign(st[0], 3.2, 0.44, ['#ffb066', '#6ee7c4', '#ffd27f', '#ff9ec4'][idx % 4], '#150f09');
  const sp = f.p(0, 2.55, 0.66);
  sg.position.set(sp[0], sp[1], sp[2]); sg.rotation.y = yaw;
  g.add(sg); W.civic.signs.push(sg);

  spot('work', ...f.p(0, 0, -1.5), yaw + Math.PI, 'stall' + idx);
  spot('shop', ...f.p(rnd(-1.5, 1.5), 0, 1.6), yaw + Math.PI, 'stall' + idx);

  const hit = new THREE.Object3D();
  hit.position.set(...f.p(0, 1.2, 0.4)); g.add(hit);
  W.addInteractable({
    object: hit, radius: 2.8, label: `Browse ${st[0]} stall`,
    onUse: () => W.emit('toast', { text: `${st[0]} — ${st[1]}.`, kind: 'amber' }),
  });
}

/* ------------------------------------------------------------------ */
/* 4 — HAB: Terrace Four                                               */
/* ------------------------------------------------------------------ */

function habitat(g) {
  const R = CIVIC_ROOMS.HAB;
  // north face gets the big windows; the west and east ends get one bay each
  const nBays = [];
  for (let i = 0; i < 6; i++) { const x = 53 + i * 7; nBays.push({ a0: x, a1: x + 4.6, v0: 1.1, v1: 3.4 }); }
  const nBaysUp = nBays.map(b => ({ ...b, v0: b.v0 + HAB_UP, v1: b.v1 + HAB_UP }));

  g.add(buildRoom({
    ...R, walls: { n: 1, s: 1, e: 1, w: 1 },
    wallMat: A.mat.civicWall, floorMat: A.mat.civicFloor,
    floorTex: 0.16, wallTex: 0.3,
    ceilMat: A.mat.ceiling,
    openings: {
      s: [{ a0: 68, a1: 76, v0: 0, v1: 3.4 }],
      n: [...nBays, ...nBaysUp],
      w: [{ a0: 95, a1: 99, v0: 1.1, v1: 3.4 }, { a0: 95, a1: 99, v0: 1.1 + HAB_UP, v1: 3.4 + HAB_UP }],
      e: [{ a0: 95, a1: 99, v0: 1.1, v1: 3.4 }, { a0: 95, a1: 99, v0: 1.1 + HAB_UP, v1: 3.4 + HAB_UP }],
    },
  }));
  for (const b of [...nBays, ...nBaysUp]) {
    const u = windowUnit(4.6, 2.3, 3, 2, { glassMat: A.mat.glass });
    u.position.set((b.a0 + b.a1) / 2, b.v0, R.z1 - 0.02); u.rotation.y = Math.PI;
    g.add(u); W.windowCount++;
  }
  for (const [xAt, ry] of [[R.x0 + 0.02, Math.PI / 2], [R.x1 - 0.02, -Math.PI / 2]]) {
    for (const yy of [1.1, 1.1 + HAB_UP]) {
      const u = windowUnit(4, 2.3, 3, 2, { glassMat: A.mat.glass });
      u.position.set(xAt, yy, 97); u.rotation.y = ry;
      g.add(u); W.windowCount++;
    }
  }

  api.door(g, 72, 92.3, 0, 'Terrace Four Doors', { w: 3.0, h: 3.1 });

  // ---- gallery slabs.  The corridor runs full height with a light slot down
  //      the middle, which is the whole reason this block reads as a home and
  //      not as another equipment bay.
  const CS = 101, CN = 109;   // corridor walls (8 m clear)
  const SL0 = 103.5, SL1 = 106.5;   // the open light slot between the galleries
  // upper deck over the south units, split by the double-height entry lobby
  B.b(A.mat.civicFloor, 14, 0.36, 8, 57, HAB_UP - 0.18, 97, { tex: .18 });
  B.b(A.mat.civicFloor, 15, 0.36, 8, 86.5, HAB_UP - 0.18, 97, { tex: .18 });
  B.b(A.mat.civicFloor, 44, 0.36, 8.4, 72, HAB_UP - 0.18, 113.2, { tex: .18 });  // north upper deck
  B.b(A.mat.civicFloor, 44, 0.36, 2.5, 72, HAB_UP - 0.18, 102.25, { tex: .3 });  // south gallery
  B.b(A.mat.civicFloor, 44, 0.36, 2.5, 72, HAB_UP - 0.18, 107.75, { tex: .3 });  // north gallery
  // stair landings fill the two ends of the slot; a bridge crosses at the centre
  B.b(A.mat.civicFloor, 5.6, 0.32, 3.0, 53.2, HAB_UP - 0.16, 105, { tex: .3 });  // landing A, x 50.4..56
  B.b(A.mat.civicFloor, 5.6, 0.32, 3.0, 90.8, HAB_UP - 0.16, 105, { tex: .3 });  // landing B, x 88..93.6
  B.b(A.mat.civicFloor, 3.2, 0.28, 3.0, 72, HAB_UP - 0.14, 105, { tex: .3 });    // centre bridge
  // soffits
  B.b(A.mat.civicWall, 14, 0.12, 8, 57, HAB_UP - 0.42, 97, { tex: .3, collide: false });
  B.b(A.mat.civicWall, 15, 0.12, 8, 86.5, HAB_UP - 0.42, 97, { tex: .3, collide: false });
  B.b(A.mat.civicWall, 44, 0.12, 8.4, 72, HAB_UP - 0.42, 113.2, { tex: .3, collide: false });

  // slot edges: railed everywhere except the two stair heads
  for (const zz of [SL0, SL1]) {
    railing(56, zz, 70.4, zz, HAB_UP);
    railing(73.6, zz, 88, zz, HAB_UP);
  }
  railing(70.4, SL0, 70.4, SL1, HAB_UP, 0.98);
  railing(73.6, SL0, 73.6, SL1, HAB_UP, 0.98);
  // the lobby void, seen from the upper south deck
  railing(64, 93.4, 64, CS, HAB_UP);
  railing(79, 93.4, 79, CS, HAB_UP);
  railing(64, CS, 79, CS, HAB_UP);

  // stairs, both inside the slot so nothing has to be cut out of a deck.
  // sa climbs west onto landing A, sb climbs east onto landing B.
  const sa = stairs(8.6, HAB_UP, 2.8, 14); sa.rotation.y = -Math.PI / 2; sa.position.set(60.3, 0, 105); g.add(sa);
  const sb = stairs(8.6, HAB_UP, 2.8, 14); sb.rotation.y = Math.PI / 2; sb.position.set(83.7, 0, 105); g.add(sb);

  // corridor lighting: coves, not fixtures
  cove(A.mat.bronze, 72, 3.9, CS + 0.4, 42, true);
  cove(A.mat.bronze, 72, 3.9, CN - 0.4, 42, true);
  cove(A.mat.bronze, 72, 8.2, CS + 0.4, 42, true);
  cove(A.mat.bronze, 72, 8.2, CN - 0.4, 42, true);
  api.lamp(g, 60, 3.4, 105, 0xffd2a4, 13, 20);
  api.lamp(g, 84, 3.4, 105, 0xffd2a4, 13, 20);
  api.lamp(g, 72, 5.0, 97, 0xffd2a4, 14, 22);

  // planters and benches residents put out themselves
  planter(66, 96, 0.8, 0.45);
  planter(77, 96, 0.8, 0.45);
  for (const [bx, bz, byaw] of [[60, CS + 0.7, 0], [84, CN - 0.7, Math.PI], [69.5, 95.4, 0]]) {
    bench(bx, 0, bz, byaw, 2.0);
    spot('sit', bx, 0, bz, byaw, 'hab');
  }

  // ---- the residences ------------------------------------------------
  // the north row takes the window wall; the south row is split by the lobby,
  // and its east unit is the community room on both levels.
  const units = [];
  for (let lvl = 0; lvl < 2; lvl++) {
    const y = lvl * HAB_UP;
    for (const xr of [[51, 64], [65, 78], [79, 92]]) {
      units.push({ x0: xr[0], x1: xr[1], z0: CN, z1: 117.4, y, face: -1, capE: xr[1] === 92, idx: units.length });
    }
    for (const xr of [[51, 64], [79, 92]]) {
      units.push({ x0: xr[0], x1: xr[1], z0: 93, z1: CS, y, face: 1, capE: true, idx: units.length });
    }
  }
  let resident = 0;
  units.forEach(u => {
    const community = (u.x0 === 79 && u.face === 1);
    if (community) communityRoom(g, u, u.y > 0);
    else apartment(g, u, RESIDENTS[resident++ % RESIDENTS.length]);
    // partition between units
    B.b(A.mat.civicWall, 0.3, HAB_UP - 0.36, u.z1 - u.z0, u.x0 - 0.15, u.y + (HAB_UP - 0.36) / 2, (u.z0 + u.z1) / 2);
    if (u.capE) B.b(A.mat.civicWall, 0.3, HAB_UP - 0.36, u.z1 - u.z0, u.x1 + 0.15, u.y + (HAB_UP - 0.36) / 2, (u.z0 + u.z1) / 2);
  });

  api.terminal(g, 64.4, 1.7, 97, Math.PI / 2, 'TERRACE FOUR — RESIDENTS’ BOARD',
    'HABITAT BLOCK · 10 UNITS',
    'QUIET HOURS 22:00–06:00 SHIPBOARD. The gallery carries sound; please take ' +
    'conversations inside.\n\n' +
    'Unit 7 has claimed the corridor planter again. Environmental has ruled that ' +
    'this is fine.\n\n' +
    'Laundry rota on the community room door. Whoever is leaving cups on the ' +
    'crossing bridge: we know it is you, Unit 3.\n\n' +
    'Half of these units are held for crew on long rotation; the rest are civilian ' +
    'leases. That mix is deliberate and it is the reason this deck works.');

  {
    const t = decal('TERRACE FOUR', 8, 0.7, '#cfc0a4', .5);
    t.rotation.x = -Math.PI / 2; t.position.set(72, 0.03, 94.4); g.add(t);
  }

  // nav: the ground floor threads the lobby, then splits into two lanes that
  // run either side of the stair footprints (which occupy z 103.6..106.4).
  node('hab_s', 72, 0, 94.5);
  node('hab_lobby', 72, 0, 98.5);
  node('hab_c_ms', 72, 0, 102.4);
  node('hab_c_mn', 72, 0, 107.6);
  node('hab_c_ws', 56, 0, 102.4);
  node('hab_c_wn', 56, 0, 107.6);
  node('hab_c_w', 53, 0, 105);
  node('hab_c_es', 88, 0, 102.4);
  node('hab_c_en', 88, 0, 107.6);
  node('hab_c_e', 91, 0, 105);
  node('hab_st_w', 65.6, 0, 105);       // foot of the west flight (top step at x 56)
  node('hab_st_e', 78.4, 0, 105);       // foot of the east flight (top step at x 88)
  link('arc_n', 'hab_s', 'hab_lobby', 'hab_c_ms');
  link('hab_c_ms', 'hab_c_ws', 'hab_c_w', 'hab_c_wn', 'hab_c_mn');
  link('hab_c_ms', 'hab_c_es', 'hab_c_e', 'hab_c_en', 'hab_c_mn');
  link('hab_c_ms', 'hab_st_w'); link('hab_c_mn', 'hab_st_w');
  link('hab_c_ms', 'hab_st_e'); link('hab_c_mn', 'hab_st_e');

  // upper deck: a landing at each end, galleries either side of the slot, and
  // the centre bridge tying them together over the lobby.
  node('hab_up_w', 53.2, HAB_UP, 105);
  node('hab_up_e', 90.8, HAB_UP, 105);
  node('hab_up_ws', 53.2, HAB_UP, 102.2);
  node('hab_up_wn', 53.2, HAB_UP, 107.8);
  node('hab_up_ms', 72, HAB_UP, 102.2);
  node('hab_up_mn', 72, HAB_UP, 107.8);
  node('hab_up_es', 90.8, HAB_UP, 102.2);
  node('hab_up_en', 90.8, HAB_UP, 107.8);
  link('hab_st_w', 'hab_up_w'); link('hab_st_e', 'hab_up_e');
  link('hab_up_ws', 'hab_up_w', 'hab_up_wn');
  link('hab_up_es', 'hab_up_e', 'hab_up_en');
  link('hab_up_ws', 'hab_up_ms', 'hab_up_es');
  link('hab_up_wn', 'hab_up_mn', 'hab_up_en');
  link('hab_up_ms', 'hab_up_mn');
}

/**
 * One residence.  Open plan: sleeping alcove against the outer wall, a kitchen
 * run, a table, a sofa facing the window.  Everything merged; only the door and
 * the two interactables are their own objects.
 */
function apartment(g, u, name) {
  const w = u.x1 - u.x0, d = u.z1 - u.z0;
  const cx = (u.x0 + u.x1) / 2;
  // the wall onto the gallery, with a doorway
  const zFront = u.face > 0 ? u.z1 : u.z0;              // corridor side
  // local -Z has to run away from the corridor, into the flat
  const yaw = u.face > 0 ? 0 : Math.PI;
  const f = frame(cx, u.y, zFront, yaw);

  // front wall with a 1.4 m doorway offset to one side
  const doorX = -w / 2 + 3.2;
  const hh = HAB_UP - 0.36;
  B.f(f, A.mat.civicWarm, w / 2 - doorX - 0.7, hh, 0.28, (doorX + 0.7 + w / 2) / 2, hh / 2, 0);
  B.f(f, A.mat.civicWarm, w / 2 + doorX - 0.7, hh, 0.28, (-w / 2 + doorX - 0.7) / 2, hh / 2, 0);
  B.f(f, A.mat.civicWarm, 1.4, hh - 2.3, 0.28, doorX, 2.3 + (hh - 2.3) / 2, 0);
  // nameplate + call panel beside the door
  const np = sign(name, 1.05, 0.22, '#e5d3b4', '#140f0a');
  const npp = f.p(doorX + 1.05, 2.05, 0.16);
  np.position.set(npp[0], npp[1], npp[2]); np.rotation.y = yaw;
  g.add(np); W.civic.signs.push(np);
  B.f(f, A.mat.black, 0.2, 0.28, 0.06, doorX + 1.05, 1.5, 0.14, { collide: false });
  B.f(f, A.mat.signTeal, 0.1, 0.05, 0.02, doorX + 1.05, 1.42, 0.17, { collide: false });

  // sliding door leaf (its own object so it can move)
  const leaf = mergeParts([
    { geo: boxGeo(1.36, 2.28, 0.1, .8) },
    { geo: boxGeo(1.1, 0.06, 0.13, 1), pos: [0, 0.7, 0] },
    { geo: boxGeo(1.1, 0.06, 0.13, 1), pos: [0, -0.7, 0] },
  ], A.mat.wood, false);
  const lp = f.p(doorX, 1.14, 0);
  leaf.position.set(lp[0], lp[1], lp[2]);
  leaf.rotation.y = yaw;
  g.add(leaf);
  const dyn = new THREE.Object3D();
  dyn.position.copy(leaf.position);
  g.add(dyn);
  const alongX = Math.abs(Math.cos(yaw)) > 0.5;   // yaw is 0 or PI here → door spans X
  // the leaf slides along the wall, i.e. along the frame's local +X
  const doorState = {
    t: 0, target: 0, leaf, owner: name,
    pos: leaf.position.clone(),
    base: leaf.position.clone(),
    axis: new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)),
  };
  W.collider.addDynamic(dyn, new THREE.Vector3(1.5, 2.3, 0.5), () => doorState.t < 0.6);
  W.civic.doors = W.civic.doors || [];
  W.civic.doors.push(doorState);
  W.addInteractable({
    object: leaf, radius: 2.6,
    label: () => (doorState.target > .5 ? `Close ${name}’s door` : `Knock — ${name}`),
    onUse: () => {
      doorState.target = doorState.target > .5 ? 0 : 1;
      if (doorState.target > .5) W.emit('toast', { text: `${name}: "It’s open."`, kind: '' });
    },
  });

  // ---- interior, in the local frame (z negative = deeper into the flat)
  const dz = d - 0.3;
  B.f(f, A.mat.carpet, w - 0.6, 0.06, dz - 0.6, 0, 0.035, -dz / 2, { tex: .8 });

  // sleeping alcove against the window wall
  const bedX = w / 2 - 2.0;
  B.f(f, A.mat.woodDark, 2.1, 0.42, 1.05, bedX, 0.24, -dz + 1.2);
  B.f(f, A.mat.fabricWarm, 2.0, 0.22, 0.98, bedX, 0.56, -dz + 1.2, { collide: false });
  B.f(f, A.mat.plasticW, 0.62, 0.14, 0.4, bedX - 0.6, 0.72, -dz + 0.85, { collide: false });
  B.f(f, A.mat.civicWarm, 2.4, 1.6, 0.12, bedX, 1.7, -dz + 0.35, { collide: false });
  cove(A.mat.bronze, ...f.p(bedX, u.y + 1.5, -dz + 0.5), 1.4, alongX, A.mat.lampSoft);
  // wardrobe
  B.f(f, A.mat.wood, 1.2, 2.1, 0.6, w / 2 - 0.9, 1.05, -1.3);
  B.f(f, A.mat.bronze, 0.06, 0.06, 0.62, w / 2 - 0.9, 1.05, -1.0, { collide: false });

  // kitchen run along the opposite side
  B.f(f, A.mat.civicWarm, 0.7, 0.92, 3.4, -w / 2 + 0.55, 0.46, -dz / 2);
  B.f(f, A.mat.steel, 0.76, 0.06, 3.4, -w / 2 + 0.55, 0.95, -dz / 2, { collide: false });
  B.f(f, A.mat.darkSteel, 0.5, 0.04, 0.5, -w / 2 + 0.55, 0.99, -dz / 2 + 1.0, { collide: false });
  B.f(f, A.mat.wood, 0.6, 1.0, 2.0, -w / 2 + 0.5, 1.95, -dz / 2 - 0.6, { collide: false });
  for (let i = 0; i < 5; i++) {
    B.f(f, pick([A.mat.plasticW, A.mat.plasticR, A.mat.brass, A.mat.plasticB]),
      0.14, rnd(0.14, 0.28), 0.14, -w / 2 + 0.55, 1.05 + (i % 2) * 0.62, -dz / 2 - 1.3 + i * 0.4, { collide: false });
  }
  cove(A.mat.bronze, ...f.p(-w / 2 + 0.55, u.y + 1.42, -dz / 2), 3.0, !alongX, A.mat.lampSoft);

  // table + two chairs, and a sofa facing the window
  const tx = -w / 2 + 3.6;
  B.f(f, A.mat.wood, 1.5, 0.07, 0.9, tx, 0.76, -dz / 2);
  for (const sx of [-0.6, 0.6]) for (const sz of [-0.35, 0.35])
    B.f(f, A.mat.bronze, 0.07, 0.72, 0.07, tx + sx, 0.36, -dz / 2 + sz);
  for (const sz of [-0.95, 0.95]) {
    B.f(f, A.mat.fabricWarm, 0.5, 0.09, 0.5, tx, 0.46, -dz / 2 + sz);
    B.f(f, A.mat.fabricWarm, 0.5, 0.55, 0.08, tx, 0.75, -dz / 2 + sz + (sz > 0 ? 0.22 : -0.22), { collide: false });
    spot('home_eat', ...f.p(tx, 0, -dz / 2 + sz * 1.6), yaw + (sz > 0 ? Math.PI : 0), name);
  }
  const sx2 = 0.4;
  B.f(f, A.mat.fabric, 2.3, 0.42, 0.85, sx2, 0.28, -dz + 3.2);
  B.f(f, A.mat.fabric, 2.3, 0.55, 0.24, sx2, 0.68, -dz + 3.5, { collide: false });
  for (let i = 0; i < 3; i++)
    B.f(f, pick([A.mat.awnA, A.mat.awnB, A.mat.awnC, A.mat.awnD]), 0.4, 0.12, 0.4, sx2 - 0.7 + i * 0.7, 0.55, -dz + 3.1, { collide: false });
  spot('home_sit', ...f.p(sx2, 0, -dz + 3.2), yaw + Math.PI, name);
  spot('sleep', ...f.p(bedX, 0, -dz + 1.2), yaw + Math.PI, name);
  spot('home_stand', ...f.p(-w / 2 + 1.6, 0, -dz / 2), yaw + Math.PI / 2, name);

  // personal clutter: a screen, a plant, boots by the door
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.6),
    new THREE.MeshBasicMaterial({ map: api.S(pick(['wave', 'orbit', 'bars']), 192, 128).tex, toneMapped: false }));
  const sp = f.p(sx2, u.y + 1.75, -dz + 4.4);
  scr.position.set(sp[0], sp[1], sp[2]); scr.rotation.y = yaw + Math.PI;
  g.add(scr);
  B.f(f, A.mat.soil, 0.34, 0.3, 0.34, w / 2 - 1.6, 0.15, -dz + 3.6, { collide: false });
  B.geo(A.mat.leaf, new THREE.SphereGeometry(0.42, 7, 5), f.p(w / 2 - 1.6, u.y + 0.6, -dz + 3.6), null, false);
  for (let i = 0; i < 2; i++)
    B.f(f, A.mat.rubber, 0.16, 0.2, 0.34, doorX - 0.9 + i * 0.24, 0.1, -0.9, { collide: false });

  W.civic.residences = W.civic.residences || [];
  W.civic.residences.push({ name, door: doorState, home: f.v(0, 0, -dz / 2) });
}

/** The two windowless middle units: laundry below, residents' lounge above. */
function communityRoom(g, u, upper) {
  const w = u.x1 - u.x0, d = u.z1 - u.z0;
  const cx = (u.x0 + u.x1) / 2;
  const zFront = u.z1, yaw = 0;    // these units are always on the south row
  const f = frame(cx, u.y, zFront, yaw);
  const hh = HAB_UP - 0.36;
  B.f(f, A.mat.civicWarm, w / 2 - 1.6, hh, 0.28, -w / 4 - 0.8, hh / 2, 0);
  B.f(f, A.mat.civicWarm, w / 2 - 1.6, hh, 0.28, w / 4 + 0.8, hh / 2, 0);
  B.f(f, A.mat.civicWarm, 3.2, hh - 2.5, 0.28, 0, 2.5 + (hh - 2.5) / 2, 0);
  const s = sign(upper ? 'COMMUNITY ROOM' : 'LAUNDRY · UTILITY', 2.6, 0.34, upper ? '#ffc06a' : '#9fe8ff', '#151009');
  const sp = f.p(0, 2.8, 0.16);
  s.position.set(sp[0], sp[1], sp[2]); s.rotation.y = yaw; g.add(s);
  W.civic.signs.push(s);

  const dz = d - 0.3;
  if (upper) {
    B.f(f, A.mat.carpet, w - 0.6, 0.06, dz - 0.6, 0, 0.035, -dz / 2, { tex: .8 });
    // a ring of soft seating around a low table, and a big wall screen
    for (const sx of [-2.4, 2.4]) {
      B.f(f, A.mat.fabric, 2.6, 0.42, 0.9, sx, 0.28, -dz / 2);
      B.f(f, A.mat.fabric, 2.6, 0.55, 0.24, sx, 0.68, -dz / 2 - (sx > 0 ? -0.33 : 0.33), { collide: false });
      spot('social', ...f.p(sx, 0, -dz / 2), yaw + (sx > 0 ? -Math.PI / 2 : Math.PI / 2), 'lounge');
    }
    B.f(f, A.mat.wood, 1.8, 0.08, 0.9, 0, 0.42, -dz / 2);
    for (const sx of [-0.7, 0.7]) B.f(f, A.mat.bronze, 0.07, 0.4, 0.07, sx, 0.2, -dz / 2);
    const big = new THREE.Mesh(new THREE.PlaneGeometry(3.0, 1.7),
      new THREE.MeshBasicMaterial({ map: api.S('orbit', 320, 192).tex, toneMapped: false }));
    const bp = f.p(0, u.y + 1.9, -dz + 0.22);
    big.position.set(bp[0], bp[1], bp[2]); big.rotation.y = yaw + Math.PI;
    g.add(big);
    B.f(f, A.mat.darkSteel, 3.3, 2.0, 0.1, 0, 1.9, -dz + 0.14, { collide: false });
    for (let i = 0; i < 4; i++) {
      bistroLocal(f, -4.6 + i * 3.0, -dz + 3.4);
      spot('social', ...f.p(-4.6 + i * 3.0, 0, -dz + 4.2), yaw + Math.PI, 'lounge');
    }
    planterLocal(f, w / 2 - 1.4, -dz + 1.4);
    cove(A.mat.bronze, ...f.p(0, u.y + hh - 0.2, -dz / 2), w - 3, true, A.mat.lampWarm);
    api.lamp(g, cx, u.y + 2.4, (u.z0 + u.z1) / 2, 0xffcf9c, 11, 16);
    const o = new THREE.Object3D(); o.position.set(...f.p(0, 1.2, -dz / 2)); g.add(o);
    W.addInteractable({
      object: o, radius: 3.4, label: 'Read the community board',
      onUse: () => W.emit('screen', {
        title: 'TERRACE FOUR COMMUNITY ROOM', sub: 'RESIDENTS ONLY · ALL WELCOME ANYWAY',
        body: 'Film night, second watch, every eighth day. Someone keeps voting for the ' +
          'one about the sinking ship and someone else keeps vetoing it.\n\n' +
          'Card school runs late in the corner. Vetla brings food down from the mezzanine ' +
          'when the Long Watch closes its hot counter.\n\n' +
          'There is a jar by the door for the plaza flowers. It is usually full.',
      }),
    });
  } else {
    // laundry: machines, folding bench, drying line, the smell of hot fabric
    for (let i = 0; i < 6; i++) {
      const mx = -w / 2 + 1.4 + i * 1.5;
      B.f(f, A.mat.plasticW, 1.2, 1.05, 0.9, mx, 0.53, -dz + 0.9);
      B.f(f, A.mat.black, 0.62, 0.62, 0.06, mx, 0.62, -dz + 0.48, { collide: false });
      B.f(f, i % 2 ? A.mat.signTeal : A.mat.lampSoft, 0.2, 0.05, 0.03, mx + 0.4, 1.0, -dz + 0.47, { collide: false });
    }
    B.f(f, A.mat.steel, w - 3, 0.92, 0.8, 0, 0.46, -dz + 2.6);
    B.f(f, A.mat.plasticW, w - 3.2, 0.1, 0.7, 0, 0.97, -dz + 2.6, { collide: false });
    for (let i = 0; i < 8; i++)
      B.f(f, pick([A.mat.awnA, A.mat.awnB, A.mat.awnC, A.mat.fabricWarm]),
        0.5, 0.6, 0.04, -w / 2 + 2 + i * 1.3, 2.1, -dz + 4.0, { collide: false });
    B.f(f, A.mat.steel, w - 2, 0.04, 0.04, 0, 2.45, -dz + 4.0, { collide: false });
    for (let i = 0; i < 4; i++) {
      const s2 = rnd(0.4, 0.6);
      B.f(f, pick([A.mat.plasticB, A.mat.plasticY, A.mat.hullWarm]), s2, s2 * .7, s2, rnd(-w / 2 + 2, w / 2 - 2), s2 * .35, rnd(-dz + 3, -1.5), { collide: false });
    }
    for (let i = 0; i < 3; i++) spot('work', ...f.p(-3 + i * 3, 0, -dz + 1.9), yaw + Math.PI, 'laundry');
    cove(A.mat.bronze, ...f.p(0, u.y + hh - 0.2, -dz / 2), w - 3, true, A.mat.lampSoft);
  }
}

function bistroLocal(f, x, z) {
  const p = f.p(x, 0, z);
  B.cy(A.mat.bronze, 0.05, 0.05, 0.72, 8, p[0], p[1] + 0.36, p[2]);
  B.cy(A.mat.wood, 0.42, 0.42, 0.05, 12, p[0], p[1] + 0.75, p[2]);
  for (let i = 0; i < 2; i++) {
    const a = i * Math.PI + f.yaw;
    const q = [p[0] + Math.sin(a) * 0.95, p[1], p[2] + Math.cos(a) * 0.95];
    B.cy(A.mat.bronze, 0.05, 0.05, 0.44, 8, q[0], q[1] + 0.22, q[2]);
    B.cy(A.mat.fabricWarm, 0.2, 0.2, 0.08, 10, q[0], q[1] + 0.48, q[2]);
  }
}
function planterLocal(f, x, z) {
  const p = f.p(x, 0, z);
  B.cy(A.mat.stoneWarm, 0.5, 0.55, 0.6, 10, p[0], p[1] + 0.3, p[2]);
  B.cy(A.mat.soil, 0.42, 0.42, 0.08, 8, p[0], p[1] + 0.62, p[2], { collide: false });
  B.geo(A.mat.leaf, new THREE.SphereGeometry(0.6, 7, 5), [p[0], p[1] + 1.2, p[2]], null, false);
  B.cy(A.mat.woodDark, 0.06, 0.08, 0.7, 6, p[0], p[1] + 0.95, p[2], { collide: false });
}

/* ------------------------------------------------------------------ */
/* nav graph: hook the quarter onto the rest of the ship, then solve    */
/* all-pairs next-hop once so NPCs never run a search at runtime.       */
/* ------------------------------------------------------------------ */

function wireNav() {
  // the working half of the station, coarsely
  node('hall_n_e', 30, 0, 37);
  node('hall_n_m', 0, 0, 37);
  node('hall_n_w', -30, 0, 37);
  node('ncor', 0, 0, 24);
  node('hub', 0, 0, 0);
  node('wcor', -27, 0, 0);
  node('ecor', 27, 0, 0);
  node('scor', 0, 0, -24);
  node('hall_s_m', 0, 0, -37);
  node('lounge', -58, 0, 0);
  node('bridge', 56, 0, 0);
  node('med', -17, 0, 26);
  node('server', 17, 0, 26);
  node('hydro', -18, 0, 55);
  node('quarters', 16, 0, 55);
  node('eva', -17, 0, -26);
  node('workshop', 17, 0, -26);
  node('cargo', 17, 0, -58);
  node('engine', -19, 0, -58);

  link('link_w', 'hall_n_e', 'hall_n_m', 'hall_n_w');
  link('hall_n_m', 'ncor', 'hub');
  link('hall_n_w', 'hydro'); link('hall_n_e', 'quarters');
  link('ncor', 'med'); link('ncor', 'server');
  link('hub', 'wcor', 'lounge');
  link('hub', 'ecor', 'bridge');
  link('hub', 'scor', 'hall_s_m');
  link('scor', 'eva'); link('scor', 'workshop');
  link('hall_s_m', 'cargo'); link('hall_s_m', 'engine');

  // work posts out in the station, for the NPCs who are not shopkeepers
  const posts = [
    ['bridge', 54, 0, -6, Math.PI / 2, 'bridge'], ['bridge', 54, 0, 6, Math.PI / 2, 'bridge'],
    ['bridge', 60, 0, 0, Math.PI / 2, 'bridge'],
    ['hydro', -20, 0, 50, 0, 'hydro'], ['hydro', -14, 0, 60, Math.PI, 'hydro'],
    ['server', 20, 0, 28, 0, 'server'],
    ['med', -20, 0, 28, 0, 'med'], ['med', -12, 0, 30, Math.PI, 'med'],
    ['workshop', 20, 0, -28, 0, 'workshop'], ['workshop', 12, 0, -24, Math.PI, 'workshop'],
    ['cargo', 20, 0, -55, 0, 'cargo'], ['cargo', 12, 0, -62, Math.PI, 'cargo'],
    ['engine', -22, 0, -55, 0, 'reactor'], ['engine', -14, 0, -62, Math.PI, 'reactor'],
    ['eva', -20, 0, -28, 0, 'eva'],
    ['lounge', -60, 0, -8, -Math.PI / 2, 'lounge'], ['lounge', -60, 0, 8, -Math.PI / 2, 'lounge'],
  ];
  for (const [nodeId, x, y, z, yaw, tag] of posts) {
    const s = spot('station_work', x, y, z, yaw, tag);
    s.node = nodeId;
  }
  // strolling / window-gazing spots in the older parts of the ship
  for (const [nodeId, x, z, yaw, tag] of [
    ['lounge', -62, 12, -Math.PI / 2, 'lounge'], ['lounge', -62, -12, -Math.PI / 2, 'lounge'],
    ['hub', 6, 6, 0, 'hub'], ['hub', -6, -6, Math.PI, 'hub'],
    ['hydro', -22, 62, 0, 'hydro'],
  ]) {
    const s = spot('idle', x, 0, z, yaw, tag);
    s.node = nodeId;
  }

  resolveLinks();

  // attach every civic spot to its nearest node
  for (const s of SPOTS) {
    if (s.node) continue;
    let best = null, bd = Infinity;
    for (const n of NAV.nodes) {
      // don't let a ground spot bind to a mezzanine node
      if (Math.abs(n.pos.y - s.pos.y) > 1.6) continue;
      const d = n.pos.distanceToSquared(s.pos);
      if (d < bd) { bd = d; best = n; }
    }
    s.node = best ? best.id : NAV.nodes[0].id;
  }

  buildAllPairs(NAV);
}

/**
 * All-pairs next hop, breadth-first from every node.  ~80 nodes: instant.
 * Exported because npc.js splices repair waypoints into the graph after the
 * collider is baked and has to re-solve it.
 */
export function buildAllPairs(NAV) {
  const ids = NAV.nodes.map(n => n.id);
  const index = {}; ids.forEach((id, i) => { index[id] = i; });
  const N = ids.length;
  const next = new Int16Array(N * N).fill(-1);
  for (let s = 0; s < N; s++) {
    const prev = new Int16Array(N).fill(-1);
    const seen = new Uint8Array(N); seen[s] = 1;
    const q = [s];
    for (let h = 0; h < q.length; h++) {
      const cur = q[h];
      for (const lid of NAV.by[ids[cur]].links) {
        const j = index[lid];
        if (j === undefined || seen[j]) continue;
        seen[j] = 1; prev[j] = cur; q.push(j);
      }
    }
    // walk back from every reachable node to find the first step out of s
    for (let t = 0; t < N; t++) {
      if (t === s || !seen[t]) continue;
      let cur = t;
      while (prev[cur] !== s && prev[cur] !== -1) cur = prev[cur];
      next[s * N + t] = cur;
    }
  }
  NAV.ids = ids;
  NAV.index = index;
  NAV.next = next;
  NAV.N = N;
  NAV.step = (from, to) => {
    const a = index[from], b = index[to];
    if (a === undefined || b === undefined) return null;
    const n = next[a * N + b];
    return n < 0 ? null : ids[n];
  };
  return NAV;
}

/* ------------------------------------------------------------------ */
/* per-frame: the apartment sliding doors                              */
/* ------------------------------------------------------------------ */

export function updateCivic(world, dt) {
  const doors = world.civic && world.civic.doors;
  if (!doors) return;
  for (let i = 0; i < doors.length; i++) {
    const d = doors[i];
    if (d.t === d.target) continue;
    const s = dt * 2.2;
    d.t = d.t < d.target ? Math.min(d.target, d.t + s) : Math.max(d.target, d.t - s);
    d.leaf.position.copy(d.base).addScaledVector(d.axis, d.t * 1.42);
  }
}
