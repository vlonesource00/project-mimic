// assets.js — every texture in this project is generated procedurally on a 2D canvas.
// No external images, no loaders, no network beyond the three.js module itself.
import * as THREE from 'three';

const rngState = { s: 1337 };
export function rand() {                     // deterministic RNG so the station is identical each load
  rngState.s = (rngState.s * 1664525 + 1013904223) >>> 0;
  return rngState.s / 4294967296;
}
export function rnd(a, b) { return a + (b - a) * rand(); }
export function rndInt(a, b) { return Math.floor(rnd(a, b + 1)); }
export function pick(arr) { return arr[Math.floor(rand() * arr.length)]; }
export function seed(v) { rngState.s = v >>> 0; }

function cv(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}
function tex(c, rx = 1, ry = 1) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = 8;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ------------------------------------------------------------------ *
 *  HULL / PANEL TEXTURES
 * ------------------------------------------------------------------ */
function hullPanel(base, opts = {}) {
  const S = 512;
  const [c, x] = cv(S);
  const { seams = 4, dirt = 0.5, rivets = true, stripe = null, tint = 0.06 } = opts;
  x.fillStyle = base; x.fillRect(0, 0, S, S);

  // subtle large-scale mottling
  for (let i = 0; i < 220; i++) {
    const r = rnd(20, 120);
    x.globalAlpha = rnd(0.015, 0.05) * dirt * 2;
    x.fillStyle = rand() > .5 ? '#ffffff' : '#000000';
    x.beginPath(); x.arc(rnd(0, S), rnd(0, S), r, 0, 7); x.fill();
  }
  x.globalAlpha = 1;

  // plate grid — each plate gets its own faint shade so the surface reads as assembled metal
  const step = S / seams;
  for (let i = 0; i < seams; i++) {
    for (let j = 0; j < seams; j++) {
      x.globalAlpha = rnd(0.02, tint);
      x.fillStyle = rand() > .5 ? '#ffffff' : '#000000';
      x.fillRect(i * step + 1, j * step + 1, step - 2, step - 2);
      // sub-plates
      if (rand() > .55) {
        x.globalAlpha = rnd(0.02, 0.07);
        x.fillRect(i * step + rnd(4, 20), j * step + rnd(4, 20), step * rnd(.3, .6), step * rnd(.2, .5));
      }
    }
  }
  x.globalAlpha = 1;

  // seams
  x.strokeStyle = 'rgba(0,0,0,.55)'; x.lineWidth = 3;
  for (let i = 0; i <= seams; i++) {
    x.beginPath(); x.moveTo(i * step, 0); x.lineTo(i * step, S); x.stroke();
    x.beginPath(); x.moveTo(0, i * step); x.lineTo(S, i * step); x.stroke();
  }
  x.strokeStyle = 'rgba(255,255,255,.09)'; x.lineWidth = 1;
  for (let i = 0; i <= seams; i++) {
    x.beginPath(); x.moveTo(i * step + 2, 0); x.lineTo(i * step + 2, S); x.stroke();
    x.beginPath(); x.moveTo(0, i * step + 2); x.lineTo(S, i * step + 2); x.stroke();
  }

  if (rivets) {
    x.fillStyle = 'rgba(255,255,255,.16)';
    for (let i = 0; i <= seams; i++) for (let j = 0; j < 22; j++) {
      const p = j * (S / 22) + 6;
      x.beginPath(); x.arc(i * step + 6, p, 2, 0, 7); x.fill();
      x.beginPath(); x.arc(p, i * step + 6, 2, 0, 7); x.fill();
    }
    x.fillStyle = 'rgba(0,0,0,.3)';
    for (let i = 0; i <= seams; i++) for (let j = 0; j < 22; j++) {
      const p = j * (S / 22) + 6;
      x.beginPath(); x.arc(i * step + 6, p + 1.5, 2, 0, 7); x.fill();
      x.beginPath(); x.arc(p + 1.5, i * step + 6, 2, 0, 7); x.fill();
    }
  }

  // grime streaks
  for (let i = 0; i < 60 * dirt; i++) {
    const w = rnd(1, 7), h = rnd(20, 180), sx = rnd(0, S), sy = rnd(0, S);
    const g = x.createLinearGradient(0, sy, 0, sy + h);
    g.addColorStop(0, 'rgba(0,0,0,.22)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(sx, sy, w, h);
  }

  if (stripe) {
    x.fillStyle = stripe;
    x.globalAlpha = .85;
    x.fillRect(0, S * .46, S, S * .05);
    x.globalAlpha = 1;
  }
  return c;
}

function hazardStripes(a = '#f0b429', b = '#141414') {
  const [c, x] = cv(128);
  x.fillStyle = b; x.fillRect(0, 0, 128, 128);
  x.fillStyle = a;
  x.save(); x.rotate(-Math.PI / 4);
  for (let i = -200; i < 260; i += 44) x.fillRect(i, -200, 22, 500);
  x.restore();
  x.globalAlpha = .25; x.fillStyle = '#000';
  for (let i = 0; i < 300; i++) { x.fillRect(rnd(0, 128), rnd(0, 128), rnd(1, 6), rnd(1, 5)); }
  return c;
}

function floorGrate() {
  const S = 512;
  const [c, x] = cv(S);
  x.fillStyle = '#1b2228'; x.fillRect(0, 0, S, S);
  // diamond plate
  x.strokeStyle = 'rgba(255,255,255,.07)'; x.lineWidth = 2;
  for (let i = 0; i < 16; i++) for (let j = 0; j < 16; j++) {
    const px = i * 32 + 16, py = j * 32 + 16;
    x.save(); x.translate(px, py); x.rotate(((i + j) % 2 ? 1 : -1) * Math.PI / 4);
    x.fillStyle = 'rgba(255,255,255,.05)'; x.fillRect(-9, -3, 18, 6);
    x.strokeRect(-9, -3, 18, 6);
    x.restore();
  }
  // panel joints
  x.strokeStyle = 'rgba(0,0,0,.7)'; x.lineWidth = 5;
  x.strokeRect(0, 0, S, S);
  x.beginPath(); x.moveTo(S / 2, 0); x.lineTo(S / 2, S); x.moveTo(0, S / 2); x.lineTo(S, S / 2); x.stroke();
  x.strokeStyle = 'rgba(255,255,255,.06)'; x.lineWidth = 1.5;
  x.beginPath(); x.moveTo(S / 2 + 3, 0); x.lineTo(S / 2 + 3, S); x.moveTo(0, S / 2 + 3); x.lineTo(S, S / 2 + 3); x.stroke();
  // wear
  for (let i = 0; i < 260; i++) {
    x.globalAlpha = rnd(.02, .09);
    x.fillStyle = rand() > .5 ? '#000' : '#7f9099';
    x.beginPath(); x.arc(rnd(0, S), rnd(0, S), rnd(3, 40), 0, 7); x.fill();
  }
  return c;
}

function ceilingPanel() {
  const S = 512;
  const [c, x] = cv(S);
  x.fillStyle = '#232a30'; x.fillRect(0, 0, S, S);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    x.globalAlpha = rnd(.02, .06); x.fillStyle = rand() > .5 ? '#fff' : '#000';
    x.fillRect(i * 128 + 4, j * 128 + 4, 120, 120);
  }
  x.globalAlpha = 1;
  x.strokeStyle = 'rgba(0,0,0,.6)'; x.lineWidth = 6;
  for (let i = 0; i <= 4; i++) {
    x.beginPath(); x.moveTo(i * 128, 0); x.lineTo(i * 128, S); x.stroke();
    x.beginPath(); x.moveTo(0, i * 128); x.lineTo(S, i * 128); x.stroke();
  }
  // perforation
  x.fillStyle = 'rgba(0,0,0,.35)';
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++)
    for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++)
      { x.beginPath(); x.arc(i * 128 + 20 + a * 12, j * 128 + 20 + b * 12, 2, 0, 7); x.fill(); }
  return c;
}

