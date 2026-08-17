// ui.js — everything the player reads: HUD, prompts, toasts, terminals, boot card.
//
// The UI is pure DOM.  It never touches the scene; it only listens to signals the
// simulation emits, which keeps interior.js free of any knowledge of markup.
//
import { ROOMS } from './interior.js';

const $ = id => document.getElementById(id);

const ROOM_NAMES = {
  HUB: 'CENTRAL HUB', W_COR: 'WEST TRUNK', E_COR: 'EAST TRUNK',
  N_COR: 'NORTH TRUNK', S_COR: 'SOUTH TRUNK', LOUNGE: 'OBSERVATION LOUNGE',
  BRIDGE: 'COMMAND BRIDGE', MED: 'MEDICAL BAY', SERVER: 'DATA CENTRE',
  AIRLOCK: 'EVA BAY', WORKSHOP: 'WORKSHOP', N_HALL: 'NORTH GALLERY',
  S_HALL: 'SOUTH GALLERY', HYDRO: 'HYDROPONICS', QUARTERS: 'CREW QUARTERS',
  ENGINE: 'REACTOR HALL', CARGO: 'CARGO BAY 1',
};

export class UI {
  constructor(world, player) {
    this.world = world;
    this.player = player;
    this.el = {
      app: $('app'), hud: $('hud'), vig: $('vig'), cross: $('cross'),
      stats: $('stats'), mode: $('mode'), prompt: $('prompt'), toasts: $('toasts'),
      hand: $('hand'), help: $('help'), screen: $('screen'),
      title: $('screen-title'), sub: $('screen-sub'), body: $('screen-body'),
      boot: $('boot'), bar: $('bootbar'), go: $('bootgo'),
    };
    this.started = false;
    this.ready = false;
    this.screenOpenAt = -1;
    this.fps = 60;
    this.acc = 0;
    this.frames = 0;
    this.room = '';

    this._wire();
  }

  /* ---------------- signal wiring ---------------- */

  _wire() {
    const w = this.world;

    w.on('toast', t => this.toast(t.text, t.kind));
    w.on('prompt', t => this.prompt(t));
    w.on('hand', n => {
      this.el.hand.textContent = n ? `HOLDING · ${String(n).toUpperCase()}   [LMB throw · E drop]` : '';
    });
    w.on('screen', s => this.openScreen(s));
    w.on('mode', m => {
      this.el.mode.innerHTML = m === 'spectator'
        ? 'SPECTATOR &middot; <b>FREE-FLY</b>'
        : `CREW &middot; <b>${w.flags.gravity ? 'WALK' : 'ZERO-G'}</b>`;
      this.el.cross.classList.toggle('spec', m === 'spectator');
    });
    w.on('scopeState', on => this.el.cross.classList.toggle('act', !!on));
    w.on('specSpeed', s => this.toast(`Fly speed ${s < 10 ? s.toFixed(1) : Math.round(s)} m/s`, 'amber'));
    w.on('pointerlock', on => {
      if (this.started && !on && !this.screenIsOpen()) this.prompt('Click to resume');
    });

    window.addEventListener('keydown', e => {
      if (e.code === 'KeyH' && this.started) this.el.help.classList.toggle('hidden');
      if (e.code === 'KeyG' && this.started && !e.repeat) this.toggleGravity();
      if (this.screenIsOpen() && (e.code === 'Escape' || e.code === 'KeyE')) {
        if (performance.now() - this.screenOpenAt > 260) this.closeScreen();
      }
    });

    this.el.go.addEventListener('click', () => this.start());
    this.el.app.addEventListener('click', () => {
      if (this.started && !this.screenIsOpen()) this.player.requestLock();
    });
    this.el.screen.addEventListener('click', () => this.closeScreen());
  }

  /* ---------------- boot ---------------- */

