// =====================================================================================================
// Heaveball live: the repo's match engine (matchroom/src/match.js), the generated stadium (stadium.js) and
// the repo's player model and 168-motion animation library (heaveball-animation-preview-handoff.zip),
// driven by match events.
//
// Timeline. The view runs DELAY seconds of match time behind the engine, like a broadcast delay. Every event
// (tackle, catch, pass, tip, score...) is therefore known before it is shown, so each motion can start early
// enough that its contact frame lands exactly on the engine's contact moment. Pauses after tackles and scores
// are applied in view time, and the engine never runs more than DELAY ahead of the view.
// =====================================================================================================
const el = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const pickOf = (arr) => arr[Math.floor(Math.random() * arr.length)];

// ------------------------------------------------------------------ renderer & scene
const feed = el('feed');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6));
feed.prepend(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, 1, 0.2, 5000);
const orbit = new OrbitControls(camera, renderer.domElement); orbit.enabled = false; orbit.enableDamping = true; orbit.maxPolarAngle = Math.PI * 0.495;
function resize() { const r = feed.getBoundingClientRect(); renderer.setSize(r.width, r.height, false); camera.aspect = r.width / Math.max(1, r.height); camera.updateProjectionMatrix(); }
new ResizeObserver(resize).observe(feed);
const players = new THREE.Group(); scene.add(players);

// ------------------------------------------------------------------ motion library (from the repo's animation handoff)
const LIB = window.HBLib.library, MOVES = window.HBLib.movement, SPRINT_POSE = window.HBLib.sprintPose, JOINT_NAMES = window.HBLib.joints;
const KEYS = /*MOTION_KEYS*/{};
const GAIT = Object.fromEntries(MOVES.map((m) => [m.id, m.sample(1).travel || 0]));   // ground speed (m/s) at clip rate 1
const IDLE = MOVES.find((m) => m.id === 'idle');
const JKEYS = Object.keys(JOINT_NAMES), JIDX = Object.fromEntries(JKEYS.map((k, i) => [k, i])), JN = JKEYS.length;
// who is who in motions that do not name their roles (measured from each clip: who holds the ball, who moves in)
function rolesOf(id) {
  const d = LIB.get(id); if (d && d.roles) return d.roles;
  if (/^(fumble)/.test(id)) return ['Carrier', 'Defender'];
  if (/^(tackle|big-hit|grab|lunge|drive|failed-)/.test(id)) return ['Defender', 'Carrier'];
  if (/^block/.test(id)) return ['Blocker', 'Defender'];
  if (/^(lob|line-drive|bounce-pass|standard-pass|underhand-pass)$/.test(id)) return ['Thrower', 'Receiver'];
  if (/^center-/.test(id)) return ['Teammate', 'Scorer'];
  if (id === 'dive-recovery') return ['Recoverer', 'Teammate'];
  return ['A', 'B', 'C'].slice(0, (KEYS[id] && KEYS[id].n) || 3);
}

// ------------------------------------------------------------------ the player model: one skinned mesh per player
// The handoff model is a jointed figure (16 parts, 38 colours). At load, every part is merged into one geometry
// whose vertices follow the node they belong to, with colours baked per vertex: one draw call per player.
const MODEL = {};
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
async function loadPlayerModel() {
  const src = el('model-data'); const bytes = Uint8Array.from(atob(src.textContent.trim()), (c) => c.charCodeAt(0)); src.remove();
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer, '');
  const root = gltf.scene; root.updateMatrixWorld(true);
  const nodes = []; root.traverse((o) => nodes.push(o));
  const index = new Map(nodes.map((o, i) => [o, i]));
  MODEL.parents = nodes.map((o) => (o.parent && index.has(o.parent) ? index.get(o.parent) : -1));
  MODEL.rest = nodes.map((o) => ({ p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() }));
  MODEL.inverses = nodes.map((o) => o.matrixWorld.clone().invert());
  MODEL.names = nodes.map((o) => o.name);
  const byName = (n) => nodes.findIndex((o) => o.name === THREE.PropertyBinding.sanitizeNodeName(n));
  MODEL.joint = JKEYS.map((k) => byName(JOINT_NAMES[k]));
  MODEL.hand = { L: byName('Open hand.L'), R: byName('Open hand.R') };
  MODEL.forearm = { L: byName('Forearm.L'), R: byName('Forearm.R') };
  MODEL.rootRest = Float32Array.from(nodes[MODEL.joint[0]].position.toArray());
  MODEL.qRest = new Float32Array(JN * 4); MODEL.joint.forEach((n, j) => nodes[n].quaternion.toArray(MODEL.qRest, j * 4));
  // merge
  const pos = [], nor = [], idx = [], skin = [], slot = [], slots = []; let base = 0; const slotOf = new Map();
  root.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry, m = o.matrixWorld, nm = new THREE.Matrix3().getNormalMatrix(m), mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!slotOf.has(mat.name)) { slotOf.set(mat.name, slots.length); slots.push({ name: mat.name, color: mat.color.clone() }); }
    const sIdx = slotOf.get(mat.name), bi = index.get(o), P = g.attributes.position, Nn = g.attributes.normal;
    for (let i = 0; i < P.count; i++) {
      _v.fromBufferAttribute(P, i).applyMatrix4(m); pos.push(_v.x, _v.y, _v.z);
      if (Nn) { _v.fromBufferAttribute(Nn, i).applyMatrix3(nm).normalize(); nor.push(_v.x, _v.y, _v.z); } else nor.push(0, 1, 0);
      skin.push(bi, 0, 0, 0); slot.push(sIdx);
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(base + g.index.getX(i)); else for (let i = 0; i < P.count; i++) idx.push(base + i);
    base += P.count;
  });
  MODEL.attr = {
    position: new THREE.Float32BufferAttribute(pos, 3), normal: new THREE.Float32BufferAttribute(nor, 3),
    skinIndex: new THREE.Uint16BufferAttribute(skin, 4), skinWeight: new THREE.Float32BufferAttribute(skin.map((_, i) => (i % 4 === 0 ? 1 : 0)), 4),
    index: new THREE.Uint32BufferAttribute(idx, 1),
  };
  MODEL.slot = slot; MODEL.slots = slots;
  MODEL.letterSlot = slots.findIndex((x) => x.name === 'Warm ivory · jersey lettering');
  MODEL.onJersey = nodes.map((o) => /^Jersey_and_number/.test(o.name));
  MODEL.onShorts = nodes.map((o) => /^Shorts/.test(o.name));
  MODEL.bindingSlot = slots.findIndex((x) => x.name === 'Ivory · jersey binding');
  MODEL.textileSlot = slots.findIndex((x) => x.name === 'Blue graphite · textile panel');
  MODEL.shortsSideSlot = slots.findIndex((x) => x.name === 'Slate · side panels');
  // printed numbers: a quad on the chest and a bigger one on the back, skinned to the jersey node
  const jn = nodes.findIndex((o) => o.name === 'Jersey_and_number');
  const qp = [], qu = [], qi = [], qs = [], qn = [];
  const quad = (corners, normal, bone) => { const b = qp.length / 3; for (const c of corners) qp.push(...c); qu.push(0, 0, 1, 0, 1, 1, 0, 1); qi.push(b, b + 1, b + 2, b, b + 2, b + 3); for (let i = 0; i < 4; i++) { qs.push(bone, 0, 0, 0); qn.push(...normal); } };
  // chest (faces +z) and back (faces -z): upright quads
  for (const [x, y, z, w, h, f] of [[0, 1.1, 0.126, 0.23, 0.21, 1], [0, 1.1, -0.126, 0.31, 0.29, -1]])
    quad([[x - f * w / 2, y - h / 2, z], [x + f * w / 2, y - h / 2, z], [x + f * w / 2, y + h / 2, z], [x - f * w / 2, y + h / 2, z]], [0, 0, f], jn);

  MODEL.numberGeo = new THREE.BufferGeometry();
  MODEL.numberGeo.setAttribute('position', new THREE.Float32BufferAttribute(qp, 3)); MODEL.numberGeo.setAttribute('uv', new THREE.Float32BufferAttribute(qu, 2));
  MODEL.numberGeo.setAttribute('normal', new THREE.Float32BufferAttribute(qn, 3));
  MODEL.numberGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(qs, 4)); MODEL.numberGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(qs.map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
  MODEL.numberGeo.setIndex(qi); MODEL.numberGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2.5);
  let maxY = 0; for (let i = 1; i < pos.length; i += 3) maxY = Math.max(maxY, pos[i]); MODEL.height = maxY;
  MODEL.material = new THREE.MeshLambertMaterial({ vertexColors: true });
  // clips (Walk, Run, Jump, Wave): tracks on the 15 joints, evaluated into a pose buffer
  MODEL.clips = new Map(gltf.animations.map((a) => [a.name, { duration: a.duration, tracks: a.tracks.map((t) => {
    const pr = THREE.PropertyBinding.parseTrackName(t.name), n = nodes.findIndex((o) => o.name === pr.nodeName), j = MODEL.joint.indexOf(n);
    return j < 0 ? null : { j, prop: pr.propertyName, interp: t.createInterpolant() };
  }).filter(Boolean) }]));
}
// kits: the handoff's green kit materials are recoloured per club; skin tones vary per player
const SKIN = [[1, 1, 1], [1.7, 1.6, 1.5], [2.3, 2.15, 1.9], [0.62, 0.6, 0.58], [1.3, 1.22, 1.12]];
const geoCache = new Map();
function kitGeometry(pal, key, tone) {
  const k = key + '|' + tone; if (geoCache.has(k)) return geoCache.get(k);
  const c = (hex) => new THREE.Color(hex);
  const map = {
    'Deep pine · jersey': c(pal.jersey), 'Fern · sleeve panels': c(pal.sleeve), 'Pine shadow · side panels': c(pal.side), 'Sage · jersey seam': c(pal.seam),
    'Dark fern · fabric seams': c(pal.dseam), 'Warm ivory · jersey lettering': c(pal.letter), 'Ivory · jersey binding': c(pal.letter),
    'Slate · shorts': c(pal.shorts), 'Slate · side panels': c(pal.shortsSide), 'Helmet · satin navy shell': c(pal.helmet), 'Blue black · helmet': c(pal.helmetDark),
    'Slate blue · helmet crown': c(pal.helmetCrown), 'Helmet · warm off-white crest': c(pal.letter),
  };
  const cols = new Float32Array(MODEL.slot.length * 3), tm = SKIN[tone % SKIN.length];
  const resolved = MODEL.slots.map((s) => {
    if (map[s.name]) return map[s.name];
    if (/^Warm brown/.test(s.name)) return new THREE.Color(Math.min(1, s.color.r * tm[0]), Math.min(1, s.color.g * tm[1]), Math.min(1, s.color.b * tm[2]));
    return s.color;
  });
  const sk = MODEL.attr.skinIndex.array, jersey = map['Deep pine · jersey'], shortsTrim = c(pal.shortsSide);
  MODEL.slot.forEach((si, i) => {
    const node = sk[i * 4], onShorts = MODEL.onShorts[node];
    const col = (si === MODEL.letterSlot || si === MODEL.bindingSlot) && MODEL.onJersey[node] ? jersey      // printed numbers and the little chest mark
      : onShorts && (si === MODEL.bindingSlot || si === MODEL.textileSlot || si === MODEL.shortsSideSlot) ? shortsTrim : resolved[si];
    cols[i * 3] = col.r; cols[i * 3 + 1] = col.g; cols[i * 3 + 2] = col.b;
  });
  const g = new THREE.BufferGeometry();
  for (const [n, a] of Object.entries(MODEL.attr)) if (n === 'index') g.setIndex(a); else g.setAttribute(n, a);
  g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2.5);
  geoCache.set(k, g); return g;
}
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const gap = (a, b) => { const [r1, g1, b1] = hexRgb(a), [r2, g2, b2] = hexRgb(b), m = (r1 + r2) / 2; return Math.sqrt((2 + m / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - m) / 256) * (b1 - b2) ** 2); };
const mix = (a, b, t) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();
const lum = (hex) => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };
function palette(primary, secondary) {
  const letter = gap(primary, '#f4f2ea') > 260 ? '#f4f2ea' : '#1b1d22';
  const accent = secondary && gap(secondary, primary) > 120 ? secondary : letter;
  return { jersey: primary, sleeve: primary, side: mix(primary, '#000000', 0.12), seam: mix(primary, '#ffffff', 0.22), dseam: mix(primary, '#000000', 0.45),
    letter: gap(accent, primary) > 200 ? accent : letter, shorts: mix(primary, '#15181d', 0.6), shortsSide: mix(primary, '#15181d', 0.75),
    num: lum(primary) > 0.45 ? '#15171c' : '#ffffff', numEdge: lum(primary) > 0.45 ? (gap(accent, primary) > 120 && lum(accent) < 0.45 ? accent : mix(primary, '#ffffff', 0.5)) : (gap(accent, primary) > 120 && lum(accent) < 0.6 ? accent : mix(primary, '#000000', 0.55)),
    helmet: mix(primary, '#10141c', 0.55), helmetDark: mix(primary, '#05070a', 0.75), helmetCrown: mix(primary, '#10141c', 0.35) };
}
const REF_PAL = { num: '#ffffff', numEdge: '#000000', jersey: '#1b1d22', sleeve: '#f2f2ee', side: '#2a2d33', seam: '#f2f2ee', dseam: '#0c0d10', letter: '#f2f2ee', shorts: '#1b1d22', shortsSide: '#2a2d33', helmet: '#1b1d22', helmetDark: '#0c0d10', helmetCrown: '#2a2d33' };