function starSprite() {
  const [c, x] = cv(64);
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(.22, 'rgba(255,255,255,.75)');
  g.addColorStop(.55, 'rgba(160,200,255,.14)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  return c;
}

function glowSprite(inner = 'rgba(255,255,255,1)', mid = 'rgba(255,190,110,.35)') {
  const [c, x] = cv(256);
  const g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, inner);
  g.addColorStop(.18, mid);
  g.addColorStop(.5, 'rgba(255,140,60,.07)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  return c;
}

function nebulaSprite(hue) {
  const S = 512;
  const [c, x] = cv(S);
  x.fillStyle = '#000'; x.globalAlpha = 0; x.fillRect(0, 0, S, S);
  for (let i = 0; i < 900; i++) {
    const px = rnd(0, S), py = rnd(0, S);
    const d = Math.hypot(px - S / 2, py - S / 2) / (S / 2);
    if (d > 1) continue;
    const r = rnd(8, 90);
    const g = x.createRadialGradient(px, py, 0, px, py, r);
    const h = hue + rnd(-24, 24);
    const a = (1 - d) * rnd(.008, .05);
    g.addColorStop(0, `hsla(${h},80%,${rnd(45, 72)}%,${a})`);
    g.addColorStop(1, 'hsla(0,0%,0%,0)');
    x.fillStyle = g; x.beginPath(); x.arc(px, py, r, 0, 7); x.fill();
  }
  return c;
}

function gasGiant() {
  const [c, x] = cv(1024, 512);
  const base = ['#c8a27a', '#b38a63', '#d9bb92', '#a87b58', '#e3cfae'];
  x.fillStyle = base[0]; x.fillRect(0, 0, 1024, 512);
  let y = 0;
  while (y < 512) {
    const h = rnd(6, 46);
    x.fillStyle = pick(base);
    x.globalAlpha = rnd(.35, .95);
    x.fillRect(0, y, 1024, h);
    y += h;
  }
  x.globalAlpha = 1;
  // turbulence — smear bands horizontally
  for (let i = 0; i < 2600; i++) {
    const py = rnd(0, 512), w = rnd(30, 260), h = rnd(2, 9);
    x.globalAlpha = rnd(.05, .22);
    x.fillStyle = pick(base);
    x.beginPath(); x.ellipse(rnd(0, 1024), py, w / 2, h / 2, 0, 0, 7); x.fill();
  }
  // great storm
  x.globalAlpha = .85;
  const g = x.createRadialGradient(300, 300, 4, 300, 300, 90);
  g.addColorStop(0, '#e07a4a'); g.addColorStop(.6, '#b8552f'); g.addColorStop(1, 'rgba(180,90,50,0)');
  x.fillStyle = g; x.beginPath(); x.ellipse(300, 300, 96, 46, 0, 0, 7); x.fill();
  // poles darken
  x.globalAlpha = 1;
  const p = x.createLinearGradient(0, 0, 0, 512);
  p.addColorStop(0, 'rgba(40,30,25,.55)'); p.addColorStop(.2, 'rgba(0,0,0,0)');
  p.addColorStop(.8, 'rgba(0,0,0,0)'); p.addColorStop(1, 'rgba(40,30,25,.55)');
  x.fillStyle = p; x.fillRect(0, 0, 1024, 512);
  return c;
}

function ringBand() {
  const [c, x] = cv(1024, 8);
  x.clearRect(0, 0, 1024, 8);
  for (let i = 0; i < 1024; i++) {
    const t = i / 1024;
    let a = .55 * (1 - Math.abs(t - .5) * 1.1);
    if (t > .42 && t < .48) a *= .12;              // Cassini-like gap
    if (t > .70 && t < .73) a *= .3;
    a *= .6 + .4 * Math.sin(i * .45) * Math.sin(i * .13);
    const l = 55 + 25 * Math.sin(i * .21);
    x.fillStyle = `hsla(36,25%,${l}%,${Math.max(0, a)})`;
    x.fillRect(i, 0, 1, 8);
  }
  return c;
}

function rockTexture() {
  const S = 256;
  const [c, x] = cv(S);
  x.fillStyle = '#5b5751'; x.fillRect(0, 0, S, S);
  for (let i = 0; i < 1400; i++) {
    x.globalAlpha = rnd(.03, .16);
    x.fillStyle = rand() > .5 ? '#8b857c' : '#302c28';
    x.beginPath(); x.arc(rnd(0, S), rnd(0, S), rnd(1, 22), 0, 7); x.fill();
  }
  x.globalAlpha = 1;
  for (let i = 0; i < 40; i++) {        // craters
    const px = rnd(0, S), py = rnd(0, S), r = rnd(4, 20);
    const g = x.createRadialGradient(px - r * .3, py - r * .3, 0, px, py, r);
    g.addColorStop(0, 'rgba(20,18,16,.55)'); g.addColorStop(.75, 'rgba(20,18,16,.2)');
    g.addColorStop(1, 'rgba(200,195,185,.18)');
    x.fillStyle = g; x.beginPath(); x.arc(px, py, r, 0, 7); x.fill();
  }
  return c;
}

function solarPanelTex() {
  const S = 256;
  const [c, x] = cv(S);
  x.fillStyle = '#0b1734'; x.fillRect(0, 0, S, S);
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
    x.fillStyle = `hsl(${218 + rnd(-6, 6)},${rnd(45, 70)}%,${rnd(12, 21)}%)`;
    x.fillRect(i * 32 + 2, j * 32 + 2, 28, 28);
    x.strokeStyle = 'rgba(150,190,255,.22)'; x.lineWidth = 1;
    for (let k = 1; k < 4; k++) { x.beginPath(); x.moveTo(i * 32 + 2 + k * 7, j * 32 + 2); x.lineTo(i * 32 + 2 + k * 7, j * 32 + 30); x.stroke(); }
  }
  x.strokeStyle = 'rgba(190,215,255,.35)'; x.lineWidth = 2;
  for (let i = 0; i <= 8; i++) {
    x.beginPath(); x.moveTo(i * 32, 0); x.lineTo(i * 32, S); x.stroke();
    x.beginPath(); x.moveTo(0, i * 32); x.lineTo(S, i * 32); x.stroke();
  }
  return c;
}

