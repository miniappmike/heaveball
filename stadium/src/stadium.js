// stadium.js — Heaveball procedural stadium generator
// three.js r160+ (tested on r170). One ES module, no other dependencies.
//
//   import { generateStadium } from './stadium.js';
//   const st = generateStadium({ seed: 42, home: {...}, away: {...}, time: 'night', weather: 'rain' });
//   st.install(scene, renderer);          // adds the group, sets fog, tone mapping and shadows
//   // every frame:
//   st.update(dt, camera);
//   // gameplay hooks:
//   st.react('goal', 'home');  st.react('chance');  st.react('hit');  st.wave();
//   st.setScore(1, 0, '2ND 08:14');
//   st.setTime('dusk');  st.setWeather('snow');
//   st.dispose();
//
// Units are metres. The field is centred on the origin, its length along X and its width along Z.
// The main stand sits on the -Z side; the broadcast camera preset looks at it from +Z.

import * as THREE from 'three';

const TAU = Math.PI * 2;
export const YD = 0.9144;
export const BENCH_SEAT = 0.45;   // height of the sideline bench seats (m); the live demo seats substitutes at this height

export const QUALITY = {
  low:    { seg: 4.6, maxFans: 12000, shadow: 0,    weather: 2500 },
  medium: { seg: 3.3, maxFans: 30000, shadow: 2048, weather: 5000 },
  high:   { seg: 2.5, maxFans: 60000, shadow: 4096, weather: 9000 },
};

export const DEFAULTS = {
  seed: 1,
  name: null,                       // null → generated from the seed
  // Venue layout in YARDS, same schema as `venue` in matchroom/src/match.js (origin = field's top-left corner,
  // x along the 50 yd length, y across the 34 yd width). Pass the engine's object straight in to keep them in sync.
  venue: {
    field: { width: 50, height: 34 },
    view: { x: -7.5, y: -5, width: 65, height: 44 },
    strip: { x: 20, width: 10, gap: [12, 22] },          // out-of-bounds strips above/below the centre zone
    bench: { length: 3.6, depth: 1.1, seatGap: 1.8 },
    benches: [{ team: 1, side: -1, x: -4, y: 6 }, { team: 0, side: -1, x: -4, y: 28 }, { team: 1, side: 1, x: 54, y: 6 }, { team: 0, side: 1, x: 54, y: 28 }],
    coachBox: { size: 2.4 },
    coachBoxes: [{ team: 1, x: -4, y: -2 }, { team: 0, x: 54, y: 36 }],
    ringRadius: 2,                                      // match.js ringRadius (yd)
  },
  field: null,                      // optional override in metres { length, width }; default comes from venue (50 x 34 yd = 45.7 x 31.1 m)
  fieldTexture: null,               // optional: image URL, <img>/<canvas>, or THREE.Texture of the field (e.g. park-brown.webp)
  fieldStyle: 'park-brown',
  fieldLines: true,                 // draw the Matchroom's vector markings (same lines as view.js drawFieldLines) over the field         // procedural fallback when no texture: park-brown | park-green
  home: { name: 'Pine FC', short: 'PINE', colors: ['#1f5c3a', '#e3c27a', '#f2efe6'] },
  away: { name: 'Orange Co', short: 'ORNG', colors: ['#d9663b', '#2a2a2a', '#f2efe6'] },
  layout: 'auto',                   // auto | bowl | horseshoe | sides | single | mixed | patchwork (each side its own era) | urban (wedged into a city block)
  stands: null,                     // optional per side { main, opp, endL, endR }: grandstand (bowls) | stand | bleacher | berm | rail | building | wall | rooftops | none
  character: 'auto',                // auto | classic | modern | municipal | campus | industrial (architecture of the stands)
  theme: 'auto',                    // auto | park | campus | town | city | harbor | hills (the neighbourhood around the ground)
  perimeter: 'auto',                // auto | led | boards | wall | ivy | fence | rail (what rings the field)
  lights: 'auto',                   // auto | masts | poles | pylons | roof
  terrain: 'auto',                  // auto | flat | slope (the ground is cut into a hillside: uphill behind one side, downhill behind the other)
  shape: 'auto',                    // auto | oval | rect | rounded | horseshoe (bowl layouts; others are straight-sided)
  tiers: 'auto',                    // auto (1 or 2) | 1 | 2 | 3
  scoreboard: 'auto',               // auto | video | classic | pole
  roof: 'auto',                     // auto | none | main | sides | full
  seatPattern: 'auto',              // auto | solid | stripes | blocks | gradient | wordmark
  apron: 'auto',                    // auto (grass or turf) | grass | turf | track (only when asked)
  fieldPaint: 'auto',               // auto | none | split (place / mascot) | one (club name at one end) | ground (club / ground name)
  time: 'day',                      // day | dusk | night
  weather: 'clear',                 // clear | rain | snow
  crowd: 'auto',                    // auto (seeded attendance) or 0..1 share of seats filled
  quality: 'medium',                // low | medium | high
  sponsors: ['HEAVEBALL', 'NORTHGATE', 'TURF+', 'SPARKWAVE', 'CEDAR BANK', 'FLIP COLA', 'IRONWOOD', 'HALFTIME'],
  markings: null,                   // optional (ctx, pxPerMetre, length, width) => void, extra lines drawn on the procedural field
};