  setProgress(p, label) {
    this.el.bar.style.width = `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
    if (label && !this.ready) this.el.go.textContent = label;
  }

  bootReady() {
    this.ready = true;
    this.el.go.textContent = 'ENTER STATION';
    this.el.go.classList.add('ready');
    this.setProgress(1);
  }

  start() {
    if (!this.ready || this.started) return;
    this.started = true;
    this.el.boot.classList.add('fade');
    setTimeout(() => this.el.boot.classList.add('hidden'), 700);
    this.el.hud.classList.remove('hidden');
    this.player.requestLock();
    this.toast('Welcome aboard, Kestrel Station. Press H for controls.', 'green');
    setTimeout(() => this.toast('Reactor nominal · 14 crew logged · hull integrity 100%', 'amber'), 3200);
  }

  /* ---------------- widgets ---------------- */

  toast(text, kind = '') {
    const d = document.createElement('div');
    d.className = 'toast' + (kind ? ' ' + kind : '');
    d.textContent = text;
    this.el.toasts.appendChild(d);
    setTimeout(() => { d.style.opacity = '0'; d.style.transform = 'translateX(14px)'; }, 4200);
    setTimeout(() => d.remove(), 5000);
    while (this.el.toasts.childElementCount > 6) this.el.toasts.firstChild.remove();
  }

  prompt(text) {
    const p = this.el.prompt;
    if (!text) { p.classList.remove('on'); p.textContent = ''; return; }
    p.classList.add('on');
    p.innerHTML = `<kbd>E</kbd> ${text}`;
  }

  screenIsOpen() { return !this.el.screen.classList.contains('hidden'); }

  openScreen(s) {
    this.el.title.textContent = s.title || 'TERMINAL';
    this.el.sub.textContent = s.sub || '';
    this.el.body.innerHTML = (s.body || '')
      .split('\n')
      .map(l => l.trim().length ? `<p>${l}</p>` : '<p class="gap">&nbsp;</p>')
      .join('');
    this.el.screen.classList.remove('hidden');
    this.screenOpenAt = performance.now();
    this.world.paused = true;
    this.prompt(null);
    document.exitPointerLock?.();
  }

  closeScreen() {
    if (!this.screenIsOpen()) return;
    this.el.screen.classList.add('hidden');
    this.world.paused = false;
    this.player.requestLock();
  }

  toggleGravity() {
    const w = this.world;
    w.flags.gravity = !w.flags.gravity;
    w.emit('mode', w.spectator?.active ? 'spectator' : 'crew');
    this.toast(w.flags.gravity ? 'Deck gravity restored — 0.9 g' : 'Deck gravity off — free float', 'amber');
  }

  /* ---------------- per frame ---------------- */

  update(dt) {
    this.acc += dt; this.frames++;
    if (this.acc < 0.25) return;
    this.fps = this.frames / this.acc;
    this.acc = 0; this.frames = 0;

    const w = this.world;
    const p = w.rig.position;
    const spec = w.spectator?.active;

    let room = spec ? 'EXTERNAL' : 'OUTSIDE HULL';
    if (!spec) {
      for (const k in ROOMS) {
        const R = ROOMS[k];
        if (p.x > R.x0 && p.x < R.x1 && p.z > R.z0 && p.z < R.z1 && p.y > -2 && p.y < R.h + 6) {
          room = ROOM_NAMES[k] || k; break;
        }
      }
    }
    this.room = room;

    const speed = spec
      ? w.spectator.vel.length()
      : Math.hypot(this.player.vel.x, this.player.vel.z);

    const clock = w.clock;
    const awake = w.npcs ? w.npcs.reduce((a, n) => a + (n.away ? 0 : 1), 0) : 0;

    this.el.stats.innerHTML =
      `<b>${room}</b><br>` +
      `X ${p.x.toFixed(1)}  Y ${p.y.toFixed(1)}  Z ${p.z.toFixed(1)}<br>` +
      `${speed.toFixed(1)} m/s &middot; ${this.fps.toFixed(0)} fps<br>` +
      (clock ? `DAY ${clock.day} &middot; <b>${clock.hhmm()}</b> shipboard &middot; ${clock.phase}` +
        ` &middot; ${awake}/${w.npcs.length} aboard<br>` : '') +
      `${w.collider.triCount.toLocaleString()} collider tris &middot; ${(w.exteriorWindows || 0)} hull windows<br>` +
      `PWR ${w.flags.power ? '<i class="ok">ONLINE</i>' : '<i class="bad">OFFLINE</i>'}` +
      ` &middot; GRAV ${w.flags.gravity ? '0.9g' : '0.0g'}` +
      (spec ? `<br>FLY ${w.spectator.speed < 10 ? w.spectator.speed.toFixed(1) : Math.round(w.spectator.speed)} m/s` : '');
  }
}