// A strip of lit windows used all over the exterior hull.
function windowStrip(rows = 2, cols = 24) {
  const [c, x] = cv(512, 64);
  x.fillStyle = '#05080b'; x.fillRect(0, 0, 512, 64);
  const cw = 512 / cols, rh = 64 / rows;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const on = rand() > .22;
    if (!on) { x.fillStyle = '#0a1015'; }
    else {
      const warm = rand();
      x.fillStyle = warm > .72 ? `hsl(${rnd(28, 44)},92%,${rnd(58, 74)}%)`
        : warm > .3 ? `hsl(${rnd(186, 200)},88%,${rnd(60, 78)}%)`
          : `hsl(${rnd(200, 214)},40%,${rnd(72, 88)}%)`;
    }
    x.fillRect(i * cw + cw * .18, j * rh + rh * .2, cw * .64, rh * .6);
  }
  return c;
}

/* ------------------------------------------------------------------ *
 *  ANIMATED SCREEN TEXTURES  (shared across many monitors)
 * ------------------------------------------------------------------ */
export class ScreenTex {
  constructor(kind, w = 256, h = 192) {
    [this.c, this.x] = cv(w, h);
    this.kind = kind; this.w = w; this.h = h; this.t = rnd(0, 100);
    this.log = [];
    this.tex = new THREE.CanvasTexture(this.c);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.minFilter = THREE.LinearFilter;
    this.data = new Array(64).fill(0).map(() => rand());
  }
  update(dt) {
    this.t += dt;
    const { x, w, h } = this;
    x.fillStyle = '#04121a'; x.fillRect(0, 0, w, h);
    x.strokeStyle = 'rgba(103,232,249,.09)'; x.lineWidth = 1;
    for (let i = 0; i < h; i += 8) { x.beginPath(); x.moveTo(0, i); x.lineTo(w, i); x.stroke(); }
    x.font = '9px monospace';

    switch (this.kind) {
      case 'wave': {
        x.strokeStyle = '#67e8f9'; x.lineWidth = 1.6; x.beginPath();
        for (let i = 0; i < w; i++) {
          const v = Math.sin(i * .07 + this.t * 3) * 22 + Math.sin(i * .21 - this.t * 5) * 9
            + Math.sin(i * .013 + this.t) * 14;
          i ? x.lineTo(i, h / 2 + v) : x.moveTo(i, h / 2 + v);
        }
        x.stroke();
        x.fillStyle = '#7bf7a0'; x.fillText('REACTOR HARMONIC  ' + (48 + Math.sin(this.t) * 2).toFixed(2) + ' Hz', 6, 14);
        x.fillStyle = '#ffb347'; x.fillText('AMP ' + (0.7 + Math.sin(this.t * .7) * .2).toFixed(3), 6, h - 8);
        break;
      }
      case 'bars': {
        for (let i = 0; i < 24; i++) {
          const v = (Math.sin(this.t * 2 + i * .6) * .5 + .5) * (this.data[i] * .7 + .3);
          const bh = v * (h - 34);
          x.fillStyle = v > .78 ? '#ff6b6b' : v > .5 ? '#ffb347' : '#67e8f9';
          x.fillRect(6 + i * ((w - 12) / 24), h - 10 - bh, (w - 12) / 24 - 3, bh);
        }
        x.fillStyle = '#67e8f9'; x.fillText('POWER BUS DISTRIBUTION', 6, 14);
        break;
      }
      case 'radar': {
        const cx = w / 2, cy = h / 2 + 6, R = Math.min(w, h) * .42;
        x.strokeStyle = 'rgba(123,247,160,.35)';
        for (let r = 1; r <= 3; r++) { x.beginPath(); x.arc(cx, cy, R * r / 3, 0, 7); x.stroke(); }
        x.beginPath(); x.moveTo(cx - R, cy); x.lineTo(cx + R, cy); x.moveTo(cx, cy - R); x.lineTo(cx, cy + R); x.stroke();
        const a = this.t * 1.4;
        const g = x.createConicGradient ? null : null;
        x.save(); x.translate(cx, cy); x.rotate(a);
        x.fillStyle = 'rgba(123,247,160,.18)';
        x.beginPath(); x.moveTo(0, 0); x.arc(0, 0, R, -0.6, 0); x.closePath(); x.fill();
        x.strokeStyle = '#7bf7a0'; x.beginPath(); x.moveTo(0, 0); x.lineTo(R, 0); x.stroke();
        x.restore();
        for (let i = 0; i < 6; i++) {
          const ang = this.data[i] * 7 + this.t * .05 * (i % 2 ? 1 : -1);
          const rr = R * (.25 + this.data[i + 8] * .7);
          x.fillStyle = i === 0 ? '#ffb347' : '#7bf7a0';
          x.beginPath(); x.arc(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, 2.4, 0, 7); x.fill();
        }
        x.fillStyle = '#7bf7a0'; x.fillText('PROXIMITY / DEBRIS', 6, 12);
        break;
      }
      case 'log': {
        if (rand() > .90) {
          const msgs = ['THERMAL LOOP B NOMINAL', 'CO2 SCRUB 3 CYCLE OK', 'HYDRO BAY PH 6.4',
            'DOCK CLAMP 2 ARMED', 'RAD SHIELD 98.2%', 'COMMS LAG 1.42s', 'GYRO 4 TRIM +0.03',
            'WARN: DUST FLUX HIGH', 'BH TIDAL DELTA 0.0008', 'CREW 14/14 ACCOUNTED',
            'WASTE HEAT 41.2 MW', 'FUSION Q = 11.8'];
          this.log.unshift(`${(this.t * 10 % 9999).toFixed(0).padStart(4, '0')} ${pick(msgs)}`);
          if (this.log.length > 16) this.log.pop();
        }
        for (let i = 0; i < this.log.length; i++) {
          x.fillStyle = this.log[i].includes('WARN') ? '#ff6b6b' : i === 0 ? '#7bf7a0' : `rgba(150,205,220,${1 - i / 18})`;
          x.fillText(this.log[i], 6, 14 + i * 11);
        }
        break;
      }
      case 'orbit': {
        const cx = w / 2, cy = h / 2;
        x.fillStyle = '#ffb347'; x.beginPath(); x.arc(cx, cy, 5, 0, 7); x.fill();
        for (let i = 0; i < 4; i++) {
          const R = 16 + i * 20;
          x.strokeStyle = `rgba(103,232,249,${.5 - i * .08})`;
          x.beginPath(); x.ellipse(cx, cy, R, R * .42, 0, 0, 7); x.stroke();
          const a = this.t * (.5 - i * .09) + i * 2;
          x.fillStyle = '#cfe9f2';
          x.beginPath(); x.arc(cx + Math.cos(a) * R, cy + Math.sin(a) * R * .42, 2.5, 0, 7); x.fill();
        }
        x.fillStyle = '#67e8f9'; x.fillText('SYSTEM PLOT · KX-9', 6, 12);
        break;
      }
      case 'vitals': {
        x.fillStyle = '#67e8f9'; x.fillText('LIFE SUPPORT', 6, 13);
        const rows = [['O2', .21, '#7bf7a0'], ['N2', .78, '#67e8f9'], ['CO2', .004, '#ffb347'],
        ['PRESS', .97, '#7bf7a0'], ['TEMP', .62, '#7bf7a0'], ['HUMID', .44, '#67e8f9']];
        rows.forEach((r, i) => {
          const y = 28 + i * 24;
          x.fillStyle = '#8fb6c4'; x.fillText(r[0], 8, y + 8);
          x.fillStyle = 'rgba(255,255,255,.08)'; x.fillRect(52, y, w - 66, 9);
          const v = Math.min(1, r[1] * (1 + Math.sin(this.t + i) * .04) + (r[0] === 'CO2' ? .12 : 0));
          x.fillStyle = r[2]; x.fillRect(52, y, (w - 66) * v, 9);
        });
        break;
      }
      case 'bh': {
        const cx = w / 2, cy = h / 2 + 4;
        x.fillStyle = '#000'; x.beginPath(); x.arc(cx, cy, 15, 0, 7); x.fill();
        for (let i = 0; i < 42; i++) {
          const a = i / 42 * 7 + this.t * .5, r = 20 + (i % 7) * 5;
          x.strokeStyle = `hsla(${28 + (i % 5) * 6},100%,${55 + (i % 3) * 10}%,.5)`;
          x.lineWidth = 1.4;
          x.beginPath(); x.ellipse(cx, cy, r, r * .3, 0, a, a + .5); x.stroke();
        }
        x.fillStyle = '#ffb347'; x.fillText('ACCRETION FLUX', 6, 12);
        x.fillStyle = '#ff6b6b';
        x.fillText('r_s 26.4 km   M 14.8 M☉', 6, h - 8);
        break;
      }
      case 'door': {
        x.fillStyle = '#7bf7a0'; x.font = 'bold 15px monospace';
        x.fillText('PRESSURE OK', 10, h / 2 - 6);
        x.font = '10px monospace'; x.fillStyle = '#8fb6c4';
        x.fillText('101.3 kPa  ·  21.4 °C', 10, h / 2 + 12);
        x.fillStyle = (Math.sin(this.t * 4) > 0) ? '#7bf7a0' : '#204030';
        x.beginPath(); x.arc(w - 18, h / 2, 6, 0, 7); x.fill();
        break;
      }
    }
    // scanline + flicker
    x.fillStyle = `rgba(120,220,255,${.03 + Math.abs(Math.sin(this.t * 9)) * .03})`;
    x.fillRect(0, (this.t * 60) % h, w, 3);
    this.tex.needsUpdate = true;
  }
}

