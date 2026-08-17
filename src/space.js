// space.js — the stationary sky: star field, sun, black hole + accretion disk,
// gas giant with rings, nebulae, asteroid belt, drifting traffic and a dead hulk.
import * as THREE from 'three';
import { A, rand, rnd, rndInt, pick, seed } from './assets.js';
import { box, cyl, mergeParts, boxGeo, greebleField } from './props.js';

/* ---------- GLSL helpers ---------- */
const NOISE = `
float hash21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  float a = hash21(i), b = hash21(i+vec2(1.,0.)), c = hash21(i+vec2(0.,1.)), d = hash21(i+vec2(1.,1.));
  vec2 u = f*f*(3.-2.*f);
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
}
float fbm(vec2 p){
  float v = 0.0, amp = 0.5;
  for(int i=0;i<6;i++){ v += amp*vnoise(p); p *= 2.03; amp *= 0.5; }
  return v;
}`;

/* ---------- SUN ---------- */
function makeSun(radius) {
  const g = new THREE.Group();
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: `
      varying vec3 vN; varying vec3 vP;
      void main(){ vN = normalize(normalMatrix*normal); vP = position;
        gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader: NOISE + `
      uniform float uTime; varying vec3 vN; varying vec3 vP;
      void main(){
        vec3 p = normalize(vP);
        vec2 uv = vec2(atan(p.z,p.x), asin(p.y));
        float n = fbm(uv*9.0 + vec2(uTime*0.03, uTime*0.02));
        float n2 = fbm(uv*26.0 - vec2(uTime*0.07, 0.0));
        float g = n*0.65 + n2*0.35;
        // limb darkening
        float limb = pow(max(dot(vN, vec3(0.,0.,1.)), 0.0), 0.42);
        vec3 hot = vec3(1.0,0.96,0.86);
        vec3 warm = vec3(1.0,0.62,0.22);
        vec3 col = mix(warm, hot, smoothstep(0.35,0.78,g));
        col *= 0.55 + 0.85*limb;
        col += pow(g,7.0)*vec3(1.0,0.9,0.7)*2.0;
        gl_FragColor = vec4(col*3.4, 1.0);
      }`,
  });
  const core = new THREE.Mesh(new THREE.SphereGeometry(radius, 64, 48), mat);
  g.add(core);

  // corona + flare sprites
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: A.tex.glowWhite, color: 0xffd7a0, blending: THREE.AdditiveBlending,
    depthWrite: false, transparent: true, opacity: .95, toneMapped: false,
  }));
  glow.scale.setScalar(radius * 11);
  g.add(glow);
  const glow2 = new THREE.Sprite(new THREE.SpriteMaterial({
    map: A.tex.glowOrange, color: 0xff9040, blending: THREE.AdditiveBlending,
    depthWrite: false, transparent: true, opacity: .55, toneMapped: false,
  }));
  glow2.scale.setScalar(radius * 26);
  g.add(glow2);

  g.userData.update = (dt, t) => { mat.uniforms.uTime.value = t; };
  return g;
}

/* ---------- BLACK HOLE ---------- */
function makeBlackHole(rs) {
  const g = new THREE.Group();

  // event horizon — pure black, occludes the disk behind it
  const horizon = new THREE.Mesh(
    new THREE.SphereGeometry(rs, 48, 32),
    new THREE.MeshBasicMaterial({ color: 0x000000, toneMapped: false }));
  g.add(horizon);

  const diskUniforms = {
    uTime: { value: 0 }, uInner: { value: rs * 1.45 }, uOuter: { value: rs * 7.0 },
    uDoppler: { value: 1.0 },
  };
  const diskMat = new THREE.ShaderMaterial({
    uniforms: diskUniforms,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: `varying vec3 vP;
      void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader: NOISE + `
      uniform float uTime, uInner, uOuter, uDoppler; varying vec3 vP;
      void main(){
        float r = length(vP.xy);
        float a = atan(vP.y, vP.x);
        float tr = clamp((r-uInner)/(uOuter-uInner), 0.0, 1.0);
        // keplerian shear: inner material laps outer material
        float ang = a + uTime * 2.6 / pow(max(r/uInner,1.0), 1.5);
        float n  = fbm(vec2(ang*2.2, r*0.0075 - uTime*0.05));
        float n2 = fbm(vec2(ang*7.0, r*0.02));
        float dens = pow(n*0.7 + n2*0.3, 1.35);
        dens *= smoothstep(0.0,0.06,tr) * (1.0 - smoothstep(0.55,1.0,tr));
        // temperature ramp
        vec3 hot  = vec3(1.0, 0.97, 0.92);
        vec3 mid  = vec3(1.0, 0.70, 0.30);
        vec3 cold = vec3(0.85, 0.24, 0.06);
        vec3 col = mix(hot, mid, smoothstep(0.0,0.28,tr));
        col = mix(col, cold, smoothstep(0.3,0.95,tr));
        // relativistic beaming — one limb far brighter than the other
        float beam = 1.0 + uDoppler*1.25*cos(a - 1.5707963);
        float inten = dens * beam * (1.6/(0.35+tr*2.4));
        gl_FragColor = vec4(col*inten*1.9, clamp(inten*1.25,0.0,1.0));
      }`,
  });
  const disk = new THREE.Mesh(new THREE.RingGeometry(rs * 1.4, rs * 7.2, 220, 42), diskMat);
  disk.rotation.x = Math.PI / 2 - 0.21;      // nearly edge-on from the station
  g.add(disk);

  // photon ring
  const ring = new THREE.Mesh(new THREE.TorusGeometry(rs * 1.18, rs * 0.012, 8, 220),
    new THREE.MeshBasicMaterial({ color: 0xffe6c0, toneMapped: false, blending: THREE.AdditiveBlending, transparent: true }));
  ring.rotation.copy(disk.rotation);
  g.add(ring);

  // gravitationally lensed halo — the arc of the far side of the disk bent over the top
  const haloMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uRs: { value: rs } },
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: `varying vec3 vP;
      void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader: NOISE + `
      uniform float uTime, uRs; varying vec3 vP;
      void main(){
        float r = length(vP.xy);
        float a = atan(vP.y, vP.x);
        float tr = clamp((r - uRs*1.2)/(uRs*1.9), 0.0, 1.0);
        float band = (1.0-smoothstep(0.0,1.0,tr))*smoothstep(0.0,0.12,tr);
        float lobes = pow(abs(sin(a)), 2.2);      // bright above and below, gone at the sides
        float n = fbm(vec2(a*3.0 + uTime*0.6, r*0.02));
        float i = band*lobes*(0.5+n*0.9);
        vec3 col = mix(vec3(1.0,0.55,0.18), vec3(1.0,0.93,0.8), band);
        gl_FragColor = vec4(col*i*2.6, clamp(i*1.6,0.0,1.0));
      }`,
  });
  const halo = new THREE.Mesh(new THREE.RingGeometry(rs * 1.15, rs * 3.2, 160, 20), haloMat);
  g.add(halo);   // stays face-on to the station

  // faint bluish gravitational glow
  const aura = new THREE.Sprite(new THREE.SpriteMaterial({
    map: A.tex.glowBlue, color: 0x6ab4ff, blending: THREE.AdditiveBlending,
    depthWrite: false, transparent: true, opacity: .2, toneMapped: false,
  }));
  aura.scale.setScalar(rs * 22);
  g.add(aura);

  // infalling stream from a doomed companion
  const streamPts = [];
  for (let i = 0; i <= 200; i++) {
    const t = i / 200;
    const ang = t * 9 + 1;
    const r = rs * 42 * (1 - t) + rs * 1.6;
    streamPts.push(new THREE.Vector3(Math.cos(ang) * r, Math.sin(t * 3) * rs * 2.5 * (1 - t), Math.sin(ang) * r));
  }
  const stream = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(streamPts), 200, rs * 0.06, 6, false),
    new THREE.MeshBasicMaterial({ color: 0xff8844, transparent: true, opacity: .32, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
  stream.rotation.x = disk.rotation.x;
  g.add(stream);

  g.userData.update = (dt, t) => {
    diskUniforms.uTime.value = t;
    haloMat.uniforms.uTime.value = t;
  };
  return g;
}

/* ---------- STARS ---------- */
function makeStars(count, radius) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const siz = new Float32Array(count);
  const c = new THREE.Color();
  for (let i = 0; i < count; i++) {
    // uniform on sphere
    const u = rand() * 2 - 1, th = rand() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const r = radius * rnd(.85, 1);
    pos[i * 3] = Math.cos(th) * s * r;
    pos[i * 3 + 1] = u * r;
    pos[i * 3 + 2] = Math.sin(th) * s * r;
    const k = rand();
    if (k > .985) c.setHSL(0.06, .8, .72);        // red giants
    else if (k > .93) c.setHSL(0.11, .55, .8);    // yellow
    else if (k > .72) c.setHSL(0.58, .5, .86);    // blue-white
    else c.setHSL(0.6, .12, rnd(.62, .95));
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    siz[i] = k > .995 ? rnd(3.4, 6.5) : k > .95 ? rnd(1.8, 3) : rnd(0.7, 1.7);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(siz, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: A.tex.star }, uTime: { value: 0 }, uPix: { value: 1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute float aSize; varying vec3 vC; varying float vT;
      uniform float uTime, uPix;
      void main(){
        vC = color;
        vec4 mv = modelViewMatrix*vec4(position,1.0);
        vT = 0.82 + 0.18*sin(uTime*2.0 + position.x*0.013 + position.y*0.021);
        gl_PointSize = aSize*uPix*2.2;
        gl_Position = projectionMatrix*mv;
      }`,
    fragmentShader: `
      uniform sampler2D uMap; varying vec3 vC; varying float vT;
      void main(){
        vec4 t = texture2D(uMap, gl_PointCoord);
        gl_FragColor = vec4(vC*vT*1.6, t.a*vT);
      }`,
    vertexColors: true,
  });
  const p = new THREE.Points(g, mat);
  p.frustumCulled = false;
  p.userData.update = (dt, t) => { mat.uniforms.uTime.value = t; };
  p.userData.mat = mat;
  return p;
}