// ------------------------------------------------------------------ poses
// A pose is the root (Player root) position, a quaternion per joint, and the placement in the world.
class Pose { constructor() { this.rp = new Float32Array(3); this.q = new Float32Array(JN * 4); this.P = new THREE.Vector3(); this.Q = new THREE.Quaternion(); }
  copy(o) { this.rp.set(o.rp); this.q.set(o.q); this.P.copy(o.P); this.Q.copy(o.Q); return this; } }
function setJointEuler(out, key, v, w = 1) {
  const j = JIDX[key]; if (j === undefined) return;
  const a = Array.isArray(v) ? v : [v, 0, 0]; _e.set(a[0], a[1] || 0, a[2] || 0, 'XYZ'); _q.setFromEuler(_e);
  if (w >= 1) _q.toArray(out.q, j * 4); else { const t = [_q.x, _q.y, _q.z, _q.w]; THREE.Quaternion.slerpFlat(out.q, j * 4, out.q, j * 4, t, 0, w); }
}
// evaluate one library sample (one player of a motion, or a gait) into a pose, then place it with xf (motion → world)
function evalSample(pl, out, xf) {
  out.rp.set(MODEL.rootRest); out.q.set(MODEL.qRest);
  const clipName = pl.clip === 'Jog' ? 'Run' : pl.clip, c = MODEL.clips.get(clipName);
  if (c) {
    const t0 = pl.time || 0, t = clipName === 'Jump' ? clamp(t0, 0, c.duration) : ((t0 % c.duration) + c.duration) % c.duration;
    for (const tr of c.tracks) { const v = tr.interp.evaluate(t); if (tr.prop === 'quaternion') { out.q[tr.j * 4] = v[0]; out.q[tr.j * 4 + 1] = v[1]; out.q[tr.j * 4 + 2] = v[2]; out.q[tr.j * 4 + 3] = v[3]; } else if (tr.j === 0 && tr.prop === 'position') out.rp.set(v); }
  }
  const g = pl.clip === 'Sprint' ? { ...SPRINT_POSE(pl.time || 0), ...(pl.pose || {}) } : pl.pose;
  if (g) for (const k in g) { if (k === 'rootY') { if (Number.isFinite(g.rootY)) out.rp[1] = g.rootY; } else setJointEuler(out, k, g[k]); }
  _e.set(pl.pitch || 0, pl.yaw || 0, pl.roll || 0, 'YXZ'); out.Q.setFromEuler(_e);
  out.P.set(pl.at[0], pl.at[1], pl.at[2]);
  if (xf) { out.P.applyQuaternion(xf.q).add(xf.o); out.Q.premultiply(xf.q); }
  return out;
}
function blendPose(a, b, w, out) {
  if (w <= 0) return out.copy(a); if (w >= 1) return out.copy(b);
  for (let i = 0; i < 3; i++) out.rp[i] = a.rp[i] + (b.rp[i] - a.rp[i]) * w;
  for (let j = 0; j < JN; j++) THREE.Quaternion.slerpFlat(out.q, j * 4, a.q, j * 4, b.q, j * 4, w);
  out.P.lerpVectors(a.P, b.P, w); out.Q.slerpQuaternions(a.Q, b.Q, w); return out;
}

// ------------------------------------------------------------------ avatars
const BALL_R = 0.105;
const avatars = new Map();
const skinOf = (name) => { let h = 7; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % SKIN.length; };
function makeAvatar(pal, key, tone) {
  const bones = MODEL.rest.map((r) => { const b = new THREE.Bone(); b.position.copy(r.p); b.quaternion.copy(r.q); b.scale.copy(r.s); return b; });
  MODEL.parents.forEach((p, i) => { if (p >= 0) bones[p].add(bones[i]); });
  const mesh = new THREE.SkinnedMesh(kitGeometry(pal, key, tone), MODEL.material);
  mesh.add(bones[0]); mesh.bind(new THREE.Skeleton(bones, MODEL.inverses), new THREE.Matrix4());
  mesh.frustumCulled = false; mesh.castShadow = true;
  const numMat = new THREE.MeshLambertMaterial({ transparent: true, alphaTest: 0.4, emissive: 0xffffff, emissiveIntensity: 0.28 });
  const num = new THREE.SkinnedMesh(MODEL.numberGeo, numMat); num.bind(mesh.skeleton, new THREE.Matrix4()); num.frustumCulled = false;
  const group = new THREE.Group(); group.add(mesh, num); players.add(group);
  return { group, mesh, num, numMat, jersey: null, bones, pal, key, tone, yaw: 0, tW: Math.random(), tR: Math.random(), tS: Math.random(), tI: Math.random() * 3, v: 0,
    L: new Pose(), M: new Pose(), F: new Pose(), last: new Pose(), from: new Pose(), exit: new Pose(), mo: null, exitT: 1, hasLast: false };
}
function setNumber(av, jersey) {
  if (av.jersey === jersey) return; av.jersey = jersey;
  const old = av.numMat.map;
  av.numMat.map = jersey == null ? null : canvasTex(256, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.font = FONT(800, 236); g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    const t = String(jersey), mw = w - 26;
    g.lineWidth = 26; g.strokeStyle = av.pal.numEdge; g.strokeText(t, w / 2, h / 2 + 12, mw); g.fillStyle = av.pal.num; g.fillText(t, w / 2, h / 2 + 12, mw);
  });
  av.numMat.emissiveMap = av.numMat.map;
  av.num.visible = jersey != null; av.numMat.needsUpdate = true; if (old) old.dispose();
}
function applyPose(av, p, scale) {
  av.group.position.copy(p.P); av.group.quaternion.copy(p.Q); av.group.scale.setScalar(scale);
  const b = av.bones;
  b[MODEL.joint[0]].position.fromArray(p.rp);
  for (let j = 0; j < JN; j++) b[MODEL.joint[j]].quaternion.fromArray(p.q, j * 4);
}
const _hp = new THREE.Vector3(), _fp = new THREE.Vector3();
function handWorld(av, side, out) {
  av.group.updateMatrixWorld(true);
  av.bones[MODEL.hand[side]].getWorldPosition(out); av.bones[MODEL.forearm[side]].getWorldPosition(_fp);
  return out.addScaledVector(_hp.subVectors(out, _fp).normalize(), 0.06);
}

// ------------------------------------------------------------------ locomotion from the match: idle, walk, jog and sprint
// Gait clips advance by distance over the clip's own ground speed, so the feet match the pace. Overlays add the
// ball-carrying arm (the library's own cradle), a blocking crouch, sitting on the bench, or lying down.
const CARRY = { R: { upperArmR: [-0.46, -0.13, 0.12], forearmR: [-1.3, 0, 0], handR: [0, 0, 0] }, L: { upperArmL: [-0.46, 0.13, -0.12], forearmL: [-1.3, 0, 0], handL: [0, 0, 0] } };
const CROUCH = { rootY: 0.7, chest: [0.42, 0, 0], head: [-0.25, 0, 0], thighL: -0.55, shinL: 0.95, footL: -0.4, thighR: -0.5, shinR: 0.9, footR: -0.4,
  upperArmL: [-1.15, 0, -0.25], forearmL: [-0.55, 0, 0], upperArmR: [-1.15, 0, 0.25], forearmR: [-0.55, 0, 0] };
const SEATED = { rootY: 0.52, chest: [0.1, 0, 0], head: [-0.05, 0, 0], thighL: -1.45, shinL: 1.45, footL: 0, thighR: -1.45, shinR: 1.45, footR: 0,
  upperArmL: [-0.55, 0, -0.12], forearmL: [-1.05, 0, 0], upperArmR: [-0.55, 0, 0.12], forearmR: [-1.05, 0, 0] };