/* ------------------------------------------------------------------ *
 *  CIVIC QUARTER TEXTURES
 *
 *  The commercial deck is deliberately *not* grated steel.  Warm stone-ish
 *  composite underfoot, brushed cream panelling on the walls: the visual
 *  argument is "this part of the station was built for people to live in,
 *  not for engineers to crawl through".
 * ------------------------------------------------------------------ */
function civicTile() {
  const S = 512;
  const [c, x] = cv(S);
  x.fillStyle = '#5b544c'; x.fillRect(0, 0, S, S);
  // large poured slabs, each slightly its own shade
  const n = 4, step = S / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    x.globalAlpha = rnd(.03, .10);
    x.fillStyle = rand() > .5 ? '#fff6e6' : '#000000';
    x.fillRect(i * step + 2, j * step + 2, step - 4, step - 4);
  }
  x.globalAlpha = 1;
  // aggregate speckle — reads as polished composite up close
  for (let i = 0; i < 2600; i++) {
    x.globalAlpha = rnd(.05, .22);
    x.fillStyle = rand() > .62 ? '#cbb999' : (rand() > .5 ? '#2c2723' : '#8e8375');
    x.beginPath(); x.arc(rnd(0, S), rnd(0, S), rnd(.6, 3.2), 0, 7); x.fill();
  }
  x.globalAlpha = 1;
  // inlaid brass expansion strips
  x.fillStyle = 'rgba(201,162,39,.30)';
  for (let i = 0; i <= n; i++) { x.fillRect(i * step - 1.5, 0, 3, S); x.fillRect(0, i * step - 1.5, S, 3); }
  x.strokeStyle = 'rgba(0,0,0,.45)'; x.lineWidth = 2;
  for (let i = 0; i <= n; i++) {
    x.beginPath(); x.moveTo(i * step, 0); x.lineTo(i * step, S); x.stroke();
    x.beginPath(); x.moveTo(0, i * step); x.lineTo(S, i * step); x.stroke();
  }
  // foot traffic polish
  for (let i = 0; i < 160; i++) {
    x.globalAlpha = rnd(.02, .07);
    x.fillStyle = rand() > .4 ? '#ffffff' : '#000';
    x.beginPath(); x.arc(rnd(0, S), rnd(0, S), rnd(10, 60), 0, 7); x.fill();
  }
  return c;
}

