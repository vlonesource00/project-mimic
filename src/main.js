// main.js — bootstrap, render pipeline, main loop.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Pass } from 'three/addons/postprocessing/Pass.js';

import { initAssets, A } from './assets.js';
import { World } from './world.js';
import { buildSpace } from './space.js';
import { buildInterior } from './interior.js';
import { buildExterior } from './exterior.js';
import { buildDayNight } from './daynight.js';
import { polishNav, buildNPCs } from './npc.js';
import { buildEconomy } from './economy.js';
import { buildSense } from './sense.js';
import { buildSecurity } from './security.js';
import { buildAlien } from './alien.js';
import { Player } from './player.js';
import { Spectator } from './spectator.js';
import { Interact } from './interact.js';
import { UI } from './ui.js';

/* ------------------------------------------------------------------ */
/* the layered render pass                                             */
/* ------------------------------------------------------------------ */
//
// Three scenes, three cameras, one depth buffer reused three times.  Far to near,
// clearing depth between layers, so the star field 300 km away and a coffee mug
// 40 cm away both get the full precision of the depth buffer.
//
class LayeredRenderPass extends Pass {
  constructor(world) {
    super();
    this.world = world;
    this.needsSwap = false;
  }
  render(renderer, writeBuffer, readBuffer) {
    const w = this.world;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.clear(true, true, true);
    renderer.render(w.sceneFar, w.camFar);
    renderer.clearDepth();
    renderer.render(w.sceneMid, w.camMid);
    renderer.clearDepth();
    renderer.render(w.sceneNear, w.camNear);
    renderer.autoClear = prevAutoClear;
  }
}

/* ------------------------------------------------------------------ */

// yields a frame to let the loading bar paint.  a backgrounded tab stops
// serving rAF entirely, so a timer races it — otherwise boot stalls at 5%.
const frame = () => new Promise(r => {
  let done = false;
  const fin = () => { if (!done) { done = true; r(); } };
  requestAnimationFrame(fin);
  setTimeout(fin, 80);
});

async function boot() {
  const app = document.getElementById('app');

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.autoClear = false;
  app.appendChild(renderer.domElement);

  const world = new World();
  const player = new Player(world, renderer.domElement);
  const ui = new UI(world, player);

  const stage = async (frac, label, fn) => {
    ui.setProgress(frac, label);
    await frame(); await frame();
    return fn();
  };

  await stage(0.05, 'DRAWING TEXTURES…', () => initAssets());
  await stage(0.22, 'PLACING SUN, SINGULARITY, STARS…', () => buildSpace(world));
  await stage(0.42, 'PRESSURISING DECKS…', () => buildInterior(world));
  await stage(0.68, 'WELDING HULL…', () => buildExterior(world));
  await stage(0.86, 'BAKING COLLIDERS…', () => {
    world.collider.addRoot(world.station);
    world.collider.build();
  });

  player.pos.copy(world.playerSpawn || new THREE.Vector3(0, 1, -6));
  player.yaw = Math.PI;
  world.setFov(player.fov);
  world.syncCameras();

  // The waypoint graph was drawn on a plan; the collider knows what is actually
  // in the way.  Repair the routes first, start the deck clock, then wake
  // everybody up — the population reads the clock on its very first frame.
  let npcs = null, eco = null, alien = null, sec = null;
  await stage(0.92, 'WAKING THE CREW…', () => {
    polishNav(world);
    buildDayNight(world);
    npcs = buildNPCs(world);
    eco = buildEconomy(world);
  });

  const spectator = new Spectator(world, player);
  const interact = new Interact(world, player);
  // the mimic goes on last: it reaches into the population, the economy and
  // the collider, and all three have to exist before it can look at anything
  // sensing goes in before either of them: security reads it to find bodies
  // and the mimic reads it to find out whether it has been read.
  buildSense(world, player);
  sec = buildSecurity(world, player);
  alien = buildAlien(world, player, interact);

  /* ---------------- post ---------------- */
  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(innerWidth, innerHeight);
  composer.addPass(new LayeredRenderPass(world));
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.62, 0.62, 0.82);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const resize = () => {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h);
    composer.setSize(w, h);
    bloom.setSize(w, h);
    world.setViewport(w, h);
  };
  addEventListener('resize', resize);
  resize();

  await stage(0.96, 'COMPILING SHADERS…', () => {
    renderer.compile(world.sceneNear, world.camNear);
    renderer.compile(world.sceneMid, world.camMid);
    renderer.compile(world.sceneFar, world.camFar);
  });

  ui.bootReady();

  /* ---------------- loop ---------------- */
  const clock = new THREE.Clock();
  let acc = 0;
  const tick = () => {
    requestAnimationFrame(tick);
    const dt = Math.min(clock.getDelta(), 0.05);
    acc += dt;

    world.update(dt);
    player.update(dt);
    spectator.update(dt);
    world.syncCameras();
    interact.update(dt);
    ui.update(dt);

    composer.render();
  };
  tick();

  // expose for console poking; harmless and very handy while building
  window.KESTREL = { world, player, spectator, interact, ui, npcs, eco, sec, alien, sense: world.sense, renderer, composer, THREE, A };
}

boot().catch(err => {
  console.error(err);
  const go = document.getElementById('bootgo');
  if (go) { go.textContent = 'BUILD FAILED — see console'; go.style.color = '#ff6b6b'; }
});
