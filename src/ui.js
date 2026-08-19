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
      hurt: $('hurt'), radio: $('radio'), radioFill: document.querySelector('#radio s'),
      // the survival read-out: everything that decides the next ten seconds
      mimic: $('mimic'),
      mName: document.querySelector('#mimic .ident b'),
      mTitle: document.querySelector('#mimic .ident span'),
      mShape: $('m-shape'), mBio: $('m-bio'), mHp: $('m-hp'),
      mTags: $('m-tags'), mCarry: $('m-carry'),
      see: $('see'), seeLab: document.querySelector('#see b'),
      seePips: document.querySelectorAll('#see .pips i'),
      chip: $('alertchip'), obj: document.querySelector('#objective b'),
    };
    this.started = false;
    this.ready = false;
    this.screenOpenAt = -1;
    this.fps = 60;
    this.mimic = null;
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
    // the run can now end. Clicking the card is the only way out of it.
    w.on('game:over', ({ reason }) => this.gameOver(reason));
    // the mimic block: what you are wearing, what it is costing, who is looking
    w.on('mimic', m => { this.mimic = m; });
    w.on('mimic:alert', () => { });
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

  /** The station won. Show what it cost and offer another run. */
  gameOver(reason) {
    if (this.dead) return;
    this.dead = true;
    const S = this.world.security;
    const m = this.mimic;
    this.el.hurt.style.opacity = '0.92';
    this.el.radio.style.display = 'none';
    this.openScreen({
      title: 'THE SHAPE LETS GO',
      sub: reason === 'shot' ? 'Station Security recovered the body' : 'Run ended',
      body: [
        'They got a clean call out, and then they got a clean shot.',
        '',
        `Patterns worn: ${m ? m.genomes : 0}`,
        `Credits on you: C${m ? m.credits : 0}`,
        `Decks still hot: ${S ? S.thinZones().length : 0}`,
        '',
        'Click anywhere to begin again.',
      ].join('\n'),
    });
  }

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
    if (this.dead) { location.reload(); return; }
    if (!this.screenIsOpen()) return;
    this.el.screen.classList.add('hidden');
    this.world.paused = false;
    this.world.emit('screenClosed');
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
    this._security();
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

    this._survival();
  }


  /**
   * The two read-outs that cannot wait a quarter of a second: how hurt you are,
   * and how far through their sentence the guard talking about you has got.
   */
  _security() {
    const S = this.world.security;
    // once the fail card is up the vignette is frozen where gameOver left it
    if (!S || this.dead) return;
    const low = 1 - S.health / S.maxHealth;
    // a steady floor once you are hurt, plus a spike on each hit
    const o = Math.min(0.92, Math.max(low > 0.35 ? (low - 0.35) * 0.85 : 0, S.hitFlash * 0.8));
    if (o !== this._hurtO) { this.el.hurt.style.opacity = o.toFixed(3); this._hurtO = o; }

    const show = S.calling > 0 && !S.down;
    if (show !== this._radioOn) {
      this.el.radio.style.display = show ? 'block' : 'none';
      this._radioOn = show;
    }
    if (show) this.el.radioFill.style.width = (S.callProgress * 100).toFixed(1) + '%';
  }

  /**
   * Everything the mimic is spending, drawn as widgets rather than as another
   * paragraph of monospace.  Runs on the same quarter-second tick the stats
   * block always did; the bars carry a CSS transition so the movement between
   * ticks reads as continuous decay instead of a number stepping.
   */
  _survival() {
    const m = this.mimic;
    if (!m) return;
    const E = this.el;
    const S = this.world.security;

    /* who you are being.  The red border is the whole point of the panel: at a
       glance, across the room, you can tell whether you are wearing a person. */
    const raw = !m.form;
    if (raw !== this._raw) { E.mimic.classList.toggle('raw', raw); this._raw = raw; }
    this._text('name', E.mName, raw ? 'TRUE SHAPE' : m.form.name.toUpperCase());
    this._text('title', E.mTitle, raw ? 'nothing held' : m.form.title);

    /* the clock on the shape.  The bar is cohesion, the number is how long that
       buys you at the rate you are currently burning it - sprinting past a
       guard visibly takes minutes off, which is the lesson. */
    const coh = raw ? 0 : m.cohesion;
    this._meter(E.mShape, coh / 100, raw ? 'GONE' : this._mmss(m.hold),
      raw || coh < 18 ? 'bad' : coh < 58 ? 'warn' : '');
    E.mShape.classList.toggle('crit', raw || coh < 18);

    this._meter(E.mBio, m.biomass / 100, Math.round(m.biomass),
      m.biomass < 18 ? 'bad' : m.biomass < 40 ? 'warn' : '');

    if (S) {
      const f = S.health / S.maxHealth;
      this._meter(E.mHp, f, Math.round(S.health), f < 0.3 ? 'bad' : f < 0.6 ? 'warn' : '');
    }

    const tags = [`C ${m.credits}`, `CLR ${m.clearance}`,
      `${m.genomes} FACE${m.genomes === 1 ? '' : 'S'}`];
    if (m.kills) tags.push(`${m.kills} DOWN`);
    this._html('tags', E.mTags,
      tags.map((x, k) => `<i class="${k === 3 ? 'hot' : ''}">${x}</i>`).join(''));

    const car = m.carrying ? `CARRYING ${m.carrying.toUpperCase()}` : '';
    if (car !== this._car) {
      E.mCarry.textContent = car;
      E.mCarry.classList.toggle('on', !!car);
      this._car = car;
    }

    /* being looked at, under the crosshair.  Four steps and a word, because
       the thing you need off this is "is it still climbing", not a decimal. */
    const x = m.exposure;
    const lv = x > 1.0 ? 4 : x > 0.7 ? 3 : x > 0.35 ? 2 : x > 0.14 ? 1 : 0;
    if (lv !== this._see) {
      E.see.classList.toggle('on', lv > 0);
      E.see.classList.toggle('hot', lv >= 3);
      E.seeLab.textContent = ['', 'GLANCED AT', 'NOTICED', 'SEEN', 'CALLED IN'][lv];
      for (let k = 0; k < E.seePips.length; k++) E.seePips[k].classList.toggle('f', k < lv);
      this._see = lv;
    }

    /* the station's mood, and this deck's, in one line that is absent when
       there is nothing to say. */
    const zone = S ? S.zoneOf(this.world.rig.position) : null;
    const deck = zone ? zone.level : 0;
    const worst = Math.max(m.alert, deck);
    this._text('chip', E.chip,
      ['STATION QUIET', 'STATION UNEASY', 'STATION ALERT', 'LOCKDOWN'][m.alert] +
      (deck > 0 ? ` · DECK ${S.levelName(deck).toUpperCase()}` : '') +
      (S && S.engaged ? ` · ${S.engaged} FIRING` : ''));
    const cls = worst >= 2 ? 'bad' : worst >= 1 ? 'warn' : '';
    if (cls !== this._chipC) {
      E.chip.classList.remove('warn', 'bad');
      if (cls) E.chip.classList.add(cls);
      this._chipC = cls;
    }
    E.chip.classList.toggle('on', worst > 0 || !!(S && S.engaged));

    this._text('obj', E.obj, m.objective);
  }

  /** Width, number and severity of one bar, touching the DOM only on change. */
  _meter(el, frac, val, cls) {
    const fill = el._i || (el._i = el.querySelector('i'));
    const num = el._v || (el._v = el.querySelector('.val'));
    const w = (Math.max(0, Math.min(1, frac)) * 100).toFixed(1) + '%';
    if (w !== el._w) { fill.style.width = w; el._w = w; }
    const t = String(val);
    if (t !== el._t) { num.textContent = t; el._t = t; }
    if (cls !== el._c) {
      el.classList.remove('warn', 'bad');
      if (cls) el.classList.add(cls);
      el._c = cls;
    }
  }

  _text(key, el, v) {
    if (this['_t_' + key] === v) return;
    el.textContent = v;
    this['_t_' + key] = v;
  }

  _html(key, el, v) {
    if (this['_h_' + key] === v) return;
    el.innerHTML = v;
    this['_h_' + key] = v;
  }

  /** Seconds of shape left, as a clock, because that is how it feels. */
  _mmss(sec) {
    const n = Math.max(0, Math.round(sec));
    return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
  }
}
