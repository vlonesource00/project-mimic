// daynight.js — the shipboard day/night cycle.
//
// The Kestrel orbits a fixed star.  Outside the windows it is always the same
// hard white noon, forever, which is exactly the problem the station's builders
// had to solve: people do not keep well without a night.  So the deck runs a
// clock of its own.  The Concourse ceiling is a coffered light field that fakes
// a sky, the promenade fixtures ride up as it fades, the shop signs come into
// their own after dark, and everybody aboard organises their life around it.
//
// Everything here writes through two channels and nothing else:
//   world.dayLampFactor + world.applyLighting()   — interior fixtures
//   A.mat.skyPanel                                — the Concourse "sky"
// so the reactor cut-off (which owns world.powerFactor) and this cycle can
// never overwrite each other.
//
import * as THREE from 'three';
import { A } from './assets.js';

// One shipboard day in real seconds.  Twelve minutes is long enough that the
// light changes are a mood rather than a strobe, short enough that a player
// who sits on the terrace sees a sunset.
const DAY_LEN = 1800;
const START_HOUR = 9.25;

// keyframes: [hour, light level 0..1, sky colour]
// The level is "how much the ceiling is doing"; the colour is what it looks
// like doing it.  Dawn and dusk are deliberately long and warm — the whole
// point of the fixture is that it is kind to look at.
const KF = [
  [0.0, 0.05, 0x16202c],
  [5.0, 0.06, 0x18222e],
  [6.2, 0.22, 0x4e3a3a],
  [7.5, 0.70, 0xc09a7a],
  [9.0, 1.00, 0xdfeaf5],
  [17.0, 1.00, 0xdfeaf5],
  [18.2, 0.72, 0xe0b184],
  [19.4, 0.34, 0xb0724a],
  [20.6, 0.12, 0x2c2c3e],
  [22.0, 0.05, 0x16202c],
  [24.0, 0.05, 0x16202c],
];
const KC = KF.map(k => new THREE.Color(k[2]));

function phaseOf(h) {
  if (h < 6 || h >= 21) return 'night';
  if (h < 8.5) return 'dawn';
  if (h < 18) return 'day';
  return 'dusk';
}

const PHASE_TOAST = {
  dawn: ['06:00 — shipboard dawn. The ceiling starts to warm.', 'amber'],
  day: ['08:30 — full deck light. The Concourse is open.', 'green'],
  dusk: ['18:00 — the sky fixture is coming down. Signs on.', 'amber'],
  night: ['21:00 — quiet hours on Terrace Four.', ''],
};

export function buildDayNight(world) {
  const sky = A.mat.skyPanel;
  const skyCol = new THREE.Color();
  const signs = (world.civic && world.civic.signs) || [];
  const near = world.ambientNear || null;
  const ambBase = near ? near.amb.intensity : 0;
  const bounceBase = near ? near.bounce.intensity : 0;
  const skyTint = near ? near.bounce.color.clone() : new THREE.Color();
  const bounceTint = new THREE.Color();

  const clock = {
    h: START_HOUR,
    day: 1,
    dayLen: DAY_LEN,
    scale: 24 / DAY_LEN,      // shipboard hours per real second
    level: 1,
    phase: phaseOf(START_HOUR),
    paused: false,
    hhmm() {
      const m = Math.floor(this.h * 60);
      return String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    },
    /** Jump the deck clock. Handy from the console: KESTREL.world.clock.set(2). */
    set(h) {
      this.h = ((h % 24) + 24) % 24;
      const p = phaseOf(this.h);
      if (p !== this.phase) { this.phase = p; world.emit('shipPhase', p); }
      apply(true);
    },
    /** 1 = normal, 12 = a shipboard day per minute, 0 = frozen. */
    rate(mult) { this.scale = (24 / DAY_LEN) * mult; },
  };
  world.clock = clock;

  let lastApplied = -99;

  function apply(force) {
    const h = clock.h;
    // Bracketing keyframes.  Eleven keys, linear scan: not worth a binary one.
    let i = 0;
    while (i < KF.length - 2 && KF[i + 1][0] <= h) i++;
    const a = KF[i], b = KF[i + 1];
    const span = b[0] - a[0];
    const t = span > 0 ? Math.min(1, Math.max(0, (h - a[0]) / span)) : 0;
    // smoothstep, so the transitions do not have visible corners
    const s = t * t * (3 - 2 * t);
    const level = a[1] + (b[1] - a[1]) * s;
    clock.level = level;

    if (!force && Math.abs(level - lastApplied) < 0.004) return;
    lastApplied = level;
    skyCol.copy(KC[i]).lerp(KC[i + 1], s);

    // ---- the Concourse ceiling
    sky.emissive.copy(skyCol);
    sky.emissiveIntensity = 0.18 + level * 1.55;

    // ---- every warm fixture on the station, through the shared writer
    world.dayLampFactor = 1.30 - 0.44 * level;
    if (world.applyLighting) world.applyLighting();

    // ---- signage.  Restrained by day, and the deck's main light source at
    // night — this is the whole "cyberpunk, but not a neon bath" note.  They
    // never blaze; they just stop being competed with.
    const sb = 0.60 + 0.48 * (1 - level);
    for (let k = 0; k < signs.length; k++) signs[k].material.color.setScalar(sb);

    // ---- scene fill.  Only the near scene: the sun is a fixed star, so the
    // exterior and the sky beyond the glass must not flicker with the hour.
    if (near) {
      near.amb.intensity = ambBase * (0.55 + 0.62 * level);
      near.bounce.intensity = bounceBase * (0.45 + 0.75 * level);
      bounceTint.copy(skyTint).lerp(skyCol, 0.55 - 0.35 * level);
      near.bounce.color.copy(bounceTint);
    }
  }

  apply(true);

  world.onUpdate(dt => {
    if (clock.paused) return;
    const prevPhase = clock.phase;
    clock.h += dt * clock.scale;
    if (clock.h >= 24) { clock.h -= 24; clock.day++; }
    const p = phaseOf(clock.h);
    if (p !== prevPhase) {
      clock.phase = p;
      const msg = PHASE_TOAST[p];
      if (msg) world.emit('toast', { text: msg[0], kind: msg[1] });
      world.emit('shipPhase', p);
    }
    apply(false);
  });

  return clock;
}