const gaitSample = { at: [0, 0, 0], yaw: 0, clip: 'Walk', time: 0 };
const _A = new Pose(), _B = new Pose();
function locomotion(av, st, dt, out) {
  const v = st.speed;
  av.v = lerp(av.v, v, 1 - Math.exp(-dt * 8));
  const s = av.v, dist = s * dt;
  // facing: a carrier keeps the ring in view and a defender keeps the carrier in view. Moving away from that point at a
  // jog or slower, they backpedal (the gait clips run backwards, facing the play); moving across it, the hips open
  // toward it while the legs run along the travel. Hysteresis keeps them from flipping back and forth.
  let travel = st.dir, back = false;
  if (st.attend != null && travel !== null && s > 0.7 && !st.seat) {
    const d = Math.abs(((st.attend - travel + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    if (st.canBack && s < (av.back ? 3.6 : 3.2) && d > (av.back ? 1.66 : 2.0)) back = true;
  }
  av.back = back;
  const sgn = back ? -1 : 1;
  av.tW += sgn * dist / GAIT.walk; av.tR += sgn * dist / GAIT.jog; av.tS += sgn * dist / GAIT.sprint; av.tI += dt;
  const idle = () => { const p = IDLE.sample(av.tI).players[0]; return { ...p, at: [0, 0, 0], yaw: 0 }; };
  const gait = (clip, t) => { gaitSample.clip = clip; gaitSample.time = t; return gaitSample; };
  let a, b, w;
  if (s < 0.35) { a = idle(); b = null; w = 0; }
  else if (s < 0.9) { a = idle(); b = gait('Walk', av.tW); w = smooth(0.35, 0.9, s); }
  else if (s < 1.6) { a = gait('Walk', av.tW); b = null; w = 0; }
  else if (s < 2.6) { evalSample(gait('Walk', av.tW), _A); a = null; b = gait('Jog', av.tR); w = smooth(1.6, 2.6, s); }
  else if (s < 4.4) { a = gait('Jog', av.tR); b = null; w = 0; }
  else if (s < 5.6) { evalSample(gait('Jog', av.tR), _A); a = null; b = gait('Sprint', av.tS); w = smooth(4.4, 5.6, s); }
  else { a = gait('Sprint', av.tS); b = null; w = 0; }
  if (a) evalSample(a, _A);
  if (b) { evalSample(b, _B); blendPose(_A, _B, w, out); } else out.copy(_A);
  // overlays
  if (st.seat) { out.copy(out); for (const k in SEATED) { if (k === 'rootY') out.rp[1] = SEATED.rootY; else setJointEuler(out, k, SEATED[k]); } }
  else {
    if (st.crouch > 0.01) { out.rp[1] = lerp(out.rp[1], CROUCH.rootY, st.crouch); for (const k in CROUCH) if (k !== 'rootY') setJointEuler(out, k, CROUCH[k], st.crouch); }
    if (st.carry) { const c = CARRY[st.carry]; for (const k in c) setJointEuler(out, k, c[k], 0.9); setJointEuler(out, 'chest', [0.12, st.carry === 'R' ? 0.08 : -0.08, 0], 0.5); }
  }
  // heading: along travel when moving, else toward the ball; benches face the field
  let want = av.yaw;
  if (st.faceYaw !== undefined) want = st.faceYaw;
  else if (s > 0.7 && st.dir !== null) {
    want = back ? st.dir + Math.PI : st.dir;
    if (!back && st.attend != null) { const d = ((st.attend - st.dir + Math.PI * 3) % (Math.PI * 2)) - Math.PI; if (Math.abs(d) < 2.0) want = st.dir + clamp(d * 0.5, -0.6, 0.6); }   // hips open toward the play
  }
  else if (st.look !== null) want = st.look;
  const dy = ((want - av.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  av.yaw += dy * (1 - Math.exp(-Math.max(dt, 0.004) * (st.seat ? 30 : 7)));
  out.P.set(st.x, 0, st.z); _e.set(0, av.yaw, 0, 'YXZ'); out.Q.setFromEuler(_e);
  if (st.seat) out.P.addScaledVector(_v.set(Math.sin(av.yaw), 0, Math.cos(av.yaw)), -0.08);
  // C9: down on the turf after a tackle, then up through a crouch (no get-up clip in the library)
  av.downW = clamp((av.downW || 0) + (st.down ? dt / 0.3 : -dt / 0.9), 0, 1);
  if (av.downW > 0) {
    const g = av.downW, kneel = Math.sin(g * Math.PI) * (st.down ? 0.4 : 1);
    if (kneel > 0.01) { out.rp[1] = lerp(out.rp[1], CROUCH.rootY - 0.12, kneel); for (const k in CROUCH) if (k !== 'rootY') setJointEuler(out, k, CROUCH[k], kneel); }
    _e.set(-1.45 * smooth(0.25, 1, g), av.yaw, 0, 'YXZ'); out.Q.setFromEuler(_e); out.P.y = 0.14 * smooth(0.25, 1, g);
  }
  return out;
}

// ------------------------------------------------------------------ match, history and the delayed timeline
let sim = null, kits = ['#888', '#888'], pals = [REF_PAL, REF_PAL];
const STEP = 0.04, DELAY = 1.8;   // the view runs 1.8 s behind the engine: room for full wind-ups and approaches
let camT = 0, speed = 2, userPaused = false, simT = 0, viewT = 0, hold = 0, wallT = 0, matchSerial = 0;
let snaps = [];            // one per engine step: ball, carrier, tackled, score and clock
const uiq = [];            // view-time events: play-by-play, flashes, pauses, crowd and scoreboard
const motions = [];        // scheduled and running motion instances
const motionStats = {};    // how often each motion played (debug)
let stepLogs = [];
const pbp = el('pbp');
function report(s, msg) { stepLogs.push(msg); }
function chooseKits() {
  const h = matchup[0].kit, a = matchup[1].kit;
  const home = h[0]; let away = a[0];
  if (gap(home, away) < 140) away = a.find((c) => gap(c, home) >= 140) || (gap(home, '#f2f2ee') > gap(home, '#151515') ? '#f2f2ee' : '#151515');
  return [home, away];
}
const allPeople = () => sim.players.concat(sim.bench);
const byName = (n) => allPeople().find((p) => p.name === n) || null;
function pushHistory() {
  const b = sim.ball(), c = sim.ballCarrier();
  snaps.push({ t: simT, bx: b.x, by: b.y, bz: b.z ?? 0.31, carrier: c, hand: c && c.carryHand > 0 ? 'R' : 'L', tackled: sim.tackled, score: sim.score.slice(), time: sim.time, half: sim.half, ot: sim.overtime });
  for (const p of allPeople().concat([sim.referee])) {
    const h = p.__h || (p.__h = []);
    h.push({ t: simT, x: p.x, y: p.y, jr: p.jersey, ht: p.height || 71, bl: Math.max(p.blocked || 0, p.screened || 0), sc: p.scrambleTime > 0 ? p.scramblePose : null, nm: p.name });
    if (h.length > 120) h.splice(0, h.length - 120);
  }
  if (snaps.length > 160) snaps.splice(0, snaps.length - 160);
}
function snapAt(T) { let i = snaps.length - 1; while (i > 0 && snaps[i].t > T) i--; return snaps[Math.max(0, i)]; }
function histAt(p, T) {
  const h = p.__h; if (!h || !h.length) return { x: p.x, y: p.y, vx: 0, vy: 0, e: null };
  let i = h.length - 1; while (i > 0 && h[i].t > T) i--;
  const a = h[i], b = h[Math.min(h.length - 1, i + 1)];
  const span = b.t - a.t, f = span > 0 ? clamp((T - a.t) / span, 0, 1) : 0;
  const jump = Math.hypot(b.x - a.x, b.y - a.y) > 2.5;
  const x = jump ? (f < 1 ? a.x : b.x) : a.x + (b.x - a.x) * f, y = jump ? (f < 1 ? a.y : b.y) : a.y + (b.y - a.y) * f;
  // velocity over the last few steps (yards per match second)
  const k = Math.max(0, i - 3), c = h[k], dtv = a.t - c.t;
  const vx = dtv > 0 && Math.hypot(a.x - c.x, a.y - c.y) < 3 ? (a.x - c.x) / dtv : 0, vy = dtv > 0 && Math.hypot(a.x - c.x, a.y - c.y) < 3 ? (a.y - c.y) / dtv : 0;
  return { x, y, vx, vy, e: a };
}
const W = (x, y, out = new THREE.Vector3()) => toWorld(x, y, out);
const yawOf = (dx, dz) => Math.atan2(dx, dz);
const vel = (p) => { const h = p.__h; if (!h || h.length < 4) return { x: 0, y: 0 }; const a = h[h.length - 1], c = h[h.length - 4], dt = a.t - c.t; return dt > 0 ? { x: (a.x - c.x) / dt, y: (a.y - c.y) / dt } : { x: 0, y: 0 }; };
const nearestOpp = (p, max = 3) => { let best = null, bd = max; for (const q of sim.players) if (q.team !== p.team) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; best = q; } } return best; };
const nearestMate = (p, max = 8) => { let best = null, bd = max; for (const q of sim.players) if (q !== p && q.team === p.team) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; best = q; } } return best; };
// direction variant for a carrier/defender pair: is the carrier running at the defender, away, or across?
function dirVariant(carrier, defender, allowSides = false) {
  const v = vel(carrier), sp = Math.hypot(v.x, v.y); if (!defender || sp < 0.8) return 'forward';
  const dx = defender.x - carrier.x, dy = defender.y - carrier.y, d = Math.hypot(dx, dy) || 1, c = (v.x * dx + v.y * dy) / (sp * d);
  if (c > 0.35) return 'forward'; if (c < -0.35 || !allowSides) return 'backward';
  return (v.x * dy - v.y * dx) > 0 ? 'left' : 'right';
}
// '' for a carrier slipping past to the side, '-forward' / '-backward' otherwise (the failed-tackle clip suffixes)
const sideSfx = (p, d) => { const v = dirVariant(p, d, true); return v === 'left' || v === 'right' ? '' : '-' + v; };
// reach direction for a catch relative to the catcher facing the incoming ball
function reachVariant(p, offset, from) {
  const fx = from.x - p.x, fy = from.y - p.y, fl = Math.hypot(fx, fy) || 1, ox = offset.x, oy = offset.y;
  const along = (ox * fx + oy * fy) / fl, side = (fx * oy - fy * ox) / fl;
  if (Math.abs(along) > Math.abs(side)) return along > 0 ? 'forward' : 'backward';
  return side > 0 ? 'right' : 'left';
}

// ------------------------------------------------------------------ motion scheduling
// A motion instance plays a library motion for its actors. Its transform maps motion space to the world so the
// anchor actor's motion position at the key frame (contact, catch, release, score) lands on that actor's engine
// position at the event, turned so the other actor (or the incoming ball) is in the same direction as in the clip.
let stepScheduled = new Map();
function schedule(id, actors, o = {}) {
  const def = LIB.get(id), key = KEYS[id]; if (!def || !key) return null;
  const roles = rolesOf(id), map = roles.map((r) => (actors[r] !== undefined ? actors[r] : null));
  const ai = o.anchor !== undefined ? roles.indexOf(o.anchor) : map.findIndex(Boolean);
  if (ai < 0 || !map[ai]) return null;
  // at least 0.9 s of approach before the key frame (the player runs their own track in, then joins the clip's)
  const tc = o.tc ?? key.tc, m0 = Math.max(0, tc - Math.max(o.lead ?? 0.45, Math.min(tc, 0.9))), m1 = o.tail === undefined || o.tail === null ? def.duration : Math.min(def.duration, tc + o.tail);
  const S = def.sample(tc), anchor = map[ai], la = S.players[ai].at, wa = o.at ? W(o.at.x, o.at.y) : W(anchor.x, anchor.y);
  let theta = 0;
  const bi = o.align !== undefined ? roles.indexOf(o.align) : -1;
  if (bi >= 0 && map[bi]) {
    const wb = W(map[bi].x, map[bi].y), lb = S.players[bi].at;
    if (Math.hypot(wb.x - wa.x, wb.z - wa.z) > 0.05) theta = yawOf(wb.x - wa.x, wb.z - wa.z) - yawOf(lb[0] - la[0], lb[2] - la[2]);
  } else if (o.toward) {                                         // a world point (yards) the anchor should face, matched to a clip point
    const wt = W(o.toward.x, o.toward.y), lp = o.towardLocal || null;
    const lyaw = lp ? yawOf(lp[0] - la[0], lp[2] - la[2]) : S.players[ai].yaw;
    theta = yawOf(wt.x - wa.x, wt.z - wa.z) - lyaw;
  } else if (o.facing !== undefined) theta = o.facing - S.players[ai].yaw;
  if (o.theta !== undefined) theta = o.theta;
  const xq = new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, theta);
  const xo = wa.clone().sub(_v.set(la[0], 0, la[2]).applyQuaternion(xq)); xo.y = 0;
  const inst = { id, def, map, xf: { q: xq, o: xo }, tc, m0, m1, startT: simT - (tc - m0), tau: m0, started: false, done: false, serial: matchSerial,
    ball: o.ball || null, holder: o.holder !== undefined ? roles.indexOf(o.holder) : -1, cacheTau: -1, cacheS: null,
    paths: o.paths ? roles.map((r) => o.paths[r] || null) : null, avs: null, rate: o.rate || 1, meetW: o.meet ? W(o.meet.x, o.meet.y).setY(Math.max(BALL_R, (o.meet.z ?? 1) * YD)) : null };
  if (o.meet && S.ball) {                                   // shift (≤ 1 m) so the clip ball at the key frame sits on the match ball
    const cb = _v.fromArray(S.ball).applyQuaternion(xq).add(xo), mb = W(o.meet.x, o.meet.y), dx = mb.x - cb.x, dz = mb.z - cb.z, d = Math.hypot(dx, dz), k = d > 1 ? 1 / d : 1;
    xo.x += dx * k; xo.z += dz * k;
  }
  for (const a of map) if (a) { const prev = stepScheduled.get(a); if (prev && prev !== inst && !prev.started) prev.done = true; stepScheduled.set(a, inst); }
  motions.push(inst); return inst;
}
function instSample(inst) { if (inst.cacheTau !== inst.tau) { inst.cacheS = inst.def.sample(inst.tau); inst.cacheTau = inst.tau; } return inst.cacheS; }