/** Backlit ceiling coffer for the promenade "sky" — clouds of soft light. */
function skyCoffer() {
  const S = 512;
  const [c, x] = cv(S);
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, S, S);
  // luminous cells separated by structural ribs
  const n = 3, step = S / n;
  x.fillStyle = '#20262c';
  for (let i = 0; i <= n; i++) { x.fillRect(i * step - 7, 0, 14, S); x.fillRect(0, i * step - 7, S, 14); }
  // soft gradient inside each cell so it doesn't read as flat white
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const gx = i * step + step / 2, gy = j * step + step / 2;
    const gr = x.createRadialGradient(gx, gy, 4, gx, gy, step * .62);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(1, 'rgba(198,214,228,.55)');
    x.fillStyle = gr;
    x.fillRect(i * step + 8, j * step + 8, step - 16, step - 16);
  }
  return c;
}

/** Woven carpet for apartment floors — the one soft surface on the whole ship. */
function carpetWeave() {
  const S = 256;
  const [c, x] = cv(S);
  x.fillStyle = '#4a3a33'; x.fillRect(0, 0, S, S);
  for (let i = 0; i < S; i += 4) {
    x.globalAlpha = .13;
    x.fillStyle = (i / 4) % 2 ? '#d8bfa4' : '#241a16';
    x.fillRect(i, 0, 2, S); x.fillRect(0, i, S, 2);
  }
  x.globalAlpha = 1;
  for (let i = 0; i < 1800; i++) {
    x.globalAlpha = rnd(.03, .12);
    x.fillStyle = rand() > .5 ? '#000' : '#c9a98a';
    x.fillRect(rnd(0, S), rnd(0, S), rnd(1, 3), rnd(1, 3));
  }
  return c;
}