// ---------------------------------------------------------------- helpers
function hashSeed(s) {
  s = String(s); let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function makeRng(seed) {
  let a = hashSeed(seed) || 1;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const col = (c) => new THREE.Color(c);
const FONT = (w, px) => `${w} ${px}px "Barlow Condensed", "Arial Narrow", "Roboto Condensed", Impact, sans-serif`;
function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
function shade(hex, k) { const c = col(hex); c.multiplyScalar(k); return c; }

// ---------------------------------------------------------------- environment presets
const ENV = {
  day:   { top: '#4f8fd6', hor: '#cfe3f2', bot: '#93a68f', sunDir: [0.35, 0.82, 0.45], sun: '#fff1dc', sunI: 2.6, sunAmt: 1, hemiS: '#d6e8ff', hemiG: '#5d6b4c', hemiI: 1.05, fog: '#cfe0ee', fogD: 0.0009, lamps: 0, glow: 0, windows: 0, fans: 1.0, stars: 0, flash: 0, exposure: 1.0, fill: 0 },
  dusk:  { top: '#27396a', hor: '#f0965a', bot: '#5d4d4a', sunDir: [-0.85, 0.16, 0.32], sun: '#ffb27a', sunI: 2.3, sunAmt: 1, hemiS: '#ffcfa6', hemiG: '#3a3634', hemiI: 0.75, fog: '#e39a70', fogD: 0.0011, lamps: 0.6, glow: 0.55, windows: 0.45, fans: 0.85, stars: 0, flash: 0.4, exposure: 1.05, fill: 0.5 },
  night: { top: '#04070f', hor: '#17253d', bot: '#090c11', sunDir: [0.28, 0.9, 0.22], sun: '#eef4ff', sunI: 2.1, sunAmt: 0, hemiS: '#3a4a6c', hemiG: '#0b0d10', hemiI: 0.34, fog: '#0d1626', fogD: 0.0012, lamps: 1, glow: 1, windows: 1, fans: 0.72, stars: 1, flash: 1, exposure: 1.05, fill: 1.0 },
};
const WEATHER = {
  clear: { grey: null, k: 0, fog: 1, light: 1 },
  rain:  { grey: '#6b747f', k: 0.65, fog: 3.2, light: 0.5 },
  snow:  { grey: '#c6ced7', k: 0.6, fog: 2.6, light: 0.65 },
};

// ---------------------------------------------------------------- name generator
const PLACES = ['Pinecrest', 'Harbor', 'Ironwood', 'Summit', 'Lakeside', 'Redline', 'Copper', 'Northgate', 'Cedar', 'Union', 'Riverbend', 'Granite', 'Bayview', 'Foxhollow',
  'Elmwood', 'Westfield', 'Fairview', 'Oak Hill', 'Millbrook', 'Stonybrook', 'Kingsbury', 'Ashford', 'Brookside', 'Hillcrest', 'Mapleton', 'Linwood', 'Quarry', 'Fenwick', 'Easton', 'Whitman'];
const KINDS = ['Field', 'Park', 'Stadium', 'Grounds', 'Bowl', 'Oval', 'Common', 'Yard', 'Athletic Field', 'Memorial Field', 'Sports Park'];
const SURNAMES = ['Doyle', 'Kearney', 'Whitaker', 'Moran', 'Sullivan', 'Abernathy', 'Castellano', 'Okafor', 'Lindqvist', 'Haddad', 'Brennan', 'Prescott', 'Delgado', 'Novak', 'Ashworth', 'Mbeki'];

// ================================================================= main
export function generateStadium(o = {}) {
  const opt = {
    ...DEFAULTS, ...o,
    venue: { ...DEFAULTS.venue, ...(o.venue || {}) },
    field: o.field || null,
    home: { ...DEFAULTS.home, ...(o.home || {}) },
    away: { ...DEFAULTS.away, ...(o.away || {}) },
  };
  const R = makeRng(opt.seed);
  const pick = (arr) => arr[Math.floor(R() * arr.length)];
  const Q = QUALITY[opt.quality] || QUALITY.medium;
  const H = opt.home.colors, A = opt.away.colors;
  // the home club's brand tones for everything the club built: roofs, stand walls, steel, seats and end walls.
  // Deep primary, the primary itself, the secondary (or a lifted primary when the secondary is plain white or black),
  // and neutrals. No stray brick reds or burgundy unless the club wears them.
  const mixHex = (a, b, t) => '#' + col(a).lerp(col(b), t).getHexString();
  const plain = (c) => { const k = col(c), mx = Math.max(k.r, k.g, k.b), mn = Math.min(k.r, k.g, k.b); return mx - mn < 0.08 && (mx > 0.85 || mx < 0.12); };
  const bMid = H[0], bDeep = mixHex(H[0], '#15181c', 0.38), bAlt = H[1] && !plain(H[1]) ? H[1] : mixHex(H[0], '#ffffff', 0.3), bAltDeep = mixHex(bAlt, '#15181c', 0.38);

  // ---- seeded design choices (any can be pinned through options)
  // layout: which sides get stands. bowl and horseshoe follow the outline; sides and mixed are straight-sided grounds.
  const layout = opt.layout !== 'auto' ? opt.layout : opt.shape === 'horseshoe' ? 'horseshoe' : opt.shape !== 'auto' ? 'bowl'
    : pick(['bowl', 'horseshoe', 'sides', 'sides', 'single', 'mixed', 'mixed', 'patchwork', 'patchwork', 'urban']);
  const shape = layout === 'horseshoe' ? 'horseshoe' : layout !== 'bowl' ? 'rect'
    : opt.shape === 'auto' || opt.shape === 'horseshoe' ? pick(['oval', 'rect', 'rounded', 'rounded']) : opt.shape;
  // what stands on each side: tiered grandstand, aluminium bleachers, a grass bank, or nothing
  const kinds = { main: 'grandstand', opp: 'grandstand', endL: 'grandstand', endR: 'grandstand' };
  if (layout === 'horseshoe') kinds.endR = 'none';
  // straight-sided grounds use free-standing 'stand' units (each with its own roof, facade and seats) instead of the bowl outline
  if (layout === 'sides') {
    kinds.main = pick(['stand', 'stand', 'bleacher']); kinds.opp = pick(['stand', 'bleacher', 'bleacher', 'rail', 'berm']);
    kinds.endL = pick(['none', 'none', 'rail', 'berm']); kinds.endR = pick(['none', 'none', 'none', 'rail']);
  }
  if (layout === 'single') {                                           // one big stand looking across at a field house
    kinds.main = 'stand'; kinds.opp = pick(['building', 'building', 'rail']); kinds.endL = pick(['none', 'berm', 'bleacher', 'rooftops']); kinds.endR = pick(['none', 'none', 'rail', 'wall']);
  }
  if (layout === 'mixed') {
    kinds.main = pick(['stand', 'stand', 'bleacher']); kinds.opp = pick(['bleacher', 'berm', 'stand', 'building', 'rail']);
    kinds.endL = pick(['bleacher', 'berm', 'rail', 'none', 'wall']); kinds.endR = pick(['bleacher', 'berm', 'none', 'none', 'rooftops']);
  }
  if (layout === 'patchwork') {                                        // an old ground grown one stand at a time, each in its own style
    kinds.main = 'stand'; kinds.opp = 'stand'; kinds.endL = pick(['stand', 'stand', 'berm', 'wall', 'bleacher']); kinds.endR = pick(['stand', 'bleacher', 'rail', 'none', 'none']);
  }
  if (layout === 'urban') {                                            // squeezed into the block: houses and walls behind the ends
    kinds.main = 'stand'; kinds.opp = pick(['stand', 'rail', 'bleacher']); kinds.endL = pick(['rooftops', 'wall']); kinds.endR = pick(['rooftops', 'rooftops', 'wall', 'rail']);
  }
  Object.assign(kinds, opt.stands || {});
  // baseline size: one or two tiers of modest depth (a neighbourhood ground, not a national bowl); three only when asked
  const T = opt.tiers === 'auto' ? pick([1, 1, 2, 2, 2]) : Math.max(1, Math.min(3, +opt.tiers));
  const roofMode = opt.roof === 'auto' ? pick(['none', 'main', 'sides', 'sides', 'full']) : opt.roof;
  const pattern = opt.seatPattern === 'auto' ? pick(['solid', 'stripes', 'blocks', 'gradient', 'wordmark', 'wordmark', 'confetti', 'municipal']) : opt.seatPattern;
  const muniSeat = pick([bMid, bAlt, '#8a9096', bMid]);
  const apron = opt.apron === 'auto' ? pick(['grass', 'grass', 'grass', 'turf']) : opt.apron;
  const cornerStyle = pick(['open', 'filled', 'filled']);
  const oppTiers = Math.max(1, T - (R() < 0.45 ? 1 : 0));
  const endTiers = Math.max(1, T - (R() < 0.6 ? 1 : 0));
  const roofTint = pick(['#e9ecef', '#d5d9de', H[1], '#2d3238']);
  const claddingStyle = pick(['fins', 'panels', 'bands', 'arches', 'arches', 'brick', 'glass']);
  const nameRoll = R();
  const name = opt.name || (nameRoll < 0.18 ? `${pick(opt.sponsors)} ${pick(['Field', 'Park', 'Arena'])}`.replace(/\b(\w)(\w*)/g, (m, a, b) => a + b.toLowerCase())
    : nameRoll < 0.42 ? `${pick(SURNAMES)} ${pick(['Field', 'Stadium', 'Park', 'Memorial Stadium', 'Field'])}`
    : `${pick(PLACES)} ${pick(KINDS)}`);
  // character (how the stands are built), the neighbourhood, what rings the field, the lights, and the turnout
  const character = opt.character !== 'auto' ? opt.character : pick(['classic', 'classic', 'modern', 'municipal', 'municipal', 'campus', 'industrial']);
  const theme = opt.theme !== 'auto' ? opt.theme : layout === 'urban' ? pick(['city', 'city', 'harbor'])
    : pick(['park', 'campus', 'campus', 'town', 'town', 'city', 'harbor', 'hills', 'hills']);
  const perimeter = opt.perimeter !== 'auto' ? opt.perimeter : pick(['led', 'led', 'led', 'boards', 'boards', 'wall', 'ivy', 'fence', 'rail']);
  let lightStyle = opt.lights !== 'auto' ? opt.lights : roofMode === 'full' && (layout === 'bowl' || layout === 'horseshoe') ? 'roof' : pick(['masts', 'masts', 'poles', 'poles', 'pylons', 'roof']);
  // terrain: most grounds are flat; some are cut into a hillside. The uphill side is usually behind the main stand (so the
  // broadcast cameras see it) and on straight-sided grounds it is often a grass bank of seats, like a college hillside.
  const terrainKind = opt.terrain !== 'auto' ? opt.terrain : theme === 'hills' ? 'slope' : theme === 'harbor' || theme === 'city' ? 'flat' : R() < 0.3 ? 'slope' : 'flat';
  const upSide = pick(['main', 'main', 'main', 'opp', 'endL', 'endR']), grade = 0.09 + R() * 0.09;
  const bankUp = terrainKind === 'slope' && layout !== 'bowl' && layout !== 'horseshoe' && !(opt.stands && opt.stands[upSide]) && R() < 0.65;
  if (bankUp) kinds[upSide] = 'hillside';
  const bankDepth = 11 + R() * 6, bankGrade = 0.42 + R() * 0.12;                               // hillside seating: how deep and how steep the bank is
  const crowdRoll = R(), crowdFill = opt.crowd === 'auto' ? 0.42 + 0.53 * Math.pow(crowdRoll, 0.6) : +opt.crowd;
  const steelCol = { classic: pick([bDeep, '#3a3f45', H[0]]), modern: '#e9ecef', municipal: '#9aa2aa', campus: pick(['#3a3f45', '#2a3a4a']), industrial: pick(['#4a4f55', '#5b4a3a']) }[character];

  const V = opt.venue;
  const L = opt.field ? opt.field.length : V.field.width * YD, W = opt.field ? opt.field.width : V.field.height * YD;
  const vx = (x) => (x / V.field.width - 0.5) * L, vz = (y) => (y / V.field.height - 0.5) * W;   // venue yards -> world metres
  // apron: at least the engine's view margin (7.5 yd at the ends for benches, 5 yd on the sides for save kicks)
  const minSide = Math.max(4.6, -V.view.y * YD), minEnd = Math.max(6.9, -V.view.x * YD);
  const lanes = apron === 'track' ? 4 + Math.floor(R() * 3) : 0, laneW = 0.95;
  const trackIn = { side: 1.2, end: (-Math.min(...(V.benches || []).map((b) => Math.min(b.x, V.field.width - b.x))) + (V.bench ? V.bench.depth : 1)) * YD + 1.2 };
  const runSide = Math.max(minSide + 0.8 + R() * 3, lanes ? trackIn.side + lanes * laneW + 1.4 : 0);
  const runEnd = Math.max(minEnd + 1.2 + R() * 3, lanes ? trackIn.end + lanes * laneW + 1.4 : 0);
  let ax = L / 2 + runEnd, bz = W / 2 + runSide;
  const nExp = { oval: 2.15, rect: 14, rounded: 4.2, horseshoe: 4.2 }[shape] || 4;
  // a curved bowl must clear the whole field: its line (with the 1.6 m ring of boards inside it) stays at least 3 m
  // beyond each field corner, for saves, and clear of the end benches. Grow it just enough, keeping its proportions.
  {
    const benchZ = Math.max(0, ...(V.benches || []).map((b) => Math.abs(b.y - V.field.height / 2) + (V.bench ? V.bench.length / 2 : 2))) * YD;
    const pts = [[L / 2 + 3 + 1.6, W / 2 + 3 + 1.6], [L / 2 + Math.max(1.5, trackIn.end - 0.6) + 1.6 + 0.6, benchZ + 0.6]];
    let k = 1; for (const [X, Z] of pts) k = Math.max(k, Math.pow(Math.pow(X / ax, nExp) + Math.pow(Z / bz, nExp), 1 / nExp));
    ax *= k; bz *= k;
  }

  // scale: most grounds are high-school sized; some bowls, horseshoes and one-stand grounds are small-college sized
  // (deep lower bowls, roughly 8,000 to 20,000). Never a national mega-stadium.
  const college = ['bowl', 'horseshoe', 'single', 'patchwork'].includes(layout) && R() < 0.45;
  // ---- shared tier parameters, so stands with fewer tiers line up with taller ones
  const tierDef = [
    { rows: college ? 16 + Math.floor(R() * 14) : 6 + Math.floor(R() * 11), depth: 0.82, rise: 0.3 + R() * 0.08, front: 1.25 },
    { rows: 7 + Math.floor(R() * 5), depth: 0.84, rise: 0.44 + R() * 0.08, overhang: 2 + R() * 2.5, fascia: 2.1, clear: 2.8 },
    { rows: 6 + Math.floor(R() * 4), depth: 0.86, rise: 0.52 + R() * 0.08, overhang: 2 + R() * 2, fascia: 2.1, clear: 2.8 },
  ];

  // ---- outline: superellipse, resampled by arc length
  const raw = []; const M = 4000;
  for (let i = 0; i < M; i++) {
    const t = (i / M) * TAU, c = Math.cos(t), s = Math.sin(t);
    raw.push([ax * Math.sign(c) * Math.pow(Math.abs(c), 2 / nExp), bz * Math.sign(s) * Math.pow(Math.abs(s), 2 / nExp)]);
  }
  const cum = [0]; for (let i = 1; i <= M; i++) { const p = raw[i - 1], q = raw[i % M]; cum.push(cum[i - 1] + Math.hypot(q[0] - p[0], q[1] - p[1])); }
  const per = cum[M]; const N = Math.max(48, Math.round(per / Q.seg));
  let pts = []; { let j = 0; for (let i = 0; i < N; i++) { const s = (i / N) * per; while (cum[j + 1] < s) j++; const f = (s - cum[j]) / (cum[j + 1] - cum[j] || 1); const p = raw[j], q = raw[(j + 1) % M]; pts.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]); } }

  // ---- regions
  const regionOf = (x, z) => {
    const u = x / ax, v = z / bz;
    if (shape !== 'oval' && Math.abs(u) > 0.8 && Math.abs(v) > 0.8) return u > 0 ? (v < 0 ? 'cornerRN' : 'cornerRP') : (v < 0 ? 'cornerLN' : 'cornerLP');
    if (Math.abs(v) * (shape === 'oval' ? 1.25 : 1) > Math.abs(u)) return v < 0 ? 'main' : 'opp';
    return u > 0 ? 'endR' : 'endL';
  };
  const tiersOf = (r) => {
    if (r === 'main') return kinds.main === 'grandstand' ? T : 0;
    if (r === 'opp') return kinds.opp === 'grandstand' ? oppTiers : 0;
    if (r === 'endR' || r === 'endL') return kinds[r] === 'grandstand' ? endTiers : 0;
    // corners only fill in when both neighbouring sides are grandstands
    const sides = [r.endsWith('N') ? 'main' : 'opp', r.startsWith('cornerR') ? 'endR' : 'endL'];
    if (sides.some((k) => kinds[k] !== 'grandstand')) return 0;
    if (shape === 'rounded') return Math.min(endTiers, oppTiers);
    return cornerStyle === 'open' ? 0 : 1;
  };
  const roofed = (r, nt) => nt > 0 && (roofMode === 'full' || (roofMode === 'sides' && (r === 'main' || r === 'opp')) || (roofMode === 'main' && r === 'main'));

  // segment regions (by midpoint); rotate so index 0 starts a run
  let segReg = pts.map((p, i) => { const q = pts[(i + 1) % N]; return regionOf((p[0] + q[0]) / 2, (p[1] + q[1]) / 2); });
  const runKey = (r) => (tiersOf(r) === 0 ? 'none' : r);
  let rot = segReg.findIndex((r, i) => runKey(r) !== runKey(segReg[(i - 1 + N) % N]));
  if (rot > 0) { pts = pts.slice(rot).concat(pts.slice(0, rot)); segReg = segReg.slice(rot).concat(segReg.slice(0, rot)); }
  const P = pts.map(([x, z]) => new THREE.Vector3(x, 0, z));
  const Nrm = P.map((p, i) => { const a = P[(i - 1 + N) % N], b = P[(i + 1) % N]; const n = new THREE.Vector3(b.z - a.z, 0, -(b.x - a.x)).normalize(); if (n.dot(p) < 0) n.negate(); return n; });
  const Qp = (i, d, h, out = new THREE.Vector3()) => { i = ((i % N) + N) % N; return out.copy(P[i]).addScaledVector(Nrm[i], d).setY(h); };

  // runs of consecutive segments sharing a region
  const runs = [];
  for (let i = 0; i < N; i++) {
    const r = segReg[i];
    if (runs.length && runs[runs.length - 1].region === r && runs[runs.length - 1].end === i) runs[runs.length - 1].end = i + 1;
    else runs.push({ region: r, start: i, end: i + 1 });
  }
  if (runs.length > 1 && runs[0].region === runs[runs.length - 1].region) { const last = runs.pop(); runs[0].start = last.start - N; }
  const single = runs.length === 1;
  if (single) runs[0].end = runs[0].start + N;

  // ---- stand cross-section profiles
  const profiles = {};
  function buildProfile(nt) {
    const E = [], rows = [], fascias = [];
    let d = 0, h = 0;
    const push = (d2, h2, kind, extra = {}) => { E.push({ d0: d, h0: h, d1: d2, h1: h2, kind, ...extra }); d = d2; h = h2; };
    push(0, tierDef[0].front, 'front');
    let rowIdx = 0;
    for (let k = 0; k < nt; k++) {
      const td = tierDef[k];
      if (k > 0) {
        const hF = h + td.clear;
        push(d, hF, 'wall');
        push(d - td.overhang, hF, 'soffit');
        push(d, hF + td.fascia, 'fascia', { tier: k });
      }
      for (let r = 0; r < td.rows; r++) {
        rows.push({ d: d + td.depth * 0.62, h, tier: k, row: rowIdx, frac: 0 });
        push(d + td.depth, h, 'tread', { row: rowIdx, tier: k });
        rowIdx++;
        if (r < td.rows - 1) push(d, h + td.rise, 'riser', { tier: k });
      }
    }
    const hSeatTop = h;
    push(d, h + 1.1, 'parapet');
    push(d + 0.45, h, 'cap');
    rows.forEach((r) => { r.frac = r.row / Math.max(1, rowIdx - 1); });
    return { E, rows, dBack: d, hTop: hSeatTop, hWall: h, nt, nRows: rowIdx };
  }
  for (let k = 1; k <= 3; k++) profiles[k] = buildProfile(k);

  // ---- materials & textures
  const sponsorsA = opt.sponsors, sponsorsB = [...opt.sponsors].reverse();
  const ribbonTex = (list, bg, fg1, fg2) => canvasTex(2048, 128, (g, w, h) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    const n = list.length, cw = w / n;
    g.font = FONT(700, 86); g.textAlign = 'center'; g.textBaseline = 'middle';
    list.forEach((s, i) => {
      g.fillStyle = i % 2 ? fg2 : fg1; g.fillText(s, cw * i + cw / 2, h / 2 + 4, cw - 40);
      g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(cw * i, 0, 3, h);
    });
    g.fillStyle = 'rgba(0,0,0,0.18)'; for (let y = 0; y < h; y += 4) g.fillRect(0, y, w, 1);   // LED scanlines
  });
  const texRibbon = ribbonTex(sponsorsA, '#101a14', '#f2efe6', H[1]);
  const texBoards = ribbonTex(sponsorsB, shade(H[0], 0.55).getStyle(), '#ffffff', H[1]);
  const goalTex = (team) => canvasTex(2048, 128, (g, w, h) => {
    g.fillStyle = team.colors[0]; g.fillRect(0, 0, w, h);
    g.font = FONT(800, 96); g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let i = 0; i < 4; i++) { g.fillStyle = i % 2 ? team.colors[1] : '#ffffff'; g.fillText(i % 2 ? (team.short || team.name).toUpperCase() : 'GOAL!', w / 8 + i * w / 4, h / 2 + 4, w / 4 - 30); }
    g.fillStyle = 'rgba(0,0,0,0.2)'; for (let y = 0; y < h; y += 4) g.fillRect(0, y, w, 1);
  });
  const texGoal = { home: goalTex(opt.home), away: goalTex(opt.away) };
  for (const t of [texRibbon, texBoards, texGoal.home, texGoal.away]) { t.wrapS = THREE.RepeatWrapping; }

  const texClad = canvasTex(256, 256, (g, w, h) => {
    const base = shade(H[0], 0.42).getStyle();
    g.fillStyle = '#7d848c'; g.fillRect(0, 0, w, h);
    if (claddingStyle === 'arches' || claddingStyle === 'brick') {
      g.fillStyle = claddingStyle === 'brick' ? '#9c5a45' : '#d8cfbf'; g.fillRect(0, 0, w, h);
      if (claddingStyle === 'brick') for (let y = 0; y < h; y += 12) { g.fillStyle = 'rgba(60,30,20,.35)'; g.fillRect(0, y, w, 2); }
      g.fillStyle = '#23272c'; for (const x of [30, 158]) { g.fillRect(x, 120, 68, 106); g.beginPath(); g.arc(x + 34, 120, 34, Math.PI, 0); g.fill(); }
      g.fillStyle = 'rgba(255,255,255,.25)'; g.fillRect(0, 60, w, 6);
      return;
    }
    if (claddingStyle === 'glass') { g.fillStyle = '#5d7486'; g.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 64) for (let x = 0; x < w; x += 64) { g.fillStyle = `rgb(${110 + (x + y) % 40},${140 + (x * 3) % 30},${165})`; g.fillRect(x + 3, y + 3, 58, 58); } return; }
    if (claddingStyle === 'fins') { for (let x = 0; x < w; x += 32) { g.fillStyle = '#5f666e'; g.fillRect(x, 0, 12, h); g.fillStyle = '#a3aab1'; g.fillRect(x + 12, 0, 3, h); } }
    else if (claddingStyle === 'panels') { g.fillStyle = '#6a7179'; for (let y = 0; y < h; y += 64) for (let x = (y / 64) % 2 * 32; x < w; x += 64) g.fillRect(x + 2, y + 2, 60, 60); }
    else { for (let y = 0; y < h; y += 48) { g.fillStyle = '#2f3740'; g.fillRect(0, y + 8, w, 20); } }
    g.fillStyle = base; g.fillRect(0, h - 34, w, 22);
    g.fillStyle = H[1]; g.fillRect(0, h - 12, w, 5);
  });
  texClad.wrapS = texClad.wrapT = THREE.RepeatWrapping;

  const matStand = new THREE.MeshLambertMaterial({ vertexColors: true });
  const matRibbon = new THREE.MeshBasicMaterial({ map: texRibbon, toneMapped: false });
  const matBoards = new THREE.MeshBasicMaterial({ map: texBoards, toneMapped: false });
  const matClad = new THREE.MeshLambertMaterial({ map: texClad });
  const matRoof = new THREE.MeshLambertMaterial({ color: roofTint });
  const matRoofUnder = new THREE.MeshLambertMaterial({ color: shade(roofTint, 0.55) });
  const matSteel = new THREE.MeshLambertMaterial({ color: '#c9ced4' });
  const matLampStrip = new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false });

  // ---- geometry builders
  const builder = () => ({ pos: [], nor: [], colr: [], uv: [] });
  const B = { stand: builder(), ribbon: builder(), clad: builder(), roofTop: builder(), roofUnder: builder(), lamp: builder(), boards: builder() };
  const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpC = new THREE.Vector3(), tmpD = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3(), want = new THREE.Vector3();
  function quad(b, a, bb, c, d, desired, color, uvs) {
    e1.subVectors(bb, a); e2.subVectors(d, a); fn.crossVectors(e1, e2);
    let order = [a, bb, c, a, c, d], uo = uvs ? [uvs[0], uvs[1], uvs[2], uvs[0], uvs[2], uvs[3]] : null;
    if (desired && fn.dot(desired) < 0) { order = [a, d, c, a, c, bb]; if (uvs) uo = [uvs[0], uvs[3], uvs[2], uvs[0], uvs[2], uvs[1]]; fn.negate(); }
    fn.normalize();
    for (let k = 0; k < 6; k++) {
      const v = order[k]; b.pos.push(v.x, v.y, v.z); b.nor.push(fn.x, fn.y, fn.z);
      if (color) b.colr.push(color.r, color.g, color.b);
      if (uo) b.uv.push(uo[k][0], uo[k][1]);
    }
  }
  function tri(b, a, bb, c, desired, color) {
    e1.subVectors(bb, a); e2.subVectors(c, a); fn.crossVectors(e1, e2);
    let order = [a, bb, c]; if (desired && fn.dot(desired) < 0) { order = [a, c, bb]; fn.negate(); }
    fn.normalize();
    for (const v of order) { b.pos.push(v.x, v.y, v.z); b.nor.push(fn.x, fn.y, fn.z); if (color) b.colr.push(color.r, color.g, color.b); }
  }
  function toGeo(b) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
    if (b.colr.length) g.setAttribute('color', new THREE.Float32BufferAttribute(b.colr, 3));
    if (b.uv.length) g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    g.computeBoundingSphere(); return g;
  }

  // ---- seat colours
  const seatCols = [col(H[0]), col(H[1]), col(H[2] || '#f2efe6')];
  const grassBank = col('#4d8538'), aisle = col('#8b8f94'), concrete = col('#7a7d82'), darkWall = col('#3b3f45'), frontWall = shade(H[0], 0.6), parapetC = shade(H[0], 0.8), capC = col('#a9adb2'), capEnd = col('#878a8f');
  const aisleEvery = 5 + Math.floor(R() * 2);
  let wordMask = null;
  if (pattern === 'wordmark') {
    const c = document.createElement('canvas'); c.width = 400; c.height = 100; const g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, 400, 100); g.fillStyle = '#fff'; g.font = FONT(800, 92); g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText((opt.home.short || opt.home.name).toUpperCase(), 200, 54, 360);
    wordMask = { data: g.getImageData(0, 0, 400, 100).data, w: 400, h: 100 };
  }
  const tmpCol = new THREE.Color();
  const hash1 = (x) => { const v = Math.sin(x * 12.9898) * 43758.5453; return v - Math.floor(v); };
  const confetti = ['#2f62a8', '#b03030', '#e0b030', '#2e7d4f', '#8a9096', '#d9822b', '#f2efe6'].map((c) => col(c));
  function seatColor(region, u, row, prof, segInRun) {
    const tierShade = 1 - row.tier * 0.05;
    let c;
    switch (pattern) {
      case 'stripes': c = seatCols[row.tier % 2]; break;
      case 'blocks': c = seatCols[Math.floor(segInRun / aisleEvery) % 2]; break;
      case 'gradient': c = tmpCol.copy(seatCols[0]).lerp(seatCols[1], row.frac); break;
      case 'confetti': c = confetti[Math.floor(hash1((segInRun >> 1) * 7 + (row.row >> 1) * 13 + 3) * confetti.length)]; break;
      case 'municipal': c = col(muniSeat); break;
      case 'wordmark': {
        c = seatCols[0];
        if (region === 'main' && wordMask) {
          const x = Math.floor(THREE.MathUtils.clamp(0.06 + u * 0.88, 0, 1) * (wordMask.w - 1));
          const y = Math.floor((1 - THREE.MathUtils.clamp(0.04 + row.frac * 0.92, 0, 1)) * (wordMask.h - 1));
          if (wordMask.data[(y * wordMask.w + x) * 4] > 128) c = seatCols[1];
        } else if (region !== 'main') c = row.tier % 2 ? seatCols[1] : seatCols[0];
        break;
      }
      default: c = seatCols[0];
    }
    return tmpCol.copy(c).multiplyScalar(tierShade);
  }

  // ---- build stands
  const fans = []; let capacity = 0;
  const awayRegion = ['endL', 'endR', 'opp'].find((k) => !['none', 'building'].includes(kinds[k])) || 'main';
  // away fans take one section: the middle of an end, or the left third of a long side (u is 0..1 along the side)
  const awaySection = (side, u) => side === awayRegion && (side === 'opp' || side === 'main' ? u > 0.04 && u < 0.32 : u > 0.25 && u < 0.75);
  const up = new THREE.Vector3(0, 1, 0);
  const roofInfo = [];
  let maxWall = 0, maxBack = 0;

  runs.forEach((run, ri) => {
    const nt = tiersOf(run.region); if (!nt) return;
    const prof = profiles[nt];
    maxWall = Math.max(maxWall, prof.hWall); maxBack = Math.max(maxBack, prof.dBack);
    const runLen = run.end - run.start;
    const hasRoof = roofed(run.region, nt);
    const topTierStart = prof.rows.find((r) => r.tier === nt - 1).d;
    const roofDepth = Math.min(prof.dBack - topTierStart * 0.35, 36);
    const dRoofFront = prof.dBack - roofDepth;

    for (let s = run.start; s < run.end; s++) {
      const i = s, j = s + 1, segInRun = s - run.start, u = (segInRun + 0.5) / runLen;
      const isAisle = segInRun % aisleEvery === Math.floor(aisleEvery / 2) && runLen > aisleEvery;
      for (const e of prof.E) {
        if (e.kind === 'fascia') {
          const a = Qp(i, e.d0, e.h0, tmpA), b = Qp(j, e.d0, e.h0, tmpB), c = Qp(j, e.d1, e.h1, tmpC), d = Qp(i, e.d1, e.h1, tmpD);
          const s0 = (cumAt(i, e.d0)) / 36, s1 = s0 + a.distanceTo(b) / 36;
          want.copy(Nrm[((i % N) + N) % N]).negate();
          quad(B.ribbon, a, b, c, d, want, null, [[s0, 0], [s1, 0], [s1, 1], [s0, 1]]);
          continue;
        }
        let c;
        if (e.kind === 'tread') c = isAisle ? aisle : seatColor(run.region, u, prof.rows[e.row], prof, segInRun);
        else if (e.kind === 'riser') c = concrete;
        else if (e.kind === 'front') c = frontWall;
        else if (e.kind === 'parapet') c = parapetC;
        else if (e.kind === 'cap') c = capC;
        else c = darkWall;
        const dd = e.d1 - e.d0, dh = e.h1 - e.h0;
        const ni = Nrm[((i % N) + N) % N];
        want.copy(ni).multiplyScalar(-dh).addScaledVector(up, dd);
        quad(B.stand, Qp(i, e.d0, e.h0, tmpA), Qp(j, e.d0, e.h0, tmpB), Qp(j, e.d1, e.h1, tmpC), Qp(i, e.d1, e.h1, tmpD), want, c);
      }
      // cladding (outside back wall), or a grass bank for a bowl sunk into the ground
      const hClad = hasRoof ? prof.hWall + 3.2 : prof.hWall;
      if (claddingStyle === 'embankment') {
        const dO = prof.dBack, run2 = prof.hWall * 1.6;
        quad(B.stand, Qp(i, dO, prof.hWall, tmpA), Qp(j, dO, prof.hWall, tmpB), Qp(j, dO + run2, 0, tmpC), Qp(i, dO + run2, 0, tmpD), up, grassBank);
        if (hasRoof) quad(B.clad, Qp(i, dO, prof.hWall), Qp(j, dO, prof.hWall), Qp(j, dO, hClad), Qp(i, dO, hClad), Nrm[((i % N) + N) % N], null, [[0, 0], [1, 0], [1, 0.4], [0, 0.4]]);
        maxBack = Math.max(maxBack, dO + run2);
      } else {
        const dO = prof.dBack;
        const a = Qp(i, dO, 0, tmpA), b = Qp(j, dO, 0, tmpB), c = Qp(j, dO, hClad, tmpC), d = Qp(i, dO, hClad, tmpD);
        const s0 = cumAt(i, dO) / 8, s1 = s0 + a.distanceTo(b) / 8, v1 = hClad / 8;
        quad(B.clad, a, b, c, d, Nrm[((i % N) + N) % N], null, [[s0, 0], [s1, 0], [s1, v1], [s0, v1]]);
      }
      // roof
      if (hasRoof) {
        const hB = prof.hWall + 3.2, hF = hB + roofDepth * 0.07, dB = prof.dBack + 0.4, dF = dRoofFront;
        const a = Qp(i, dB, hB, tmpA), b = Qp(j, dB, hB, tmpB), c = Qp(j, dF, hF, tmpC), d = Qp(i, dF, hF, tmpD);
        quad(B.roofTop, a, b, c, d, up, null);
        const a2 = a.clone().setY(hB - 0.7), b2 = b.clone().setY(hB - 0.7), c2 = c.clone().setY(hF - 0.7), d2 = d.clone().setY(hF - 0.7);
        quad(B.roofUnder, a2, b2, c2, d2, up.clone().negate(), null);
        const inward = Nrm[((i % N) + N) % N].clone().negate();
        quad(B.roofUnder, d2, c2, c, d, inward, null);   // front edge
        const l0 = Qp(i, dF + 0.6, hF - 0.72), l1 = Qp(j, dF + 0.6, hF - 0.72), l2 = Qp(j, dF + 2.2, hF - 0.72), l3 = Qp(i, dF + 2.2, hF - 0.72);
        quad(B.lamp, l0, l1, l2, l3, up.clone().negate(), null);
        if (segInRun % 3 === 1) roofInfo.push({ i, dB, hB, dF, hF });
      }
      // seats & fans
      for (const row of prof.rows) {
        const a = Qp(i, row.d, row.h, tmpA), b = Qp(j, row.d, row.h, tmpB);
        const len = a.distanceTo(b), nSeats = Math.floor(len / 0.55);
        if (isAisle) continue;
        capacity += nSeats;
        const underRoof = hasRoof && row.d > dRoofFront;
        const awayHere = row.tier === 0 && awaySection(run.region, u);
        for (let k = 0; k < nSeats; k++) {
          const f = (k + 0.5) / nSeats;
          fans.push({ x: a.x + (b.x - a.x) * f, y: row.h, z: a.z + (b.z - a.z) * f, shade: underRoof ? 0.62 : 1, team: awayHere ? 1 : 0, block: Math.floor(s / 2) * 97 + row.row });
        }
      }
    }

    // end caps where this run meets a shorter (or no) stand
    const capAt = (sIdx, prevRun, dirSign) => {
      const nNeighbor = prevRun ? tiersOf(prevRun.region) : 0;
      if (nNeighbor >= nt) return;
      const poly = [[0, 0]]; prof.E.forEach((e) => poly.push([e.d1, e.h1])); poly.push([prof.dBack, 0]);
      const shp = poly.map(([d, h]) => new THREE.Vector2(d, h));
      const tris = THREE.ShapeUtils.triangulateShape(shp, []);
      const i0 = ((sIdx % N) + N) % N;
      const tang = new THREE.Vector3().subVectors(P[(i0 + 1) % N], P[(i0 - 1 + N) % N]).normalize().multiplyScalar(dirSign);
      const V = poly.map(([d, h]) => Qp(i0, d, h));
      tris.forEach(([x, y, z]) => tri(B.stand, V[x], V[y], V[z], tang, capEnd));
    };
    if (!single) {
      const prev = runs[(ri - 1 + runs.length) % runs.length], next = runs[(ri + 1) % runs.length];
      capAt(run.start, prev, -1);
      capAt(run.end, next, 1);
    }
  });

  // arc length of an offset outline, measured from sample 0 (for continuous texture u)
  function cumAt(i, d) {
    if (!cumAt.cache) cumAt.cache = {};
    const k = Math.round(d * 10);
    let arr = cumAt.cache[k];
    if (!arr) { arr = [0]; const pa = new THREE.Vector3(), pb = new THREE.Vector3(); for (let s = 1; s <= N; s++) { Qp(s - 1, d, 0, pa); Qp(s, d, 0, pb); arr.push(arr[s - 1] + pa.distanceTo(pb)); } cumAt.cache[k] = arr; }
    const ii = ((i % N) + N) % N; return arr[ii];
  }

  // ---- straight-sided stands: aluminium bleachers and grass banks, placed along a side of the outline
  // a box from a centre and three half-axis vectors, written into a vertex-coloured builder
  const _c = new THREE.Vector3(), _q = [0, 1, 2, 3].map(() => new THREE.Vector3()), _n = new THREE.Vector3();
  function boxQ(b, c, ax3, ay3, az3, color) {
    for (const [A, U, Vv] of [[ax3, ay3, az3], [ay3, az3, ax3], [az3, ax3, ay3]]) for (const sg of [1, -1]) {
      _c.copy(c).addScaledVector(A, sg);
      _q[0].copy(_c).sub(U).sub(Vv); _q[1].copy(_c).add(U).sub(Vv); _q[2].copy(_c).add(U).add(Vv); _q[3].copy(_c).sub(U).add(Vv);
      quad(b, _q[0], _q[1], _q[2], _q[3], _n.copy(A).multiplyScalar(sg), color);
    }
  }
  const _ax = new THREE.Vector3(), _ay = new THREE.Vector3(), _az = new THREE.Vector3(), _m = new THREE.Vector3();
  function beam(b, p0, p1, w, color, h = w) {
    _az.subVectors(p1, p0).multiplyScalar(0.5); _m.addVectors(p0, p1).multiplyScalar(0.5);
    const dir = _az.clone().normalize();
    if (Math.abs(dir.y) < 0.95) _ax.crossVectors(dir, up).normalize(); else _ax.set(1, 0, 0);
    _ay.crossVectors(_ax, dir).normalize().multiplyScalar(h / 2); _ax.multiplyScalar(w / 2);
    boxQ(b, _m, _ax, _ay, _az, color);
  }
  // o: front-centre of the side at ground level, n: outward (away from the field), t: along the side
  const sideFrame = (k) => ({
    main: { o: new THREE.Vector3(0, 0, -bz), n: new THREE.Vector3(0, 0, -1), t: new THREE.Vector3(1, 0, 0), span: 2 * ax * 0.8 },
    opp: { o: new THREE.Vector3(0, 0, bz), n: new THREE.Vector3(0, 0, 1), t: new THREE.Vector3(-1, 0, 0), span: 2 * ax * 0.8 },
    endL: { o: new THREE.Vector3(-ax, 0, 0), n: new THREE.Vector3(-1, 0, 0), t: new THREE.Vector3(0, 0, -1), span: 2 * bz * 0.78 },
    endR: { o: new THREE.Vector3(ax, 0, 0), n: new THREE.Vector3(1, 0, 0), t: new THREE.Vector3(0, 0, 1), span: 2 * bz * 0.78 },
  })[k];
  const at = (f, u, d, h, out = new THREE.Vector3()) => out.set(f.o.x + f.t.x * u + f.n.x * d, (f.y || 0) + h, f.o.z + f.t.z * u + f.n.z * d);
  const bleachSeat = pick([col('#c4cad0'), col('#c4cad0'), col('#c4cad0'), shade(H[0], 0.95)]), bleachFoot = col('#8d949b'), bleachFrame = col('#6f767e');
  const grass = [col('#4a8338'), col('#3f7630'), col('#55913f')];
  let unitNo = 0;
  const ext = { main: { d: 0, h: 0 }, opp: { d: 0, h: 0 }, endL: { d: 0, h: 0 }, endR: { d: 0, h: 0 } };
  const grow = (side, d, h) => { ext[side].d = Math.max(ext[side].d, d); ext[side].h = Math.max(ext[side].h, h); maxBack = Math.max(maxBack, d); maxWall = Math.max(maxWall, h); };
  function buildBleacher(f, side, cu, len, n, pressBox) {
    const Dr = 0.7, rise = 0.32, back = n * Dr, top = 0.5 + (n - 1) * rise, uid = unitNo++, su = (u) => 0.5 + u / f.span;
    const hx = f.t.clone().multiplyScalar(len / 2), upH = new THREE.Vector3(0, 0.025, 0), nd = f.n.clone();
    const plank = (d0, d1, h, c) => boxQ(B.stand, at(f, cu, (d0 + d1) / 2, h - 0.025), hx, upH, nd.clone().multiplyScalar((d1 - d0) / 2), c);
    for (let r = 0; r < n; r++) {
      const hf = 0.08 + r * rise;
      plank(r * Dr + 0.02, r * Dr + 0.36, hf, bleachFoot);               // footboard
      plank(r * Dr + 0.4, r * Dr + 0.68, hf + 0.42, bleachSeat);          // seat board
      for (let x = -len / 2 + 0.35; x < len / 2 - 0.3; x += 0.55) {
        capacity++;
        const p = at(f, cu + x, r * Dr + 0.52, hf + 0.04);
        fans.push({ x: p.x, y: p.y, z: p.z, shade: 1, team: awaySection(side, su(cu + x)) ? 1 : 0, block: uid * 131 + r * 7 + Math.floor((x + len) / 3) });
      }
    }
    // understructure: sloped stringers, back legs and a mid leg, every ~2.4 m
    const nLeg = Math.max(2, Math.ceil(len / 2.4) + 1);
    for (let i = 0; i < nLeg; i++) {
      const u = cu - len / 2 + 0.1 + (len - 0.2) * i / (nLeg - 1);
      beam(B.stand, at(f, u, 0.0, 0.04), at(f, u, back, top - 0.06), 0.07, bleachFrame, 0.14);
      beam(B.stand, at(f, u, back - 0.05, 0), at(f, u, back - 0.05, top + 1.05), 0.07, bleachFrame);
      beam(B.stand, at(f, u, back * 0.5, 0), at(f, u, back * 0.5, top * 0.5), 0.06, bleachFrame);
      beam(B.stand, at(f, u, back * 0.5, 0.12), at(f, u, back - 0.05, top * 0.4), 0.04, bleachFrame);   // brace
    }
    // guard rails along the back and down both ends
    for (const h of [top + 0.55, top + 1.05]) beam(B.stand, at(f, cu - len / 2, back - 0.05, h), at(f, cu + len / 2, back - 0.05, h), 0.05, bleachSeat);
    for (const e of [-1, 1]) {
      const u = cu + e * (len / 2 + 0.05);
      beam(B.stand, at(f, u, 0.1, 1.05), at(f, u, back - 0.05, top + 1.05), 0.05, bleachSeat);
      beam(B.stand, at(f, u, 0.1, 0), at(f, u, 0.1, 1.05), 0.05, bleachFrame);
    }
    grow(side, (f.dOff || 0) + back, (f.y || 0) + top + 1.1);
    if (pressBox) {                                                       // a small press box on stilts behind the top row
      const w = Math.min(7, len * 0.3), dB = 3, hB = 2.5, y0 = top + 0.3, dc = back + dB / 2 + 0.1;
      boxQ(B.stand, at(f, cu, dc, y0 + hB / 2), f.t.clone().multiplyScalar(w / 2), new THREE.Vector3(0, hB / 2, 0), nd.clone().multiplyScalar(dB / 2), shade(H[0], 0.85));
      boxQ(B.stand, at(f, cu, dc - dB / 2 - 0.02, y0 + hB * 0.62), f.t.clone().multiplyScalar(w / 2 - 0.3), new THREE.Vector3(0, hB * 0.22, 0), nd.clone().multiplyScalar(0.03), col('#1c2a33'));
      boxQ(B.stand, at(f, cu, dc, y0 + hB + 0.08), f.t.clone().multiplyScalar(w / 2 + 0.3), new THREE.Vector3(0, 0.08, 0), nd.clone().multiplyScalar(dB / 2 + 0.4), col(H[1]));
      for (const e of [-1, 1]) for (const dd of [dc - dB / 2 + 0.2, dc + dB / 2 - 0.2]) beam(B.stand, at(f, cu + e * (w / 2 - 0.2), dd, 0), at(f, cu + e * (w / 2 - 0.2), dd, y0), 0.16, bleachFrame);
      grow(side, back + dB + 0.2, y0 + hB);
    }
  }
  function bleacherSide(side) {
    const f = sideFrame(side), long = side === 'main' || side === 'opp';
    const maxRows = long ? 14 : 9, style = pick(['long', 'units', 'units']);
    if (style === 'long') {
      const len = f.span * (0.55 + R() * 0.35);
      buildBleacher(f, side, 0, len, Math.min(maxRows, 7 + Math.floor(R() * 7)), side === 'main' && R() < 0.7);
    } else {
      const n = long ? 2 + Math.floor(R() * 3) : 1 + Math.floor(R() * 2), gap = 2 + R() * 2.5;
      const len = (f.span * (0.75 + R() * 0.2) - gap * (n - 1)) / n, rows = 4 + Math.floor(R() * 5);
      for (let i = 0; i < n; i++) {
        const mid = n % 2 === 1 && i === (n - 1) / 2;
        buildBleacher(f, side, -((n - 1) * (len + gap)) / 2 + i * (len + gap), len, Math.min(maxRows, rows + (mid ? 2 + Math.floor(R() * 3) : 0)), side === 'main' && mid && R() < 0.6);
      }
    }
  }
  function bermSide(side) {
    const f = sideFrame(side), len = f.span * (0.75 + R() * 0.2), hB = 1.8 + R() * 1.6, dB = 6 + R() * 4, flat = 1.5 + R(), dBack = dB + flat + hB * 1.8;
    const prof = [[0, 0], [dB, hB], [dB + flat, hB], [dBack, 0]];
    for (let k = 0; k < 3; k++) {
      const [d0, h0] = prof[k], [d1, h1] = prof[k + 1];
      quad(B.stand, at(f, -len / 2, d0, h0), at(f, len / 2, d0, h0), at(f, len / 2, d1, h1), at(f, -len / 2, d1, h1), up, grass[k]);
    }
    for (const e of [-1, 1]) {                                            // sloped ends
      const ends = prof.map(([d, h]) => at(f, e * (len / 2 + h * 1.4), d, h));
      tri(B.stand, at(f, e * len / 2, 0, 0), ends[1], ends[0], up, grass[1]);
      quad(B.stand, at(f, e * len / 2, dB, hB), ends[1], ends[2], at(f, e * len / 2, dB + flat, hB), up, grass[1]);
      tri(B.stand, at(f, e * len / 2, dB + flat, hB), ends[2], ends[3], up, grass[1]);
      tri(B.stand, at(f, e * len / 2, dB + flat, hB), ends[3], at(f, e * len / 2, dBack, 0), up, grass[2]);
    }
    const nf = Math.round(len * dB / 1.3), uid = unitNo++;
    for (let i = 0; i < nf; i++) {
      const u = (R() - 0.5) * (len - 1), d = 0.8 + R() * (dB - 1.4), p = at(f, u, d, d / dB * hB - 0.05);
      capacity++; fans.push({ x: p.x, y: p.y, z: p.z, shade: 1, team: awaySection(side, 0.5 + u / f.span) ? 1 : 0, block: uid * 131 + Math.floor(u / 2) });
    }
    grow(side, dBack, hB);
  }
  // standing room at field level: a few shallow concrete steps behind a rail, fans right on top of the play
  function railSide(side) {
    const f = sideFrame(side), len = f.span * (0.55 + R() * 0.4), n = 3 + Math.floor(R() * 3), Dr = 0.62, rise = 0.2, uid = unitNo++;
    const hx = f.t.clone().multiplyScalar(len / 2), nd = f.n.clone();
    for (let r = 0; r < n; r++) {
      const hTop = 0.1 + r * rise;
      boxQ(B.stand, at(f, 0, 0.6 + r * Dr + Dr * (n - r) / 2, hTop / 2), hx, new THREE.Vector3(0, hTop / 2, 0), nd.clone().multiplyScalar(Dr * (n - r) / 2), r % 2 ? concrete : capC);
      for (let x = -len / 2 + 0.3; x < len / 2 - 0.3; x += 0.48) {
        const p = at(f, x + (R() - 0.5) * 0.15, 0.6 + r * Dr + Dr * 0.5, hTop);
        capacity++; fans.push({ x: p.x, y: p.y, z: p.z, shade: 1, team: awaySection(side, 0.5 + x / f.span) ? 1 : 0, block: uid * 131 + r * 5 + Math.floor((x + len) / 2.5) });
      }
    }
    const nPost = Math.ceil(len / 2) + 1;
    for (let i = 0; i < nPost; i++) { const u = -len / 2 + len * i / (nPost - 1); beam(B.stand, at(f, u, 0.35, 0), at(f, u, 0.35, 1.05), 0.05, bleachFrame); }
    beam(B.stand, at(f, -len / 2, 0.35, 1.05), at(f, len / 2, 0.35, 1.05), 0.06, col(H[0]));
    beam(B.stand, at(f, -len / 2, 0.35, 0.55), at(f, len / 2, 0.35, 0.55), 0.04, bleachFrame);
    grow(side, 0.6 + n * Dr, 0.1 + n * rise + 1);
  }
  // a field house along one side: offices, locker rooms and a press level, with the club's name across the front
  const signs = [];
  function buildingSide(side) {
    const f = sideFrame(side), len = f.span * (0.6 + R() * 0.3), dB = 11 + R() * 7, floors = 2 + Math.floor(R() * 2), fh = 3.6, hB = floors * fh + 0.6;
    const wall = pick([col(bDeep), col(bDeep), col('#b9b3a6'), col('#6d7680'), col('#d8d2c4')]), nd = f.n.clone(), d0 = 1.5;
    const hx = f.t.clone().multiplyScalar(len / 2);
    boxQ(B.stand, at(f, 0, d0 + dB / 2, hB / 2), hx, new THREE.Vector3(0, hB / 2, 0), nd.clone().multiplyScalar(dB / 2), wall);
    boxQ(B.stand, at(f, 0, d0 + dB / 2, hB + 0.25), hx.clone().multiplyScalar(1 + 0.6 / len), new THREE.Vector3(0, 0.25, 0), nd.clone().multiplyScalar(dB / 2 + 0.3), col('#d9dde0'));
    for (let k = 0; k < floors; k++) {                                     // window bands on the field side
      boxQ(B.stand, at(f, 0, d0 - 0.03, k * fh + fh * 0.58), hx.clone().multiplyScalar(0.94), new THREE.Vector3(0, fh * 0.22, 0), nd.clone().multiplyScalar(0.04), col(k === floors - 1 ? '#203040' : '#2b3742'));
      const nm = Math.floor(len / 2.2);
      for (let i = 1; i < nm; i++) boxQ(B.stand, at(f, -len * 0.47 + len * 0.94 * i / nm, d0 - 0.08, k * fh + fh * 0.58), f.t.clone().multiplyScalar(0.06), new THREE.Vector3(0, fh * 0.22, 0), nd.clone().multiplyScalar(0.04), wall);
    }
    const signW = Math.min(len * 0.5, 22), signH = Math.min(1.6, fh * 0.38);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(signW, signH), new THREE.MeshBasicMaterial({ map: canvasTex(1024, 96, (g, w, h) => {
      g.fillStyle = H[0]; g.fillRect(0, 0, w, h); g.fillStyle = H[1] === H[0] ? '#ffffff' : H[1]; g.font = FONT(800, 78); g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText((opt.home.name || name).toUpperCase(), w / 2, h / 2 + 4, w - 40);
    }), toneMapped: false }));
    sign.position.copy(at(f, 0, d0 - 0.12, hB - signH / 2 - 0.15)); sign.lookAt(sign.position.clone().sub(nd)); signs.push(sign);
    grow(side, d0 + dB, hB + 0.5);
  }
  // ---- shared kit for buildings: textured walls with windows (tinted by vertex colour, windows glow at night),
  //      pitched roofs, pyramids, and painted signs
  const winTile = (glow) => canvasTex(512, 256, (g, w, h) => {
    g.fillStyle = glow ? '#000000' : '#efeae2'; g.fillRect(0, 0, w, h);
    if (!glow) { g.fillStyle = 'rgba(0,0,0,.06)'; for (let y = 0; y < h; y += 8) g.fillRect(0, y, w, 1); }
    for (let fy = 0; fy < 2; fy++) for (let bx = 0; bx < 4; bx++) {
      const x = bx * 128 + 36, y = fy * 128 + 30;
      if (glow) { if (R() < 0.55) { g.fillStyle = R() < 0.5 ? '#ffd9a0' : '#ffe8c4'; g.fillRect(x, y, 56, 70); } continue; }
      g.fillStyle = '#d9d3c8'; g.fillRect(x - 5, y - 5, 66, 82);
      g.fillStyle = '#2b323a'; g.fillRect(x, y, 56, 70);
      g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(x, y + 34, 56, 3); g.fillRect(x + 27, y, 3, 70);
    }
  }, !glow);
  const texWin = winTile(false), texWinGlow = winTile(true);
  for (const t of [texWin, texWinGlow]) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  const matBldg = new THREE.MeshLambertMaterial({ vertexColors: true, map: texWin, emissiveMap: texWinGlow, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0 });
  B.bldg = builder(); B.env = builder();
  function wallBox(b, c, t, n, hw, hd, h, color, floorH = 3.1) {
    const cc = col(color), corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, k]) => c.clone().addScaledVector(t, a * hw).addScaledVector(n, k * hd));
    for (let i = 0; i < 4; i++) {
      const A2 = corners[i], B2 = corners[(i + 1) % 4], w = A2.distanceTo(B2), nrm = A2.clone().add(B2).multiplyScalar(0.5).sub(c).setY(0).normalize();
      quad(B.bldg, A2, B2, B2.clone().setY(c.y + h), A2.clone().setY(c.y + h), nrm, cc, [[0, 0], [w / 12.8, 0], [w / 12.8, h / (2 * floorH)], [0, h / (2 * floorH)]]);
    }
    quad(b, ...corners.map((p) => p.clone().setY(c.y + h)), up, shade(color, 0.62));
  }
  function gableRoof(b, c, t, n, hw, hd, y, pitch, roofC, endC) {
    const P2 = (a, k, hh) => c.clone().addScaledVector(t, a).addScaledVector(n, k).setY(y + hh), o = 0.35;
    quad(b, P2(-hw - o, -hd - o, 0), P2(hw + o, -hd - o, 0), P2(hw + o, 0, pitch), P2(-hw - o, 0, pitch), n.clone().negate().add(up), col(roofC));
    quad(b, P2(-hw - o, hd + o, 0), P2(hw + o, hd + o, 0), P2(hw + o, 0, pitch), P2(-hw - o, 0, pitch), n.clone().add(up), col(roofC));
    for (const e of [-1, 1]) tri(b, P2(e * hw, -hd, 0), P2(e * hw, hd, 0), P2(e * hw, 0, pitch), t.clone().multiplyScalar(e), col(endC));
  }
  function pyramid(b, c, hw, h, color) {
    const k = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, z]) => new THREE.Vector3(c.x + a * hw, c.y, c.z + z * hw)), tip = new THREE.Vector3(c.x, c.y + h, c.z);
    for (let i = 0; i < 4; i++) { const a = k[i], bb = k[(i + 1) % 4]; tri(b, a, bb, tip, a.clone().add(bb).multiplyScalar(0.5).sub(c).setY(hw * 0.5), col(color)); }
  }
  function signMesh(text, w, h, pos, facing, bg = H[0], fg = null) {
    const ch = Math.max(48, Math.min(512, Math.round(1024 * h / w)));
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: canvasTex(1024, ch, (g, W2, H2) => {
      g.fillStyle = bg; g.fillRect(0, 0, W2, H2); g.fillStyle = fg || (H[1] === bg ? '#ffffff' : H[1]);
      g.font = FONT(800, Math.round(H2 * 0.74)); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, W2 / 2, H2 / 2 + H2 * 0.05, W2 - 40);
    }), toneMapped: false }));
    m.position.copy(pos); m.lookAt(pos.clone().add(facing)); signs.push(m); return m;
  }

  // ---- free-standing grandstands for straight-sided grounds. Each has its own seats, outer wall and roof:
  //      none, a cantilever, a gabled roof on posts (with an optional centre pediment), a barrel vault, a row of
  //      small gables ('sawtooth', the old multi-span roof) or a tent-like fabric canopy on masts.
  const facadeTex = {}, facB = (style) => (B['fac_' + style] ||= builder());
  function makeFacadeTex(style) {
    const t = canvasTex(256, 256, (g, w, h) => {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
      if (style === 'brick') {
        for (let y = 0; y < h; y += 16) for (let x = ((y / 16) % 2) * 16 - 16; x < w; x += 32) { const k = 205 + Math.floor(R() * 50); g.fillStyle = `rgb(${k},${k - 8},${k - 14})`; g.fillRect(x + 1, y + 1, 30, 14); }
        g.fillStyle = '#2a2f36'; for (const x of [40, 168]) g.fillRect(x, 110, 48, 78);
        g.fillStyle = '#efe9df'; for (const x of [34, 162]) g.fillRect(x, 102, 60, 8);
      } else if (style === 'arches') {
        g.fillStyle = '#23272c'; for (const x of [26, 154]) { g.fillRect(x, 116, 76, 140); g.beginPath(); g.arc(x + 38, 116, 38, Math.PI, 0); g.fill(); }
        g.fillStyle = '#dcd6cc'; g.fillRect(0, 34, w, 10); g.fillRect(0, 0, w, 6);
      } else if (style === 'glass') {
        g.fillStyle = '#c9d2d8'; g.fillRect(0, 0, w, h);
        for (let y = 0; y < h; y += 64) for (let x = 0; x < w; x += 64) { const k = 70 + Math.floor(R() * 40); g.fillStyle = `rgb(${k},${k + 25},${k + 45})`; g.fillRect(x + 4, y + 4, 56, 56); }
      } else {
        g.fillStyle = '#d4d8dc'; for (let x = 0; x < w; x += 32) g.fillRect(x, 0, 3, h); g.fillStyle = '#bfc4c9'; g.fillRect(0, 124, w, 6);
      }
    });
    t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
  }
  const TINTS = { classic: [bDeep, bDeep, bAltDeep, '#c9b9a0', '#efe9df'], modern: ['#eef1f3', '#cfd6dc', bDeep, '#d9dde0'], municipal: ['#b9bcbf', '#9aa0a6', '#d0c8b8', bDeep],
    campus: [bDeep, bAltDeep, '#d8cdb8', bDeep], industrial: [bDeep, '#8a8f94', '#5a5f66', bAltDeep] };
  const ROOFS = { classic: ['gable', 'gable', 'sawtooth', 'barrel', 'none'], modern: ['cantilever', 'cantilever', 'canopy', 'none', 'canopy'], municipal: ['none', 'none', 'cantilever', 'barrel'],
    campus: ['none', 'gable', 'cantilever', 'none', 'barrel'], industrial: ['sawtooth', 'barrel', 'cantilever', 'none'] };
  const FACADES = { classic: ['brick', 'brick', 'arches'], modern: ['glass', 'clad', 'clad'], municipal: ['clad', 'open', 'open'], campus: ['arches', 'brick', 'brick'], industrial: ['brick', 'clad', 'open'] };
  const ROOFCOLS = { classic: [bDeep, bDeep, bAltDeep, '#3a3f45'], modern: ['#eef1f3', '#cfd6dc', '#f4f4f2', bDeep], municipal: ['#9aa2aa', '#7d858c', bDeep], campus: [bDeep, '#3a3f45', bAltDeep], industrial: ['#6b6f73', bDeep, '#5b6066'] };
  function standSpec(long, big, ch = character) {
    return {
      rows: long ? (big ? 14 + Math.floor(R() * 12) : 5 + Math.floor(R() * 11)) : 4 + Math.floor(R() * 7),
      rise: 0.3 + R() * 0.14, front: 0.9 + R() * 1.4, roof: pick(ROOFS[ch]), facade: pick(FACADES[ch]), tint: pick(TINTS[ch]), roofCol: pick(ROOFCOLS[ch]),
      steel: ch === character ? steelCol : pick([bDeep, '#e9ecef', '#9aa2aa', '#3a3f45']),
      scheme: pick(['team', 'team', 'confetti', 'municipal', ch === 'classic' || ch === 'campus' ? 'wood' : 'team']), teamPat: pick(['solid', 'stripes', 'blocks']),
      muni: pick([bMid, bAlt, '#8a9096', bMid]), salt: Math.floor(R() * 1000),
      gondola: R() < 0.3, sign: R() < 0.65, portals: R() < 0.6, pediment: R() < 0.55, press: R() < 0.4,
    };
  }
  function seatCol(sp, k, r) {
    if (sp.scheme === 'confetti') return confetti[Math.floor(hash1(k * 7 + (r >> 1) * 13 + sp.salt) * confetti.length)];
    if (sp.scheme === 'municipal') return col(sp.muni);
    if (sp.scheme === 'wood') return col(r % 2 ? '#9a6a3c' : '#a87a48');
    return sp.teamPat === 'stripes' ? seatCols[r % 2] : sp.teamPat === 'blocks' ? seatCols[k % 2] : seatCols[0];
  }
  const darkC = col('#1d2125');
  let roofLamps = false;
  function buildStand(side, cu, len, sp, frame) {
    const f = frame || sideFrame(side), uid = unitNo++, Dr = 0.8, n = sp.rows, hf = sp.front, rise = sp.rise;
    const back = n * Dr, top = hf + (n - 1) * rise, par = top + 1.05, hasRoof = sp.roof !== 'none';
    const hr = top + 2.7 + R() * 0.8, roofDepth = Math.min(back + 1.2, 8 + R() * 8), dF = back + 0.4 - roofDepth, dB = back + 0.4;
    const tint = col(sp.tint), roofC = col(sp.roofCol), roofU = shade(sp.roofCol, 0.55), steel = col(sp.steel);
    const u0 = cu - len / 2, u1 = cu + len / 2, nd = f.n.clone(), inV = nd.clone().negate(), down = up.clone().negate(), tv = f.t.clone();
    const P3 = (u, d, h) => at(f, u, d, h, new THREE.Vector3());
    const Q4 = (b, uA, uB, dA, hA, dB2, hB2, want, c) => quad(b, P3(uA, dA, hA), P3(uB, dA, hA), P3(uB, dB2, hB2), P3(uA, dB2, hB2), want, c);
    const treadH = (d) => hf + Math.min(n - 1, Math.max(0, Math.floor(d / Dr))) * rise;
    const nB = Math.max(1, Math.round(len / 9)), aisleW = 1.2, bw = (len - (nB - 1) * aisleW) / nB;
    const blocks = Array.from({ length: nB }, (_, k) => [u0 + k * (bw + aisleW), u0 + k * (bw + aisleW) + bw]);
    const portalRow = n >= 9 && sp.portals ? Math.floor(n * 0.45) : -1;
    Q4(B.stand, u0, u1, 0, 0, 0, hf, inV, shade(sp.tint, 0.72));                                   // front wall
    for (let r = 0; r < n; r++) {
      const h = hf + r * rise, d0 = r * Dr, d1 = d0 + Dr;
      blocks.forEach(([a, b], k) => {
        Q4(B.stand, a, b, d0, h, d1, h, up, seatCol(sp, k, r));
        if (k < nB - 1) Q4(B.stand, b, blocks[k + 1][0], d0, h, d1, h, up, aisle);
        const pm = (a + b) / 2;
        for (let x = a + 0.28; x < b - 0.2; x += 0.52) {
          if (r >= portalRow && r <= portalRow + 1 && Math.abs(x - pm) < 1.3) continue;
          capacity++; const p = P3(x, d0 + Dr * 0.55, h);
          fans.push({ x: p.x, y: p.y, z: p.z, shade: hasRoof && d1 > dF + 0.5 ? 0.62 : 1, team: awaySection(side, 0.5 + x / f.span) ? 1 : 0, block: uid * 131 + r * 3 + k * 17 });
        }
      });
      if (r < n - 1) Q4(B.stand, u0, u1, d1, h, d1, h + rise, inV, concrete);
    }
    if (portalRow >= 0) for (const [a, b] of blocks) {                                             // vomitories
      const pm = (a + b) / 2, h = hf + portalRow * rise;
      boxQ(B.stand, P3(pm, portalRow * Dr + Dr, h + 0.8), tv.clone().multiplyScalar(1.0), new THREE.Vector3(0, 0.8, 0), nd.clone().multiplyScalar(Dr * 0.98), darkC);
    }
    const hWall = hasRoof ? hr : par;
    Q4(B.stand, u0, u1, back, top, back, par, inV, shade(sp.tint, 0.85));                          // parapet
    Q4(B.stand, u0, u1, 0, hf - 0.05, back, top - 0.05, down, concrete);                            // underside of the seating
    if (sp.facade === 'open') {                                                                     // exposed raker beams and columns
      const nr = Math.max(2, Math.ceil(len / 4));
      for (let k = 0; k <= nr; k++) {
        const u = u0 + 0.2 + (len - 0.4) * k / nr;
        beam(B.stand, P3(u, 0.2, hf - 0.15), P3(u, back - 0.1, top - 0.2), 0.25, concrete, 0.45);
        beam(B.stand, P3(u, back - 0.25, 0), P3(u, back - 0.25, top), 0.3, concrete);
        beam(B.stand, P3(u, back * 0.5, 0), P3(u, back * 0.5, (hf + top) * 0.5), 0.26, concrete);
      }
      Q4(B.stand, u0, u1, back, top, back, hWall, nd, shade(sp.tint, 0.8));
    } else {
      facadeTex[sp.facade] ||= makeFacadeTex(sp.facade);
      quad(facB(sp.facade), P3(u0, back, 0), P3(u1, back, 0), P3(u1, back, hWall), P3(u0, back, hWall), nd, tint, [[0, 0], [len / 8, 0], [len / 8, hWall / 8], [0, hWall / 8]]);
      // end walls follow the stepped profile
      const poly = [[0, 0], [0, hf]];
      for (let r = 0; r < n; r++) { poly.push([r * Dr, hf + r * rise]); poly.push([(r + 1) * Dr, hf + r * rise]); }
      poly.push([back, hWall], [back, 0]);
      const clean = poly.filter((p, i) => i === 0 || p[0] !== poly[i - 1][0] || p[1] !== poly[i - 1][1]);
      const trisE = THREE.ShapeUtils.triangulateShape(clean.map(([d, h]) => new THREE.Vector2(d, h)), []);
      for (const [e, uu] of [[-1, u0], [1, u1]]) { const Vs = clean.map(([d, h]) => P3(uu, d, h)); trisE.forEach(([a, b, c]) => tri(B.stand, Vs[a], Vs[b], Vs[c], tv.clone().multiplyScalar(e), shade(sp.tint, 0.9))); }
    }
    let lampD = dF + 0.3, lampH = hr - 0.6;
    if (hasRoof) {
      const ext2 = 0.35, ua = u0 - ext2, ub = u1 + ext2;
      if (sp.roof === 'cantilever') {
        const hF2 = hr + roofDepth * 0.06;
        Q4(B.stand, ua, ub, dB, hr, dF, hF2, up, roofC); Q4(B.stand, ua, ub, dB, hr - 0.45, dF, hF2 - 0.45, down, roofU); Q4(B.stand, ua, ub, dF, hF2 - 0.45, dF, hF2, inV, roofU);
        const nT = Math.max(2, Math.round(len / 7));
        for (let k = 0; k < nT; k++) { const u = u0 + 0.5 + (len - 1) * k / (nT - 1); beam(B.stand, P3(u, dB, hr - 0.4), P3(u, dB, hr + 4.5), 0.35, steel); beam(B.stand, P3(u, dB, hr + 4.5), P3(u, dF + 1, hF2 + 0.1), 0.16, steel); }
        lampH = hF2 - 0.55;
      } else if (sp.roof === 'gable') {
        const dm = (dF + dB) / 2, pitch = 1.6 + R() * 1.6;
        Q4(B.stand, ua, ub, dF - 0.4, hr, dm, hr + pitch, inV.clone().add(up), roofC); Q4(B.stand, ua, ub, dm, hr + pitch, dB + 0.4, hr, nd.clone().add(up), roofC);
        Q4(B.stand, ua, ub, dF - 0.4, hr - 0.05, dm, hr + pitch - 0.05, down, roofU); Q4(B.stand, ua, ub, dm, hr + pitch - 0.05, dB + 0.4, hr - 0.05, down, roofU);
        for (const [e, uu] of [[-1, ua], [1, ub]]) { const g3 = [P3(uu, dF - 0.4, hr), P3(uu, dm, hr + pitch), P3(uu, dB + 0.4, hr)]; tri(B.stand, ...g3, tv.clone().multiplyScalar(e), tint); tri(B.stand, ...g3, tv.clone().multiplyScalar(-e), roofU); }
        if (sp.pediment && len > 14) {                                                             // centre gable facing the field
          const pw = Math.min(10, len * 0.3), ph = pw * 0.32, pp = [P3(cu - pw / 2, dF - 0.45, hr), P3(cu + pw / 2, dF - 0.45, hr), P3(cu, dF - 0.45, hr + ph)];
          tri(B.stand, ...pp, inV, tint); tri(B.stand, ...pp, nd, roofU);
          quad(B.stand, pp[0], pp[2], P3(cu, dm, hr + ph), P3(cu - pw / 2, dm, hr), inV.clone().add(tv.clone().negate()).add(up), roofC);
          quad(B.stand, pp[1], pp[2], P3(cu, dm, hr + ph), P3(cu + pw / 2, dm, hr), inV.clone().add(tv).add(up), roofC);
        }
      } else if (sp.roof === 'barrel') {
        const segs = 8, rz = 1.6 + R() * 1.6, dA = dF - 0.3, dZ = dB + 0.3;
        for (let k = 0; k < segs; k++) {
          const t0 = k / segs, t1 = (k + 1) / segs, h0 = hr + Math.sin(Math.PI * t0) * rz, h1 = hr + Math.sin(Math.PI * t1) * rz;
          const d0 = dA + (dZ - dA) * t0, d1 = dA + (dZ - dA) * t1;
          Q4(B.stand, ua, ub, d0, h0, d1, h1, up, roofC); Q4(B.stand, ua, ub, d0, h0 - 0.08, d1, h1 - 0.08, down, roofU);
        }
        lampD = dA + 0.3;
      } else if (sp.roof === 'sawtooth') {
        const bays = Math.max(2, Math.round(len / 5.5)), bwid = (ub - ua) / bays, pitch = 1.4 + R() * 1.2;
        for (let k = 0; k < bays; k++) {
          const a = ua + k * bwid, b = a + bwid, m = (a + b) / 2;
          for (const [x0, x1] of [[a, m], [b, m]]) {
            const qa = [P3(x0, dF - 0.3, hr), P3(x0, dB + 0.3, hr), P3(x1, dB + 0.3, hr + pitch), P3(x1, dF - 0.3, hr + pitch)];
            quad(B.stand, ...qa, up, roofC); quad(B.stand, ...qa, down, roofU);
          }
          const gf = [P3(a, dF - 0.3, hr), P3(b, dF - 0.3, hr), P3(m, dF - 0.3, hr + pitch)];
          tri(B.stand, ...gf, inV, k % 2 ? tint : shade(sp.tint, 1.08)); tri(B.stand, ...gf, nd, roofU);
          const gb = [P3(a, dB + 0.3, hr), P3(b, dB + 0.3, hr), P3(m, dB + 0.3, hr + pitch)]; tri(B.stand, ...gb, nd, tint);
        }
      } else if (sp.roof === 'canopy') {
        const bays = Math.max(2, Math.round(len / 9)), bwid = (ub - ua) / bays, white = col('#f6f6f2'), whiteU = col('#c9cdd0');
        for (let k = 0; k < bays; k++) {
          const a = ua + k * bwid, b = a + bwid, m = (a + b) / 2, pk = P3(m, (dF + dB) / 2, hr + 2.6);
          const cs = [P3(a, dF, hr), P3(b, dF, hr), P3(b, dB, hr), P3(a, dB, hr)];
          for (let i = 0; i < 4; i++) { tri(B.stand, cs[i], cs[(i + 1) % 4], pk, up, white); tri(B.stand, cs[i], cs[(i + 1) % 4], pk, down, whiteU); }
          const mt = P3(m, dB + 0.6, hr + 6.5);
          beam(B.stand, P3(m, dB + 0.6, top), mt, 0.28, steel);
          beam(B.stand, mt, pk, 0.05, steel); beam(B.stand, mt, cs[0], 0.04, steel); beam(B.stand, mt, cs[1], 0.04, steel);
        }
      }
      if (['gable', 'barrel', 'sawtooth'].includes(sp.roof)) {                                    // front posts
        const nP = Math.max(2, Math.round(len / 6.5)), dP = Math.max(0.3, dF + 0.1);
        for (let k = 0; k < nP; k++) { const u = u0 + 0.25 + (len - 0.5) * k / (nP - 1); beam(B.stand, P3(u, dP, treadH(dP)), P3(u, dP, hr), 0.2, steel); }
      }
      if (sp.sign && sp.roof !== 'canopy') signMesh((sp.signText || opt.home.name || name).toUpperCase(), Math.min(len * 0.55, 26), 1.1, P3(cu, Math.max(0, dF) - 0.5, hr - 0.15), inV);
      if (lightStyle === 'roof') { quad(B.lamp, P3(u0, lampD, lampH), P3(u1, lampD, lampH), P3(u1, lampD + 1.2, lampH), P3(u0, lampD + 1.2, lampH), down, null); roofLamps = true; }
      if (sp.gondola) {
        const gw = Math.min(9, len * 0.3), gd = Math.max(dF + 1.3, back * 0.6);
        boxQ(B.stand, P3(cu, gd, hr - 1.5), tv.clone().multiplyScalar(gw / 2), new THREE.Vector3(0, 0.85, 0), nd.clone().multiplyScalar(1.1), tint);
        boxQ(B.stand, P3(cu, gd - 1.13, hr - 1.4), tv.clone().multiplyScalar(gw / 2 - 0.3), new THREE.Vector3(0, 0.35, 0), nd.clone().multiplyScalar(0.03), darkC);
      }
    } else if (sp.press && len > 12) {                                                             // press box on the back of an open stand
      const w = Math.min(7, len * 0.3), y0 = top + 0.2, dc = back + 1.4;
      boxQ(B.stand, P3(cu, dc, y0 + 1.3), tv.clone().multiplyScalar(w / 2), new THREE.Vector3(0, 1.3, 0), nd.clone().multiplyScalar(1.5), tint);
      boxQ(B.stand, P3(cu, dc - 1.52, y0 + 1.6), tv.clone().multiplyScalar(w / 2 - 0.3), new THREE.Vector3(0, 0.5, 0), nd.clone().multiplyScalar(0.03), darkC);
      boxQ(B.stand, P3(cu, dc, y0 + 2.7), tv.clone().multiplyScalar(w / 2 + 0.3), new THREE.Vector3(0, 0.1, 0), nd.clone().multiplyScalar(1.8), roofC);
    }
    grow(side, back + (hasRoof ? 1 : 3.5), hasRoof ? hr + (sp.roof === 'canopy' ? 6.5 : 3.5) : par + 2.8);
  }
  // a small clubhouse pavilion with a pitched roof and a balcony (between split stands, or in a corner)
  function pavilion(f, cu, d0, w, sp) {
    const c = at(f, cu, d0 + 4, 0), t = f.t.clone(), nd = f.n.clone(), h = 6.6;
    wallBox(B.stand, c, t, nd, w / 2, 4, h, sp.tint);
    gableRoof(B.stand, c, t, nd, w / 2, 4, h, 2.6, sp.roofCol, sp.tint);
    boxQ(B.stand, at(f, cu, d0 - 0.4, 3.4), t.clone().multiplyScalar(w / 2), new THREE.Vector3(0, 0.08, 0), nd.clone().multiplyScalar(0.8), col(sp.steel));
    beam(B.stand, at(f, cu - w / 2, d0 - 1.1, 3.4), at(f, cu + w / 2, d0 - 1.1, 3.4), 0.05, col('#f2efe6'));
    beam(B.stand, at(f, cu - w / 2, d0 - 1.1, 4.4), at(f, cu + w / 2, d0 - 1.1, 4.4), 0.05, col('#f2efe6'));
    signMesh((opt.home.short || opt.home.name).toUpperCase(), Math.min(w * 0.7, 8), 0.9, at(f, cu, d0 - 0.05, 5.6), f.n.clone().negate());
  }
  const house = standSpec(true, college);                         // the ground's own style; patchwork grounds roll each side separately
  function standSide(side) {
    const f = sideFrame(side), long = side === 'main' || side === 'opp', span = f.span;
    const sp = layout === 'patchwork' && side !== 'main' ? standSpec(long, false, pick(['classic', 'modern', 'municipal', 'campus', 'industrial']))
      : side === 'main' ? house
      : { ...house, rows: long ? Math.max(4, house.rows - Math.floor(R() * 7)) : 4 + Math.floor(R() * 6), roof: R() < (long ? 0.35 : 0.55) ? 'none' : house.roof, gondola: false, pediment: false, sign: R() < 0.3, signText: name };
    const plan = pick(long ? ['full', 'full', 'center', 'wings', 'split'] : ['full', 'center', 'center']);
    // stands sit centred on their side of the field (an old ground's character comes from the mix of stands, not from offsets)
    if (plan === 'full') { R(); buildStand(side, 0, span * (0.72 + R() * 0.2), sp); }
    else if (plan === 'center') { const len = span * (0.38 + R() * 0.27); R(); buildStand(side, 0, len, sp); }
    else if (plan === 'wings') {
      const cl = span * (0.34 + R() * 0.14), wl = Math.max(6, (span * 0.92 - cl) / 2 - 1.2);
      buildStand(side, 0, cl, sp);
      const ws = { ...sp, rows: Math.max(4, Math.round(sp.rows * (0.45 + R() * 0.2))), roof: R() < 0.5 ? 'none' : sp.roof, gondola: false, pediment: false, sign: false, portals: false, press: false };
      for (const e of [-1, 1]) buildStand(side, e * (cl / 2 + 1.2 + wl / 2), wl, ws);
    } else {
      const gap = 9 + R() * 4, l2 = (span * (0.85 + R() * 0.1) - gap) / 2;
      for (const e of [-1, 1]) buildStand(side, e * (gap / 2 + l2 / 2), l2, sp);
      pavilion(f, 0, 0.6, gap - 1.5, sp); grow(side, 9, 9.5);
    }
  }
  // a tall end wall in the club's colours, sponsor panels on its face and a few rows of seats on top
  function wallSide(side) {
    const f = sideFrame(side), len = f.span * (0.8 + R() * 0.15), hW = 5 + R() * 4.5, dW = 2.6 + R() * 2.4, rows = 3 + Math.floor(R() * 4);
    const wc = pick([bDeep, bDeep, H[0], bAltDeep, '#3b4a5a']), inV = f.n.clone().negate();
    boxQ(B.stand, at(f, 0, dW / 2, hW / 2), f.t.clone().multiplyScalar(len / 2), new THREE.Vector3(0, hW / 2, 0), f.n.clone().multiplyScalar(dW / 2), col(wc));
    const np = 2 + Math.floor(R() * 2);
    for (let k = 0; k < np; k++) signMesh(pick(opt.sponsors), Math.min(8, len / (np + 1)), 1.5, at(f, -len / 2 + len * (k + 1) / (np + 1), -0.06, hW * (0.42 + R() * 0.2)), inV, '#f4f2ea', '#1c2024');
    buildBleacher({ ...f, y: hW }, side, 0, len * 0.94, rows, false);
    grow(side, dW + rows * 0.7 + 0.5, hW + rows * 0.32 + 1.6);
  }
  // neighbourhood houses right behind the end, several with bleachers on their flat roofs
  const houseCols = ['#c9b9a0', '#9fb5c4', '#d8c48e', '#b5a8c9', '#a9c4a0', '#e2ddd3', '#c79a8a', '#8fa3b5'];
  function rooftopsSide(side) {
    const f = sideFrame(side), d0 = 3.5 + R() * 2.5;
    for (let u = -f.span * 0.58; u < f.span * 0.58;) {
      const w = 6.5 + R() * 2.5, floors = R() < 0.75 ? 3 : 2, hH = floors * 3.1 + 0.6, dpt = 10 + R() * 4, c = pick(houseCols);
      const base = at(f, u + w / 2, d0 + dpt / 2, 0);
      wallBox(B.stand, base, f.t, f.n, w / 2, dpt / 2, hH, c);
      boxQ(B.stand, at(f, u + w / 2, d0 + dpt / 2, hH + 0.18), f.t.clone().multiplyScalar(w / 2 + 0.25), new THREE.Vector3(0, 0.18, 0), f.n.clone().multiplyScalar(dpt / 2 + 0.25), shade(c, 0.62));
      if (R() < 0.3) { const fr = { ...f, o: f.o.clone().addScaledVector(f.n, d0 + 0.6), y: hH + 0.36, dOff: d0 }; buildBleacher(fr, side, u + w / 2, w - 0.9, 3 + Math.floor(R() * 4), false); }
      u += w + 0.8 + R() * 1.6;
    }
    grow(side, d0 + 15, 14);
  }
  for (const side of ['main', 'opp', 'endL', 'endR']) {
    if (kinds[side] === 'stand') standSide(side);
    else if (kinds[side] === 'wall') wallSide(side);
    else if (kinds[side] === 'rooftops') rooftopsSide(side);
    else if (kinds[side] === 'bleacher') bleacherSide(side);
    else if (kinds[side] === 'berm') bermSide(side);
    else if (kinds[side] === 'rail') railSide(side);
    else if (kinds[side] === 'building') buildingSide(side);
    else if (kinds[side] === 'hillside') {                                                       // the bank itself is terrain, built with the surroundings;
      const sE = (side === 'main' || side === 'opp' ? bz : ax) + 1.2;                             // reserve its full depth and height so scoreboards and
      grow(side, 1.2 + bankDepth + 1, grade * (sE + bankDepth) + (bankGrade - grade) * bankDepth + 1);   // light poles go behind and above the fans
    }
  }

  // ---- corners on straight-sided grounds: an angled stand, an angled bleacher, or an angled wall with seats on top,
  // each facing the middle of the field and sized to fit the gap between the side and end stands (bowls and
  // horseshoes already wrap their corners)
  const cornerPieces = [];
  if (layout !== 'bowl' && layout !== 'horseshoe' && terrainKind !== 'slope') {
    const mode = pick(['none', 'none', 'pair', 'pair', 'all', 'some']), pairSide = pick(['main', 'opp']);
    const style0 = pick(['stand', 'bleacher', 'wall']);
    const blocked = (k) => ['rooftops', 'berm', 'hillside'].includes(kinds[k]);
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const sideK = sz < 0 ? 'main' : 'opp', endK = sx < 0 ? 'endL' : 'endR';
      const on = mode === 'all' || (mode === 'pair' && sideK === pairSide) || (mode === 'some' && R() < 0.5);
      if (!on || blocked(sideK) || blocked(endK)) continue;
      const n = new THREE.Vector3(sx * ax, 0, sz * bz).normalize(), t = new THREE.Vector3(-n.z, 0, n.x), off = 1.5 + R();
      // half-length so neither end reaches the side stand (beyond 0.8 ax) or the end stand (beyond 0.78 bz)
      const c = new THREE.Vector3(sx * ax, 0, sz * bz).addScaledVector(n, off);
      const room = (end) => { let lo = 0, hi = 14; for (let k = 0; k < 20; k++) { const m = (lo + hi) / 2, q = c.clone().addScaledVector(t, end * m); if (Math.abs(q.x) >= 0.8 * ax + 1 && Math.abs(q.z) >= 0.78 * bz + 1) lo = m; else hi = m; } return lo; };
      const half = Math.min(room(1), room(-1)); if (half < 3) continue;
      const len = 2 * half * (0.85 + R() * 0.15), style = mode === 'some' ? pick(['stand', 'bleacher', 'wall']) : style0;
      const fr = { o: c, n, t, span: len };
      if (style === 'bleacher') buildBleacher(fr, sideK, 0, len, 4 + Math.floor(R() * 5), false);
      else if (style === 'stand') buildStand(sideK, 0, len, { ...house, rows: 4 + Math.floor(R() * 5), roof: R() < 0.5 ? 'none' : house.roof, gondola: false, pediment: false, sign: false, portals: false, press: false }, fr);
      else {
        const rows = 3 + Math.floor(R() * 3), hW = 2.6 + R() * 2.4, dW = rows * 0.7 + 1.2, wc = pick([bDeep, bDeep, H[0], '#b9b3a6', '#6d7680']);
        boxQ(B.stand, at(fr, 0, dW / 2, hW / 2), t.clone().multiplyScalar(len / 2), new THREE.Vector3(0, hW / 2, 0), n.clone().multiplyScalar(dW / 2), col(wc));
        boxQ(B.stand, at(fr, 0, dW / 2, hW + 0.06), t.clone().multiplyScalar(len / 2 + 0.15), new THREE.Vector3(0, 0.06, 0), n.clone().multiplyScalar(dW / 2 + 0.15), col('#d9dde0'));
        if (R() < 0.7) signMesh(pick(opt.sponsors), Math.min(6, len * 0.6), 1.1, at(fr, 0, -0.06, hW * 0.55), n.clone().negate(), '#f4f2ea', '#1c2024');
        buildBleacher({ ...fr, o: c.clone().addScaledVector(n, 0.4), y: hW + 0.12 }, sideK, 0, len - 0.6, rows, false);
      }
      cornerPieces.push(style); grow(sideK, off + 12, 9); grow(endK, off + 12, 9);
    }
  }

  // ---- assemble meshes
  const group = new THREE.Group(); group.name = `Stadium:${name}`;
  const add = (geo, mat, cast = false, recv = false) => { if (!geo.attributes.position.count) return null; const m = new THREE.Mesh(geo, mat); m.castShadow = cast; m.receiveShadow = recv; group.add(m); return m; };
  const standMesh = add(toGeo(B.stand), matStand, true, true);
  for (const [style, tex] of Object.entries(facadeTex)) add(toGeo(B['fac_' + style]), new THREE.MeshLambertMaterial({ map: tex, vertexColors: true }), true, true);
  signs.forEach((m) => group.add(m));
  add(toGeo(B.ribbon), matRibbon);
  add(toGeo(B.clad), matClad, true, false);
  add(toGeo(B.roofTop), matRoof, true, false);
  add(toGeo(B.roofUnder), matRoofUnder, true, true);
  add(toGeo(B.lamp), matLampStrip);

  // roof trusses: one instanced box, two beams per truss
  if (roofInfo.length) {
    const box = new THREE.BoxGeometry(1, 1, 1);
    const im = new THREE.InstancedMesh(box, matSteel, roofInfo.length * 2);
    const m4 = new THREE.Matrix4(), qn = new THREE.Quaternion(), sc = new THREE.Vector3(), mid = new THREE.Vector3(), dir = new THREE.Vector3(), zAxis = new THREE.Vector3(0, 0, 1);
    const beam = (k, p0, p1, w) => { mid.addVectors(p0, p1).multiplyScalar(0.5); dir.subVectors(p1, p0); const len = dir.length(); qn.setFromUnitVectors(zAxis, dir.normalize()); sc.set(w, w, len); m4.compose(mid, qn, sc); im.setMatrixAt(k, m4); };
    roofInfo.forEach((r, k) => {
      const top = Qp(r.i, r.dB, r.hB + 7.5), base = Qp(r.i, r.dB, r.hB), front = Qp(r.i, r.dF + 1, r.hF + 0.2);
      beam(k * 2, base, top, 0.7); beam(k * 2 + 1, top, front, 0.45);
    });
    im.castShadow = true; group.add(im);
  }

  // ---- pitch
  const marginX = ax + 4, marginZ = bz + 4;
  const ppm = 24; // pixels per metre on the pitch texture
  const apronCol = { grass: '#4f8a3c', track: pick(['#7d8079', '#4f8a3c']), turf: '#2f5f3a' }[apron];
  const trackCol = pick(['#a8493a', '#b5523c', '#c0603e', '#a8493a', '#3e5f8f', '#5b4280']);
  // end-line paint is a per-ground choice. The place / mascot split (SOUTHIE / DOCKERS) only applies when the club's
  // short name is a mascot at the end of its full name; clubs like Brighton Hill or Our Lady of the Harbor never split.
  const paintRoll = R();
  const endWords = (() => {
    const full = (opt.home.name || '').toUpperCase().trim(), short = (opt.home.short || '').toUpperCase().trim();
    const mascot = short && short !== full && full.endsWith(' ' + short) ? short : null;
    const choices = ['none', 'none', 'one', 'ground', ...(mascot ? ['split', 'split'] : [])];
    const paint = opt.fieldPaint !== 'auto' && (opt.fieldPaint !== 'split' || mascot) ? opt.fieldPaint : choices[Math.floor(paintRoll * choices.length)];
    if (paint === 'split') return [full.slice(0, -mascot.length - 1), mascot];
    if (paint === 'one') return [full, null];
    if (paint === 'ground') return [full, name.toUpperCase()];
    return null;
  })();
  const texPitch = canvasTex(Math.min(2048, Math.ceil(marginX * 2 * ppm)), Math.min(2048, Math.ceil(marginZ * 2 * ppm)), (g, w, h) => {
    const sx = w / (marginX * 2), sz = h / (marginZ * 2);
    g.fillStyle = apronCol; g.fillRect(0, 0, w, h);
    const fx = (x) => (x + marginX) * sx, fz = (z) => (z + marginZ) * sz;
    const gx0 = fx(vx(V.view.x)), gx1 = fx(vx(V.view.x + V.view.width)), gz0 = fz(vz(V.view.y)), gz1 = fz(vz(V.view.y + V.view.height));
    const stripes = 16 + Math.floor(R() * 8);
    if (lanes) {
      // running track: a rounded ring, straight along the sides, swinging wide around the benches at the ends
      const rr = (off, sideOff, endOff, r) => { g.beginPath(); g.roundRect(fx(-L / 2 - endOff - off), fz(-W / 2 - sideOff - off), (L + 2 * (endOff + off)) * sx, (W + 2 * (sideOff + off)) * sz, (r + off) * sx); };
      const r0 = trackIn.end + 2, outer = lanes * laneW;
      g.fillStyle = trackCol; rr(outer + 0.5, trackIn.side, trackIn.end, r0); g.fill();
      g.save(); rr(0, trackIn.side, trackIn.end, r0); g.clip();
      for (let i = -stripes; i < stripes * 3; i++) { g.fillStyle = i % 2 ? '#5a9a45' : '#4f8f3d'; g.fillRect(gx0 + (gx1 - gx0) * i / stripes, 0, (gx1 - gx0) / stripes + 1, h); }
      g.restore();
      g.strokeStyle = 'rgba(255,255,255,0.8)'; g.lineWidth = Math.max(1.5, 0.05 * sx);
      for (let k = 0; k <= lanes; k++) { rr(k * laneW, trackIn.side, trackIn.end, r0); g.stroke(); }
      g.lineWidth = Math.max(2, 0.08 * sx);                                  // start and finish lines across the far straight
      for (const x of [-L * 0.28, L * 0.3]) { g.beginPath(); g.moveTo(fx(x), fz(-W / 2 - trackIn.side)); g.lineTo(fx(x), fz(-W / 2 - trackIn.side - lanes * laneW)); g.stroke(); }
    } else {
      for (let i = 0; i < stripes; i++) { g.fillStyle = i % 2 ? '#5a9a45' : '#4f8f3d'; g.fillRect(gx0 + (gx1 - gx0) * i / stripes, gz0, (gx1 - gx0) / stripes + 1, gz1 - gz0); }
    }
    // end-line wordmarks, like a college end zone: the club's name behind one end and its short name (or the ground's) behind the other
    if (endWords) {
      const bandH = Math.min(2.6, (lanes ? trackIn.end : runEnd) - 1.6), span = W * 0.46;
      for (const e of [-1, 1]) {
        const word = endWords[e < 0 ? 0 : 1]; if (!word) continue;
        const cx = fx(e * (L / 2 + 0.9 + bandH / 2)), cz = fz(0);
        g.save(); g.translate(cx, cz); g.rotate(e < 0 ? -Math.PI / 2 : Math.PI / 2);
        g.font = FONT(800, Math.round(bandH * sx)); g.textAlign = 'center'; g.textBaseline = 'middle';
        g.lineJoin = 'round'; g.lineWidth = Math.max(3, 0.32 * sx); g.strokeStyle = 'rgba(250,250,245,0.92)';
        g.strokeText(word, 0, bandH * 0.06 * sx, span * sz); g.fillStyle = H[0]; g.fillText(word, 0, bandH * 0.06 * sx, span * sz);
        g.restore();
      }
    }
    for (let i = 0; i < 2500; i++) { g.fillStyle = `rgba(${R() < 0.5 ? '255,255,255' : '0,0,0'},0.035)`; g.fillRect(R() * w, R() * h, 3, 3); }
    // field boundary, bench pads and coach boxes from the venue layout
    g.strokeStyle = 'rgba(245,245,240,0.9)'; g.lineWidth = Math.max(2, 0.1 * sx); g.strokeRect(fx(-L / 2), fz(-W / 2), L * sx, W * sz);
    const bl = V.bench.length * YD, bd = V.bench.depth * YD;
    for (const b of V.benches || []) { g.fillStyle = 'rgba(40,40,40,0.28)'; g.fillRect(fx(vx(b.x)) - (bd + 0.8) * sx / 2, fz(vz(b.y)) - (bl + 1) * sz / 2, (bd + 0.8) * sx, (bl + 1) * sz); }
    const cb = (V.coachBox ? V.coachBox.size : 2.4) * YD;
    for (const c of V.coachBoxes || []) { const t = c.team ? opt.away : opt.home; g.strokeStyle = t.colors[0]; g.lineWidth = Math.max(2, 0.12 * sx); g.strokeRect(fx(vx(c.x)) - cb * sx / 2, fz(vz(c.y)) - cb * sz / 2, cb * sx, cb * sz); }
  });
  const pitch = new THREE.Mesh(new THREE.PlaneGeometry(marginX * 2, marginZ * 2), new THREE.MeshLambertMaterial({ map: texPitch }));
  pitch.rotation.x = -Math.PI / 2; pitch.receiveShadow = true; group.add(pitch);
  // Ground, parking lot, apron and field are flat and nearly coplanar. Phones have little depth precision, so instead of
  // relying on height gaps they are painted first, back to front, without writing depth; everything else draws over them.
  const flat = (m, order) => { m.material.depthWrite = false; m.material.polygonOffset = true; m.material.polygonOffsetFactor = -1; m.material.polygonOffsetUnits = -4; m.renderOrder = order; };
  flat(pitch, -6);

  // ---- the Heaveball field: four striped quadrants, the runway along X (left runway, centre zone, right runway)
  //      and the out-of-bounds strips above and below the centre zone (brown on the park-brown field)
  const fieldMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const drawField = () => canvasTex(2000, Math.round(2000 * W / L), (g, w, h) => {
    const x1 = w * V.strip.x / V.field.width, x2 = w * (V.strip.x + V.strip.width) / V.field.width, z1 = h * V.strip.gap[0] / V.field.height, z2 = h * V.strip.gap[1] / V.field.height;
    const brown = opt.fieldStyle !== 'park-green';
    const stripeW = w / 20;
    for (let x = 0; x < w; x += stripeW) { g.fillStyle = Math.round(x / stripeW) % 2 ? '#4f8f45' : '#427f38'; g.fillRect(x, 0, stripeW + 1, h); }
    // runways: diamond checker
    const lane = (x0, x3) => { g.save(); g.beginPath(); g.rect(x0, z1, x3 - x0, z2 - z1); g.clip(); g.fillStyle = '#5e9a4f'; g.fillRect(x0, z1, x3 - x0, z2 - z1);
      const d = (z2 - z1) / 11.5; g.fillStyle = '#6aa95a';
      for (let yy = z1 - d; yy < z2 + d; yy += d) for (let xx = x0 - d; xx < x3 + d; xx += d) { if ((Math.round((xx - x0) / d) + Math.round((yy - z1) / d)) % 2) continue; g.beginPath(); g.moveTo(xx + d / 2, yy); g.lineTo(xx + d, yy + d / 2); g.lineTo(xx + d / 2, yy + d); g.lineTo(xx, yy + d / 2); g.fill(); }
      g.restore(); };
    lane(0, x1); lane(x2, w);
    // out-of-bounds strips
    g.fillStyle = brown ? '#9b7455' : '#5d9a4c'; g.fillRect(x1, 0, x2 - x1, z1); g.fillRect(x1, z2, x2 - x1, h - z2);
    if (brown) { for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(${R() < 0.5 ? '70,45,25' : '210,180,150'},0.06)`; g.fillRect(x1 + R() * (x2 - x1), R() < 0.5 ? R() * z1 : z2 + R() * (h - z2), 6, 2); } }
    // centre zone
    g.fillStyle = '#3d8a46'; g.fillRect(x1, z1, x2 - x1, z2 - z1);
    for (let i = 0; i < 14000; i++) { g.fillStyle = `rgba(${R() < 0.5 ? '255,255,255' : '0,0,0'},0.03)`; g.fillRect(R() * w, R() * h, 4, 4); }
    if (typeof opt.markings === 'function') { g.save(); g.translate(w / 2, h / 2); opt.markings(g, w / L, L, W); g.restore(); }
    drawCrest(g, w, h);
    if (opt.fieldLines !== false) drawLines(g, w, h);
  });
  // Matchroom markings, in venue yards (matchroom/src/view.js drawFieldLines)
  function drawLines(g, w, h) {
    const fw = V.field.width, fh = V.field.height;
    g.save(); g.scale(w / fw, h / fh);
    g.strokeStyle = g.fillStyle = 'rgba(247,249,245,.95)'; g.lineCap = 'butt';
    const line = (lw, p) => { g.lineWidth = lw; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(p[2], p[3]); g.stroke(); };
    g.lineWidth = 0.2; g.strokeRect(0.1, 0.1, fw - 0.2, fh - 0.2);
    for (const x of [V.strip.x, V.strip.x + V.strip.width]) line(0.2, [x, 0, x, fh]);
    for (const y of V.strip.gap) line(0.2, [0, y, fw, y]);
    const cx = fw / 2, cy = fh / 2;
    g.lineWidth = 0.25; g.beginPath(); g.arc(cx, cy, V.ringRadius || 2, 0, TAU); g.stroke();
    for (const [x, y] of [[10, 6], [40, 6], [10, 28], [40, 28]]) { g.beginPath(); g.arc(x, y, 0.35, 0, TAU); g.fill(); }
    for (const x of [1.9, fw - 1.9]) line(0.22, [x, cy - 1.5, x, cy + 1.5]);
    for (const x of [V.strip.x - 5.1, V.strip.x + V.strip.width + 5.1]) for (let i = 0; i < 4; i++) line(0.18, [x, cy - 1.5 + i * 0.8, x, cy - 1.05 + i * 0.8]);
    g.restore();
  }
  // image fields get the same markings composited on top
  let crestImg = null;
  const drawCrest = (g, w, h) => { if (!crestImg || !crestImg.naturalWidth) return; const sx = w / V.field.width, sy = h / V.field.height, size = 7.6;
    g.save(); g.globalAlpha = 0.3; g.drawImage(crestImg, (V.field.width / 2 - size / 2) * sx, (V.field.height / 2 - size / 2) * sy, size * sx, size * sy); g.restore(); };
  const withLines = (img) => canvasTex(img.width || 2000, img.height || 1360, (g, w, h) => { g.drawImage(img, 0, 0, w, h); drawCrest(g, w, h); if (opt.fieldLines !== false) drawLines(g, w, h); });
  const ft = opt.fieldTexture;
  const setFieldMap = (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; fieldMat.map = t; fieldMat.needsUpdate = true; };
  if (ft && ft.isTexture) setFieldMap(ft);
  else if (ft && typeof ft === 'string') { setFieldMap(drawField()); const loadField = () => new THREE.ImageLoader().load(ft, (img) => { const old = fieldMat.map; setFieldMap(withLines(img)); if (old) old.dispose(); });
    if (opt.centerCrest) { const ci = new Image(); ci.onload = () => { crestImg = ci; loadField(); }; ci.onerror = loadField; ci.src = opt.centerCrest; } else loadField(); }
  else if (ft && (ft instanceof HTMLImageElement || ft instanceof HTMLCanvasElement || (typeof ImageBitmap !== 'undefined' && ft instanceof ImageBitmap))) setFieldMap(withLines(ft));
  else setFieldMap(drawField());
  const field = new THREE.Mesh(new THREE.PlaneGeometry(L, W), fieldMat);
  field.rotation.x = -Math.PI / 2; field.position.y = 0.02; field.receiveShadow = true; group.add(field); flat(field, -5);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshLambertMaterial({ color: '#5d7350' }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.05; ground.receiveShadow = true; group.add(ground); flat(ground, -8);

  // ---- team benches: open wooden sideline benches (slatted seat and backrest on posts), one instanced draw call.
  //      The seat top is BENCH_SEAT metres up, so seated players can plant their feet on the turf in front.
  if ((V.benches || []).length) {
    const parts = [];
    const bl = V.bench.length * YD;
    const woods = ['#a0703f', '#94653a', '#ad7b47', '#9b6b3e'], legCol = pick(['#5a4430', '#7d848b', '#4b4f55']);
    for (const b of V.benches) {
      const t = b.team ? opt.away : opt.home, x = vx(b.x), z = vz(b.y), back = b.side < 0 ? -1 : 1;   // backrest away from the field
      const top = BENCH_SEAT;
      [-0.14, 0, 0.14].forEach((o, i) => parts.push([x + back * o, top - 0.02, z, 0.12, 0.04, bl, woods[i]]));               // seat slats
      [0.52, 0.7].forEach((hh, i) => parts.push([x + back * 0.25, hh + 0.08, z, 0.035, 0.12, bl, woods[i + 2]]));               // backrest slats
      const nLeg = 3;
      for (let k = 0; k < nLeg; k++) {
        const zz = z + (k / (nLeg - 1) - 0.5) * (bl - 0.4);
        parts.push([x - back * 0.15, (top - 0.04) / 2, zz, 0.06, top - 0.04, 0.06, legCol]);                                // front leg
        parts.push([x + back * 0.25, 0.4, zz, 0.06, 0.8, 0.06, legCol]);                                                     // back post, carries the backrest
        parts.push([x + back * 0.05, top - 0.07, zz, 0.46, 0.05, 0.05, legCol]);                                             // seat rail
        parts.push([x + back * 0.05, 0.1, zz, 0.42, 0.04, 0.04, legCol]);                                                     // foot stretcher
      }
      const end = Math.sign(z) || 1, cz = z + end * (bl / 2 + 0.4);                                                           // team water cooler at the outer end
      parts.push([x, 0.22, cz, 0.42, 0.44, 0.42, t.colors[0]]);
      parts.push([x, 0.47, cz, 0.44, 0.06, 0.44, '#f2efe6']);
      parts.push([x + back * 0.27, 0.66, z + (R() - 0.5) * bl * 0.6, 0.05, 0.34, 0.42, t.colors[1] || '#ffffff']);           // towel over the backrest
    }
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), parts.length);
    const m4 = new THREE.Matrix4(), c = new THREE.Color();
    parts.forEach(([x, y, z, sx, sy, sz, cc], k) => { m4.makeScale(sx, sy, sz).setPosition(x, y, z); im.setMatrixAt(k, m4); im.setColorAt(k, c.set(cc)); });
    im.castShadow = true; im.receiveShadow = true; group.add(im);
  }

  // ---- what rings the field: LED boards, painted boards, a low wall, an ivy wall, a chain-link fence or a rail
  {
    const bx = ax - 1.6, bzz = bz - 1.6;
    const hB = { led: 0.95, boards: 1.0, wall: 1.1, ivy: 1.5, fence: 2.2, rail: 1.05 }[perimeter] || 1;
    // the ring follows the stands' outline 1.6 m inside it (a curved bowl or horseshoe corner pulls it in), capped at the
    // straight apron line, and kept clear of the field and the end benches
    const keepX = L / 2 + Math.max(1.5, trackIn.end - 0.6), keepZ = W / 2 + 1.2, ring = [];
    for (let i = 0; i < N; i++) {
      const q = Qp(i, -1.6, 0); let x = THREE.MathUtils.clamp(q.x, -bx, bx), z = THREE.MathUtils.clamp(q.z, -bzz, bzz);
      if (Math.abs(x) < keepX && Math.abs(z) < keepZ) { if (keepX - Math.abs(x) < keepZ - Math.abs(z)) x = Math.sign(x || 1) * keepX; else z = Math.sign(z || 1) * keepZ; }
      ring.push([x, z]);
    }
    const loop = [];                                                         // drop points on straight runs: long panels where it is straight
    for (let i = 0; i < ring.length; i++) { const a = ring[(i - 1 + ring.length) % ring.length], b = ring[i], c = ring[(i + 1) % ring.length];
      const t1 = Math.atan2(b[1] - a[1], b[0] - a[0]), t2 = Math.atan2(c[1] - b[1], c[0] - b[0]); let d = Math.abs(t2 - t1); if (d > Math.PI) d = TAU - d;
      if (d > 0.004 || Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) loop.push(b); }
    const back = builder(), tex = builder();
    const wallC = col(pick([bDeep, bDeep, '#b9b3a6', '#6d7680', bAltDeep])), capCol = col(pick(['#a9adb2', H[0], '#e9e6de'])), postC = col(perimeter === 'rail' ? pick([H[0], '#e9e6de', steelCol]) : '#7d848b');
    let sAcc = 0;
    for (let k = 0; k < loop.length; k++) {
      const [x0, z0] = loop[k], [x1, z1] = loop[(k + 1) % loop.length]; if (Math.hypot(x1 - x0, z1 - z0) < 0.05) continue;
      const len = Math.hypot(x1 - x0, z1 - z0), nSeg = Math.ceil(len / 6);
      for (let m = 0; m < nSeg; m++) {
        const f0 = m / nSeg, f1 = (m + 1) / nSeg, segL = len / nSeg;
        const xa = x0 + (x1 - x0) * f0, za = z0 + (z1 - z0) * f0, xb = x0 + (x1 - x0) * f1, zb = z0 + (z1 - z0) * f1;
        const a = new THREE.Vector3(xa, 0.02, za), b = new THREE.Vector3(xb, 0.02, zb), c = new THREE.Vector3(xb, hB, zb), d = new THREE.Vector3(xa, hB, za);
        const inward = new THREE.Vector3(-(zb - za), 0, xb - xa).normalize(); if (inward.x * (xa + xb) + inward.z * (za + zb) > 0) inward.negate();
        const off = inward.clone().multiplyScalar(-0.25), s0 = sAcc / 14, s1 = (sAcc + segL) / 14;
        if (perimeter === 'led') quad(B.boards, a, b, c, d, inward, null, [[s0, 0], [s1, 0], [s1, 1], [s0, 1]]);
        else if (perimeter === 'boards' || perimeter === 'ivy') quad(tex, a, b, c, d, inward, null, [[s0, 0], [s1, 0], [s1, 1], [s0, 1]]);
        else if (perimeter === 'wall') quad(back, a, b, c, d, inward, wallC);
        if (perimeter === 'led' || perimeter === 'boards' || perimeter === 'ivy' || perimeter === 'wall') {
          const bc = perimeter === 'ivy' ? col('#2c4a26') : perimeter === 'wall' ? wallC : col('#222629');
          quad(back, a.clone().add(off), b.clone().add(off), c.clone().add(off), d.clone().add(off), inward.clone().negate(), bc);
          quad(back, d, c, c.clone().add(off), d.clone().add(off), up, perimeter === 'wall' ? capCol : perimeter === 'ivy' ? col('#355a2c') : col('#2c3034'));
        } else {
          if (perimeter === 'fence') { quad(tex, a, b, c, d, inward, null, [[s0 * 7, 0], [s1 * 7, 0], [s1 * 7, hB / 2], [s0 * 7, hB / 2]]); }
          const np = Math.max(1, Math.round(segL / (perimeter === 'fence' ? 3 : 2)));
          for (let q = 0; q < np; q++) { const t = q / np, px = xa + (xb - xa) * t, pz = za + (zb - za) * t; beam(back, new THREE.Vector3(px, 0, pz), new THREE.Vector3(px, hB + 0.03, pz), 0.06, postC); }
          beam(back, new THREE.Vector3(xa, hB, za), new THREE.Vector3(xb, hB, zb), 0.06, postC);
          if (perimeter === 'rail') beam(back, new THREE.Vector3(xa, hB * 0.5, za), new THREE.Vector3(xb, hB * 0.5, zb), 0.045, postC);
        }
        sAcc += segL;
      }
    }
    add(toGeo(B.boards), matBoards);
    add(toGeo(back), new THREE.MeshLambertMaterial({ vertexColors: true }), true, true);
    if (tex.pos.length) {
      let t;
      if (perimeter === 'boards') t = canvasTex(2048, 128, (g, w, h) => {
        const list = [...opt.sponsors].sort(() => R() - 0.5), cw = w / list.length, bgs = [H[0], '#f4f2ea', '#1c2024', H[1], '#2f62a8', '#f4f2ea', '#b03030', '#f4f2ea'];
        list.forEach((txt, i) => { const bg = bgs[i % bgs.length]; g.fillStyle = bg; g.fillRect(i * cw, 0, cw, h); g.fillStyle = bg === '#f4f2ea' ? '#1c2024' : '#ffffff'; g.font = FONT(800, 80); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, i * cw + cw / 2, h / 2 + 4, cw - 36); });
      });
      else if (perimeter === 'ivy') t = canvasTex(256, 64, (g, w, h) => { g.fillStyle = '#2f5a2a'; g.fillRect(0, 0, w, h); for (let i = 0; i < 700; i++) { const k = 60 + Math.floor(R() * 70); g.fillStyle = `rgb(${k * 0.5},${k + 30},${k * 0.45})`; g.beginPath(); g.arc(R() * w, R() * h, 2 + R() * 3, 0, TAU); g.fill(); } });
      else t = canvasTex(64, 64, (g, w, h) => { g.clearRect(0, 0, w, h); g.strokeStyle = 'rgba(170,176,182,.95)'; g.lineWidth = 2; for (let i = -64; i < 128; i += 16) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 64, 64); g.stroke(); g.beginPath(); g.moveTo(i + 64, 0); g.lineTo(i, 64); g.stroke(); } });
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      add(toGeo(tex), new THREE.MeshLambertMaterial({ map: t, side: perimeter === 'fence' ? THREE.DoubleSide : THREE.FrontSide, alphaTest: perimeter === 'fence' ? 0.4 : 0, transparent: false }));
    }
  }

  // ---- scoreboards. Styles: video (LED score display), classic (HOME / GUEST, amber digits), pole (a small classic board
  //      on one pole), jumbotron (a big screen with the live broadcast over a score bar), split (live screen beside a score
  //      panel), pylon (a slim tower with a portrait display and the club crest) and ribbon (a long LED band on two masts).
  //      Screens show the camera given to setFeed() (the live demo passes its director camera), or else the viewer's camera.
  const sbStyle = opt.scoreboard === 'auto' ? pick(['video', 'classic', 'classic', 'pole', 'jumbotron', 'jumbotron', 'split', 'split', 'pylon', 'ribbon']) : opt.scoreboard;
  const SB = { video: [1024, 448], classic: [1024, 448], pole: [1024, 448], jumbotron: [1024, 112], split: [448, 512], pylon: [512, 1024], ribbon: [2048, 192] }[sbStyle] || [1024, 448];
  const scoreCanvas = document.createElement('canvas'); scoreCanvas.width = SB[0]; scoreCanvas.height = SB[1];
  const texScore = new THREE.CanvasTexture(scoreCanvas); texScore.colorSpace = THREE.SRGBColorSpace; texScore.anisotropy = 4;
  const score = { h: 0, a: 0, clock: '1ST 00:00', goal: null };
  const frameCol = pick(['#1c2024', '#1c2024', '#2a2f36', H[0], '#e9ecef', steelCol]), ledBg = pick(['#0b0f0d', '#0a0d16', '#121212']);
  const tName = (t) => (t.short || t.name || '').toUpperCase(), initials = (n) => (n || '').split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).map((w) => w[0]).join('').slice(0, 3).toUpperCase();
  const fg2 = (c) => { const k = col(c); return k.r * 0.3 + k.g * 0.59 + k.b * 0.11 > 0.62 ? '#14181c' : '#ffffff'; };
  function drawScore() {
    const g = scoreCanvas.getContext('2d'), w = SB[0], h = SB[1];
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const [period, ...rest] = String(score.clock).split(' '), time = rest.join(' ') || period;
    if (score.goal) {
      const t = score.goal === 'home' ? opt.home : opt.away, fs = Math.min(w * 0.2, h * 0.6);
      g.fillStyle = t.colors[0]; g.fillRect(0, 0, w, h);
      g.fillStyle = fg2(t.colors[0]); g.font = FONT(800, Math.round(fs)); g.fillText('GOAL!', w / 2, h * (h > w ? 0.4 : 0.45), w - 30);
      if (h >= 160) { g.font = FONT(700, Math.round(fs * 0.28)); g.fillText(t.name.toUpperCase(), w / 2, h * (h > w ? 0.62 : 0.84), w - 40); }
    } else if (sbStyle === 'video') {
      g.fillStyle = ledBg; g.fillRect(0, 0, w, h);
      g.fillStyle = H[0]; g.fillRect(0, 0, w, 70);
      g.fillStyle = fg2(H[0]); g.font = FONT(700, 50); g.fillText(name.toUpperCase(), w / 2, 38, w - 40);
      const box = (x, t) => { g.fillStyle = t.colors[0]; g.fillRect(x, 100, 300, 70); g.fillStyle = fg2(t.colors[0]); g.font = FONT(700, 54); g.fillText(tName(t), x + 150, 137, 280); };
      box(60, opt.home); box(w - 360, opt.away);
      g.fillStyle = '#f7d774'; g.font = FONT(800, 210); g.fillText(String(score.h), 210, 300); g.fillText(String(score.a), w - 210, 300);
      g.fillStyle = '#9aa39d'; g.font = FONT(700, 120); g.fillText(':', w / 2, 290);
      g.fillStyle = '#e6ece8'; g.font = FONT(600, 54); g.fillText(score.clock, w / 2, 400);
    } else if (sbStyle === 'classic' || sbStyle === 'pole') {
      g.fillStyle = '#111416'; g.fillRect(0, 0, w, h);
      g.fillStyle = H[0]; g.fillRect(0, 0, w, 74);
      g.fillStyle = fg2(H[0]); g.font = FONT(800, 56); g.fillText((opt.home.name || name).toUpperCase(), w / 2, 40, w - 60);
      for (const [x, label, team, v] of [[200, 'HOME', opt.home, score.h], [w - 200, 'GUEST', opt.away, score.a]]) {
        g.fillStyle = '#f2efe6'; g.font = FONT(700, 50); g.fillText(label, x, 112);
        g.fillStyle = team.colors[0]; g.fillRect(x - 130, 138, 260, 8);
        g.fillStyle = '#050607'; g.fillRect(x - 130, 160, 260, 200);
        g.fillStyle = '#ffb02e'; g.font = FONT(800, 190); g.fillText(String(v), x, 268);
        g.fillStyle = '#c9d0cc'; g.font = FONT(700, 40); g.fillText(tName(team), x, 400, 280);
      }
      g.fillStyle = '#050607'; g.fillRect(w / 2 - 150, 160, 300, 110);
      g.fillStyle = '#ff4b3a'; g.font = FONT(800, 96); g.fillText(time, w / 2, 218);
      g.fillStyle = '#f2efe6'; g.font = FONT(700, 40); g.fillText('HALF', w / 2 - 60, 320);
      g.fillStyle = '#050607'; g.fillRect(w / 2 + 10, 290, 90, 60);
      g.fillStyle = '#ffb02e'; g.font = FONT(800, 56); g.fillText(period.replace(/\D/g, '') || period, w / 2 + 55, 322);
    } else if (sbStyle === 'jumbotron') {                                                       // score bar under the screen
      g.fillStyle = ledBg; g.fillRect(0, 0, w, h);
      const cell = (x, cw, bg, txt, size, color) => { if (bg) { g.fillStyle = bg; g.fillRect(x, 0, cw, h); } g.fillStyle = color; g.font = FONT(800, size); g.fillText(txt, x + cw / 2, h / 2 + 3, cw - 16); };
      cell(0, 22, opt.home.colors[0], '', 10, '#fff'); cell(22, 268, null, tName(opt.home), 62, '#f2efe6'); cell(290, 112, '#1c232b', String(score.h), 80, '#f7d774');
      cell(402, 220, null, score.clock, 54, '#e6ece8');
      cell(622, 112, '#1c232b', String(score.a), 80, '#f7d774'); cell(734, 268, null, tName(opt.away), 62, '#f2efe6'); cell(1002, 22, opt.away.colors[0], '', 10, '#fff');
    } else if (sbStyle === 'split') {                                                           // score panel beside the screen
      g.fillStyle = ledBg; g.fillRect(0, 0, w, h);
      g.fillStyle = H[0]; g.fillRect(0, 0, w, 64); g.fillStyle = fg2(H[0]); g.font = FONT(800, 40); g.fillText(name.toUpperCase(), w / 2, 34, w - 30);
      [[opt.home, score.h, 84], [opt.away, score.a, 232]].forEach(([t, v, y]) => {
        g.fillStyle = t.colors[0]; g.fillRect(16, y, 14, 128);
        g.fillStyle = '#f2efe6'; g.font = FONT(700, 46); g.textAlign = 'left'; g.fillText(tName(t), 44, y + 34, 250);
        g.fillStyle = '#f7d774'; g.font = FONT(800, 128); g.textAlign = 'right'; g.fillText(String(v), w - 20, y + 74);
        g.textAlign = 'center';
      });
      g.fillStyle = '#05070a'; g.fillRect(16, 388, w - 32, 108); g.fillStyle = '#ff4b3a'; g.font = FONT(800, 76); g.fillText(score.clock, w / 2, 444, w - 50);
    } else if (sbStyle === 'pylon') {                                                           // portrait tower display with the crest
      g.fillStyle = ledBg; g.fillRect(0, 0, w, h);
      g.fillStyle = H[0]; g.beginPath(); g.arc(w / 2, 170, 128, 0, TAU); g.fill(); g.lineWidth = 12; g.strokeStyle = H[1]; g.stroke();
      g.fillStyle = fg2(H[0]); g.font = FONT(800, 110); g.fillText(initials(opt.home.name), w / 2, 176, 200);
      g.fillStyle = '#c9d0cc'; g.font = FONT(700, 38); g.fillText(name.toUpperCase(), w / 2, 342, w - 40);
      [[opt.home, score.h, 392], [opt.away, score.a, 582]].forEach(([t, v, y]) => {
        g.fillStyle = t.colors[0]; g.fillRect(28, y, w - 56, 54); g.fillStyle = fg2(t.colors[0]); g.font = FONT(800, 40); g.fillText(tName(t), w / 2, y + 29, w - 80);
        g.fillStyle = '#f7d774'; g.font = FONT(800, 128); g.fillText(String(v), w / 2, y + 124);
      });
      g.fillStyle = '#05070a'; g.fillRect(28, 780, w - 56, 110); g.fillStyle = '#ff4b3a'; g.font = FONT(800, 80); g.fillText(score.clock, w / 2, 838, w - 70);
      g.fillStyle = '#f4f2ea'; g.fillRect(0, 920, w, 104); g.fillStyle = '#1c2024'; g.font = FONT(800, 66); g.fillText(opt.sponsors[0], w / 2, 974, w - 40);
    } else {                                                                                    // ribbon: one long line
      g.fillStyle = ledBg; g.fillRect(0, 0, w, h);
      g.fillStyle = opt.home.colors[0]; g.fillRect(0, 0, 40, h); g.fillStyle = opt.away.colors[0]; g.fillRect(w - 40, 0, 40, h);
      g.font = FONT(800, 120);
      g.fillStyle = '#f2efe6'; g.fillText(tName(opt.home), 360, h / 2 + 6, 560); g.fillStyle = '#f7d774'; g.fillText(String(score.h), 760, h / 2 + 6);
      g.fillStyle = '#e6ece8'; g.font = FONT(700, 84); g.fillText(score.clock, w / 2, h / 2 + 6, 420);
      g.font = FONT(800, 120); g.fillStyle = '#f7d774'; g.fillText(String(score.a), w - 760, h / 2 + 6); g.fillStyle = '#f2efe6'; g.fillText(tName(opt.away), w - 360, h / 2 + 6, 560);
    }
    if (sbStyle !== 'classic' && sbStyle !== 'pole') { g.fillStyle = 'rgba(0,0,0,0.22)'; for (let y = 0; y < h; y += 4) g.fillRect(0, y, w, 1); }
    texScore.needsUpdate = true;
  }
  drawScore();
  const frameMat = new THREE.MeshLambertMaterial({ color: frameCol }), scoreMat = new THREE.MeshBasicMaterial({ map: texScore, toneMapped: false });
  const sponsorMat = new THREE.MeshBasicMaterial({ map: canvasTex(512, 128, (g, w, h) => {
    g.fillStyle = '#f4f2ea'; g.fillRect(0, 0, w, h); g.fillStyle = H[0]; g.fillRect(0, h - 14, w, 14);
    g.fillStyle = '#1c2024'; g.font = FONT(800, 84); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(pick(opt.sponsors), w / 2, h / 2 - 4, w - 40);
  }), toneMapped: false });
  // the live feed: one small render target shared by every screen, refreshed about 15 times a second in update()
  const feedStyle = sbStyle === 'jumbotron' || sbStyle === 'split';
  const feedRT = feedStyle ? new THREE.WebGLRenderTarget(384, 216) : null;
  const screenMat = feedRT ? new THREE.MeshBasicMaterial({ map: feedRT.texture }) : null, screens = [];
  const scoreboards = [], mount = pick(['legs', 'truss', 'monolith']);
  const placeBoard = (sideX, zOff) => {
    const k = sideX > 0 ? 'endR' : 'endL', nt = tiersOf(k), prof = nt ? profiles[nt] : null;
    const backD = prof ? prof.dBack : ext[k].d, topH = prof ? prof.hWall + (roofed(k, nt) ? 6 : 2.5) : ext[k].h + 1.5;
    // board size (along z) and height, and the faces it carries
    let bw, bh, faces;
    if (sbStyle === 'video') { bw = 9 + R() * 8; bh = bw * 448 / 1024; faces = [['score', 0, 0, bw, bh]]; }
    else if (sbStyle === 'classic') { bw = 6.5 + R() * 4; bh = bw * 448 / 1024; faces = [['score', 0, 0, bw, bh]]; }
    else if (sbStyle === 'pole') { bw = 4.2 + R() * 2; bh = bw * 448 / 1024; faces = [['score', 0, 0, bw, bh]]; }
    else if (sbStyle === 'jumbotron') { bw = 12 + R() * 8; const sh = bw * 9 / 16, bar = bw * 112 / 1024; bh = sh + bar + 0.3; faces = [['screen', 0, bar / 2 + 0.15, bw - 0.4, sh - 0.2], ['score', 0, -sh / 2 + 0.05, bw - 0.4, bar]]; }
    else if (sbStyle === 'split') { bw = 15 + R() * 7; const sw = bw * 0.6, sh = sw * 9 / 16, pw = bw * 0.37, ph2 = pw * 512 / 448; bh = Math.max(sh, ph2) + 0.5; faces = [['screen', -bw / 2 + sw / 2 + 0.2, 0, sw, sh], ['score', bw / 2 - pw / 2 - 0.2, 0, pw, ph2]]; }
    else if (sbStyle === 'pylon') { bw = 3.4 + R() * 1.6; bh = bw * 2; faces = [['score', 0, 0, bw - 0.3, bh - 0.3]]; }
    else { bw = 20 + R() * 10; bh = bw * 192 / 2048; faces = [['score', 0, 0, bw - 0.3, bh - 0.1]]; }
    const depth = sbStyle === 'pylon' ? bw * 0.7 : 0.5 + bw * 0.035;
    const x = sideX * (ax + backD + (backD ? 2 : 3)), y = sbStyle === 'pylon' ? Math.max(4, topH - bh * 0.4) : Math.max(sbStyle === 'pole' ? 3.5 : sbStyle === 'ribbon' ? 7 : 4.5, topH);
    const m = new THREE.Mesh(new THREE.BoxGeometry(depth, bh, bw), frameMat); m.position.set(x, y + bh / 2, zOff); m.castShadow = true; group.add(m);
    for (const [kind, fz, fy, fw, fh] of faces) {                                              // display faces, toward the field
      const pl = new THREE.Mesh(new THREE.PlaneGeometry(fw, fh), kind === 'screen' ? screenMat : scoreMat);
      pl.rotation.y = sideX > 0 ? -Math.PI / 2 : Math.PI / 2; pl.position.set(x - sideX * (depth / 2 + 0.03), y + bh / 2 + fy, zOff - sideX * fz);
      group.add(pl); if (kind === 'screen') screens.push(pl);
    }
    const face = (w2, h2, py, mat) => { const pl = new THREE.Mesh(new THREE.PlaneGeometry(w2, h2), mat); pl.rotation.y = sideX > 0 ? -Math.PI / 2 : Math.PI / 2; pl.position.set(x - sideX * 0.25, py, zOff); group.add(pl); };
    if (sbStyle === 'pylon') {                                                                  // the tower under the display
      const base = new THREE.Mesh(new THREE.BoxGeometry(depth * 1.1, y, bw * 1.15), new THREE.MeshLambertMaterial({ color: pick([H[0], frameCol, '#d9dde0']) })); base.position.set(x, y / 2, zOff); base.castShadow = true; group.add(base);
      face(bw * 0.9, bw * 0.24, y * 0.55, sponsorMat);
    } else if (sbStyle === 'pole') {
      const ph = bh * 0.3; const p = new THREE.Mesh(new THREE.BoxGeometry(0.4, ph, bw * 0.92), frameMat); p.position.set(x, y - ph / 2 - 0.25, zOff); group.add(p); face(bw * 0.9, ph * 0.9, y - ph / 2 - 0.25, sponsorMat);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, y, 10), matSteel); pole.position.set(x + sideX * 0.4, y / 2, zOff); pole.castShadow = true; group.add(pole);
    } else if (sbStyle === 'ribbon') {
      for (const e of [-1, 1]) { const ms = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, y + bh, 10), frameMat); ms.position.set(x + sideX * 0.4, (y + bh) / 2, zOff + e * (bw / 2 - 0.6)); ms.castShadow = true; group.add(ms); }
    } else {
      if (sbStyle === 'classic') { const ph = bh * 0.3, p = new THREE.Mesh(new THREE.BoxGeometry(0.4, ph, bw * 0.92), frameMat); p.position.set(x, y - ph / 2 - 0.25, zOff); group.add(p); face(bw * 0.9, ph * 0.9, y - ph / 2 - 0.25, sponsorMat); }
      const mt = sbStyle === 'classic' ? 'legs' : mount;
      if (mt === 'monolith') {                                                                  // a solid column in the club colour with a sponsor panel
        const cw = Math.max(2.5, bw * 0.28), col2 = new THREE.Mesh(new THREE.BoxGeometry(depth * 0.9, y, cw), new THREE.MeshLambertMaterial({ color: pick([H[0], frameCol, '#d9dde0']) }));
        col2.position.set(x, y / 2, zOff); col2.castShadow = true; group.add(col2); face(cw * 0.86, cw * 0.24, y * 0.7, sponsorMat);
      } else if (mt === 'truss') {                                                              // four slim legs with cross bracing
        const tb = builder(), tc = col(frameCol === '#e9ecef' ? '#9aa2aa' : '#c9ced4');
        for (const zz of [-bw * 0.36, bw * 0.36]) for (const dx of [-depth * 0.35, depth * 0.35]) beam(tb, new THREE.Vector3(x + dx, 0, zOff + zz), new THREE.Vector3(x + dx, y + 0.1, zOff + zz), 0.18, tc);
        for (let yy = 1.5; yy < y; yy += 2.6) { beam(tb, new THREE.Vector3(x, yy, zOff - bw * 0.36), new THREE.Vector3(x, Math.min(y, yy + 2.6), zOff + bw * 0.36), 0.08, tc); beam(tb, new THREE.Vector3(x, yy, zOff + bw * 0.36), new THREE.Vector3(x, Math.min(y, yy + 2.6), zOff - bw * 0.36), 0.08, tc); }
        add(toGeo(tb), new THREE.MeshLambertMaterial({ vertexColors: true }), true, false);
      } else {
        const lw = sbStyle === 'video' || sbStyle === 'jumbotron' ? 0.8 : 0.4, legs = new THREE.Mesh(new THREE.BoxGeometry(lw, y, lw), frameMat);
        for (const zz of [-bw * 0.32, bw * 0.32]) { const l = legs.clone(); l.position.set(x + sideX * 0.3, y / 2, zOff + zz); l.castShadow = true; group.add(l); }
      }
    }
    scoreboards.push(m);
  };
  {
    // a board goes behind an end, never in front of spectators, and at the end with the fewest fans, so the fans on
    // the sides and at the other end face it (an end of empty grass or a low wall is ideal)
    const seatsAt = (k) => { const kd = kinds[k]; if (kd === 'grandstand') return 3 + tiersOf(k); return { none: 0, wall: 0.2, rooftops: 0.5, building: 1, rail: 1, berm: 1.5, bleacher: 2, stand: 3, hillside: 9 }[kd] ?? 2; };
    const sR = seatsAt('endR'), sL = seatsAt('endL');
    const endOk = (e) => kinds[e > 0 ? 'endR' : 'endL'] !== 'hillside' && (e > 0 ? sR : sL) <= 1;   // a second board only over an end with (almost) no fans
    const centred = ['video', 'jumbotron', 'split', 'ribbon'].includes(sbStyle);
    let first = sR < sL ? 1 : sL < sR ? -1 : (R() < 0.5 ? 1 : -1);
    const offset = centred ? 0 : (R() < 0.4 ? 0 : (R() < 0.5 ? -1 : 1) * W * 0.28);
    placeBoard(first, offset);
    // fans at the board's own end need one in front of them too: a second board at the far end (unless that is a hillside)
    const firstSeats = first > 0 ? sR : sL, farHill = kinds[first > 0 ? 'endL' : 'endR'] === 'hillside';
    if (!farHill && (firstSeats >= 1.5 || (R() < (sbStyle === 'pole' || sbStyle === 'pylon' ? 0.6 : 0.35) && endOk(-first)))) placeBoard(-first, centred ? 0 : -offset);
  }
  let feedCam = null, feedT = 0;

  // ---- floodlights: four corner masts, poles along the sides (the high-school look), leaning corner pylons, or lights on the roofs
  const lampGlow = []; let matLampHead = null, glowMat = null;
  if (lightStyle === 'roof' && !roofLamps && !(roofMode !== 'none' && (layout === 'bowl' || layout === 'horseshoe'))) lightStyle = 'poles';
  if (lightStyle !== 'roof') {
    matLampHead = new THREE.MeshBasicMaterial({ map: canvasTex(256, 160, (g, w, h) => { g.fillStyle = '#2a2e33'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffffff'; for (let y = 14; y < h; y += 30) for (let x = 14; x < w; x += 30) { g.beginPath(); g.arc(x + 6, y + 6, 10, 0, TAU); g.fill(); } }), toneMapped: false });
    const glowTex = canvasTex(128, 128, (g, w, h) => { const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(230,240,255,0.55)'); gr.addColorStop(1, 'rgba(200,220,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, h); });
    glowMat = new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false, fog: false });
    const head = (pos, w, h, glow) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.7), [matSteel, matSteel, matSteel, matSteel, matLampHead, matSteel]);
      m.position.copy(pos); m.lookAt(0, 0, 0); m.castShadow = true; group.add(m);
      const sp = new THREE.Sprite(glowMat); sp.position.copy(pos).add(new THREE.Vector3(-pos.x, -pos.y, -pos.z).normalize().multiplyScalar(1.2)); sp.scale.set(glow, glow, 1); group.add(sp); lampGlow.push(sp);
    };
    const mastMat = new THREE.MeshLambertMaterial({ color: lightStyle === 'pylons' ? steelCol : '#c9ced4' });
    if (lightStyle === 'poles') {
      const per = 3 + (R() < 0.5 ? 1 : 0);
      for (const side of ['main', 'opp']) {
        const sgn = side === 'main' ? -1 : 1, dz = bz + Math.max(ext[side].d, tiersOf(side) ? profiles[tiersOf(side)].dBack : 0) + 2.5;
        const hP = Math.max(20, ext[side].h + 9, maxWall * 0.6 + 10) + R() * 3;
        for (let k = 0; k < per; k++) {
          const x = -ax * 0.72 + (ax * 1.44) * k / (per - 1);
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.32, hP, 8).translate(0, hP / 2, 0), mastMat); pole.position.set(x, 0, sgn * dz); pole.castShadow = true; group.add(pole);
          head(new THREE.Vector3(x, hP + 1, sgn * dz), 3.4, 2.2, 13);
        }
      }
    } else {
      const pyl = lightStyle === 'pylons', mastH = Math.max(maxWall + 14, 26 + R() * 8) * (pyl ? 1.1 : 1);
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        let best = 0, bd = -1e9; for (let i = 0; i < N; i++) { const v = (P[i].x / ax) * sx + (P[i].z / bz) * sz; if (v > bd) { bd = v; best = i; } }
        const base = Qp(best, maxBack + 4, 0);
        const g2 = pyl ? new THREE.CylinderGeometry(0.3, 1.25, mastH, 3) : new THREE.CylinderGeometry(0.3, 0.6, mastH, 8);
        g2.translate(0, mastH / 2, 0);
        const mast = new THREE.Mesh(g2, mastMat); mast.position.copy(base); mast.castShadow = true;
        if (pyl) { mast.lookAt(0, 0, 0); mast.rotateX(0.1); }                                    // leaning in toward the field
        group.add(mast);
        const topP = new THREE.Vector3(0, mastH + 1.5, 0).applyQuaternion(mast.quaternion).add(base);
        head(topP, pyl ? 8 : 7, pyl ? 4.4 : 4, pyl ? 28 : 24);
      }
    }
  }

  // ---- surroundings: a neighbourhood around the ground. park (dense trees, a pond), campus (brick halls, a clock tower),
  //      town (houses, a church steeple, a water tower), city (triple-deckers, warehouses, a smokestack, an elevated train),
  //      harbor (water, cranes, boats, warehouses) or hills (a ridge behind the ground with the club's letter on it).
  const anim = [];
  let terrainMesh = null;
  {
    const BE = B.env, bowlish = layout === 'bowl' || layout === 'horseshoe';
    const outerD = (side) => { const nt = tiersOf(side); return Math.max(ext[side].d, nt ? profiles[nt].dBack : 0, bowlish ? maxBack : 0) + (side.startsWith('end') ? 10 : 7); };
    const keep = [];                                                                              // world rectangles the trees stay out of
    const reserve = (f, uA, uB, dA, dB2) => { const ps = [at(f, uA, dA, 0), at(f, uB, dA, 0), at(f, uB, dB2, 0), at(f, uA, dB2, 0)]; keep.push({ x0: Math.min(...ps.map((p) => p.x)) - 2, x1: Math.max(...ps.map((p) => p.x)) + 2, z0: Math.min(...ps.map((p) => p.z)) - 2, z1: Math.max(...ps.map((p) => p.z)) + 2 }); };
    const foot = { x0: -(ax + outerD('endL')), x1: ax + outerD('endR'), z0: -(bz + outerD('main')), z1: bz + outerD('opp') };
    const used = { main: outerD('main'), opp: outerD('opp'), endL: outerD('endL'), endR: outerD('endR') };      // how far out each side is already built
    const sides = ['main', 'opp', 'endL', 'endR'];
    const flatPlane = (w, d, mat, pos, rotY, order) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat); m.rotation.set(-Math.PI / 2, 0, rotY); m.position.copy(pos); m.receiveShadow = true; group.add(m); flat(m, order); return m; };
    const sideRot = (side) => (side === 'main' || side === 'opp' ? 0 : Math.PI / 2);
    function parking(side) {
      const f = sideFrame(side), d0 = used[side], lotD = 20 + R() * 16, lotW = f.span * (0.7 + R() * 0.4);
      const tex = canvasTex(512, 128, (g, w, h) => { g.fillStyle = '#3d4144'; g.fillRect(0, 0, w, h); g.strokeStyle = 'rgba(235,235,225,.7)'; g.lineWidth = 2; for (const y0 of [8, h / 2 + 8]) for (let x = 6; x < w; x += 12) { g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y0 + h / 2 - 24); g.stroke(); } });
      flatPlane(lotW, lotD, new THREE.MeshLambertMaterial({ map: tex }), at(f, 0, d0 + lotD / 2, -0.02), sideRot(side), -7);
      // a few parked cars
      const carCols = ['#c9ccd0', '#2b2f36', '#7a1f1f', '#1f3b5c', '#e9e6de', '#5b6066'];
      for (let i = 0; i < Math.round(lotW / 3); i++) if (R() < 0.6) { const u = -lotW / 2 + 1.5 + (lotW - 3) * R(), dd = d0 + (R() < 0.5 ? lotD * 0.27 : lotD * 0.77);
        boxQ(BE, at(f, u, dd, 0.7), f.t.clone().multiplyScalar(0.9), new THREE.Vector3(0, 0.7, 0), f.n.clone().multiplyScalar(2.1), col(pick(carCols))); }
      reserve(f, -lotW / 2, lotW / 2, d0, d0 + lotD); used[side] += lotD + 4;
    }
    function houseRow(side, kind, depth = 1) {
      const f = sideFrame(side), d0 = used[side] + 3; let maxD = 0;
      for (let row = 0; row < depth; row++) {
        const dr = d0 + row * 20;
        for (let u = -f.span * 0.75; u < f.span * 0.75;) {
          const triple = kind === 'triple', w = triple ? 7 + R() * 2 : 8 + R() * 4, dp = triple ? 12 + R() * 3 : 9 + R() * 3;
          const fl = triple ? 3 : 1 + (R() < 0.6 ? 1 : 0), hH = fl * 3.1 + 0.5 + sink, c = pick(houseCols), base = at(f, u + w / 2, dr + dp / 2, 0);
          if (R() < 0.12 && !triple) { u += w + 3; continue; }
          base.y = gy(base.x, base.z) - sink;
          wallBox(BE, base, f.t, f.n, w / 2, dp / 2, hH, c);
          if (triple) boxQ(BE, base.clone().setY(base.y + hH + 0.15), f.t.clone().multiplyScalar(w / 2 + 0.2), new THREE.Vector3(0, 0.15, 0), f.n.clone().multiplyScalar(dp / 2 + 0.2), shade(c, 0.6));
          else gableRoof(BE, base, f.t, f.n, w / 2, dp / 2, base.y + hH, 2 + R() * 1.5, pick([bDeep, '#3a3f45', bAltDeep, '#4a4440']), c);
          maxD = Math.max(maxD, dr + dp); u += w + (triple ? 1.2 : 3 + R() * 4);
        }
      }
      reserve(f, -f.span * 0.75, f.span * 0.75, d0, maxD); used[side] = maxD + 3;
    }
    function hall(f, u, d, w, dp, floors, tint, roofC) {                                     // a brick academic hall or a warehouse
      const c = at(f, u, d + dp / 2, 0), hH = floors * 3.6 + 0.6 + sink; c.y = gy(c.x, c.z) - sink;
      wallBox(BE, c, f.t, f.n, w / 2, dp / 2, hH, tint, 3.6);
      if (roofC) gableRoof(BE, c, f.t, f.n, w / 2, dp / 2, c.y + hH, 3 + R() * 2, roofC, tint);
      reserve(f, u - w / 2, u + w / 2, d, d + dp); return hH;
    }
    function tower(p0, w, h0, tint, cap) {                                                   // clock tower or church tower
      const y0 = gy(p0.x, p0.z) - sink, p = p0.clone().setY(y0), h = h0 + sink, Y = (v) => p.clone().setY(y0 + v);
      wallBox(BE, p, new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), w / 2, w / 2, h, tint, 4);
      const capH = cap === 'spire' ? h * 0.75 : w * 1.1;
      if (cap === 'clock') {
        boxQ(BE, Y(h + w * 0.45), new THREE.Vector3(w * 0.42, 0, 0), new THREE.Vector3(0, w * 0.45, 0), new THREE.Vector3(0, 0, w * 0.42), col('#efe9df'));
        const face = new THREE.MeshBasicMaterial({ map: canvasTex(128, 128, (g) => { g.fillStyle = '#f4f1e8'; g.beginPath(); g.arc(64, 64, 60, 0, TAU); g.fill(); g.strokeStyle = '#1c2024'; g.lineWidth = 5; g.stroke(); g.lineWidth = 6; g.beginPath(); g.moveTo(64, 64); g.lineTo(64, 22); g.moveTo(64, 64); g.lineTo(92, 78); g.stroke(); }), toneMapped: false });
        for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2, m = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.6, w * 0.6), face); m.position.copy(p).add(new THREE.Vector3(Math.sin(a) * (w / 2 + 0.03), h - w * 0.45, Math.cos(a) * (w / 2 + 0.03))); m.rotation.y = a; group.add(m); }
        pyramid(BE, Y(h + w * 0.9), w * 0.48, capH, '#3f5a4a');
      } else pyramid(BE, Y(h), w * 0.55, capH, cap === 'spire' ? '#3a3f45' : '#5b2f2a');
    }
    function waterTower(p0) {
      const p = p0.clone().setY(gy(p0.x, p0.z) - 0.5), hT = 20 + R() * 6, legs = col('#9aa2aa');
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) beam(BE, p.clone().add(new THREE.Vector3(a * 3.2, 0, b * 3.2)), p.clone().add(new THREE.Vector3(a * 2.2, hT, b * 2.2)), 0.35, legs);
      const txt = (name.split(' ')[0] || name).toUpperCase(), tc = pick(['#c9d2d8', '#e9e6de', H[0], '#7fa7c9']);
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(5, 5, 6, 20, 1, true), new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, map: canvasTex(1024, 128, (g, w, h) => { g.fillStyle = tc; g.fillRect(0, 0, w, h); g.fillStyle = tc === '#e9e6de' || tc === '#c9d2d8' ? '#1f3b5c' : '#ffffff'; g.font = FONT(800, 84); g.textAlign = 'center'; g.textBaseline = 'middle'; for (const x of [w / 4, w * 3 / 4]) g.fillText(txt, x, h / 2 + 4, w / 2 - 40); }) }));
      tank.position.copy(p).setY(p.y + hT + 3); tank.castShadow = true; group.add(tank);
      const capM = new THREE.Mesh(new THREE.ConeGeometry(5.3, 2.6, 20), new THREE.MeshLambertMaterial({ color: tc })); capM.position.copy(p).setY(p.y + hT + 7.3); group.add(capM);
      const botM = new THREE.Mesh(new THREE.ConeGeometry(5, 2, 20), new THREE.MeshLambertMaterial({ color: tc })); botM.rotation.x = Math.PI; botM.position.copy(p).setY(p.y + hT - 1); group.add(botM);
    }
    function smokestack(p0) {
      const p = p0.clone().setY(gy(p0.x, p0.z) - 1), h = 28 + R() * 14, m = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 2.1, h, 14).translate(0, h / 2, 0), new THREE.MeshLambertMaterial({ color: pick(['#8a4b3a', '#7d3b2c', '#9c5a45']) }));
      m.position.copy(p); m.castShadow = true; group.add(m);
      for (const y of [h - 1.2, h * 0.7]) { const r = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.45, 0.6, 14), new THREE.MeshLambertMaterial({ color: '#2b2f36' })); r.position.copy(p).setY(p.y + y); group.add(r); }
    }
    function water(side, dStart) {
      const f = sideFrame(side), d0 = used[side] + dStart, wd = 360, ww = 900;
      const tex = canvasTex(256, 256, (g, w, h) => { g.fillStyle = '#3d6c8a'; g.fillRect(0, 0, w, h); for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(255,255,255,${0.04 + R() * 0.08})`; g.fillRect(R() * w, R() * h, 6 + R() * 18, 1.5); } });
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(12, 5);
      const wm = flatPlane(ww, wd, new THREE.MeshLambertMaterial({ map: tex }), at(f, 0, d0 + wd / 2, -0.03), sideRot(side), -7.5);
      anim.push((dt) => { tex.offset.x += dt * 0.004; });
      flatPlane(ww, 16, new THREE.MeshLambertMaterial({ color: '#8f918c' }), at(f, 0, d0 - 8, -0.025), sideRot(side), -7.2);   // the quay apron
      boxQ(BE, at(f, 0, d0 - 0.5, 0.45), f.t.clone().multiplyScalar(ww / 2), new THREE.Vector3(0, 0.45, 0), f.n.clone().multiplyScalar(0.5), col('#9a9c98'));
      keep.push(...(() => { const ps = [at(f, -ww / 2, d0 - 3, 0), at(f, ww / 2, d0 + wd, 0)]; return [{ x0: Math.min(ps[0].x, ps[1].x), x1: Math.max(ps[0].x, ps[1].x), z0: Math.min(ps[0].z, ps[1].z), z1: Math.max(ps[0].z, ps[1].z) }]; })());
      return { f, d0, wm };
    }
    const theme2 = theme, slope = terrainKind === 'slope';
    const lotSide = bankUp && upSide === 'main' ? 'opp' : 'main';
    if ((theme2 !== 'city' || R() < 0.4) && !(bankUp && upSide === lotSide)) parking(lotSide);
    // ---- terrain. The stadium sits on a level pad; outside it the ground follows a tilted plane (uphill toward upSide),
    //      rolls into ridges far away, and on a hillside-seating ground rises steeply straight off the apron.
    const pad = { x0: -(ax + used.endL) - 2, x1: ax + used.endR + 2, z0: -(bz + used.main) - 2, z1: bz + used.opp + 2 };
    const fU = sideFrame(upSide), longU = upSide === 'main' || upSide === 'opp', sEdgeBank = (longU ? bz : ax) + 1.2;
    const bankL = fU.span * 0.46;
    if (bankUp) { pad[{ main: 'z0', opp: 'z1', endL: 'x0', endR: 'x1' }[upSide]] = (upSide === 'main' || upSide === 'endL' ? -1 : 1) * sEdgeBank; used[upSide] = 1.2 + bankDepth + 6; }
    const ph = [R() * 6.28, R() * 6.28, R() * 6.28], ridgeAmp = theme2 === 'hills' ? 36 + R() * 24 : 9 + R() * 8;
    const inPad = (x, z) => x > pad.x0 && x < pad.x1 && z > pad.z0 && z < pad.z1;
    function gy(x, z) {
      if (!slope || inPad(x, z)) return 0;
      const sU = x * fU.n.x + z * fU.n.z, lU = x * fU.t.x + z * fU.t.z;
      let h = grade * sU;
      if (bankUp) h += (bankGrade - grade) * THREE.MathUtils.clamp(sU - sEdgeBank, 0, bankDepth) * (1 - THREE.MathUtils.smoothstep(Math.abs(lU), bankL, bankL + 16));
      const far = THREE.MathUtils.smoothstep(Math.hypot(x, z), 110, 330);
      return h + far * ridgeAmp * (0.55 + 0.45 * Math.sin(x * 0.009 + ph[0]) * Math.sin(z * 0.011 + ph[1]) + 0.3 * Math.sin(x * 0.023 + z * 0.017 + ph[2])) * (sU > 0 ? 1.3 : 0.6);
    }
    const sink = slope ? 2 : 0;                                                                   // buildings on the slope are footed into the ground
    if (theme2 === 'park') {
      if (R() < 0.7 && !slope) { const s2 = pick(['endL', 'endR', 'opp']), f = sideFrame(s2), d0 = used[s2] + 10, pw = 40 + R() * 40, pd = 24 + R() * 20;
        const pond = new THREE.Mesh(new THREE.CircleGeometry(1, 28), new THREE.MeshLambertMaterial({ color: '#3d6c8a' })); pond.scale.set(pw / 2, pd / 2, 1);
        pond.rotation.x = -Math.PI / 2; pond.position.copy(at(f, (R() - 0.5) * f.span * 0.5, d0 + pd / 2, -0.03)); group.add(pond); flat(pond, -7.5); reserve(f, -pw / 2, pw / 2, d0, d0 + pd); }
    } else if (theme2 === 'campus') {
      const brick = pick(['#9c5a45', '#8a4434', '#a2553f']), slate = pick(['#3a3f45', '#4a4440', '#2e3a33']);
      for (const s2 of ['opp', pick(['endL', 'endR'])]) { const f = sideFrame(s2), d0 = used[s2] + 8; let maxD = d0;
        for (let u = -f.span * 0.8; u < f.span * 0.8;) { const w = 18 + R() * 18, dp = 12 + R() * 8; hall(f, u + w / 2, d0, w, dp, 2 + Math.floor(R() * 3), R() < 0.8 ? brick : '#d8cdb8', slate); maxD = Math.max(maxD, d0 + dp); u += w + 8 + R() * 10; }
        used[s2] = maxD + 4; }
      const f = sideFrame('opp'); tower(at(f, (R() - 0.5) * 30, used.opp + 6, 0), 6, 24 + R() * 8, brick, 'clock');
    } else if (theme2 === 'town') {
      for (const s2 of sides) if (s2 !== 'main' && R() < 0.75) houseRow(s2, 'house', 1 + (R() < 0.4 ? 1 : 0));
      const fc = sideFrame(pick(['opp', 'endL', 'endR'])), cs = sideFrame('opp');
      { const s2 = pick(['opp', 'endL', 'endR']), f = sideFrame(s2), u = (R() - 0.5) * f.span * 0.6, d = used[s2] + 6, tint = pick(['#efe9df', '#d8cfbf', '#c9b9a0']);
        hall(f, u, d, 11, 22, 2, tint, '#3a3f45'); tower(at(f, u, d - 2, 0), 4.5, 14 + R() * 4, tint, 'spire'); }
      { const s2 = pick(['endL', 'endR', 'opp']), f = sideFrame(s2); waterTower(at(f, (R() - 0.5) * f.span, used[s2] + 14, 0)); }
    } else if (theme2 === 'city') {
      for (const s2 of ['opp', 'endL', 'endR']) houseRow(s2, 'triple', 1 + (R() < 0.6 ? 1 : 0));
      { const f = sideFrame('main'), d0 = used.main + 4; let u = -f.span * 0.7;
        while (u < f.span * 0.7) { const w = 22 + R() * 16; hall(f, u + w / 2, d0, w, 18 + R() * 8, 2 + Math.floor(R() * 3), pick(['#8a4b3a', '#7d3b2c', '#9c5a45', '#6d7680']), R() < 0.5 ? null : '#4a4f55'); u += w + 4; }
        smokestack(at(f, (R() - 0.5) * f.span, d0 + 32, 0)); used.main = d0 + 30; }
      // an elevated rail line past one end (structure only, no train)
      { const s2 = pick(['endL', 'endR']), f = sideFrame(s2), d = used[s2] + 6, hV = 7.5, run = 420, steel2 = col(pick(['#3a4a3f', '#4a4f55', '#2f3a4a']));
        for (let u = -run / 2; u <= run / 2; u += 14) { beam(BE, at(f, u, d - 2, 0), at(f, u, d - 2, hV), 0.6, steel2); beam(BE, at(f, u, d + 2, 0), at(f, u, d + 2, hV), 0.6, steel2); }
        boxQ(BE, at(f, 0, d, hV + 0.5), f.t.clone().multiplyScalar(run / 2), new THREE.Vector3(0, 0.5, 0), f.n.clone().multiplyScalar(3), steel2);
        reserve(f, -run / 2, run / 2, d - 4, d + 4); used[s2] = d + 6; }
    } else if (theme2 === 'harbor') {
      const ws = pick(['opp', 'endL', 'endR']), wt = water(ws, 17);
      used[ws] = wt.d0 + 20;
      for (let k = 0; k < 2 + Math.floor(R() * 2); k++) {                                         // container cranes on the quay
        const f = wt.f, u = -f.span * 0.8 + k * (f.span * 0.7) + R() * 10, d = wt.d0, cc = col(pick(['#c0392b', '#2f62a8', '#e0b030', '#d9822b'])), hC = 28 + R() * 6;
        for (const [a, b] of [[-5, -13], [5, -13], [-5, -2], [5, -2]]) beam(BE, at(f, u + a, d + b, 0), at(f, u + a, d + b, hC), 0.8, cc);   // legs on the quay
        beam(BE, at(f, u, d - 16, hC), at(f, u, d + 40, hC), 1.2, cc);                          // the boom reaches out over the water beam(BE, at(f, u - 5, d - 7, hC - 4), at(f, u + 5, d - 7, hC - 4), 0.8, cc);
        boxQ(BE, at(f, u, d - 8, hC + 2), f.t.clone().multiplyScalar(3), new THREE.Vector3(0, 2, 0), f.n.clone().multiplyScalar(3), col('#e9e6de'));
      }
      for (let k = 0; k < 3 + Math.floor(R() * 4); k++) {                                         // boats
        const f = wt.f, u = (R() - 0.5) * f.span * 3, d = wt.d0 + 30 + R() * 160, hl = 10 + R() * 18, bc = col(pick(['#e9e6de', '#2b2f36', '#7a1f1f', '#1f3b5c'])), boat = at(f, u, d, 0);
        boxQ(BE, boat.clone().setY(0.6), f.t.clone().multiplyScalar(hl / 2), new THREE.Vector3(0, 0.9, 0), f.n.clone().multiplyScalar(hl * 0.18), bc);
        boxQ(BE, boat.clone().setY(2.2).addScaledVector(f.t, -hl * 0.15), f.t.clone().multiplyScalar(hl * 0.18), new THREE.Vector3(0, 0.8, 0), f.n.clone().multiplyScalar(hl * 0.13), col('#f2efe6'));
      }
      for (const s2 of sides.filter((x) => x !== ws && x !== 'main')) { const f = sideFrame(s2), d0 = used[s2] + 6; let u = -f.span * 0.6;
        while (u < f.span * 0.6) { const w = 20 + R() * 14; hall(f, u + w / 2, d0, w, 16, 2 + Math.floor(R() * 2), pick(['#8a4b3a', '#7d3b2c', '#6d7680', '#9aa0a6']), null); u += w + 5; } used[s2] = d0 + 20; }
    }
    // the club's letter whitewashed on the hillside above the uphill side (Missoula style)
    if (slope && (theme2 === 'hills' ? R() < 0.8 : R() < 0.3)) {
      const sEdge = { main: -pad.z0, opp: pad.z1, endL: -pad.x0, endR: pad.x1 }[upSide] + 55 + R() * 45, lq = (R() - 0.5) * 50;
      const lx = fU.n.x * sEdge + fU.t.x * lq, lz = fU.n.z * sEdge + fU.t.z * lq, ly = gy(lx, lz);
      const nrm = new THREE.Vector3(-(gy(lx + 1, lz) - gy(lx - 1, lz)) / 2, 1, -(gy(lx, lz + 1) - gy(lx, lz - 1)) / 2).normalize();
      const letter = (opt.home.short || opt.home.name || 'H').trim()[0].toUpperCase(), sz = 26 + R() * 12;
      const lm = new THREE.Mesh(new THREE.PlaneGeometry(sz, sz), new THREE.MeshLambertMaterial({ transparent: true, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8, map: canvasTex(256, 256, (g, w, h) => { g.clearRect(0, 0, w, h); g.fillStyle = '#f4f2ea'; g.font = FONT(800, 250); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(letter, w / 2, h / 2 + 12); }) }));
      lm.position.set(lx, ly, lz).addScaledVector(nrm, 0.6); lm.up.copy(fU.n); lm.lookAt(lm.position.clone().add(nrm)); group.add(lm);
    }
    if (slope) {
      // hillside seating: fans sitting on the grass bank, with concrete aisle steps up it
      if (bankUp) {
        const uid = unitNo++, d0 = 1.2, stepC = col('#a9adb2');
        const nf = Math.round(bankL * 2 * bankDepth * 0.7);
        for (let i = 0; i < nf; i++) {
          const u = (R() - 0.5) * 2 * bankL * 0.96, dd = d0 + 0.6 + R() * (bankDepth - 1.2);
          if (Math.abs(u - Math.round(u / 10) * 10) < 0.9) continue;
          const pf = at(fU, u, dd, 0); pf.y = gy(pf.x, pf.z) - 0.02;
          capacity++; fans.push({ x: pf.x, y: pf.y, z: pf.z, shade: 1, team: awaySection(upSide, 0.5 + u / fU.span) ? 1 : 0, block: uid * 131 + Math.floor((u + 300) / 4) });
        }
        for (let u = -Math.floor(bankL / 10) * 10; u <= bankL; u += 10) for (let k = 0; k < 8; k++) {
          const da = d0 + bankDepth * k / 8, db = d0 + bankDepth * (k + 1) / 8, q = [at(fU, u - 0.6, da, 0), at(fU, u + 0.6, da, 0), at(fU, u + 0.6, db, 0), at(fU, u - 0.6, db, 0)];
          q.forEach((v) => { v.y = gy(v.x + fU.n.x * 0.01, v.z + fU.n.z * 0.01) + 0.07; }); quad(BE, ...q, up, stepC);
        }
      }
      // the ground: a warped grid (fine near the stadium, coarse far away) with the pad edges built in, vertex-coloured grass
      const S2 = 900, NG = 118, coords = [];
      for (let i = 0; i <= NG; i++) { const u = i / NG * 2 - 1; coords.push(Math.sign(u) * Math.pow(Math.abs(u), 1.6) * S2); }
      const xs = [...coords, pad.x0 - 0.05, pad.x0 + 0.05, pad.x1 - 0.05, pad.x1 + 0.05].sort((a, b) => a - b);
      const zs = [...coords, pad.z0 - 0.05, pad.z0 + 0.05, pad.z1 - 0.05, pad.z1 + 0.05].sort((a, b) => a - b);
      const dry = theme2 === 'hills' && R() < 0.35, gA = col(dry ? '#8f8a5a' : '#5a8048'), gB = col(dry ? '#a39c66' : '#4c723e'), rock = col('#7d796c');
      const pos = [], cols = [], idx = [], cc = new THREE.Color();
      for (const z of zs) for (const x of xs) {
        const y = inPad(x, z) ? -0.25 : gy(x, z); pos.push(x, y, z);
        const steep = inPad(x, z) ? 0 : Math.hypot(gy(x + 1, z) - gy(x - 1, z), gy(x, z + 1) - gy(x, z - 1)) / 2;
        cc.copy(gA).lerp(gB, 0.5 + 0.5 * Math.sin(x * 0.05 + z * 0.037)).lerp(rock, THREE.MathUtils.smoothstep(steep, 0.5, 1.1));
        cols.push(cc.r, cc.g, cc.b);
      }
      const nx = xs.length;
      for (let r = 0; r < zs.length - 1; r++) for (let c = 0; c < nx - 1; c++) { const a = r * nx + c, b = a + nx; idx.push(a, b, a + 1, a + 1, b, b + 1); }
      const tg = new THREE.BufferGeometry(); tg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); tg.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3)); tg.setIndex(idx); tg.computeVertexNormals();
      terrainMesh = new THREE.Mesh(tg, new THREE.MeshLambertMaterial({ vertexColors: true })); terrainMesh.receiveShadow = true; terrainMesh.renderOrder = -9; group.add(terrainMesh);
      ground.visible = false;
      // retaining walls where the level pad meets the hillside, with a rail along the top where the ground drops away
      const stone = col(pick(['#8d8a80', '#9a948a', '#7f7b72'])), railC = col('#9aa2aa');
      const edges = [[pad.x0, pad.z0, pad.x1, pad.z0, 0, -1], [pad.x1, pad.z0, pad.x1, pad.z1, 1, 0], [pad.x1, pad.z1, pad.x0, pad.z1, 0, 1], [pad.x0, pad.z1, pad.x0, pad.z0, -1, 0]];
      for (const [xa, za, xb, zb, ox, oz] of edges) {
        const len = Math.hypot(xb - xa, zb - za), n2 = Math.ceil(len / 3), out = new THREE.Vector3(ox, 0, oz);
        for (let k = 0; k < n2; k++) {
          const t0 = k / n2, t1 = (k + 1) / n2, p0 = new THREE.Vector3(xa + (xb - xa) * t0, 0, za + (zb - za) * t0), p1 = new THREE.Vector3(xa + (xb - xa) * t1, 0, za + (zb - za) * t1);
          const h0 = gy(p0.x + ox * 0.2, p0.z + oz * 0.2), h1 = gy(p1.x + ox * 0.2, p1.z + oz * 0.2);
          if (Math.abs(h0) < 0.3 && Math.abs(h1) < 0.3) continue;
          const q = [p0.clone().setY(-0.3), p1.clone().setY(-0.3), p1.clone().setY(h1 + (h1 > 0 ? 0.4 : 0)), p0.clone().setY(h0 + (h0 > 0 ? 0.4 : 0))];
          quad(BE, ...q, out.clone().negate(), stone); quad(BE, ...q, out, shade('#8d8a80', 0.8));
          if (h0 < -1.2 && h1 < -1.2) { beam(BE, p0.clone().setY(1.05), p1.clone().setY(1.05), 0.06, railC); beam(BE, p0.clone(), p0.clone().setY(1.05), 0.06, railC); }
        }
      }
    }
    // trees: deciduous (summer or autumn) and conifers, thinned in the city
    const nT = { park: 480, campus: 260, town: 240, city: 60, harbor: 90, hills: 320 }[theme2] || 240, autumn = R() < 0.35, conShare = theme2 === 'hills' ? 0.6 : theme2 === 'town' ? 0.3 : 0.08;
    const leaf = autumn ? ['#7c8f3a', '#b5651d', '#c9892c', '#8f3b22', '#56743a'] : ['#3f6b31', '#4c7a36', '#355e2d', '#5b8a3c', '#2f5a34'];
    const crown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshLambertMaterial({ flatShading: true }), nT);
    const cone = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 7).translate(0, 0.5, 0), new THREE.MeshLambertMaterial({ flatShading: true }), nT);
    const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.18, 0.28, 1, 6).translate(0, 0.5, 0), new THREE.MeshLambertMaterial({ color: '#5a4330' }), nT * 2);
    const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), c4 = new THREE.Color();
    let kc = 0, kk = 0, kt = 0;
    const inside = (x, z, r) => r.x0 < x && x < r.x1 && r.z0 < z && z < r.z1;
    for (let tries = 0; kc + kk < nT && tries < nT * 8; tries++) {
      const t = R() * TAU, reach2 = 8 + Math.pow(R(), 1.5) * 110;
      const x = Math.cos(t) * (ax + Math.max(used.endL, used.endR) + reach2), z = Math.sin(t) * (bz + Math.max(used.main, used.opp) + reach2);
      if (inside(x, z, foot) || keep.some((r) => inside(x, z, r))) continue;
      const hT = 5 + R() * 9; q4.setFromAxisAngle(up, R() * TAU);
      if (R() < conShare) { const r = hT * (0.22 + R() * 0.1); const gT = gy(x, z); m4.compose(new THREE.Vector3(x, gT + 1.2, z), q4, new THREE.Vector3(r, hT, r)); cone.setMatrixAt(kk, m4); cone.setColorAt(kk++, c4.set(pick(['#2e5530', '#355e35', '#28472a']))); }
      else { const r = hT * (0.32 + R() * 0.16); m4.compose(new THREE.Vector3(x, gy(x, z) + hT - r * 0.9, z), q4, new THREE.Vector3(r, r * (1.1 + R() * 0.5), r)); crown.setMatrixAt(kc, m4); crown.setColorAt(kc++, c4.set(pick(leaf))); }
      m4.compose(new THREE.Vector3(x, gy(x, z) - 0.3, z), q4, new THREE.Vector3(1, Math.max(1.4, hT * 0.4) + 0.3, 1)); trunk.setMatrixAt(kt++, m4);
    }
    crown.count = kc; cone.count = kk; trunk.count = kt; crown.castShadow = cone.castShadow = trunk.castShadow = true;
    group.add(crown, cone, trunk);
  }
  add(toGeo(B.env), matStand, true, true);
  const bldgMesh = add(toGeo(B.bldg), matBldg, true, true);

  // ---- sky dome
  const skyU = { uTop: { value: col('#4f8fd6') }, uHor: { value: col('#cfe3f2') }, uBot: { value: col('#888') }, uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.4).normalize() }, uSunCol: { value: col('#fff') }, uSunAmt: { value: 1 }, uStars: { value: 0 } };
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1800, 32, 16), new THREE.ShaderMaterial({
    uniforms: skyU, side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix*vec4(position,1.); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `uniform vec3 uTop,uHor,uBot,uSunDir,uSunCol; uniform float uSunAmt,uStars; varying vec3 vW;
      void main(){ vec3 d = normalize(vW - cameraPosition); float h = d.y;
        vec3 c = h > 0. ? mix(uHor, uTop, pow(clamp(h,0.,1.), 0.55)) : mix(uHor, uBot, pow(clamp(-h,0.,1.), 0.35));
        float s = max(dot(d, normalize(uSunDir)), 0.); c += uSunCol * (pow(s, 900.) * 6. + pow(s, 10.) * 0.22) * uSunAmt;
        if (uStars > 0. && h > 0.02) { vec3 q = floor(d * 420.); float r = fract(sin(dot(q, vec3(12.9898,78.233,37.719))) * 43758.5453); c += step(0.9978, r) * uStars * smoothstep(0.02, 0.3, h) * vec3(0.85,0.9,1.); }
        gl_FragColor = vec4(c, 1.);
        #include <colorspace_fragment>
      }`,
  }));
  sky.renderOrder = -10; sky.frustumCulled = false; group.add(sky);

  // ---- skyline ring
  const skylineTex = canvasTex(2048, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    let x = 0;
    while (x < w) {
      const bw = 18 + R() * 60, bh = 30 + Math.pow(R(), 2.2) * 210;
      g.fillStyle = '#ff0000'; g.fillRect(x, h - bh, bw, bh);
      if (R() < 0.15) g.fillRect(x + bw / 2 - 1, h - bh - 20, 2, 20);
      for (let yy = h - bh + 6; yy < h - 6; yy += 9) for (let xx = x + 4; xx < x + bw - 4; xx += 7) if (R() < 0.45) { g.fillStyle = '#ffff00'; g.fillRect(xx, yy, 3, 4); }
      x += bw + R() * 14;
    }
  }, false);
  skylineTex.wrapS = THREE.RepeatWrapping; skylineTex.repeat.x = 3;
  const skylineU = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { map: { value: skylineTex }, uBuild: { value: col('#8b9bab') }, uWin: { value: col('#ffd890') }, uWinAmt: { value: 0 } }]);
  skylineU.map.value = skylineTex;
  const skyline = new THREE.Mesh(new THREE.CylinderGeometry(1300, 1300, 170, 64, 1, true), new THREE.ShaderMaterial({
    uniforms: skylineU, side: THREE.BackSide, transparent: true, fog: true, depthWrite: false,
    vertexShader: `#include <fog_pars_vertex>
      varying vec2 vUv; void main(){ vUv = uv * vec2(3.,1.); vec4 mvPosition = modelViewMatrix*vec4(position,1.); gl_Position = projectionMatrix*mvPosition;
      #ifdef USE_FOG
        vFogDepth = -mvPosition.z * 0.55;
      #endif
      }`,
    fragmentShader: `#include <fog_pars_fragment>
      uniform sampler2D map; uniform vec3 uBuild, uWin; uniform float uWinAmt; varying vec2 vUv;
      void main(){ vec4 t = texture2D(map, vUv); if (t.r < 0.3) discard; vec3 c = mix(uBuild, uWin * 1.4, t.g * uWinAmt);
        gl_FragColor = vec4(c, 1.);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  }));
  skyline.position.y = 82; skyline.renderOrder = -9; group.add(skyline);

  // ---- lights
  const hemi = new THREE.HemisphereLight('#ffffff', '#444444', 1); group.add(hemi);
  const key = new THREE.DirectionalLight('#ffffff', 2.5); group.add(key); group.add(key.target);
  const fill = new THREE.DirectionalLight('#dfe8ff', 0); group.add(fill); group.add(fill.target);
  const reach = Math.max(ax, bz) + maxBack + 25;
  if (Q.shadow) {
    key.castShadow = true; key.shadow.mapSize.set(Q.shadow, Q.shadow);
    const sc = key.shadow.camera; sc.left = -reach; sc.right = reach; sc.top = reach; sc.bottom = -reach; sc.near = 1; sc.far = reach * 5;
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.6;
  }

  // ---- crowd: one instanced billboard draw call
  const atlas = canvasTex(512, 256, (g) => {
    g.clearRect(0, 0, 512, 256);
    const SH = 'rgb(255,0,255)', SHd = 'rgb(255,0,170)', SK = 'rgb(0,255,255)', DK = 'rgb(0,0,200)';
    const frame = (fi, wM, hM, draw) => { g.save(); g.setTransform(128 / wM, 0, 0, -256 / hM, fi * 128 + 64, 256); draw(); g.restore(); };
    const rr = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
    const circ = (x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); };
    const limb = (x0, y0, x1, y1, w, c) => { g.strokeStyle = c; g.lineWidth = w; g.lineCap = 'round'; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
    // 0 seated
    frame(0, 0.58, 1.05, () => { g.fillStyle = DK; rr(-0.2, 0.0, 0.4, 0.38, 0.06); g.fillStyle = SH; rr(-0.21, 0.32, 0.42, 0.52, 0.1); g.fillStyle = SHd; rr(0.07, 0.34, 0.14, 0.48, 0.07); limb(-0.2, 0.75, -0.16, 0.42, 0.1, SH); limb(0.2, 0.75, 0.16, 0.42, 0.1, SHd); g.fillStyle = SK; circ(0, 0.93, 0.1); g.fillStyle = DK; g.beginPath(); g.arc(0, 0.95, 0.105, 0.15, Math.PI - 0.15); g.fill(); });
    // 1 seated, clapping
    frame(1, 0.58, 1.05, () => { g.fillStyle = DK; rr(-0.2, 0.0, 0.4, 0.38, 0.06); g.fillStyle = SH; rr(-0.21, 0.32, 0.42, 0.52, 0.1); limb(-0.19, 0.75, -0.05, 0.62, 0.1, SH); limb(0.19, 0.75, 0.05, 0.62, 0.1, SHd); g.fillStyle = SK; circ(0, 0.64, 0.06); circ(0, 0.93, 0.1); g.fillStyle = DK; g.beginPath(); g.arc(0, 0.95, 0.105, 0.15, Math.PI - 0.15); g.fill(); });
    // 2 standing, arms up
    frame(2, 0.62, 1.7, () => { g.fillStyle = DK; rr(-0.17, 0.0, 0.34, 0.78, 0.05); g.fillStyle = SH; rr(-0.21, 0.72, 0.42, 0.64, 0.1); g.fillStyle = SHd; rr(0.07, 0.74, 0.14, 0.6, 0.07); limb(-0.19, 1.3, -0.29, 1.62, 0.1, SH); limb(0.19, 1.3, 0.29, 1.62, 0.1, SHd); g.fillStyle = SK; circ(-0.29, 1.64, 0.055); circ(0.29, 1.64, 0.055); circ(0, 1.46, 0.1); g.fillStyle = DK; g.beginPath(); g.arc(0, 1.48, 0.105, 0.15, Math.PI - 0.15); g.fill(); });
    // 3 standing, scarf overhead
    frame(3, 0.62, 1.7, () => { g.fillStyle = DK; rr(-0.17, 0.0, 0.34, 0.78, 0.05); g.fillStyle = SH; rr(-0.21, 0.72, 0.42, 0.64, 0.1); limb(-0.19, 1.3, -0.25, 1.58, 0.1, SH); limb(0.19, 1.3, 0.25, 1.58, 0.1, SHd); g.fillStyle = SH; rr(-0.31, 1.56, 0.62, 0.09, 0.03); g.fillStyle = SK; circ(0, 1.46, 0.1); g.fillStyle = DK; g.beginPath(); g.arc(0, 1.48, 0.105, 0.15, Math.PI - 0.15); g.fill(); });
  }, false);
  atlas.anisotropy = 1; atlas.premultiplyAlpha = false;

  // fill seats → fans
  const blockNoise = (b) => { const s = Math.sin(b * 12.9898) * 43758.5453; return s - Math.floor(s); };
  const expected = fans.length * crowdFill;
  const capScale = expected > Q.maxFans ? Q.maxFans / expected : 1;
  const chosen = [];
  // sections fill unevenly (some blocks busier than others) except when it is a sell-out
  for (const f of fans) { const p = (crowdFill >= 0.999 ? 1 : crowdFill * (0.7 + 0.6 * blockNoise(f.block))) * capScale; if (R() < p) chosen.push(f); }
  const nF = chosen.length;
  const quadGeo = new THREE.InstancedBufferGeometry();
  quadGeo.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  quadGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  quadGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const iPos = new Float32Array(nF * 3), iCol = new Float32Array(nF * 3), iData = new Float32Array(nF * 4), iShade = new Float32Array(nF);
  const homePal = [col(H[0]), col(H[0]), col(H[0]), col(H[1]), col(H[1]), col(H[2] || '#f2efe6'), col('#2b2f36'), col('#9aa3ad'), col('#6c4a8c'), col('#3c72b5')];
  const awayPal = [col(A[0]), col(A[0]), col(A[0]), col(A[1]), col(A[2] || '#f2efe6'), col('#2b2f36')];
  chosen.forEach((f, k) => {
    iPos.set([f.x, f.y + 0.02, f.z], k * 3);
    const c = (f.team ? awayPal : homePal)[Math.floor(R() * (f.team ? awayPal.length : homePal.length))];
    iCol.set([c.r, c.g, c.b], k * 3);
    iData.set([R(), f.team, R() < 0.35 ? 1 : 0, Math.floor(R() * 6)], k * 4);
    iShade[k] = f.shade * (0.88 + R() * 0.12);
  });
  quadGeo.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
  quadGeo.setAttribute('iCol', new THREE.InstancedBufferAttribute(iCol, 3));
  quadGeo.setAttribute('iData', new THREE.InstancedBufferAttribute(iData, 4));
  quadGeo.setAttribute('iShade', new THREE.InstancedBufferAttribute(iShade, 1));
  quadGeo.instanceCount = nF;
  const crowdU = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
    uAtlas: { value: null }, uTime: { value: 0 }, uExH: { value: 0 }, uExA: { value: 0 }, uWaveA: { value: 0 }, uWaveT: { value: 0 }, uLight: { value: 1 }, uFlash: { value: 0 },
    uSkin: { value: ['#f1c9a5', '#d9a27a', '#b57a52', '#8a5a3b', '#5e3b26', '#e8b896'].map((c) => col(c)) },
  }]);
  crowdU.uAtlas.value = atlas;
  const crowdMat = new THREE.ShaderMaterial({
    uniforms: crowdU, fog: true,
    vertexShader: `#include <fog_pars_vertex>
      attribute vec3 iPos; attribute vec3 iCol; attribute vec4 iData; attribute float iShade;
      uniform float uTime, uExH, uExA, uWaveA, uWaveT; uniform vec3 uSkin[6];
      varying vec2 vUv; varying vec3 vCol; varying vec3 vSkin; varying float vShade; varying float vSeed; varying float vEx;
      float h1(float n){ return fract(sin(n) * 43758.5453); }
      void main(){
        float ph = iData.x, team = iData.y;
        float ex = team < 0.5 ? uExH : uExA;
        float ang = atan(iPos.z, iPos.x);
        float dA = abs(mod(ang - uWaveA + 3.14159, 6.28318) - 3.14159);
        float wv = uWaveT * exp(-dA * dA * 22.0);
        float lone = step(0.985, h1(floor(uTime * 0.2 + ph * 9.0) + ph * 31.0));
        float st = max(max(ex * step(0.12, ph), wv), lone);
        float standing = step(0.45, st);
        float jump = standing * (ex * abs(sin(uTime * (6.5 + ph * 3.0) + ph * 20.0)) * 0.3 + wv * 0.45);
        float bob = sin(uTime * 1.6 + ph * 30.0) * 0.012;
        float frame = standing > 0.5 ? (iData.z > 0.5 ? 3.0 : 2.0) : (h1(floor(uTime * 0.5 + ph * 7.0) + ph) > (0.86 - ex * 0.5) ? 1.0 : 0.0);
        vec2 size = standing > 0.5 ? vec2(0.62, 1.7) : vec2(0.58, 1.05);
        vec4 mvPosition = modelViewMatrix * vec4(iPos + vec3(0.0, jump + bob, 0.0), 1.0);
        mvPosition.xy += vec2(position.x * size.x, position.y * size.y);
        gl_Position = projectionMatrix * mvPosition;
        vUv = vec2((uv.x + frame) * 0.25, uv.y);
        vCol = iCol; vSkin = uSkin[int(iData.w)]; vShade = iShade; vSeed = ph; vEx = max(ex, wv);
        #include <fog_vertex>
      }`,
    fragmentShader: `#include <fog_pars_fragment>
      uniform sampler2D uAtlas; uniform float uLight, uFlash, uTime;
      varying vec2 vUv; varying vec3 vCol; varying vec3 vSkin; varying float vShade; varying float vSeed; varying float vEx;
      void main(){
        vec4 t = texture2D(uAtlas, vUv); if (t.a < 0.5) discard;
        vec3 c = t.r > 0.5 ? vCol : (t.g > 0.5 ? vSkin : vec3(0.08, 0.085, 0.1));
        c *= (0.42 + 0.58 * t.b) * vShade * uLight;
        float f = fract(sin(vSeed * 913.1 + floor(uTime * 9.0) * 7.31) * 43758.5453);
        if (uFlash > 0.0 && f > 1.0 - 0.0012 * (1.0 + vEx * 10.0) * uFlash) c = vec3(3.0);
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const crowd = new THREE.Mesh(quadGeo, crowdMat); crowd.frustumCulled = false; group.add(crowd);

  // ---- weather particles (follow the camera)
  const wN = Q.weather;
  const wBox = new THREE.Vector3(140, 70, 140);
  const rainGeo = new THREE.BufferGeometry();
  { const p = new Float32Array(wN * 2 * 3), e = new Float32Array(wN * 2); for (let k = 0; k < wN; k++) { const x = R() * wBox.x, y = R() * wBox.y, z = R() * wBox.z; p.set([x, y, z, x, y, z], k * 6); e[k * 2 + 1] = 1; } rainGeo.setAttribute('position', new THREE.BufferAttribute(p, 3)); rainGeo.setAttribute('aEnd', new THREE.BufferAttribute(e, 1)); }
  const wU = { uTime: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uBox: { value: wBox }, uCol: { value: col('#c8d3de') }, uAlpha: { value: 0.35 } };
  const wrapGLSL = `vec3 wrapP(vec3 p, float fall){ vec3 q = p; q.y = mod(q.y - fall, uBox.y); q.xz = mod(q.xz - uCenter.xz + uBox.xz * 0.5, uBox.xz) + uCenter.xz - uBox.xz * 0.5; q.y += max(uCenter.y - uBox.y * 0.5, 0.0); return q; }`;
  const rain = new THREE.LineSegments(rainGeo, new THREE.ShaderMaterial({
    uniforms: wU, transparent: true, depthWrite: false,
    vertexShader: `uniform float uTime; uniform vec3 uCenter, uBox; attribute float aEnd; ${wrapGLSL}
      void main(){ vec3 q = wrapP(position, uTime * 26.0); q += vec3(0.25, 1.0, 0.0) * aEnd * 0.9; gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.0); }`,
    fragmentShader: `uniform vec3 uCol; uniform float uAlpha; void main(){ gl_FragColor = vec4(uCol, uAlpha); }`,
  }));
  rain.frustumCulled = false; rain.visible = false; group.add(rain);
  const snowGeo = new THREE.BufferGeometry();
  { const p = new Float32Array(wN * 3); for (let k = 0; k < wN; k++) p.set([R() * wBox.x, R() * wBox.y, R() * wBox.z], k * 3); snowGeo.setAttribute('position', new THREE.BufferAttribute(p, 3)); }
  const snow = new THREE.Points(snowGeo, new THREE.ShaderMaterial({
    uniforms: wU, transparent: true, depthWrite: false,
    vertexShader: `uniform float uTime; uniform vec3 uCenter, uBox; ${wrapGLSL}
      void main(){ vec3 q = wrapP(position, uTime * 1.6); q.x += sin(uTime * 0.8 + position.y) * 0.8; q.z += cos(uTime * 0.6 + position.x) * 0.6;
        vec4 mv = viewMatrix * vec4(q, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = clamp(260.0 / -mv.z, 1.0, 9.0); }`,
    fragmentShader: `void main(){ vec2 d = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.15, length(d)); if (a < 0.02) discard; gl_FragColor = vec4(1.0, 1.0, 1.0, a * 0.85); }`,
  }));
  snow.frustumCulled = false; snow.visible = false; group.add(snow);

  // ---- environment state
  const fog = new THREE.FogExp2('#cfe0ee', 0.0009);
  const env = { time: opt.time, weather: opt.weather, exposure: 1 };
  const groundBase = col('#5d7350');
  function applyEnv() {
    const E = ENV[env.time] || ENV.day, Wt = WEATHER[env.weather] || WEATHER.clear;
    const grey = (c) => { const k = col(c); if (Wt.grey) k.lerp(col(Wt.grey), Wt.k * (env.time === 'night' ? 0.12 : 1)); return k; };
    skyU.uTop.value.copy(grey(E.top)); skyU.uHor.value.copy(grey(E.hor)); skyU.uBot.value.copy(grey(E.bot));
    skyU.uSunDir.value.set(...E.sunDir).normalize(); skyU.uSunCol.value.set(E.sun); skyU.uSunAmt.value = E.sunAmt * (Wt.grey ? 0.15 : 1); skyU.uStars.value = E.stars * (Wt.grey ? 0.1 : 1);
    fog.color.copy(grey(E.fog)); fog.density = E.fogD * Wt.fog;
    key.color.set(E.sun); key.intensity = E.sunI * (env.time === 'night' ? 1 : Wt.light);
    key.position.set(...E.sunDir).normalize().multiplyScalar(reach * 2); key.target.position.set(0, 0, 0);
    fill.intensity = E.fill; fill.position.set(-E.sunDir[0], 0.85, -E.sunDir[2]).normalize().multiplyScalar(reach * 2);
    hemi.color.set(E.hemiS); hemi.groundColor.set(E.hemiG); hemi.intensity = E.hemiI * (Wt.grey && env.time !== 'night' ? 1.15 : 1);
    crowdU.uLight.value = E.fans * (Wt.grey && env.time !== 'night' ? 0.8 : 1); crowdU.uFlash.value = E.flash;
    matBldg.emissiveIntensity = E.windows * 0.85; skyline.visible = ['city', 'harbor', 'campus'].includes(theme);
    skylineU.uWinAmt.value = E.windows; skylineU.uBuild.value.copy(grey(env.time === 'night' ? '#111824' : env.time === 'dusk' ? '#5a4a58' : '#8d9db0'));
    if (glowMat) glowMat.opacity = E.glow; if (matLampHead) matLampHead.color.setScalar(0.25 + 0.75 * E.lamps);
    matLampStrip.color.setScalar(0.3 + 0.7 * E.lamps);
    const led = env.time === 'night' ? 1 : env.time === 'dusk' ? 0.95 : 0.85;
    matRibbon.color.setScalar(led); matBoards.color.setScalar(led);
    rain.visible = env.weather === 'rain'; snow.visible = env.weather === 'snow';
    wU.uCol.value.set(env.time === 'night' ? '#9fb4cc' : '#c8d3de'); wU.uAlpha.value = env.time === 'night' ? 0.45 : 0.32;
    ground.material.color.copy(env.weather === 'snow' ? col('#d9dee3') : groundBase);
    if (terrainMesh) { const sn = env.weather === 'snow'; if (terrainMesh.material.vertexColors === sn) { terrainMesh.material.vertexColors = !sn; terrainMesh.material.needsUpdate = true; } terrainMesh.material.color.set(sn ? '#d9dee3' : '#ffffff'); }
    matRoof.color.set(env.weather === 'snow' ? '#f3f5f7' : roofTint);
    env.exposure = E.exposure;
    if (env.renderer) env.renderer.toneMappingExposure = env.exposure;
  }
  applyEnv();

  // ---- reactions
  const ex = { h: 0, a: 0, th: 0, ta: 0, holdH: 0, holdA: 0 };
  const wave = { on: false, a: 0, t: 0, lap: 0 };
  let goalTimer = 0, ribbonT = 0;
  function react(kind = 'chance', side = 'home') {
    if (kind === 'goal') {
      if (side === 'home') { ex.th = 1; ex.holdH = 7; ex.ta = 0; ex.holdA = 0; } else { ex.ta = 1; ex.holdA = 7; ex.th = 0; ex.holdH = 0; }
      goalTimer = 6; score.goal = side; drawScore();
      matRibbon.map = texGoal[side]; matBoards.map = texGoal[side]; matRibbon.needsUpdate = matBoards.needsUpdate = true;
    } else if (kind === 'hit') { ex.th = Math.max(ex.th, 0.75); ex.ta = Math.max(ex.ta, 0.75); ex.holdH = ex.holdA = 1.5; }
    else { const s = side === 'away' ? 'a' : 'h'; ex.th = Math.max(ex.th, s === 'h' ? 0.6 : 0.3); ex.ta = Math.max(ex.ta, s === 'a' ? 0.6 : 0.3); ex.holdH = ex.holdA = 2.2; }
  }
  function startWave() { wave.on = true; wave.a = Math.atan2(-bz, 0); wave.lap = 0; }

  // ---- public object
  let tris = 0; group.traverse((m) => { if (m.isMesh && m.geometry && !m.isInstancedMesh && m !== crowd && m !== sky && m !== ground) tris += (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3; });
  const st = {
    group, name,
    /** Engine venue coordinates (yards, top-left origin) -> world metres. */
    venueToWorld: (x, y, out = new THREE.Vector3()) => out.set(vx(x), 0, vz(y)),
    info: { seed: opt.seed, name, corners: cornerPieces.join(',') || 'none', terrain: terrainKind === 'slope' ? (bankUp ? 'hillside seating' : 'on a slope') : 'flat', character, theme, perimeter, lights: lightStyle, crowd: Math.round(crowdFill * 100) / 100, fieldPaint: endWords ? endWords.filter(Boolean).join(' / ') : 'none', layout, scale: college ? 'college' : 'local', stands: { ...kinds }, scoreboard: sbStyle, benchSeat: BENCH_SEAT, shape, tiers: T, roof: roofMode, seatPattern: pattern, apron, capacity, fans: nF, triangles: Math.round(tris + nF * 2), outline: { ax, bz } },
    cameraPresets: {
      // the runway runs along X, so the broadcast camera sits on the long side and sees the attack left-to-right
      broadcast: { position: new THREE.Vector3(0, Math.max(12, maxWall * 0.45 + 6), bz - 1), target: new THREE.Vector3(0, 1, -W * 0.12) },
      runway: { position: new THREE.Vector3(ax - 1, 3.4, 0), target: new THREE.Vector3(0, 1.2, 0) },
      wide: { position: new THREE.Vector3(-ax * 0.7, maxWall * 0.55 + 10, bz * 0.9), target: new THREE.Vector3(ax * 0.35, maxWall * 0.35, -bz - 8) },
      blimp: { position: new THREE.Vector3(0, Math.max(ax, bz) * 2.2, Math.max(ax, bz) * 1.2), target: new THREE.Vector3(0, 0, 0) },
      pitch: { position: new THREE.Vector3(-L * 0.3, 1.7, W * 0.3), target: new THREE.Vector3(L * 0.1, 5, -W * 0.45) },
    },
    install(scene, renderer) {
      scene.add(group); scene.fog = fog; env.scene = scene;
      if (renderer) { env.renderer = renderer; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = env.exposure; renderer.shadowMap.enabled = !!Q.shadow; renderer.shadowMap.type = THREE.PCFSoftShadowMap; }
      return st;
    },
    setTime(t) { env.time = t; applyEnv(); },
    setWeather(w) { env.weather = w; applyEnv(); },
    /** Camera the scoreboard screens show (jumbotron and split styles). Defaults to the camera passed to update(). */
    setFeed(cam) { feedCam = cam; },
    setScore(h, a, clock) { score.h = h; score.a = a; if (clock) score.clock = clock; if (!score.goal) drawScore(); },
    react, wave: startWave,
    update(dt, camera) {
      dt = Math.min(dt, 0.1);
      crowdU.uTime.value += dt; wU.uTime.value += dt;
      if (camera) { wU.uCenter.value.copy(camera.position); sky.position.copy(camera.position); }
      for (const s of ['H', 'A']) {
        const k = s === 'H' ? 'th' : 'ta', hk = 'hold' + s, v = s === 'H' ? 'h' : 'a';
        ex[hk] -= dt; if (ex[hk] < 0) ex[k] = Math.max(0, ex[k] - dt * 0.5);
        ex[v] += (ex[k] - ex[v]) * Math.min(1, dt * 5);
      }
      crowdU.uExH.value = ex.h; crowdU.uExA.value = ex.a;
      if (wave.on) { wave.t = Math.min(1, wave.t + dt * 1.5); const step = dt * 0.9; wave.a -= step; wave.lap += step; if (wave.lap > TAU * 1.5) wave.on = false; }
      else wave.t = Math.max(0, wave.t - dt * 1.5);
      crowdU.uWaveA.value = wave.a; crowdU.uWaveT.value = wave.t;
      ribbonT += dt;
      for (const fn of anim) fn(dt);
      // live feed for the screens: render the scene from the feed camera into the shared target, ~15 times a second
      feedT += dt;
      const fc = feedCam || camera;
      if (feedRT && fc && env.renderer && env.scene && feedT > 1 / 15) {
        feedT = 0;
        const r = env.renderer, prev = r.getRenderTarget(), auto = r.shadowMap.autoUpdate, asp = fc.aspect;
        screens.forEach((s2) => { s2.visible = false; }); r.shadowMap.autoUpdate = false; fc.aspect = 16 / 9; fc.updateProjectionMatrix();
        r.setRenderTarget(feedRT); r.render(env.scene, fc); r.setRenderTarget(prev);
        fc.aspect = asp; fc.updateProjectionMatrix(); r.shadowMap.autoUpdate = auto; screens.forEach((s2) => { s2.visible = true; });
      }
      const scroll = goalTimer > 0 ? 0 : ribbonT * 0.035;
      matRibbon.map.offset.x = scroll; matBoards.map.offset.x = -scroll * 1.6;
      if (goalTimer > 0) {
        goalTimer -= dt; const flick = 0.7 + 0.3 * (Math.sin(ribbonT * 18) > 0 ? 1 : 0); matRibbon.color.setScalar(flick); matBoards.color.setScalar(flick);
        if (goalTimer <= 0) { matRibbon.map = texRibbon; matBoards.map = texBoards; matRibbon.needsUpdate = matBoards.needsUpdate = true; score.goal = null; drawScore(); applyEnv(); }
      }
    },
    dispose() {
      group.removeFromParent();
      group.traverse((m) => { if (m.geometry) m.geometry.dispose(); const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []; mats.forEach((mt) => { for (const k in mt) if (mt[k] && mt[k].isTexture) mt[k].dispose(); if (mt.uniforms) for (const u of Object.values(mt.uniforms)) if (u.value && u.value.isTexture) u.value.dispose(); mt.dispose(); }); });
      [texGoal.home, texGoal.away, texRibbon, texBoards].forEach((t) => t.dispose());
      if (feedRT) feedRT.dispose();
    },
  };
  return st;
}