// ------------------------------------------------------------------ engine events → motions
const ctx = new Map(); const C = (p) => { let c = ctx.get(p); if (!c) ctx.set(p, (c = {})); return c; };
const recent = (rec, t, w) => rec && simT - rec.t <= w;
let prevCarrier = null, lastPass = null, blockCool = new Map();
function onLog(msg) {
  let m;
  const N = (s) => byName(s.trim());
  if ((m = msg.match(/^(.+) lands a big hit on (.+?) at the catch · incomplete$/))) { const d = N(m[1]), q = N(m[2]); if (d && q) schedule(pickOf(['drop-contested-deflection-stand', 'drop-contested-catch-stand']), { Receiver: q, Defender: d }, { anchor: 'Receiver', align: 'Defender', lead: 0.45, tail: 1.6 }); return; }
  if ((m = msg.match(/^(.+) lands a big hit on (.+)$/))) { const d = N(m[1]), p = N(m[2]); if (p) C(p).bigHit = { d, t: simT }; return; }
  if ((m = msg.match(/^(.+) lunges to stop (.+) at the spot$/))) { const d = N(m[1]), p = N(m[2]); if (p) C(p).lunge = { d, t: simT }; return; }
  if ((m = msg.match(/^(.+) grabs for (.+) to wait for help$/))) { const d = N(m[1]), p = N(m[2]); if (p && d) { C(p).grab = { d, t: simT }; schedule('grab-tackle', { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.45, tail: 2.6, ball: 'hand', holder: 'Carrier' }); } return; }
  if ((m = msg.match(/^(.+) joins (.+) to finish the tackle$/))) {
    const h = N(m[1]), d = N(m[2]); const p = [...ctx.entries()].find(([, c]) => c.grab && c.grab.d === d)?.[0];
    if (h && d && p) schedule(pickOf(['group-leg-wrap', 'group-shoulder-wrap']) + '-' + (dirVariant(p, d) === 'backward' ? 'backward' : 'forward'), { 'Lead defender': d, Carrier: p, 'Assist defender': h }, { anchor: 'Carrier', align: 'Lead defender', lead: 0.5, ball: 'hand', holder: 'Carrier' });
    return;
  }
  if ((m = msg.match(/^(.+) breaks free before help arrives$/))) { const p = N(m[1]), d = p && C(p).grab?.d; if (p && d) schedule(d.ratings[5] >= 70 && Math.random() < 0.5 ? 'failed-strip-tackle' + sideSfx(p, d) : 'failed-grab-escape-' + dirVariant(p, d, true), { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.35, tail: 1.6, ball: 'hand', holder: 'Carrier' }); return; }
  if ((m = msg.match(/^(.+?) stops (.+?)( in the center zone)?( · turnover| · quadrant restart)?$/))) {
    const d = N(m[1]), p = N(m[2]); if (!d || !p) return; const c = C(p);
    let id = pickOf(['tackle', 'tackle', 'grab-to-tackle', 'lunge-tackle']);
    if (recent(c.bigHit, simT, 0.3)) id = 'big-hit'; else if (recent(c.lunge, simT, 0.3)) id = 'lunge-tackle';
    else if (recent(c.grab, simT, 5)) return;                                // the grab motion is already playing
    else if (recent(c.pile, simT, 6)) id = (d.weight || 0) - (p.weight || 0) > 15 ? 'grab-to-big-hit' : d.ratings[10] > p.ratings[2] + 5 ? 'grab-to-lunge' : 'grab-to-tackle';
    schedule(id, { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.45, ball: 'hand', holder: 'Carrier' }); return;
  }
  if ((m = msg.match(/^(.+) wraps up (.+) · pile drive$/))) {
    const d = N(m[1]), p = N(m[2]); if (!d || !p) return; C(p).pile = { d, t: simT };
    const v = vel(p), toRing = (25 - p.x) * v.x + (17 - p.y) * v.y;
    schedule(pickOf(['grab-drive', 'drive']) + (toRing >= 0 ? '-forward' : '-backward'), { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.4, ball: 'hand', holder: 'Carrier' }); return;
  }
  if ((m = msg.match(/^(.+) powers free of the pile$/))) { const p = N(m[1]), d = p && C(p).pile?.d; if (p && d) schedule(pickOf(['failed-grab-escape', 'failed-grab-escape-forward']), { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.3, tail: 1.6, ball: 'hand', holder: 'Carrier' }); return; }
  if ((m = msg.match(/^(.+) loses the ball inside the pile · ball loose$/))) { const p = N(m[1]), d = p && (C(p).pile?.d || nearestOpp(p)); if (p && d) schedule('fumble-backward-side-strip', { Carrier: p, Defender: d }, { anchor: 'Carrier', align: 'Defender', lead: 0.4, tail: 1.6, ball: 'pre', holder: 'Carrier' }); return; }
  if ((m = msg.match(/^(.+) strips (.+) · ball ripped free$/))) { const d = N(m[1]), p = N(m[2]); if (d && p) schedule(dirVariant(p, d, true) === 'forward' ? 'fumble-forward-high-strip' : 'fumble-backward-side-strip', { Carrier: p, Defender: d }, { anchor: 'Carrier', align: 'Defender', lead: 0.4, tail: 1.6, ball: 'pre', holder: 'Carrier' }); return; }
  if ((m = msg.match(/^(.+) fumbles on (contact|the hit · ball loose)$/))) { const p = N(m[1]), d = p && (C(p).bigHit?.d || nearestOpp(p)); if (p && d) schedule(dirVariant(p, d) === 'forward' ? 'fumble-forward' : 'fumble-backward', { Carrier: p, Defender: d }, { anchor: 'Carrier', align: 'Defender', lead: 0.4, tail: 1.6, ball: 'pre', holder: 'Carrier' }); return; }
  if ((m = msg.match(/^(.+) breaks the tackle$/))) {
    const p = N(m[1]); if (!p) return; const c = C(p), d = (recent(c.bigHit, simT, 0.3) && c.bigHit.d) || (recent(c.lunge, simT, 0.3) && c.lunge.d) || nearestOpp(p, 3); if (!d) return;
    const dv = dirVariant(p, d, true), side = dv === 'left' || dv === 'right', fb = dv === 'backward' ? 'backward' : 'forward', sfx = side ? '' : '-' + fb;
    const id = recent(c.bigHit, simT, 0.3) ? (side ? 'failed-big-hit-evade' : pickOf(['failed-big-hit-contact-' + fb, 'failed-big-hit-evade-' + fb]))
      : recent(c.lunge, simT, 0.3) ? 'failed-lunge-whiff' + sfx : (d.ratings[5] >= 70 && Math.random() < 0.6 ? 'failed-strip-tackle' : 'failed-grab-whiff') + sfx;
    schedule(id, { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.35, tail: 1.6, ball: 'hand', holder: 'Carrier' }); return;
  }
  if ((m = msg.match(/^(.+) runs through (.+)$/))) { const p = N(m[1]), d = N(m[2]); if (p && d) schedule('failed-big-hit-contact-forward', { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.35, tail: 1.6, ball: 'hand', holder: 'Carrier' }); return; }
  if ((m = msg.match(/^(.+) stays up through the lunge$/))) { const p = N(m[1]), d = p && (C(p).lunge?.d || nearestOpp(p)); if (p && d) schedule('failed-lunge-whiff' + sideSfx(p, d), { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.35, tail: 1.6, ball: 'hand', holder: 'Carrier' }); return; }
  if ((m = msg.match(/^(.+) slips the grab$/))) { const p = N(m[1]), d = p && (C(p).grab?.d || nearestOpp(p)); if (p && d) schedule('failed-grab-escape-' + dirVariant(p, d, true), { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.35, tail: 1.6, ball: 'hand', holder: 'Carrier' }); return; }
  if ((m = msg.match(/^(.+) jukes past (.+)$/))) { const p = N(m[1]), d = N(m[2]); if (p && d) schedule('failed-big-hit-evade' + sideSfx(p, d), { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.35, tail: 1.5, ball: 'hand', holder: 'Carrier' }); return; }
  if ((m = msg.match(/^(.+) is pushed out of bounds(?: off the ball)?(?: from the pile)? by (.+?)(?: · turnover)?$/))) { const p = N(m[1]), d = N(m[2]); if (p && d) schedule('drive-backward', { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.35, tail: 2.2 }); return; }
  if ((m = msg.match(/^(.+) blocks (.+) out of the lane$/))) { const a = N(m[1]), b = N(m[2]); if (a && b) schedule('block-drive-back', { Blocker: a, Defender: b }, { anchor: 'Blocker', align: 'Defender', lead: 0.4, tail: null, rate: 0.7 }); return; }
  if ((m = msg.match(/^(.+) slips (.+)’s block$/))) { const help = N(m[1]), a = N(m[2]); if (a && help) schedule('block-shed', { Blocker: a, Defender: help }, { anchor: 'Defender', align: 'Blocker', lead: 0.4, tail: null, rate: 0.7 }); return; }
  if ((m = msg.match(/^(.+?) (?:hands off to|makes a last-step handoff to|slips a hidden handoff to) (.+)$/))) { const p = N(m[1]), r = N(m[2]); if (p && r) { schedule('handoff', { Passer: p, Runner: r }, { anchor: 'Passer', align: 'Runner', lead: 0.55, tail: 1.2, ball: 'all', holder: 'Passer' }); C(r).handoff = simT; } return; }
  if ((m = msg.match(/^(.+) jumps the route but cannot hold the interception$/))) { onDrop(N(m[1])); return; }
  if ((m = msg.match(/^(.+) cannot hold the contested interception · ball live$/))) { onDrop(N(m[1]), true); return; }   // gamble: both hands on it, then it is gone
  if (msg === 'Incomplete · ball skips on') { onMiss(lastPass && lastPass.target); return; }                                   // C1
  if ((m = msg.match(/^(.+) slips off the lead block$/))) { const d = N(m[1]), a = d && nearestOpp(d, 2.6); if (d && a && !stepScheduled.has(d)) schedule('block-shed', { Blocker: a, Defender: d }, { anchor: 'Defender', align: 'Blocker', lead: 0.4, tail: null, rate: 0.85 }); return; }   // C2
  if ((m = msg.match(/^(.+) holds up (.+) · waiting for help$/))) { const d = N(m[1]), p = N(m[2]); if (p && d) { C(p).grab = { d, t: simT }; schedule('grab-tackle', { Defender: d, Carrier: p }, { anchor: 'Carrier', align: 'Defender', lead: 0.45, tail: 2.6, ball: 'hand', holder: 'Carrier' }); } return; }   // C8
  if ((m = msg.match(/^(.+?) gives safely to (.+)$/))) { const p = N(m[1]), r = N(m[2]); if (p && r && Math.hypot(p.x - r.x, p.y - r.y) < 3) { schedule('handoff', { Passer: p, Runner: r }, { anchor: 'Passer', align: 'Runner', lead: 0.55, tail: 1.2, ball: 'all', holder: 'Passer' }); C(r).handoff = simT; } return; }   // C8
  if (msg === 'The ball is still loose under the scramble') { onPile(); return; }                                              // C7
  if ((m = msg.match(/^(.+?) cannot reach the airborne save · ball out$/))) { const k = N(m[1]), b = ballNow(); refSignal('point', b); if (k && Math.hypot(b.x - k.x, b.y - k.y) < 4) onSave(k, true, false); return; }   // C10
  if ((m = msg.match(/^Penalty · (.+?) (?:blocks in the back|carries|crosses|stays)/))) { const p = N(m[1]); refSignal('flag', p ? { x: p.x, y: p.y } : ballNow()); return; }   // C4
  if (/^(Loose ball out|Ball out of bounds|No-possession zone · ball out of bounds|Ball hits the referee)/.test(msg) || / · ball out$/.test(msg)) { refSignal('point', ballNow()); }   // C3 (falls through: saves still animate)
  if ((m = msg.match(/^(.+?) (intercepts in the passing lane|wins a contested interception|intercepts the pass)$/))) { onCatch(N(m[1]), 'intercepts', m[2]); return; }
  if ((m = msg.match(/^(.+?) (catches the airborne save|intercepts|secures it through contact|takes the pass)$/))) { onCatch(N(m[1]), m[2]); return; }
  if ((m = msg.match(/^(.+) cannot hold it · through the hands$/))) { onDrop(N(m[1])); return; }
  if ((m = msg.match(/^(.+) drops it off the body · ball live$/))) { onDrop(N(m[1])); return; }
  if ((m = msg.match(/^(.+?) (?:tips the pass|bats down the pass) · ball live$/)) || (m = msg.match(/^(.+) tips the pass out of the crowd$/)) || (m = msg.match(/^(.+) gets a hand on the long pass$/))) { onTip(N(m[1])); return; }
  if ((m = msg.match(/^(.+) gets a hand up on the release$/))) { const d = N(m[1]); if (d && !stepScheduled.has(d)) schedule('pass-tip-upward', { Defender: d }, { anchor: 'Defender', toward: lastPass?.from || prevCarrier, lead: 0.4, tail: 0.9 }); return; }
  if ((m = msg.match(/^(.+) reads the long pass and jumps the route$/))) { const d = N(m[1]); if (d) C(d).gamble = { t: simT }; return; }
  if ((m = msg.match(/^(.+?) (?:misses the jump|cannot get there) · caught out of position$/))) { const d = N(m[1]); if (d) schedule('gamble-dive-incomplete', { Defender: d, 'Intended receiver': lastPass?.target || null }, { anchor: 'Defender', toward: ballNow(), lead: 0.55, tail: 1.6 }); return; }
  if ((m = msg.match(/^(.+?) (reaches|dives) over the line and saves it (?:back in bounds|toward the blue)$/))) { onSave(N(m[1]), m[2] === 'dives', true); return; }
  if ((m = msg.match(/^(.+?) misses the airborne save · ball out$/))) { onSave(N(m[1]), true, false); return; }
  if ((m = msg.match(/^Substitution · .+? #\S+ (.+?) replaces #\S+ (.+?) \((.+)\)$/))) { onSub(N(m[1]), N(m[2])); return; }
  if ((m = msg.match(/^(.+?) recovers the (.+?)( · won the scramble)?$/))) { onRecover(N(m[1]), !!m[3]); return; }
}
const ballNow = () => { const b = sim.ball(); return { x: b.x, y: b.y, z: b.z ?? 0.3 }; };
// the ball one step before a touch: still in flight (by the time a catch or drop is narrated it is in hand or on the grass)
const preBall = () => { const s = snaps[Math.max(0, snaps.length - 2)]; return { x: s.bx, y: s.by, z: s.bz }; };
function catchFacing(q) { if (pendingPasses.length) return pendingPasses[pendingPasses.length - 1].from; return lastPass && lastPass.from ? lastPass.from : prevCarrier || { x: 25, y: 17 }; }
function onCatch(q, how, detail) {
  if (!q) return;
  const b = preBall(), from = catchFacing(q), off = q.carryOffset || { x: 0, y: 0 }, reach = Math.hypot(off.x, off.y), z = b.z;
  const opp = nearestOpp(q, 2.2), contested = how === 'secures it through contact' || detail === 'wins a contested interception' || !!opp, dir = reachVariant(q, off, from);
  let id, roles;
  if (how === 'intercepts') {
    const target = lastPass?.target && lastPass.target !== q && Math.hypot(lastPass.target.x - q.x, lastPass.target.y - q.y) < 4 ? lastPass.target : null;
    if (recent(C(q).gamble, simT, 3)) id = 'gamble-dive-interception';
    else if (reach > 1.15 || Math.hypot(b.x - q.x, b.y - q.y) > (detail === 'intercepts in the passing lane' ? 0.75 : 0.95)) id = (Math.random() < 0.5 ? 'one-handed-' : '') + 'diving-interception' + (dir === 'left' || dir === 'right' ? '-' + dir : '');
    else if (z > 2.2 || (contested && z > 1.6)) id = dir === 'backward' ? pickOf(['backward-jumping-interception', 'one-handed-backward-jumping-interception']) : pickOf(['jumping-interception', 'one-handed-jumping-interception']);
    else id = pickOf(['interception', 'one-handed-interception']);
    roles = { Defender: q, 'Intended receiver': target };
    schedule(id, roles, { anchor: 'Defender', toward: from, towardLocal: null, lead: KEYS[id].tc, tail: 1.3, ball: 'post', meet: b, holder: 'Defender' });
    return;
  }
  const bounce = lastPass && (lastPass.type === 'bounce-pass');
  const v = vel(q), sp = Math.hypot(v.x, v.y), away = sp > 0.8 && (v.x * (q.x - from.x) + v.y * (q.y - from.y)) >= 0;
  let o = { anchor: 'Receiver', toward: from, towardLocal: null };
  if (bounce) id = z < 1.15 ? 'catch-short-hop-low' : 'catch-short-hop-high';
  else if (contested && reach <= 1.15 && z > 1.2 && away && Math.random() < 0.5) {
    // over the shoulder, in traffic, running away from the thrower: the clip's receiver runs on with the ball arriving from behind
    id = 'highlight-contested-catch';
    const la = LIB.get(id).sample(1.0).players[0].at;
    o = { anchor: 'Receiver', toward: from, towardLocal: [la[0] - 1, 0, la[2]], tc: 1.0 };
  }
  else if (contested) id = reach > 1.15 ? 'contested-dive-' + dir : dir === 'backward' ? 'contested-backward-one-handed-catch' : 'contested-catch';
  else if (reach > 1.15) id = 'catch-dive-' + dir;
  else if (z > 2.2) id = pickOf(['jumping-one-hand-overhead-catch', 'jumping-two-hand-overhead-catch']);
  else if (z < 0.85) id = 'one-handed-catch-low';
  else id = 'one-handed-catch';
  roles = { Receiver: q, Defender: contested ? opp : null };
  schedule(id, roles, { ...o, lead: Math.min(1.2, o.tc ?? KEYS[id].tc), tail: /dive/.test(id) ? 1.6 : 1.3, ball: 'post', meet: b, holder: 'Receiver' });
}
// the drop clips share their seven reach variants: stand, jump, jump back, and a dive to each side
function dropSuffix(q, b, from) {
  const dist = Math.hypot(b.x - q.x, b.y - q.y), dir = reachVariant(q, { x: b.x - q.x, y: b.y - q.y }, from);
  return dist > 0.8 ? 'dive-' + dir : b.z > 1.9 ? (dir === 'backward' ? 'jump-backward' : 'jump') : 'stand';
}
const offenseTeam = () => (lastPass && lastPass.thrower ? lastPass.thrower.team : prevCarrier ? prevCarrier.team : -1);
function onDrop(q, contestedPick = false) {
  if (!q || stepScheduled.has(q)) return;
  const b = preBall(), from = catchFacing(q), sfx = dropSuffix(q, b, from);
  if (q.team !== offenseTeam()) {
    // a defender who gets both hands to it and cannot hold the interception
    let target = lastPass?.target && lastPass.target.team !== q.team && Math.hypot(lastPass.target.x - q.x, lastPass.target.y - q.y) < 2.4 ? lastPass.target : null;
    if (!target && contestedPick) target = nearestOpp(q, 2.6);
    const id = recent(C(q).gamble, simT, 3) ? 'drop-gamble-interception-' + sfx : target ? 'drop-contested-interception-' + sfx : 'drop-interception-' + sfx;
    schedule(id, { Defender: q, Receiver: target }, { anchor: 'Defender', toward: from, lead: 0.5, tail: 1.3 });
    return;
  }
  const opp = nearestOpp(q, 1.6);
  const id = lastPass && lastPass.type === 'bounce-pass' && !opp ? (b.z < 0.9 ? 'drop-catch-short-hop-low' : 'drop-catch-short-hop-high') : (opp ? 'drop-contested-catch-' : 'drop-catch-') + sfx;
  schedule(id, { Receiver: q, Defender: opp }, { anchor: 'Receiver', toward: from, lead: 0.5, tail: 1.3 });
}
function onTip(d) {
  if (!d || stepScheduled.has(d)) return;
  const b = preBall(), dist = Math.hypot(b.x - d.x, b.y - d.y), from = lastPass?.from || prevCarrier || { x: 25, y: 17 };
  const target = lastPass?.target && lastPass.target.team !== d.team && Math.hypot(lastPass.target.x - d.x, lastPass.target.y - d.y) < 4 ? lastPass.target : null;
  const tight = target && Math.hypot(target.x - d.x, target.y - d.y) < 1.6;
  const side = reachVariant(d, { x: b.x - d.x, y: b.y - d.y }, from);
  // a fast throw (a line drive or a long lob) leaves the hand still flying: the errant tips
  const errant = lastPass && (lastPass.type === 'line-drive' || lastPass.dist > 12) && Math.random() < 0.55;
  let id, o = { anchor: 'Defender', toward: from, lead: 0.45, tail: 0.9 };
  if (recent(C(d).gamble, simT, 3)) id = 'drop-gamble-deflection-' + dropSuffix(d, b, from);       // jumped the route, got a hand on it
  else if (tight) { id = pickOf(['contested-catch-deflection', 'drop-contested-deflection-' + dropSuffix(d, b, from)]); o = { anchor: 'Defender', align: 'Receiver', lead: 0.45, tail: 1.0 }; }
  else if (dist > 1.0) id = errant ? 'diving-tip-errant' : 'diving-tip' + (side === 'left' || side === 'right' || side === 'backward' ? '-' + side : '');
  else id = errant ? 'pass-tip-errant' : pickOf(['pass-tip', 'pass-tip-left', 'pass-tip-right', 'pass-tip-upward', 'pass-tip-backward']);
  schedule(id, { Defender: d, Receiver: target }, o);
}
// C1: a pass nobody reaches: the intended receiver stretches for it and comes up empty
function onMiss(q) {
  if (!q || stepScheduled.has(q)) return;
  const b = preBall(), d = Math.hypot(b.x - q.x, b.y - q.y); if (d > 3.5) return;
  const from = catchFacing(q), id = 'drop-catch-' + (d > 0.8 ? 'dive-' + reachVariant(q, { x: b.x - q.x, y: b.y - q.y }, from) : b.z > 1.9 ? 'jump' : 'stand');
  schedule(id, { Receiver: q }, { anchor: 'Receiver', toward: from, lead: 0.5, tail: 1.3 });
}
// C7: bodies on the ball: the two nearest players from each side dive in
let pileCool = -9;
function onPile() {
  if (simT - pileCool < 3) return; const b = ballNow(); let a = null, c = null, da = 3, dc = 3;
  for (const p of sim.players) { const d = Math.hypot(p.x - b.x, p.y - b.y); if (stepScheduled.has(p)) continue; if (p.team === 0 && d < da) { da = d; a = p; } if (p.team === 1 && d < dc) { dc = d; c = p; } }
  if (!a || !c) return; pileCool = simT;
  schedule(Math.random() < 0.5 ? 'scramble-dive-left' : 'scramble-dive-right', { 'First diver': da < dc ? a : c, 'Second diver': da < dc ? c : a }, { anchor: 'First diver', toward: b, lead: 0.6, tail: 1.0 });
}
// C3, C4 and scores: the referee signals (procedural arm poses: the library has no referee clips)
const refSigs = [];
function refSignal(kind, at) { refSigs.push({ kind, at: at ? { x: at.x, y: at.y } : null, t: simT, dur: kind === 'flag' ? 2.6 : 2.0 }); }
const REF_POSE = {
  score: { upperArmL: [-0.2, 0, -2.75], forearmL: [0, 0, 0], upperArmR: [-0.2, 0, 2.75], forearmR: [0, 0, 0] },
  flag: { upperArmR: [0, 0, 2.95], forearmR: [0, 0, 0], upperArmL: [0, 0, -0.25], forearmL: [-0.2, 0, 0] },
  point: { upperArmR: [-1.55, 0, 0.12], forearmR: [0, 0, 0], handR: [0, 0, 0], upperArmL: [0, 0, -0.2], forearmL: [-0.2, 0, 0] },
};
let flagMesh = null;
// boundary saves: a hand save at the sideline (a leap for a high ball), or a dive over the line
function onSave(p, diving, saved) {
  if (!p || stepScheduled.has(p)) return;
  const b = ballNow(), inward = b.y < 0 ? 1 : b.y > 34 ? -1 : p.y < 17 ? 1 : -1, v = vel(p);
  const id = !diving ? (b.z > 1.6 ? 'nba-sideline-save' : 'one-handed-save') : Math.abs(v.x) > Math.abs(v.y) * 1.2 ? 'diving-save-back' : 'diving-save';
  const la = LIB.get(id).sample(KEYS[id].tc).players[0].at;
  // the clip's saver runs out along +x; its field is behind them (-x)
  schedule(id, { Saver: p }, { anchor: 'Saver', toward: { x: p.x, y: p.y + inward * 5 }, towardLocal: [la[0] - 1, 0, la[2]], lead: 0.6, tail: 1.3, ball: saved ? 'touch' : null });
}
// a bench swap: the player coming off and the substitute pass each other and slap hands. Both follow their own
// engine paths (the clip gives the bodies, not the ground track); the athlete's avatar moves between slots with them.
function onSub(inn, leaving) {
  if (!inn || !leaving || !leaving.bench || !inn.__h || inn.__h.length < 3) return;
  const pre = inn.__h[inn.__h.length - 2], seat = { x: leaving.x, y: leaving.y }, edge = { x: pre.x, y: pre.y };
  const gap = Math.hypot(edge.x - seat.x, edge.y - seat.y); if (gap > 7) return;      // only a swap at the bench
  if (Math.hypot(inn.x - seat.x, inn.y - seat.y) > 2) return;                           // forced through at a restart: everyone resets
  // dead ball, or the carrier standing on it waiting for the substitute: the unhurried swap
  const c = sim.ballCarrier(), cv = c ? vel(c) : null, dead = sim.stoppagePending || sim.penaltyPending || sim.tackled || (cv && Math.hypot(cv.x, cv.y) < 0.6);
  const id = dead ? 'stoppage-substitution' : 'running-substitution';
  const swapT = simT, meet = swapT + clamp(gap / 6, 0.25, 0.9), walk = meet - swapT + 0.95;
  const tw = (T) => clamp((T - swapT) / walk, 0, 1), ease = (f) => f * f * (3 - 2 * f);
  const paths = {
    A: (T) => (T < swapT ? histAt(leaving, T) : histAt(inn, T)),                       // the substitute: seated, then running on
    B: (T) => { if (T < swapT) return histAt(inn, T); const f = ease(tw(T)); return { x: edge.x + (seat.x - edge.x) * f, y: edge.y + (seat.y - edge.y) * f }; },
  };
  const dx = inn.hx !== undefined ? inn.hx - seat.x : 25 - seat.x, dy = inn.hy !== undefined ? inn.hy - seat.y : 17 - seat.y;
  const saveT = simT; simT = meet;                                                        // the slap is the key frame
  const inst = schedule(id, { A: leaving, B: inn }, { anchor: 'A', theta: Math.atan2(dx, dy) - Math.PI / 2, lead: 1.2, tail: 0.95, paths });
  simT = saveT;
  if (inst) inst.swap = { field: inn, bench: leaving };
}
// route cuts: an attacker away from the ball plants and changes direction at speed
const cutCool = new Map(); let lastCut = -9;
function busy(p, t0, t1) { for (const i of motions) if (!i.done && i.map.includes(p) && i.startT < t1 && i.startT + (i.m1 - i.m0) > t0) return true; return false; }
function detectCuts() {
  const c = sim.ballCarrier(); if (!c || simT - lastCut < 4) return;
  for (const p of sim.players) {
    if (p.team !== c.team || p === c || p.role === 'Anchor' || p.entering || p.subbing) continue;
    const h = p.__h; if (!h || h.length < 17) continue;
    const n = h.length, a = h[n - 1], b = h[n - 4], e = h[n - 13], f = h[n - 16];
    const v1x = (a.x - b.x) / (a.t - b.t), v1y = (a.y - b.y) / (a.t - b.t), v0x = (e.x - f.x) / (e.t - f.t), v0y = (e.y - f.y) / (e.t - f.t);
    const s1 = Math.hypot(v1x, v1y), s0 = Math.hypot(v0x, v0y); if (s1 < 2.2 || s0 < 2.2 || s1 > 9 || s0 > 9) continue;     // the clip's cut is at a jog
    const cos = (v1x * v0x + v1y * v0y) / (s1 * s0); if (cos > 0.77 || cos < -0.35) continue;   // 40° to ~110° in half a second
    const tc = h[n - 8].t; if ((cutCool.get(p) || -9) > tc - 5 || stepScheduled.has(p) || busy(p, tc - 0.6, tc + 1)) continue;
    cutCool.set(p, tc); lastCut = simT;
    const saveT = simT; simT = tc;
    let dfd = null; for (const q of sim.players) if (q.team !== p.team && Math.hypot(q.x - p.x, q.y - p.y) < 3 && Math.hypot(vel(q).x, vel(q).y) < 1 && !stepScheduled.has(q)) dfd = q;
    schedule('route-cut', { A: p, B: dfd }, { anchor: 'A', tc: 0.75, theta: Math.atan2(v1x, v1y) - 0.94, lead: 0.5, tail: 0.75, paths: { A: (T) => histAt(p, T), B: dfd ? (T) => histAt(dfd, T) : null } });
    simT = saveT;
    return;
  }
}
function onRecover(q, contested) {
  if (!q) return;
  const b = ballNow(), pb = preBall(), opp = nearestOpp(q, 2.6), v = vel(q), sp = Math.hypot(v.x, v.y);
  if (contested && opp) schedule(Math.random() < 0.5 ? 'scramble-dive-left' : 'scramble-dive-right', { 'First diver': q, 'Second diver': opp }, { anchor: 'First diver', toward: b, lead: 0.6, tail: 1.4, ball: 'post', holder: 'First diver' });
  else if (sp > 3) schedule(pb.z > 0.45 ? 'short-hop-recovery-high' : 'short-hop-recovery-low', { Recoverer: q }, { anchor: 'Recoverer', toward: b, lead: 0.5, tail: 1.0, ball: 'post', holder: 'Recoverer' });
  else schedule('dive-recovery', { Recoverer: q }, { anchor: 'Recoverer', toward: b, lead: 0.55, tail: 1.4, ball: 'post', holder: 'Recoverer' });
}
// passes are found from the ball itself: the carrier lets go and the ball flies. The throw is classified a few
// steps later from its flight (rise, distance, skips), still well before the view reaches the release.
const pendingPasses = [];
function detectPass(logs) {
  const c = sim.ballCarrier();
  if (prevCarrier && !c && !logs.some((s) => /fumble|strips|loses the ball|wild ball|saves it|airborne save/.test(s))) {
    const thrower = prevCarrier, b = ballNow();
    let target = null; for (const s of logs) if (s.includes(thrower.name)) for (const p of sim.players) if (p !== thrower && p.team === thrower.team && s.includes(p.name)) target = p;
    pendingPasses.push({ thrower, target, t: simT, from: { x: thrower.x, y: thrower.y }, z0: b.z, start: { x: b.x, y: b.y }, peak: b.z, ground: false });
  }
  for (let i = pendingPasses.length - 1; i >= 0; i--) {
    const pp = pendingPasses[i], b = ballNow(); pp.peak = Math.max(pp.peak, b.z); if (b.z < 0.45) pp.ground = true;
    if (simT - pp.t < 0.32 && sim.ballCarrier() === null) continue;
    pendingPasses.splice(i, 1);
    const tgt = pp.target || { x: b.x + (b.x - pp.start.x) * 3, y: b.y + (b.y - pp.start.y) * 3 };
    const dist = Math.hypot(tgt.x - pp.from.x, tgt.y - pp.from.y);
    const type = dist <= 4.5 ? 'underhand-pass' : pp.ground ? 'bounce-pass' : pp.peak - pp.z0 > 1.1 ? (dist > 12 ? 'lob' : 'standard-pass') : 'line-drive';
    lastPass = { from: pp.from, target: pp.target, thrower: pp.thrower, type, dist, t: pp.t };
    const saveT = simT; simT = pp.t;                    // schedule against the release time
    const lb = LIB.get(type).sample(KEYS[type].tc).players[1].at;
    const inst = schedule(type, { Thrower: pp.thrower }, { anchor: 'Thrower', at: pp.from, toward: tgt, towardLocal: lb, lead: KEYS[type].tc, tail: 1.2, ball: 'pre', holder: 'Thrower' });
    simT = saveT;
    if (inst) inst.startT = pp.t - (inst.tc - inst.m0);
  }
}
// blocks that the engine does not narrate: a defender is suddenly held up next to an attacker
function detectBlocks() {
  for (const q of sim.players) {
    const h = q.__h, now = Math.max(q.blocked || 0, q.screened || 0), was = h && h.length > 1 ? h[h.length - 2].bl : 0;
    if (now > 0.9 && was <= 0.05 && q !== sim.ballCarrier() && (blockCool.get(q) || -9) < simT - 6) {
      let a = null, bd = 1.6; for (const p of sim.players) if (p.team !== q.team && p !== sim.ballCarrier() && p.role === 'Anchor') { const d = Math.hypot(p.x - q.x, p.y - q.y); if (d < bd) { bd = d; a = p; } }
      if (a && !stepScheduled.has(a) && !stepScheduled.has(q)) { blockCool.set(q, simT); schedule('block', { Blocker: a, Defender: q }, { anchor: 'Blocker', align: 'Defender', lead: 0.35, tail: null, rate: 0.7 }); }
    }
  }
}
function onScore(team, pts) {
  refSignal('score', null);
  const hl = sim.highlights[sim.highlights.length - 1], name = hl && hl.player ? hl.player.replace(/^#\S+\s+/, '') : null;
  const scorer = (name && byName(name)) || prevCarrier; if (!scorer) return;
  const mate = nearestMate(scorer, 3.5), v = vel(scorer);
  const facing = Math.hypot(v.x, v.y) > 0.5 ? yawOf(W(scorer.x + v.x, scorer.y + v.y).x - W(scorer.x, scorer.y).x, W(scorer.x + v.x, scorer.y + v.y).z - W(scorer.x, scorer.y).z) : undefined;
  const pool = ['center-celebration', 'center-shuffle', 'center-flex', 'center-crowd', 'center-hop-point'].concat(mate ? ['center-high-five', 'center-high-five'] : []);
  schedule(pickOf(pool), { Scorer: scorer, Teammate: mate }, { anchor: 'Scorer', facing, lead: 1.0, ball: 'all', holder: 'Scorer' });
}

// ------------------------------------------------------------------ engine stepping
const counts = () => ({ score: sim.scoreEvents, tackle: sim.tackleEvents, pen: sim.penaltyEvents, stop: sim.stoppageEvents, half: !!sim.halftime, done: sim.done, sc: sim.score.slice() });
let lastCounts = null;
function engineStep() {
  stepLogs = []; stepScheduled = new Map();
  prevCarrier = sim.ballCarrier();
  sim.step(STEP); simT += STEP;
  pushHistory();
  const logs = stepLogs, t = simT;
  { let moved = 0, far = 0; for (const p of sim.players) { const h = p.__h; if (!h || h.length < 2) continue; const a = h[h.length - 2], b = h[h.length - 1], d = Math.hypot(b.x - a.x, b.y - a.y); if (d > 2.5) { moved++; far = Math.max(far, d); } }
    if (moved >= 4) uiq.push({ t, hold: clamp(far * YD / 5.2 - 1.2, 0, 2.2) }); }   // the engine's own 1.5 s restart pause covers the rest
  for (const msg of logs) { const n0 = motions.length; try { onLog(msg); } catch (e) { console.warn('motion mapping', msg, e); } if (window.__logTap) window.__logTap(msg, motions.length - n0); uiq.push({ t, log: msg }); }
  try { detectPass(logs); detectBlocks(); detectCuts(); } catch (e) { console.warn('motion mapping', e); }
  const c = counts();
  if (c.score !== lastCounts.score) {
    const team = c.sc[0] !== lastCounts.sc[0] ? 0 : 1, pts = c.sc[team] - lastCounts.sc[team];
    try { onScore(team, pts); } catch (e) { console.warn(e); }
    uiq.push({ t, score: { team, pts, sc: c.sc.slice() }, hold: 3.5 });
  } else if (c.pen !== lastCounts.pen) uiq.push({ t, cam: 'pen', hold: 3.5 });
  else if (c.stop !== lastCounts.stop) uiq.push({ t, cam: 'stop', hold: 3.5 });
  else if (c.tackle !== lastCounts.tackle) uiq.push({ t, cam: 'tackle', hold: 2, hit: Math.random() < 0.35 });
  if (c.half && !lastCounts.half) uiq.push({ t, flash: 'HALFTIME', hold: 4 });
  if (c.done && !lastCounts.done) uiq.push({ t, flash: 'FINAL', done: true });
  lastCounts = c;
}

// ------------------------------------------------------------------ match lifecycle
function newMatch(rebuild = true) {
  for (const a of avatars.values()) players.remove(a.group);
  avatars.clear(); motions.length = 0; uiq.length = 0; snaps = []; ctx.clear(); pendingPasses.length = 0; blockCool = new Map(); cutCool.clear(); lastCut = -9; refSigs.length = 0; pileCool = -9; if (flagMesh) flagMesh.visible = false;
  matchSerial++;
  sim = match(report, [], {});
  kits = chooseKits();
  const light = (c) => (gap(c, '#f2efe6') > 200 ? '#f2efe6' : '#1d1d1d');
  pals = [palette(kits[0], matchup[0].kit[1] || light(kits[0])), palette(kits[1], matchup[1].kit.find((k) => k !== kits[1]) || light(kits[1]))];
  geoCache.clear();
  simT = 0; viewT = 0; hold = 1.5; prevCarrier = null; lastPass = null; lastCounts = counts();
  pushHistory();
  if (rebuild) buildStadium();
  st.setScore(0, 0, clockText(snaps[0])); renderBug(snaps[0]);
}
function clockText(s) { const t = Math.max(0, Math.round(s.time)); return (s.ot ? 'OT ' : s.half === 1 ? '1ST ' : '2ND ') + String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); }
function renderBug(s) {
  el('bug').innerHTML = [0, 1].map((i) => `<div class="tm"><span class="sw" style="background:${kits[i]}"></span>${matchup[i].abbr}</div><div class="sc">${s.score[i]}</div>`).join('') + `<div class="clk">${clockText(s)}</div>`;
}

// ------------------------------------------------------------------ stadium
let st = null, toWorld = (x, y, out = new THREE.Vector3()) => out.set((x - 25) * YD, 0, (y - 17) * YD);
const ATT = [{ name: 'Abysmal', fill: 0.1 }, { name: 'Low', fill: 0.3 }, { name: 'Medium', fill: 0.6 }, { name: 'High', fill: 0.8 }, { name: 'Full', fill: 1 }];
let attLevel = 3;
let stadiumSeed = 7 + Math.floor(Math.random() * 500), tod = (new URLSearchParams(location.search).get('t')) || 'day', wx = 'clear';
function buildStadium() {
  if (st) st.dispose();
  const Hm = matchup[0], Aw = matchup[1];
  const light = (c) => (gap(c, '#f2efe6') > 200 ? '#f2efe6' : '#1d1d1d');
  st = generateStadium({
    seed: stadiumSeed, time: tod, weather: wx, quality: 'medium', crowd: ATT[attLevel].fill, fieldTexture: FIELD_IMG, centerCrest: (typeof CRESTS !== 'undefined' && CRESTS[Hm.id]) || null, venue: { ...DEFAULTS.venue, ...venue, ringRadius },
    home: { name: Hm.name, short: Hm.short, colors: [kits[0], Hm.kit[1] || light(kits[0]), light(kits[0])] },
    away: { name: Aw.name, short: Aw.short, colors: [kits[1], Aw.kit[1] || light(kits[1]), light(kits[1])] },
  }).install(scene, renderer);
  toWorld = st.venueToWorld;
  director.reset();
  if (st.setFeed) st.setFeed(fCam); fSnap = true;
  const i = st.info, LAY = { bowl: 'Bowl', horseshoe: 'Horseshoe', sides: 'Two-sided', single: 'One-stand ground', mixed: 'Community ground', patchwork: 'Old ground', urban: 'City ground' };
  const THM = { park: 'parkland', campus: 'campus', town: 'small town', city: 'city block', harbor: 'harbourside', hills: 'hill country' };
  const TER = { 'hillside seating': ' · hillside seats', 'on a slope': ' · cut into a hill' };
  el('venueTag').innerHTML = `${i.name}<small>${LAY[i.layout] || i.layout} · ${THM[i.theme] || i.theme}${TER[i.terrain] || ''} · ${i.capacity.toLocaleString()} seats</small>`;
}

// ------------------------------------------------------------------ camera rigs
const CAMS = { director: 'Director', broadcast: 'Broadcast', high: 'All-22', skycam: 'Skycam', runway: 'Runway', ring: 'Ring cam', chase: 'Chase', blimp: 'Blimp', free: 'Free' };
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), wantPos = new THREE.Vector3(), wantLook = new THREE.Vector3();
let camMode = 'director', camFov = 32, viewCarrier = null;
function attackDir(focus) { const c = viewCarrier; const x = c ? (c.x - 25) : focus.x; return x > 0 ? -1 : 1; }
function carrierInfo() { const c = viewCarrier; if (!c) return null; const a = avatars.get(c); return a ? { p: c, pos: a.group.position, yaw: a.yaw } : null; }
function rigFor(name, B) {
  const info = st.info.outline, Lh = 50 * YD / 2, Wh = 34 * YD / 2, a = attackDir(B), ci = carrierInfo();
  switch (name) {
    case 'broadcast': return { pos: [clamp(B.x * 0.72, -14, 14), 12.5, info.bz - 1.5], look: [B.x * 0.92, 0.8, B.z * 0.5], fov: 34 };
    case 'high': return { pos: [B.x * 0.25, 34, info.bz - 3], look: [B.x * 0.2, 0, -2], fov: 44 };
    case 'skycam': return { pos: [B.x - a * 10, 8.5, B.z + 5.5], look: [B.x + a * 5, 0.6, B.z * 0.7], fov: 42 };
    case 'runway': return { pos: [-a * (Lh + 4.5), 3.4, clamp(B.z * 0.35, -6, 6)], look: [B.x * 0.55, 1.0, B.z * 0.6], fov: 34 };
    case 'ring': return { pos: [-a * 4, 1.6, Wh + 2.6], look: [B.x * 0.5, 1.1, B.z * 0.4], fov: 30 };
    case 'chase': {
      if (ci) { const hx = Math.sin(ci.yaw), hz = Math.cos(ci.yaw); return { pos: [ci.pos.x - hx * 5.5, 2.6, ci.pos.z - hz * 5.5], look: [ci.pos.x + hx * 6, 1.0, ci.pos.z + hz * 6], fov: 46 }; }
      return { pos: [B.x - a * 6, 2.6, B.z + 3], look: [B.x + a * 4, 0.8, B.z], fov: 46 };
    }
    case 'blimp': return { pos: [0, 75, 52], look: [0, 0, 0], fov: 30 };
    default: return { pos: [0, 30, 40], look: [0, 0, 0], fov: 40 };
  }
}
// The director cuts like a live producer: wide coverage by default, tighter cameras for the moments.
const director = {
  cam: 'broadcast', until: 0, nextAlt: 10, reset() { this.cam = 'broadcast'; this.until = 0; this.nextAlt = 10; },
  cut(name, hold2) { if (name !== this.cam) { this.cam = name; fSnap = true; if (camMode === 'director') snap = true; } this.until = camT + hold2; },
  event(kind) {
    if (kind === 'score') { this.cut('ring', 3.2); this.queue = { name: Math.random() < 0.3 ? 'high' : Math.random() < 0.5 ? 'skycam' : 'broadcast', hold: 3 }; }
    else if (kind === 'tackle' && Math.random() < 0.45) this.cut('chase', 2.2);
    else if (kind === 'pen' || kind === 'stop') this.cut(Math.random() < 0.4 ? 'high' : 'broadcast', 3);
  },
  update(B) {
    if (userPaused || camT < this.until) return this.cam;
    if (this.queue) { const q = this.queue; this.queue = null; this.cut(q.name, q.hold); return this.cam; }
    const c = viewCarrier, inAir = !c && B.y > 2.4;
    const nearRing = c && Math.abs(c.x - 25) < 8 && Math.abs(c.y - 17) < 6;
    // a ball in the air: only a tight camera needs to widen, and only sometimes to the All-22 (one decision per flight)
    if (!inAir) this.airPick = null;
    else { if (this.airPick === null || this.airPick === undefined) this.airPick = this.cam === 'ring' || this.cam === 'runway' || this.cam === 'chase' ? (Math.random() < 0.4 ? 'high' : 'broadcast') : this.cam;
      if (this.airPick !== this.cam) this.cut(this.airPick, 1.2); return this.cam; }
    if (nearRing && this.cam !== 'ring' && this.cam !== 'runway') { this.cut(Math.random() < 0.55 ? 'runway' : 'ring', 3.5); return this.cam; }
    if (camT > this.nextAlt) { this.nextAlt = camT + 9 + Math.random() * 8; this.cut(this.cam === 'broadcast' ? (Math.random() < 0.75 ? 'skycam' : 'high') : 'broadcast', 4); return this.cam; }
    if (!nearRing && (this.cam === 'ring' || this.cam === 'runway')) this.cut('broadcast', 3);
    return this.cam;
  },
};
let snap = true;
// The director's feed: a second camera that always follows the director's cuts, whatever the viewer is watching.
// The stadium's jumbotron and split scoreboards show it live.
const fCam = new THREE.PerspectiveCamera(34, 16 / 9, 0.3, 3000), fPos = new THREE.Vector3(), fLook = new THREE.Vector3(), fWant = new THREE.Vector3();
let fSnap = true, fFov = 34;
function updateFeed(dtReal, B, name) {
  const r = rigFor(name, B), k = fSnap ? 1 : 1 - Math.exp(-dtReal * (name === 'chase' || name === 'skycam' ? 3 : 2.2));
  fPos.lerp(fWant.set(...r.pos), k); fLook.lerp(fWant.set(...r.look), fSnap ? 1 : 1 - Math.exp(-dtReal * 4));
  fFov = fSnap ? r.fov : lerp(fFov, r.fov, k); fSnap = false;
  fCam.position.copy(fPos); fCam.lookAt(fLook); if (Math.abs(fCam.fov - fFov) > 0.01) { fCam.fov = fFov; fCam.updateProjectionMatrix(); }
}
function updateCamera(dtReal, B) {
  const dname = director.update(B);
  updateFeed(dtReal, B, dname);
  if (camMode === 'free') { orbit.update(); el('camName').textContent = 'Free camera'; return; }
  const name = camMode === 'director' ? dname : camMode;
  if (userPaused && !snap) return;                         // paused: hold the shot (a camera button still cuts)
  const r = rigFor(name, B);
  wantPos.set(...r.pos); wantLook.set(...r.look);
  const k = snap ? 1 : 1 - Math.exp(-dtReal * (name === 'chase' || name === 'skycam' ? 3 : 2.2));
  camPos.lerp(wantPos, k); camLook.lerp(wantLook, snap ? 1 : 1 - Math.exp(-dtReal * 4));
  camFov = snap ? r.fov : lerp(camFov, r.fov, k);
  snap = false;
  camera.position.copy(camPos); camera.lookAt(camLook);
  if (Math.abs(camera.fov - camFov) > 0.01) { camera.fov = camFov; camera.updateProjectionMatrix(); }
  el('camName').textContent = (camMode === 'director' ? 'Director · ' : '') + CAMS[name];
}

// ------------------------------------------------------------------ UI
el('cams').insertAdjacentHTML('beforeend', Object.entries(CAMS).map(([k, v]) => `<button data-cam="${k}" aria-pressed="${k === camMode}">${v}</button>`).join(''));
el('cams').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cam]'); if (!b) return;
  camMode = b.dataset.cam; snap = true;
  el('cams').querySelectorAll('[data-cam]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  orbit.enabled = camMode === 'free';
  if (camMode === 'free') { orbit.target.copy(camLook); }
});
el('speeds').insertAdjacentHTML('beforeend', [1, 2, 4, 8].map((s) => `<button data-s="${s}" aria-pressed="${s === speed}">${s}×</button>`).join(''));
el('speeds').addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (!b) return; speed = +b.dataset.s; el('speeds').querySelectorAll('[data-s]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); });
el('pause').onclick = () => { userPaused = !userPaused; el('pause').textContent = userPaused ? 'Play' : 'Pause'; };
el('newMatch').onclick = () => newMatch(true);
el('newStadium').onclick = () => {
  stadiumSeed = 1 + Math.floor(Math.random() * 999999); const s = snapAt(viewT); buildStadium(); st.setScore(s.score[0], s.score[1], clockText(s));
  if (camMode === 'director') director.cut('blimp', 4);   // show the new ground from above, then back to the action
};
const TODS = ['day', 'dusk', 'night'], WXS = ['clear', 'rain', 'snow'];
// attendance: abysmal 10%, low 30%, medium 60%, high 80%, full 100% of the seats; the stadium is rebuilt with the same seed
el('att').oninput = () => { attLevel = +el('att').value; el('attLbl').textContent = ATT[attLevel].name + ' · ' + Math.round(ATT[attLevel].fill * 100) + '%'; };
el('att').onchange = () => { const s = snapAt(viewT); buildStadium(); st.setScore(s.score[0], s.score[1], clockText(s)); };
el('attLbl').textContent = ATT[attLevel].name + ' · ' + Math.round(ATT[attLevel].fill * 100) + '%';
el('tod').onclick = () => { tod = TODS[(TODS.indexOf(tod) + 1) % 3]; st.setTime(tod); el('tod').textContent = tod[0].toUpperCase() + tod.slice(1); };
el('wx').onclick = () => { wx = WXS[(WXS.indexOf(wx) + 1) % 3]; st.setWeather(wx); el('wx').textContent = wx[0].toUpperCase() + wx.slice(1); };
function flash(text, color) { const f = el('flash'); f.textContent = text; f.style.color = color || '#fff'; f.style.opacity = 1; clearTimeout(flash.t); flash.t = setTimeout(() => (f.style.opacity = 0), 1800); }

// ------------------------------------------------------------------ frame
const clock = new THREE.Clock();
const ball = (() => {
  const c = document.createElement('canvas'); c.width = 256; c.height = 128; const g = c.getContext('2d');
  g.fillStyle = '#efe7d4'; g.fillRect(0, 0, 256, 128); g.strokeStyle = '#c9542f'; g.lineWidth = 10;
  for (const x of [32, 96, 160, 224]) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 128); g.stroke(); }
  g.strokeStyle = '#3b2a1e'; g.lineWidth = 4; g.beginPath(); g.moveTo(0, 64); g.lineTo(256, 64); g.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 24, 16), new THREE.MeshLambertMaterial({ map: t })); m.castShadow = true; scene.add(m); return m;
})();
const ballPos = new THREE.Vector3(), ballPrev = new THREE.Vector3(), _mb = new THREE.Vector3(), _bh = new THREE.Vector3(), _eb = new THREE.Vector3(), _wb = new THREE.Vector3();
function processUI(T) {
  while (uiq.length && uiq[0].t <= T) {
    const u = uiq.shift();
    if (u.log) pbp.textContent = u.log;
    if (u.score) { st.react('goal', u.score.team ? 'away' : 'home'); st.setScore(u.score.sc[0], u.score.sc[1], clockText(snapAt(u.t))); flash(`+${u.score.pts} ${matchup[u.score.team].abbr}`, kits[u.score.team]); director.event('score'); }
    if (u.cam) { director.event(u.cam); if (u.hit) st.react('hit'); }
    if (u.flash) flash(u.flash);
    if (u.done) setTimeout(() => newMatch(true), 7000);
    if (u.hold) { hold = Math.max(hold, u.hold); return; }       // stop at a pause; the rest waits until it ends
  }
}
let manual = false;                                          // test hook: frames driven by __api.frames() instead of the clock
function tick() { const d = Math.min(0.1, clock.getDelta()); if (!manual) frame(d); requestAnimationFrame(tick); }
function frame(dtReal, draw = true) {
  wallT += dtReal;
  if (sim && MODEL.attr) {
    const dt = userPaused ? 0 : dtReal * speed;              // match seconds this frame
    // view clock: holds during pauses, otherwise runs at match speed; the engine stays DELAY ahead
    if (hold > 0) hold = Math.max(0, hold - dt); else viewT += dt;
    let n = 0; while (simT < viewT + DELAY && !sim.done && n++ < 200) engineStep();
    if (viewT > simT) viewT = simT;
    processUI(viewT);
    const S = snapAt(viewT);
    viewCarrier = S.carrier;
    // motions: start when the view reaches them, then run on match time (also through pauses)
    for (const inst of motions) {
      if (inst.done || inst.serial !== matchSerial) { inst.done = true; continue; }
      if (!inst.started && viewT >= inst.startT) {
        inst.started = true; inst.tau = inst.m0 + Math.min(0.3, viewT - inst.startT); (motionStats[inst.id] = (motionStats[inst.id] || 0) + 1);
        // the avatars are bound at the start: an athlete keeps their motion if they change slots (a substitution)
        inst.avs = inst.map.map((p) => (p && avatars.get(p)) || null);
        inst.avs.forEach((av, r) => { if (!av) return; av.from.copy(av.hasLast ? av.last : av.L); av.mo = { inst, role: r }; });
      } else if (inst.started) inst.tau += dt * (inst.tau >= inst.tc ? inst.rate : 1);
      if (inst.started && inst.tau > inst.m1) {
        inst.done = true;
        (inst.avs || []).forEach((av) => { if (av && av.mo && av.mo.inst === inst) { av.exit.copy(av.last); av.exitT = 0; av.mo = null; } });
      }
    }
    for (let i = motions.length - 1; i >= 0; i--) if (motions[i].done) motions.splice(i, 1);
    // ball (match position at view time)
    ballPos.copy(W(S.bx, S.by)); ballPos.y = Math.max(BALL_R, S.bz * YD);
    const b0 = snaps[snaps.indexOf(S) + 1]; if (b0 && !(S.carrier && b0.carrier === S.carrier)) { const f = clamp((viewT - S.t) / STEP, 0, 1), w2 = W(b0.bx, b0.by); ballPos.x = lerp(ballPos.x, w2.x, f); ballPos.z = lerp(ballPos.z, w2.z, f); ballPos.y = lerp(ballPos.y, Math.max(BALL_R, b0.bz * YD), f); }
    const ballWorldLook = { x: ballPos.x, z: ballPos.z };
    // players
    const everyone = allPeople().concat([sim.referee]);
    for (const p of everyone) {
      let av = avatars.get(p);
      const isRef = p === sim.referee, team = isRef ? 2 : p.team, pal = isRef ? REF_PAL : pals[team], key = isRef ? 'ref' : 'team' + team + '-' + matchSerial;
      if (!av) { av = makeAvatar(pal, key, skinOf(p.name)); avatars.set(p, av); }
      const h = histAt(p, viewT), e = h.e || {};
      if (!isRef && av.name !== e.nm) {
        // a substitution swaps who stands in a field slot and a bench seat: the athletes' avatars swap with them
        let other = null; for (const [q, a2] of avatars) if (a2 !== av && q !== sim.referee && q.team === p.team && a2.name === e.nm) { other = q; break; }
        if (other && av.name) { const a2 = avatars.get(other); avatars.set(other, av); avatars.set(p, a2); av = a2; }
        else { av.name = e.nm; av.mesh.geometry = kitGeometry(pal, key, skinOf(e.nm)); }
      }
      setNumber(av, isRef ? null : e.jr);
      const w = W(h.x, h.y), sp = Math.hypot(h.vx, h.vy) * YD;
      const look = yawOf(ballWorldLook.x - w.x, ballWorldLook.z - w.z);
      const stt = { x: w.x, z: w.z, speed: p.bench ? 0 : sp, dir: sp > 0.3 ? yawOf(h.vx, h.vy) : null, look,
        seat: !!p.bench, faceYaw: p.bench ? (p.side < 0 ? Math.PI / 2 : -Math.PI / 2) : undefined,
        crouch: e.bl > 0.2 && S.carrier !== p ? 1 : 0, carry: S.carrier === p ? S.hand : null, down: S.tackled === p && !av.mo, attend: null, canBack: false };
      if (!isRef && !p.bench && S.carrier) {
        if (S.carrier === p) { const rw = W(25, 17); stt.attend = yawOf(rw.x - w.x, rw.z - w.z); stt.canBack = true; }                     // the carrier reads the ring
        else if (p.team !== S.carrier.team) { const ca2 = avatars.get(S.carrier), cp = ca2 ? ca2.group.position : W(S.carrier.x, S.carrier.y); stt.attend = yawOf(cp.x - w.x, cp.z - w.z); stt.canBack = true; }   // defenders keep the carrier in front
        else stt.attend = look;                                                                                                              // teammates watch the ball, never backpedal
      }
      // restarts, halftime and forced substitutions move players instantly in the engine: in the view they jog there
      const jumped = av.ewx !== undefined && Math.hypot(w.x - av.ewx, w.z - av.ewz) > Math.max(2.5, 11 * dt);
      av.ewx = w.x; av.ewz = w.z;
      if (jumped && av.lpx !== undefined) { const x0 = av.mo ? av.lpx : av.last.P.x, z0 = av.mo ? av.lpz : av.last.P.z, d = Math.hypot(w.x - x0, w.z - z0); av.repo = { x0, z0, t: 0, dur: clamp(d / 5.2, 0.5, 3.2), px: x0, pz: z0 }; }
      if (av.repo && dt > 0) {
        const R2 = av.repo; R2.t += dt; const f = smooth(0, 1, R2.t / R2.dur);
        const x = lerp(R2.x0, w.x, f), z = lerp(R2.z0, w.z, f), mvx = x - R2.px, mvz = z - R2.pz, v2 = Math.hypot(mvx, mvz) / dt;
        R2.px = x; R2.pz = z; stt.x = x; stt.z = z; stt.speed = v2; stt.dir = v2 > 0.3 ? yawOf(mvx, mvz) : null; stt.seat = stt.seat && f > 0.98; stt.down = false; stt.canBack = false; stt.faceYaw = stt.seat ? stt.faceYaw : undefined;
        if (R2.t >= R2.dur) av.repo = null;
      }
      // dir from yards velocity: the world x axis follows field x and z follows field y, so yaw = atan2(vx, vy)
      const sig = isRef ? refSigs.find((r) => viewT >= r.t && viewT < r.t + r.dur) : null;
      if (sig && sig.at && sig.kind === 'point') { const sp2 = W(sig.at.x, sig.at.y); stt.faceYaw = yawOf(sp2.x - w.x, sp2.z - w.z); stt.speed = Math.min(stt.speed, 0.4); }
      locomotion(av, stt, dt, av.L); av.lpx = av.L.P.x; av.lpz = av.L.P.z;
      if (sig) { const k = smooth(0, 0.2, viewT - sig.t) * (1 - smooth(sig.dur - 0.3, sig.dur, viewT - sig.t)), P2 = REF_POSE[sig.kind]; for (const j in P2) setJointEuler(av.L, j, P2[j], k);
        if (sig.kind === 'flag' && sig.at && !sig.shown) { sig.shown = true; if (!flagMesh) { flagMesh = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.03, 0.22), new THREE.MeshLambertMaterial({ color: '#f5d21f' })); players.add(flagMesh); }
          flagMesh.position.copy(W(sig.at.x, sig.at.y)).setY(0.04); flagMesh.rotation.y = Math.random() * 3; flagMesh.visible = true; flagMesh.userData.until = viewT + 6; } }
      if (isRef && flagMesh && flagMesh.visible && viewT > flagMesh.userData.until) flagMesh.visible = false;
      while (isRef && refSigs.length && refSigs[0].t + refSigs[0].dur < viewT - 1) refSigs.shift();
      let out = av.L;
      if (av.mo) {
        const inst = av.mo.inst, Sm = instSample(inst), pl = Sm.players[av.mo.role], path = inst.paths && inst.paths[av.mo.role];
        let xf = inst.xf;
        if (path) {                                          // body from the clip, ground track from the engine
          const g = path(viewT), wg = W(g.x, g.y), xp = av.pxf || (av.pxf = { q: new THREE.Quaternion(), o: new THREE.Vector3() });
          xp.q.copy(inst.xf.q); xp.o.set(pl.at[0], 0, pl.at[2]).applyQuaternion(xp.q).negate().add(wg); xp.o.y = 0; xf = xp;
        }
        evalSample(pl, av.M, xf);
        // enter without a jump: start the clip where the player stands and ease onto its track by the key frame
        if (!path) {
          const cx = av.M.P.x, cz = av.M.P.z, wc = smooth(inst.m0, Math.max(inst.m0 + 0.3, inst.tc - 0.1), inst.tau) * (av.repo ? smooth(0, 1, av.repo.t / av.repo.dur) : 1);   // still jogging to a restart spot: the clip waits for the jog
          av.M.P.x = lerp(av.L.P.x, cx, wc); av.M.P.z = lerp(av.L.P.z, cz, wc); av.offNowX = av.M.P.x - cx; av.offNowZ = av.M.P.z - cz;
        } else { av.offNowX = 0; av.offNowZ = 0; }
        const wIn = smooth(0, 0.3, inst.tau - inst.m0);   // the way out is the exit blend below
        if (av.inFor !== inst) { av.inFor = inst; av.inGap = Math.hypot(av.from.P.x - av.M.P.x, av.from.P.z - av.M.P.z); }
        const wP = smooth(0, clamp(av.inGap / 3.5, 0.3, 1.2), inst.tau - inst.m0);   // a big gap (straight out of another motion) closes at a run, not a jump
        blendPose(av.from, av.M, wIn, av.F); av.F.P.x = lerp(av.from.P.x, av.M.P.x, wP); av.F.P.z = lerp(av.from.P.z, av.M.P.z, wP); out = av.F;
      } else if (av.exitT < (av.exitDur || 0.8)) {
        // leave a motion without sliding: the pose blends back in 0.45 s, the ground offset eases out over 0.8 s
        if (av.exitT === 0) { av.offX = av.exit.P.x - av.L.P.x; av.offZ = av.exit.P.z - av.L.P.z; av.exitDur = clamp(Math.hypot(av.offX, av.offZ) / 4, 0.8, 1.8); }
        av.exitT += dt; blendPose(av.exit, av.L, smooth(0, 0.45, av.exitT), av.F);
        const k = 1 - smooth(0, av.exitDur, av.exitT); av.F.P.x = av.L.P.x + av.offX * k; av.F.P.z = av.L.P.z + av.offZ * k; out = av.F;
      }
      av.last.copy(out); av.hasLast = true;
      applyPose(av, out, ((e.ht || 71) * 0.0254) / MODEL.height);
    }
    // the ball: in the carrier's hand, or following a motion's own ball around its key frame (a catch into the
    // hands, a pass leaving the hand, a celebration), blended in and out of the match ball
    const ca = S.carrier && avatars.get(S.carrier);
    if (ca && (!ca.mo || !ca.mo.inst.ball || ca.mo.inst.ball === 'hand')) {
      ballPos.copy(handWorld(ca, S.hand, _bh));
      // just out of a catch: carry the ball from where the clip's hands had it into the carrying hand as the pose blends
      if (!ca.mo && ca.ballRel && ca.exitT < 0.45) ballPos.lerpVectors(_v.copy(ca.group.position).add(ca.ballRel), _bh, smooth(0, 0.45, ca.exitT));
      else if (!ca.mo) ca.ballRel = null;
    }
    let wb = 0; _eb.copy(ballPos);                       // _eb: the match ball (or the carrier's hand) before any motion takes it
    for (const inst of motions) {
      if (!inst.started || !inst.ball || inst.ball === 'hand') continue;
      const hav = inst.holder >= 0 && inst.avs ? inst.avs[inst.holder] : null;
      if (inst.ball === 'pre' && hav) {
        // a throw: in the thrower's hand to the release, then the match ball with the hand's offset easing away
        if (inst.tau < inst.tc) { const Sm0 = instSample(inst); if (Sm0.ball && hav.mo && hav.mo.inst === inst) { _mb.fromArray(Sm0.ball).applyQuaternion(inst.xf.q).add(inst.xf.o); _mb.x += hav.offNowX || 0; _mb.z += hav.offNowZ || 0; } else handWorld(hav, S.hand || 'R', _mb);
          inst.relB = inst.relB || new THREE.Vector3(); inst.relB.copy(_mb); inst.relOff = null; }
        else if (inst.tau < inst.tc + 0.3 && inst.relB) { if (!inst.relOff) inst.relOff = inst.relB.clone().sub(_eb); _mb.copy(_eb).addScaledVector(inst.relOff, 1 - smooth(inst.tc, inst.tc + 0.3, inst.tau)); }
        else continue;
        const w = smooth(inst.m0, inst.m0 + 0.15, inst.tau); if (w > wb) { wb = w; _wb.copy(_mb); } continue;
      }
      if (inst.ball === 'post' && hav && inst.tau >= inst.tc - 0.3) {
        // a catch: the match ball bends onto the clip's catch point over the last 0.3 s, then rides the catcher's hand
        const Sm = instSample(inst);
        const caught = S.carrier && avatars.get(S.carrier) === hav;          // the match already has it in their hands
        if (inst.tau < inst.tc && !caught) { if (!inst.catchOff) { const Sk = inst.def.sample(inst.tc); inst.catchOff = Sk.ball && inst.meetW ? _v.fromArray(Sk.ball).applyQuaternion(inst.xf.q).add(inst.xf.o).sub(inst.meetW).clone() : new THREE.Vector3(); if (inst.catchOff.length() > 2) inst.catchOff.setLength(2); }
          _mb.copy(_eb).addScaledVector(inst.catchOff, smooth(inst.tc - 0.3, inst.tc, inst.tau)); }
        else { if (Sm.ball && hav.mo && hav.mo.inst === inst) { _mb.fromArray(Sm.ball).applyQuaternion(inst.xf.q).add(inst.xf.o); _mb.x += hav.offNowX || 0; _mb.z += hav.offNowZ || 0; } else handWorld(hav, S.hand || 'R', _mb);
          hav.ballRel = (hav.ballRel || new THREE.Vector3()).subVectors(_mb, hav.group.position); hav.ballRelInst = inst; }
        wb = 1; _wb.copy(_mb); continue;
      }
      const b0w = inst.ball === 'post' ? inst.tc - 0.22 : inst.ball === 'touch' ? inst.tc - 0.25 : inst.m0, b1w = inst.ball === 'pre' ? inst.tc + 0.22 : inst.ball === 'touch' ? inst.tc + 0.2 : inst.m1;
      const fi = inst.ball === 'post' ? 0.22 : 0.12, fo = inst.ball === 'pre' ? 0.22 : 0.12, w = smooth(b0w, b0w + fi, inst.tau) * (1 - smooth(b1w - fo, b1w, inst.tau));
      if (w > wb) { const Sm = instSample(inst); if (Sm.ball) { wb = w; _wb.fromArray(Sm.ball).applyQuaternion(inst.xf.q).add(inst.xf.o); } }
    }
    if (wb > 0) ballPos.lerp(_wb, wb);
    ball.position.copy(ballPos);
    const mv = _v.subVectors(ballPos, ballPrev); if (!ca && ballPos.y < BALL_R + 0.04) { ball.rotation.x += mv.z / BALL_R; ball.rotation.z -= mv.x / BALL_R; } ballPrev.copy(ballPos);   // rolls on the grass only
    if (!userPaused) camT += dtReal;                       // the director's clock stops with the match
    if (draw) st.update(userPaused ? 0 : dtReal, camera);   // crowd, flags, ribbons and screens freeze on pause
    updateCamera(dtReal, ballPos);
    if (Math.floor(wallT * 4) !== Math.floor((wallT - dtReal) * 4)) renderBug(S);
  }
  if (draw) renderer.render(scene, camera);
}

// ------------------------------------------------------------------ boot
(async () => {
  try { await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]); } catch {}
  resize();
  await loadPlayerModel();
  newMatch(true);
  el('loading').style.opacity = 0; setTimeout(() => el('loading').remove(), 500);
  tick();
  window.__ready = true;
  window.__api = { ballPos, camera, renderer, model: MODEL, controls: orbit, avatars, motions, motionStats, get sim() { return sim; }, get st() { return st; }, get viewT() { return viewT; }, get simT() { return simT; },
    setCam: (c) => el('cams').querySelector(`[data-cam="${c}"]`).click(), setSpeed: (s) => (speed = s), lib: LIB, keys: KEYS,
    inject: (msg) => onLog(msg), manual: (on) => { manual = on; }, frames: (n, dt, draw = false) => { for (let i = 0; i < n; i++) frame(dt, draw && i === n - 1); } };
})();