/* ---------- NEBULAE ---------- */
function makeNebulae(radius) {
  const g = new THREE.Group();
  const maps = [A.tex.nebA, A.tex.nebB, A.tex.nebC];
  for (let i = 0; i < 14; i++) {
    const m = new THREE.MeshBasicMaterial({
      map: pick(maps), transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, opacity: rnd(.25, .7), toneMapped: false,
      color: new THREE.Color().setHSL(rnd(.5, .85), .6, .55),
    });
    const s = rnd(.35, 1.3) * radius;
    const q = new THREE.Mesh(new THREE.PlaneGeometry(s, s * rnd(.6, 1.4)), m);
    const u = rand() * 2 - 1, th = rand() * Math.PI * 2, ss = Math.sqrt(1 - u * u);
    q.position.set(Math.cos(th) * ss, u, Math.sin(th) * ss).multiplyScalar(radius * .93);
    q.lookAt(0, 0, 0);
    q.rotation.z = rand() * 7;
    g.add(q);
  }
  return g;
}

/* ---------- GAS GIANT ---------- */
function makePlanet(radius) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(radius, 72, 48),
    new THREE.MeshStandardMaterial({ map: A.tex.gas, roughness: 1, metalness: 0 }));
  g.add(body);

  // rim atmosphere
  const atmo = new THREE.Mesh(new THREE.SphereGeometry(radius * 1.045, 48, 32),
    new THREE.ShaderMaterial({
      transparent: true, side: THREE.BackSide, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `varying vec3 vN; varying vec3 vE;
        void main(){ vN=normalize(normalMatrix*normal);
          vec4 mv=modelViewMatrix*vec4(position,1.0); vE=normalize(-mv.xyz);
          gl_Position=projectionMatrix*mv; }`,
      fragmentShader: `varying vec3 vN; varying vec3 vE;
        void main(){ float f = pow(1.0-abs(dot(vN,vE)), 2.4);
          gl_FragColor = vec4(vec3(0.55,0.72,1.0)*f*0.9, f); }`,
    }));
  g.add(atmo);

  const ring = new THREE.Mesh(new THREE.RingGeometry(radius * 1.42, radius * 2.35, 160, 1),
    new THREE.MeshBasicMaterial({ map: A.tex.ring, transparent: true, side: THREE.DoubleSide, depthWrite: false, toneMapped: false, opacity: .9 }));
  // remap ring UVs radially so the band texture runs across the ring width
  {
    const p = ring.geometry.attributes.position, uv = ring.geometry.attributes.uv;
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const r = v.length();
      uv.setXY(i, (r - radius * 1.42) / (radius * 0.93), 0.5);
    }
    uv.needsUpdate = true;
  }
  ring.rotation.x = Math.PI / 2 - 0.32;
  ring.rotation.z = 0.2;
  g.add(ring);

  // moon
  const moon = new THREE.Mesh(new THREE.SphereGeometry(radius * 0.16, 32, 24),
    new THREE.MeshStandardMaterial({ map: A.tex.rock, bumpMap: A.tex.rock, bumpScale: 30, roughness: 1 }));
  moon.position.set(radius * 3.1, radius * .5, -radius * 1.4);
  g.add(moon);

  g.userData.update = (dt, t) => { body.rotation.y = t * 0.004; };
  return g;
}