/* ------------------------------------------------------------------ *
 *  ASSET REGISTRY
 * ------------------------------------------------------------------ */
export const A = {};

export function initAssets() {
  const std = (o) => new THREE.MeshStandardMaterial(o);

  // --- textures
  A.tex = {
    hullLight: tex(hullPanel('#8f9aa3', { seams: 4, dirt: .5 })),
    hullMid: tex(hullPanel('#5d666e', { seams: 4, dirt: .8 })),
    hullDark: tex(hullPanel('#31383e', { seams: 3, dirt: 1 })),
    hullWarm: tex(hullPanel('#7a6f63', { seams: 5, dirt: .7 })),
    wallInner: tex(hullPanel('#9aa5ab', { seams: 6, dirt: .35, tint: .05 })),
    wallAccent: tex(hullPanel('#3d4b55', { seams: 5, dirt: .5 })),
    hazard: tex(hazardStripes()),
    grate: tex(floorGrate()),
    ceiling: tex(ceilingPanel()),
    star: tex(starSprite()),
    glowWhite: tex(glowSprite('rgba(255,255,255,1)', 'rgba(255,225,190,.4)')),
    glowBlue: tex(glowSprite('rgba(210,240,255,1)', 'rgba(90,170,255,.3)')),
    glowOrange: tex(glowSprite('rgba(255,220,160,1)', 'rgba(255,120,40,.35)')),
    rock: tex(rockTexture()),
    panel: tex(solarPanelTex()),
    gas: tex(gasGiant()),
    ring: tex(ringBand()),
    windows: tex(windowStrip()),
    windowsTall: tex(windowStrip(4, 16)),
    nebA: tex(nebulaSprite(220)),
    nebB: tex(nebulaSprite(300)),
    nebC: tex(nebulaSprite(180)),
    // civic quarter
    wallCivic: tex(hullPanel('#a8a094', { seams: 5, dirt: .26, tint: .045 })),
    wallCivicWarm: tex(hullPanel('#8a6f56', { seams: 4, dirt: .32, tint: .05 })),
    tile: tex(civicTile()),
    sky: tex(skyCoffer()),
    carpet: tex(carpetWeave()),
  };
  A.tex.gas.wrapS = THREE.RepeatWrapping;
  A.tex.ring.wrapS = A.tex.ring.wrapT = THREE.ClampToEdgeWrapping;

  const T = A.tex;

  // --- materials
  A.mat = {
    hullLight: std({ map: T.hullLight, bumpMap: T.hullLight, bumpScale: .012, roughness: .62, metalness: .72 }),
    hullMid: std({ map: T.hullMid, bumpMap: T.hullMid, bumpScale: .014, roughness: .7, metalness: .68 }),
    hullDark: std({ map: T.hullDark, bumpMap: T.hullDark, bumpScale: .016, roughness: .8, metalness: .6 }),
    hullWarm: std({ map: T.hullWarm, bumpMap: T.hullWarm, bumpScale: .012, roughness: .68, metalness: .5 }),
    wall: std({ map: T.wallInner, bumpMap: T.wallInner, bumpScale: .008, roughness: .78, metalness: .18 }),
    wallAccent: std({ map: T.wallAccent, bumpMap: T.wallAccent, bumpScale: .01, roughness: .66, metalness: .45 }),
    floor: std({ map: T.grate, bumpMap: T.grate, bumpScale: .02, roughness: .74, metalness: .55 }),
    ceiling: std({ map: T.ceiling, bumpMap: T.ceiling, bumpScale: .01, roughness: .9, metalness: .1 }),
    hazard: std({ map: T.hazard, roughness: .7, metalness: .3 }),
    steel: std({ color: 0x9aa3ab, roughness: .35, metalness: .95 }),
    darkSteel: std({ color: 0x333a40, roughness: .45, metalness: .9 }),
    black: std({ color: 0x14181b, roughness: .55, metalness: .5 }),
    rubber: std({ color: 0x1a1d20, roughness: .95, metalness: .05 }),
    copper: std({ color: 0xb87333, roughness: .35, metalness: 1 }),
    brass: std({ color: 0xc9a227, roughness: .3, metalness: 1 }),
    plasticW: std({ color: 0xd8dee3, roughness: .55, metalness: .05 }),
    plasticR: std({ color: 0xc0392b, roughness: .5, metalness: .05 }),
    plasticY: std({ color: 0xe0a020, roughness: .5, metalness: .05 }),
    plasticB: std({ color: 0x2b6fb5, roughness: .5, metalness: .05 }),
    fabric: std({ color: 0x2c3742, roughness: .98, metalness: 0 }),
    fabricWarm: std({ color: 0x5a4236, roughness: .98, metalness: 0 }),
    leaf: std({ color: 0x3f8f4a, roughness: .85, metalness: 0, side: THREE.DoubleSide }),
    leafDark: std({ color: 0x2c6b38, roughness: .85, metalness: 0, side: THREE.DoubleSide }),
    soil: std({ color: 0x2a1f16, roughness: 1, metalness: 0 }),
    rock: std({ map: T.rock, bumpMap: T.rock, bumpScale: .35, roughness: .96, metalness: .03 }),
    panel: std({ map: T.panel, roughness: .28, metalness: .8, emissive: 0x0a1a3a, emissiveIntensity: .35 }),
    glass: new THREE.MeshPhysicalMaterial({
      color: 0xaad8e8, transparent: true, opacity: .10, roughness: .04, metalness: 0,
      transmission: 0, side: THREE.DoubleSide, depthWrite: false,
    }),
    glassTint: new THREE.MeshPhysicalMaterial({
      color: 0x7fc4dd, transparent: true, opacity: .17, roughness: .06, metalness: .1,
      side: THREE.DoubleSide, depthWrite: false,
    }),
    forceField: new THREE.MeshBasicMaterial({
      color: 0x59b6ff, transparent: true, opacity: .11, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }),
    windows: new THREE.MeshStandardMaterial({
      map: T.windows, emissiveMap: T.windows, emissive: 0xffffff, emissiveIntensity: 1.5,
      roughness: .3, metalness: .2, color: 0x111111,
    }),
    windowsTall: new THREE.MeshStandardMaterial({
      map: T.windowsTall, emissiveMap: T.windowsTall, emissive: 0xffffff, emissiveIntensity: 1.5,
      roughness: .3, metalness: .2, color: 0x111111,
    }),
  };

  // emissive helpers
  A.emis = (c, i = 2) => new THREE.MeshStandardMaterial({
    color: 0x0a0a0a, emissive: c, emissiveIntensity: i, roughness: .4, metalness: 0,
  });
  A.emisBasic = (c, o = 1) => new THREE.MeshBasicMaterial({
    color: c, transparent: o < 1, opacity: o, toneMapped: false,
  });

  // --- civic quarter: warm, lived-in, restrained.  Colour does the work here,
  //     not saturation — the accents are lit signage, never wall-to-wall neon.
  A.mat.civicWall = std({ map: T.wallCivic, bumpMap: T.wallCivic, bumpScale: .007, roughness: .82, metalness: .12 });
  A.mat.civicWarm = std({ map: T.wallCivicWarm, bumpMap: T.wallCivicWarm, bumpScale: .009, roughness: .8, metalness: .14 });
  A.mat.civicFloor = std({ map: T.tile, bumpMap: T.tile, bumpScale: .006, roughness: .46, metalness: .22 });
  A.mat.carpet = std({ map: T.carpet, bumpMap: T.carpet, bumpScale: .012, roughness: 1, metalness: 0 });
  A.mat.wood = std({ color: 0x6d4a30, roughness: .68, metalness: .05 });
  A.mat.woodDark = std({ color: 0x40291b, roughness: .72, metalness: .05 });
  A.mat.bronze = std({ color: 0x7a5c38, roughness: .38, metalness: .85 });
  A.mat.stoneWarm = std({ color: 0x6a6058, roughness: .88, metalness: .06 });
  A.mat.awnA = std({ color: 0x8c3a2e, roughness: .95, metalness: 0, side: THREE.DoubleSide });
  A.mat.awnB = std({ color: 0x2f6560, roughness: .95, metalness: 0, side: THREE.DoubleSide });
  A.mat.awnC = std({ color: 0x8a6a2a, roughness: .95, metalness: 0, side: THREE.DoubleSide });
  A.mat.awnD = std({ color: 0x3d4a6b, roughness: .95, metalness: 0, side: THREE.DoubleSide });
  A.mat.shopGlass = new THREE.MeshPhysicalMaterial({
    color: 0xbfe0ea, transparent: true, opacity: .09, roughness: .03, metalness: 0,
    side: THREE.DoubleSide, depthWrite: false,
  });
  A.mat.water = new THREE.MeshStandardMaterial({
    color: 0x1c4a55, roughness: .08, metalness: .35, transparent: true, opacity: .82,
    emissive: 0x0d3540, emissiveIntensity: .5,
  });

  A.mat.lampWhite = A.emis(0xfff3dd, 2.6);
  A.mat.lampCyan = A.emis(0x9fe8ff, 2.2);
  A.mat.lampGrow = A.emis(0xff59d0, 2.4);
  A.mat.lampRed = A.emis(0xff3b30, 2.2);
  A.mat.lampGreen = A.emis(0x39ff88, 2.2);
  A.mat.lampAmber = A.emis(0xffb347, 2.2);
  A.mat.reactor = A.emis(0x66d9ff, 3.2);

  // civic lighting: warm household glow, plus three sign accents.  Kept few and
  // desaturated on purpose — the bloom pass will make even these read hot.
  A.mat.lampWarm = A.emis(0xffd9a0, 1.7);
  A.mat.lampSoft = A.emis(0xf3e2c8, 1.2);
  A.mat.signWarm = A.emis(0xffa851, 2.0);
  A.mat.signTeal = A.emis(0x53d6c4, 1.9);
  A.mat.signRose = A.emis(0xff7f9e, 1.8);

  // the promenade "sky": a backlit coffered ceiling that carries the day/night
  // cycle.  Emissive colour + intensity are driven at runtime by daynight.js.
  A.mat.skyPanel = new THREE.MeshStandardMaterial({
    map: T.sky, emissiveMap: T.sky, emissive: 0xdfeaf5, emissiveIntensity: 1.5,
    color: 0x0c1013, roughness: .9, metalness: 0,
  });

  return A;
}