/* ---------- ASTEROIDS ---------- */
function lumpyRock(detail = 1) {
  const geo = new THREE.IcosahedronGeometry(1, detail);
  const p = geo.attributes.position;
  const v = new THREE.Vector3();
  const f = [rnd(1, 3), rnd(1, 3), rnd(1, 3)];
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = 1
      + 0.30 * Math.sin(v.x * f[0] * 2.1) * Math.cos(v.y * f[1] * 1.7)
      + 0.22 * Math.sin(v.z * f[2] * 3.3 + v.x)
      + 0.12 * Math.sin(v.y * 6.1 + v.z * 4.3);
    v.multiplyScalar(n);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function makeAsteroidBelt(count, rMin, rMax, thickness) {
  const g = new THREE.Group();
  const variants = [lumpyRock(2), lumpyRock(2), lumpyRock(1), lumpyRock(1), lumpyRock(2)];
  const per = Math.ceil(count / variants.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3();
  variants.forEach((geo) => {
    const im = new THREE.InstancedMesh(geo, A.mat.rock, per);
    for (let i = 0; i < per; i++) {
      const a = rand() * Math.PI * 2;
      const r = rnd(rMin, rMax) * (rand() > .8 ? rnd(1, 1.8) : 1);
      const y = rnd(-thickness, thickness) * (1 - Math.abs(r - (rMin + rMax) / 2) / rMax);
      e.set(rand() * 7, rand() * 7, rand() * 7); q.setFromEuler(e);
      const s = rnd(4, 34) * (rand() > .97 ? rnd(2, 6) : 1);
      sc.set(s, s * rnd(.6, 1.2), s * rnd(.7, 1.3));
      m.compose(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r), q, sc);
      im.setMatrixAt(i, m);
    }
    im.instanceMatrix.needsUpdate = true;
    im.frustumCulled = false;
    g.add(im);
  });
  g.userData.update = (dt, t) => { g.rotation.y = t * 0.0016; };
  return g;
}

/* ---------- SMALL CRAFT ---------- */
function makeShip(scale = 1, tint = A.mat.hullLight) {
  const g = new THREE.Group();
  const parts = [
    { geo: boxGeo(9, 2.6, 3.4, .3) },
    { geo: boxGeo(3.4, 1.9, 2.6, .3), pos: [5.2, .3, 0] },
    { geo: boxGeo(4.4, 0.5, 6.4, .3), pos: [-1.2, -.6, 0] },
    { geo: boxGeo(1.6, 2.6, 1.6, .3), pos: [-4.4, .9, 0] },
    { geo: boxGeo(2.2, 1.2, 1.2, .3), pos: [-1, .1, 2.6] },
    { geo: boxGeo(2.2, 1.2, 1.2, .3), pos: [-1, .1, -2.6] },
  ];
  g.add(mergeParts(parts, tint));
  const eng = new THREE.Mesh(new THREE.CylinderGeometry(.5, .7, .5, 10),
    new THREE.MeshBasicMaterial({ color: 0x7fd8ff, toneMapped: false }));
  eng.rotation.z = Math.PI / 2; eng.position.set(-5.3, .1, 1.3);
  const eng2 = eng.clone(); eng2.position.z = -1.3;
  g.add(eng, eng2);
  const plume = new THREE.Sprite(new THREE.SpriteMaterial({
    map: A.tex.glowBlue, color: 0x66c8ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .8, toneMapped: false,
  }));
  plume.scale.setScalar(9); plume.position.set(-7.5, .1, 0);
  g.add(plume);
  const nav = [[0, 0, 3.2, 0xff3b30], [0, 0, -3.2, 0x39ff88], [5.4, 1.4, 0, 0xffffff]];
  nav.forEach(([x, y, z, c]) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ color: c, map: A.tex.glowWhite, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }));
    s.scale.setScalar(3.4); s.position.set(x, y, z);
    s.userData.blink = rnd(.6, 1.6);
    g.add(s);
  });
  g.scale.setScalar(scale);
  return g;
}

function makeHulk() {
  // a burned-out freighter tumbling through the belt — something to spot from a window
  const g = new THREE.Group();
  const parts = [];
  for (let i = 0; i < 22; i++) {
    parts.push({
      geo: boxGeo(rnd(6, 40), rnd(5, 18), rnd(5, 18), .1),
      pos: [rnd(-70, 70), rnd(-10, 10), rnd(-12, 12)],
      rot: [rnd(-.2, .2), rnd(-.2, .2), rnd(-.2, .2)],
    });
  }
  const hull = mergeParts(parts, new THREE.MeshStandardMaterial({
    map: A.tex.hullDark, color: 0x6a6055, roughness: .95, metalness: .5,
  }));
  g.add(hull);
  const spine = cyl(3, 3, 150, 8, A.mat.darkSteel, 0, 0, 0, { rz: Math.PI / 2 });
  g.add(spine);
  g.userData.update = (dt, t) => { g.rotation.z = t * .02; g.rotation.x = t * .007; };
  return g;
}

/* ---------- assembly ---------- */
export function buildSpace(world) {
  seed(90210);
  const far = world.sceneFar, mid = world.sceneMid;

  const stars = makeStars(42000, 300000);
  far.add(stars);
  world.onUpdate((dt, t) => stars.userData.update(dt, t));
  world.stars = stars;

  far.add(makeNebulae(260000));

  // --- sun, up and to +X so the bridge windows catch it
  const SUN_POS = new THREE.Vector3(52000, 9000, 26000);
  const sun = makeSun(1500);
  sun.position.copy(SUN_POS);
  far.add(sun);
  world.onUpdate((dt, t) => sun.userData.update(dt, t));

  const sunDir = SUN_POS.clone().normalize();
  [world.sceneNear, world.sceneMid, world.sceneFar].forEach(sc => {
    const d = new THREE.DirectionalLight(0xfff0dc, 2.6);
    d.position.copy(sunDir).multiplyScalar(1000);
    sc.add(d);
    const amb = new THREE.AmbientLight(0x2a3a4a, sc === world.sceneNear ? 0.55 : 1.1);
    sc.add(amb);
    const bounce = new THREE.HemisphereLight(0x8fbfe0, 0x201a16, sc === world.sceneNear ? 0.35 : 0.6);
    sc.add(bounce);
    // the shipboard day/night cycle steers the interior fill only; the sun is a
    // fixed star, so the far/mid layers keep their light no matter the hour.
    if (sc === world.sceneNear) world.ambientNear = { amb, bounce, sun: d };
  });
  world.sunDir = sunDir;

  // --- black hole, off the port side so the lounge stares straight into it
  const bh = makeBlackHole(2600);
  bh.position.set(-96000, -6000, -38000);
  bh.lookAt(0, 0, 0);
  far.add(bh);
  world.onUpdate((dt, t) => bh.userData.update(dt, t));
  world.blackHole = bh;

  // --- gas giant below, visible through the hydroponics skylight
  const planet = makePlanet(11000);
  planet.position.set(-14000, -46000, -78000);
  planet.rotation.z = 0.24;
  far.add(planet);
  world.onUpdate((dt, t) => planet.userData.update(dt, t));

  // --- asteroid belt around the station
  const belt = makeAsteroidBelt(1400, 1400, 5200, 380);
  belt.rotation.x = 0.16;
  mid.add(belt);
  world.onUpdate((dt, t) => belt.userData.update(dt, t));

  // a few close, slowly tumbling rocks you can actually watch drift past a window
  const near = [];
  for (let i = 0; i < 26; i++) {
    const m = new THREE.Mesh(lumpyRock(2), A.mat.rock);
    const a = rand() * Math.PI * 2, r = rnd(340, 900);
    m.position.set(Math.cos(a) * r, rnd(-260, 260), Math.sin(a) * r);
    m.scale.setScalar(rnd(4, 26));
    m.userData.spin = new THREE.Vector3(rnd(-.05, .05), rnd(-.05, .05), rnd(-.05, .05));
    m.userData.drift = new THREE.Vector3(rnd(-1.2, 1.2), rnd(-.4, .4), rnd(-1.2, 1.2));
    mid.add(m);
    near.push(m);
  }
  world.onUpdate((dt, t) => {
    for (const m of near) {
      m.rotation.x += m.userData.spin.x * dt;
      m.rotation.y += m.userData.spin.y * dt;
      m.position.addScaledVector(m.userData.drift, dt);
      if (m.position.length() > 1400) m.position.multiplyScalar(-0.92);
    }
  });

  // --- derelict
  const hulk = makeHulk();
  hulk.position.set(-1750, 240, 1350);
  mid.add(hulk);
  world.onUpdate((dt, t) => hulk.userData.update(dt, t));

  // --- traffic
  const traffic = [];
  for (let i = 0; i < 5; i++) {
    const s = makeShip(rnd(1.4, 3.4), i % 2 ? A.mat.hullLight : A.mat.hullWarm);
    const R = rnd(400, 1100), y = rnd(-160, 200);
    s.userData.orbit = { R, y, a: rand() * 7, w: rnd(.02, .06) * (rand() > .5 ? 1 : -1) };
    mid.add(s);
    traffic.push(s);
  }
  world.onUpdate((dt, t) => {
    for (const s of traffic) {
      const o = s.userData.orbit;
      o.a += o.w * dt;
      s.position.set(Math.cos(o.a) * o.R, o.y + Math.sin(o.a * 2) * 30, Math.sin(o.a) * o.R);
      s.rotation.y = -o.a + (o.w > 0 ? Math.PI / 2 : -Math.PI / 2);
      s.children.forEach(c => {
        if (c.isSprite && c.userData.blink)
          c.material.opacity = (Math.sin(t * 6 * c.userData.blink) > .3) ? 1 : .05;
      });
    }
  });

  world.sunPos = SUN_POS;
  return { sun, bh, planet, belt };
}
