'use strict';

/* Elemental — a falling-sand cellular-automata sandbox.
 *
 * The world is a W×H grid of element ids. Each step sweeps the grid
 * bottom-up (alternating the horizontal direction every step to avoid
 * drift bias) and applies per-element rules: powders fall and displace
 * lighter liquids, liquids flow and disperse sideways, gases rise, and
 * reactive elements (fire, lava, acid, plants, ice…) transform their
 * neighbours. A `moved` flag per cell keeps a particle from being
 * updated twice in one sweep after it relocates into an unscanned row.
 */

/* ------------------------------- the grid ------------------------------- */

const W = 384, H = 240, N = W * H;

const cells = new Uint8Array(N);   // element id per cell
const life  = new Uint16Array(N);  // countdown for transient elements
const shade = new Uint8Array(N);   // per-cell colour variation, set at spawn
const moved = new Uint8Array(N);   // cell already handled during this step

let frame = 0;

const rnd = Math.random;
const ri = n => (Math.random() * n) | 0;
const idx = (x, y) => y * W + x;

/* ------------------------------- elements ------------------------------- */

const E = {
  EMPTY: 0,
  WALL: 1, STONE: 2, WOOD: 3, PLANT: 4, ICE: 5, GLASS: 6, TAP: 7, VOID: 8,
  SAND: 9, GUNPOWDER: 10,
  WATER: 11, OIL: 12, ACID: 13, LAVA: 14,
  FIRE: 15, STEAM: 16, SMOKE: 17,
};
const ERASER = 255; // palette pseudo-element

const CAT_NONE = 0, CAT_STATIC = 1, CAT_POWDER = 2, CAT_LIQUID = 3, CAT_GAS = 4;

const LAST = 18;
const NAME = new Array(LAST);
const COLOR = new Array(LAST);
const VARY = new Float32Array(LAST);   // colour variation amplitude
const CAT  = new Uint8Array(LAST);
const DENS = new Uint8Array(LAST);     // heavier sinks through lighter
const DISP = new Uint8Array(LAST);     // horizontal dispersion for liquids
const FLAM = new Float32Array(LAST);   // chance/frame to ignite per hot neighbour

function def(id, name, cat, color, vary, opts = {}) {
  NAME[id] = name; CAT[id] = cat; COLOR[id] = color; VARY[id] = vary;
  DENS[id] = opts.dens || 0; DISP[id] = opts.disp || 0; FLAM[id] = opts.flam || 0;
}

def(E.EMPTY, 'Empty', CAT_NONE,   [0, 0, 0], 0);
def(E.WALL,  'Wall',  CAT_STATIC, [92, 97, 106], 5);
def(E.STONE, 'Stone', CAT_STATIC, [126, 130, 138], 9);
def(E.WOOD,  'Wood',  CAT_STATIC, [128, 89, 47], 13, { flam: 0.02 });
def(E.PLANT, 'Plant', CAT_STATIC, [58, 152, 74], 17, { flam: 0.10 });
def(E.ICE,   'Ice',   CAT_STATIC, [152, 204, 238], 8);
def(E.GLASS, 'Glass', CAT_STATIC, [182, 216, 226], 4);
def(E.TAP,   'Faucet', CAT_STATIC, [86, 170, 246], 0);
def(E.VOID,  'Void',  CAT_STATIC, [46, 18, 74], 0);
def(E.SAND,  'Sand',  CAT_POWDER, [214, 174, 96], 18, { dens: 50 });
def(E.GUNPOWDER, 'Gunpowder', CAT_POWDER, [66, 63, 72], 7, { dens: 50, flam: 1 });
def(E.WATER, 'Water', CAT_LIQUID, [50, 120, 214], 11, { dens: 30, disp: 6 });
def(E.OIL,   'Oil',   CAT_LIQUID, [88, 76, 42], 8, { dens: 20, disp: 4, flam: 0.3 });
def(E.ACID,  'Acid',  CAT_LIQUID, [128, 214, 52], 12, { dens: 32, disp: 5 });
def(E.LAVA,  'Lava',  CAT_LIQUID, [214, 72, 24], 0, { dens: 40, disp: 2 });
def(E.FIRE,  'Fire',  CAT_GAS,    [255, 150, 40], 0);
def(E.STEAM, 'Steam', CAT_GAS,    [196, 208, 222], 12);
def(E.SMOKE, 'Smoke', CAT_GAS,    [58, 58, 64], 9);

const DX4 = [1, -1, 0, 0], DY4 = [0, 0, 1, -1];
const DX8 = [1, -1, 0, 0, 1, 1, -1, -1], DY8 = [0, 0, 1, -1, 1, -1, 1, -1];

function spawnLife(e) {
  switch (e) {
    case E.FIRE:  return 40 + ri(40);
    case E.STEAM: return 140 + ri(160);
    case E.SMOKE: return 70 + ri(90);
    default: return 0;
  }
}

function igniteLife(e) {
  switch (e) {
    case E.WOOD:  return 150 + ri(100); // long-lived "ember" fire
    case E.PLANT: return 60 + ri(40);
    case E.OIL:   return 50 + ri(30);
    default: return 30 + ri(30);
  }
}

function setCell(p, e, l) {
  cells[p] = e;
  life[p] = l === undefined ? spawnLife(e) : l;
  shade[p] = ri(256);
  moved[p] = 1;
}

function swapCells(a, b) {
  let t = cells[a]; cells[a] = cells[b]; cells[b] = t;
  t = life[a]; life[a] = life[b]; life[b] = t;
  t = shade[a]; shade[a] = shade[b]; shade[b] = t;
  moved[a] = 1; moved[b] = 1;
}

/* ----------------------------- element rules ---------------------------- */

function updatePowder(x, y, p, e) {
  if (e === E.GUNPOWDER) {
    for (let k = 0; k < 4; k++) {
      const nx = x + DX4[k], ny = y + DY4[k];
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      const te = cells[ny * W + nx];
      if (te === E.FIRE || te === E.LAVA) { explode(x, y); return; }
    }
  }
  if (y + 1 >= H) return;
  const b = p + W, be = cells[b];
  if (be === E.EMPTY || CAT[be] === CAT_GAS) { swapCells(p, b); return; }
  if (CAT[be] === CAT_LIQUID && DENS[be] < DENS[e] && rnd() < 0.7) { swapCells(p, b); return; }
  const d = rnd() < 0.5 ? 1 : -1;
  for (const dx of [d, -d]) {
    const nx = x + dx;
    if (nx < 0 || nx >= W) continue;
    const q = b + dx, qe = cells[q];
    if (qe === E.EMPTY || CAT[qe] === CAT_GAS) { swapCells(p, q); return; }
    if (CAT[qe] === CAT_LIQUID && DENS[qe] < DENS[e] && rnd() < 0.5) { swapCells(p, q); return; }
  }
}

function liquidMove(x, y, p, e) {
  if (y + 1 < H) {
    const b = p + W, be = cells[b];
    if (be === E.EMPTY || CAT[be] === CAT_GAS) { swapCells(p, b); return; }
    if (CAT[be] === CAT_LIQUID && DENS[be] < DENS[e] && rnd() < 0.4) { swapCells(p, b); return; }
    const d = rnd() < 0.5 ? 1 : -1;
    for (const dx of [d, -d]) {
      const nx = x + dx;
      if (nx < 0 || nx >= W) continue;
      const q = b + dx, qe = cells[q];
      if (qe === E.EMPTY || CAT[qe] === CAT_GAS) { swapCells(p, q); return; }
    }
  }
  // spread sideways to the furthest reachable empty cell
  const dir = rnd() < 0.5 ? 1 : -1;
  let dest = -1;
  for (let s = 1; s <= DISP[e]; s++) {
    const nx = x + dir * s;
    if (nx < 0 || nx >= W) break;
    const q = p + dir * s;
    if (cells[q] === E.EMPTY) dest = q;
    else break;
  }
  if (dest >= 0) swapCells(p, dest);
}

function updateAcid(x, y, p) {
  for (let k = 0; k < 4; k++) {
    const nx = x + DX4[k], ny = y + DY4[k];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const q = ny * W + nx, te = cells[q];
    const soluble = te === E.STONE || te === E.WOOD || te === E.PLANT ||
                    te === E.ICE || CAT[te] === CAT_POWDER;
    if (soluble && rnd() < 0.05) {
      setCell(q, rnd() < 0.2 ? E.SMOKE : E.EMPTY);
      if (rnd() < 0.25) { setCell(p, E.EMPTY, 0); return; } // acid is consumed
    }
  }
  liquidMove(x, y, p, E.ACID);
}

function updateLava(x, y, p) {
  for (let k = 0; k < 4; k++) {
    const nx = x + DX4[k], ny = y + DY4[k];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const q = ny * W + nx, te = cells[q];
    if (te === E.WATER) {
      setCell(q, E.STEAM);
      if (rnd() < 0.4) { setCell(p, E.STONE, 0); return; } // quenched
    } else if (te === E.ICE) {
      if (rnd() < 0.5) setCell(q, E.WATER, 0);
    } else if (te === E.SAND) {
      if (rnd() < 0.03) setCell(q, E.GLASS, 0);
    } else if (te === E.GUNPOWDER) {
      explode(nx, ny);
    } else if (FLAM[te] > 0 && rnd() < FLAM[te] * 0.6) {
      setCell(q, E.FIRE, igniteLife(te));
    }
  }
  if (y > 0 && cells[p - W] === E.EMPTY && rnd() < 0.015) {
    setCell(p - W, E.FIRE, 10 + ri(14)); // licks of flame
  }
  if (rnd() < 0.45) liquidMove(x, y, p, E.LAVA); // viscous
}

function updateFire(x, y, p) {
  if (life[p] > 0) life[p]--;
  if (life[p] === 0) { setCell(p, rnd() < 0.35 ? E.SMOKE : E.EMPTY); return; }
  for (let k = 0; k < 8; k++) {
    const nx = x + DX8[k], ny = y + DY8[k];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const q = ny * W + nx, te = cells[q];
    if (te === E.WATER) {
      if (rnd() < 0.3) setCell(q, E.STEAM);
      setCell(p, E.EMPTY, 0); // doused
      return;
    }
    if (te === E.ICE) { if (rnd() < 0.12) setCell(q, E.WATER, 0); continue; }
    if (te === E.GUNPOWDER) { explode(nx, ny); continue; }
    if (FLAM[te] > 0 && rnd() < FLAM[te]) setCell(q, E.FIRE, igniteLife(te));
  }
  // long-lived fires are embers rooted in fuel: they stay put and shed
  // flames; short-lived fires are the flames themselves and drift upward
  const ember = life[p] > 60;
  if (y === 0) return;
  const up = p - W;
  if (ember) {
    if (cells[up] === E.EMPTY) {
      if (rnd() < 0.08) setCell(up, E.FIRE, 12 + ri(20));
      else if (rnd() < 0.02) setCell(up, E.SMOKE);
    }
    return;
  }
  if (cells[up] === E.EMPTY && rnd() < 0.4) { swapCells(p, up); return; }
  const d = rnd() < 0.5 ? 1 : -1;
  for (const dx of [d, -d]) {
    const nx = x + dx;
    if (nx < 0 || nx >= W) continue;
    if (cells[up + dx] === E.EMPTY && rnd() < 0.2) { swapCells(p, up + dx); return; }
  }
}

function updateGas(x, y, p, e) {
  if (life[p] > 0) life[p]--;
  if (life[p] === 0) {
    if (e === E.STEAM && rnd() < 0.3) setCell(p, E.WATER, 0);
    else setCell(p, E.EMPTY, 0);
    return;
  }
  if (e === E.STEAM) {
    // condense on cold ceilings and ice — closes the water cycle
    if (y > 0 && CAT[cells[p - W]] === CAT_STATIC && rnd() < 0.005) { setCell(p, E.WATER, 0); return; }
    for (let k = 0; k < 4; k++) {
      const nx = x + DX4[k], ny = y + DY4[k];
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      if (cells[ny * W + nx] === E.ICE && rnd() < 0.15) { setCell(p, E.WATER, 0); return; }
    }
  }
  if (y > 0) {
    const up = p - W, ue = cells[up];
    if (ue === E.EMPTY) {
      if (rnd() < 0.85) { swapCells(p, up); return; }
    } else if (CAT[ue] === CAT_LIQUID && rnd() < 0.25) {
      swapCells(p, up); // bubble up through liquids
      return;
    }
    const d = rnd() < 0.5 ? 1 : -1;
    for (const dx of [d, -d]) {
      const nx = x + dx;
      if (nx < 0 || nx >= W) continue;
      if (cells[up + dx] === E.EMPTY && rnd() < 0.5) { swapCells(p, up + dx); return; }
    }
  }
  const d = rnd() < 0.5 ? 1 : -1;
  const nx = x + d;
  if (nx >= 0 && nx < W && cells[p + d] === E.EMPTY && rnd() < 0.5) swapCells(p, p + d);
}

function plantNeighbours(x, y) {
  let n = 0;
  for (let k = 0; k < 8; k++) {
    const nx = x + DX8[k], ny = y + DY8[k];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    if (cells[ny * W + nx] === E.PLANT) n++;
  }
  return n;
}

function updatePlant(x, y, p) {
  for (let k = 0; k < 4; k++) {
    const nx = x + DX4[k], ny = y + DY4[k];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const q = ny * W + nx;
    // grow through water, but only as tendrils, never as a solid mass
    if (cells[q] === E.WATER && rnd() < 0.01 && plantNeighbours(nx, ny) <= 2) {
      setCell(q, E.PLANT, 0);
    }
  }
}

function updateIce(x, y, p) {
  for (let k = 0; k < 4; k++) {
    const nx = x + DX4[k], ny = y + DY4[k];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const q = ny * W + nx, te = cells[q];
    if (te === E.WATER && rnd() < 0.002) setCell(q, E.ICE, 0);
    else if (te === E.STEAM && rnd() < 0.06) setCell(q, E.WATER, 0);
  }
}

function updateTap(x, y, p) {
  if (y + 1 < H && cells[p + W] === E.EMPTY && rnd() < 0.6) setCell(p + W, E.WATER, 0);
}

function updateVoid(x, y, p) {
  for (let k = 0; k < 4; k++) {
    const nx = x + DX4[k], ny = y + DY4[k];
    if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
    const q = ny * W + nx, te = cells[q];
    if (te !== E.EMPTY && te !== E.WALL && te !== E.VOID && rnd() < 0.75) setCell(q, E.EMPTY, 0);
  }
}

function explode(cx, cy) {
  const stack = [[cx, cy]];
  let guard = 0;
  while (stack.length && guard++ < 256) {
    const [bx, by] = stack.pop();
    const r = 5 + ri(4), r2 = r * r;
    for (let dy = -r; dy <= r; dy++) {
      const yy = by + dy;
      if (yy < 0 || yy >= H) continue;
      for (let dx = -r; dx <= r; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;
        const xx = bx + dx;
        if (xx < 0 || xx >= W) continue;
        const q = yy * W + xx, te = cells[q];
        if (te === E.WALL || te === E.VOID || te === E.TAP) continue;
        if (te === E.GUNPOWDER) { setCell(q, E.FIRE, 25 + ri(25)); stack.push([xx, yy]); continue; }
        if (te === E.WATER) { if (rnd() < 0.5) setCell(q, E.STEAM); continue; }
        if (te === E.ICE) { setCell(q, E.WATER, 0); continue; }
        if (d2 < r2 * 0.45) setCell(q, E.FIRE, 20 + ri(35));
        else if (rnd() < 0.55) setCell(q, rnd() < 0.4 ? E.SMOKE : E.FIRE, 15 + ri(35));
      }
    }
  }
}

/* ----------------------------- the simulation --------------------------- */

function step() {
  moved.fill(0);
  frame++;
  const ltr = (frame & 1) === 0;
  for (let y = H - 1; y >= 0; y--) {
    const row = y * W;
    for (let i = 0; i < W; i++) {
      const x = ltr ? i : W - 1 - i;
      const p = row + x;
      const e = cells[p];
      if (e === E.EMPTY || moved[p]) continue;
      switch (e) {
        case E.SAND: case E.GUNPOWDER: updatePowder(x, y, p, e); break;
        case E.WATER: case E.OIL: liquidMove(x, y, p, e); break;
        case E.ACID: updateAcid(x, y, p); break;
        case E.LAVA: updateLava(x, y, p); break;
        case E.FIRE: updateFire(x, y, p); break;
        case E.STEAM: case E.SMOKE: updateGas(x, y, p, e); break;
        case E.PLANT: updatePlant(x, y, p); break;
        case E.ICE: updateIce(x, y, p); break;
        case E.TAP: updateTap(x, y, p); break;
        case E.VOID: updateVoid(x, y, p); break;
        // WALL / STONE / WOOD / GLASS are inert
      }
    }
  }
}

/* -------------------------------- painting ------------------------------ */

let selected = E.SAND;
let brush = 5;

function paint(cx, cy, elem, replace) {
  const r = brush, r2 = r * r;
  for (let dy = -r; dy <= r; dy++) {
    const y = cy + dy;
    if (y < 0 || y >= H) continue;
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r2) continue;
      const x = cx + dx;
      if (x < 0 || x >= W) continue;
      const p = y * W + x;
      if (elem === ERASER) { if (cells[p] !== E.EMPTY) setCell(p, E.EMPTY, 0); continue; }
      if (!replace && cells[p] !== E.EMPTY) continue;
      // sprinkle loose matter so streams look granular; solids paint dense
      if (CAT[elem] !== CAT_STATIC && rnd() > 0.75) continue;
      setCell(p, elem);
    }
  }
}

function paintLine(x0, y0, x1, y1, elem, replace) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let t = 0; t <= steps; t++) {
    const x = Math.round(x0 + (x1 - x0) * t / steps);
    const y = Math.round(y0 + (y1 - y0) * t / steps);
    paint(x, y, elem, replace);
  }
}

/* ------------------------------- demo scene ------------------------------ */

function put(x, y, e) {
  if (x < 0 || x >= W || y < 0 || y >= H) return;
  const p = y * W + x;
  cells[p] = e; life[p] = spawnLife(e); shade[p] = ri(256);
}

function clearAll() {
  cells.fill(0); life.fill(0);
}

function demoScene() {
  clearAll();

  // rolling stone terrain
  const g = new Int16Array(W);
  for (let x = 0; x < W; x++) {
    g[x] = Math.round(206 - 16 * Math.sin(x / 34) - 7 * Math.sin(x / 11 + 2.1) + 9 * Math.sin(x / 70 + 1.3));
    for (let y = g[x]; y < H; y++) put(x, y, E.STONE);
  }

  // lakes fill every valley up to the waterline
  const WL = 200;
  for (let x = 0; x < W; x++) for (let y = WL; y < g[x]; y++) put(x, y, E.WATER);

  // a sand dune on the right
  for (let x = 235; x <= 345; x++) {
    const dh = Math.round(30 * Math.exp(-(((x - 290) / 26) ** 2)));
    for (let y = g[x] - dh; y < g[x]; y++) if (rnd() < 0.96) put(x, y, E.SAND);
  }

  // a wooden deck with a plant garden
  for (let x = 148; x <= 234; x++) for (let t = 0; t < 3; t++) put(x, 150 + t, E.WOOD);
  for (const lx of [152, 229]) {
    for (let x = lx; x < lx + 3; x++) for (let y = 153; y < g[x]; y++) put(x, y, E.WOOD);
  }
  for (let x = 150; x <= 232; x++) {
    if (rnd() < 0.4) { put(x, 149, E.PLANT); if (rnd() < 0.5) put(x, 148, E.PLANT); }
  }

  // reeds along the shorelines
  for (let x = 1; x < W - 1; x++) {
    if ((g[x] > WL) !== (g[x + 1] > WL)) {
      for (let k = -1; k <= 1; k++) {
        if (rnd() < 0.8) put(x + k, WL - 1, E.PLANT);
        if (rnd() < 0.5) put(x + k, WL - 2, E.PLANT);
      }
    }
  }

  // faucet high above the left lake…
  for (let x = 75; x <= 80; x++) for (let y = 10; y <= 12; y++) put(x, y, E.TAP);

  // …and a standpipe drain in the deepest lake, so the water level
  // self-regulates: overflow spills into the pipe and is devoured
  let deep = 40;
  for (let x = 40; x <= 210; x++) if (g[x] > g[deep]) deep = x;
  if (g[deep] > WL) {
    const vy = Math.min(g[deep] + 15, H - 2);
    for (let y = WL - 2; y <= vy + 1; y++) { put(deep - 2, y, E.WALL); put(deep + 2, y, E.WALL); }
    for (let y = WL - 2; y < vy; y++) for (let k = -1; k <= 1; k++) put(deep + k, y, E.EMPTY);
    for (let k = -1; k <= 1; k++) { put(deep + k, vy, E.VOID); put(deep + k, vy + 1, E.WALL); }
  }

  // an oil slick dropped over the lake — it will settle and float
  for (let x = 46; x <= 72; x++) for (let y = 150; y <= 158; y++) if (rnd() < 0.85) put(x, y, E.OIL);

  // a stone crucible of lava, open at the top
  for (let x = 300; x <= 336; x++) for (let y = 48; y <= 52; y++) put(x, y, E.STONE);
  for (let x = 300; x <= 303; x++) for (let y = 26; y <= 52; y++) put(x, y, E.STONE);
  for (let x = 333; x <= 336; x++) for (let y = 26; y <= 52; y++) put(x, y, E.STONE);
  for (let x = 304; x <= 332; x++) for (let y = 34; y <= 47; y++) put(x, y, E.LAVA);

  // an ice shelf
  for (let x = 344; x <= 374; x++) for (let y = 68; y <= 71; y++) put(x, y, E.ICE);
}

/* -------------------------------- rendering ------------------------------ */

const canvas = document.getElementById('view');
const ctx = canvas.getContext('2d', { alpha: false });
const img = ctx.createImageData(W, H);
const buf = new Uint32Array(img.data.buffer);

const BG = new Uint32Array(H);
for (let y = 0; y < H; y++) {
  const t = y / H;
  const r = Math.round(11 + t * 12), gg = Math.round(14 + t * 13), b = Math.round(21 + t * 17);
  BG[y] = 0xFF000000 | (b << 16) | (gg << 8) | r;
}

const SIN = new Float32Array(64);
for (let i = 0; i < 64; i++) SIN[i] = (Math.sin((i / 64) * Math.PI * 2) + 1) / 2;

function render() {
  let count = 0, p = 0;
  for (let y = 0; y < H; y++) {
    const bg = BG[y];
    for (let x = 0; x < W; x++, p++) {
      const e = cells[p];
      if (e === E.EMPTY) { buf[p] = bg; continue; }
      count++;
      let r, g, b;
      if (e === E.FIRE) {
        const fl = SIN[(p * 7 + frame * 5) & 63];
        if (life[p] > 60) { r = 226 + fl * 28; g = 88 + fl * 60; b = 26; }
        else {
          const t = Math.min(life[p], 60) / 60;
          r = 255; g = 110 + 130 * t + fl * 14; b = 28 + 70 * t * t;
        }
      } else if (e === E.LAVA) {
        const pu = SIN[(frame * 2 + shade[p]) & 63];
        r = 208 + pu * 40; g = 64 + pu * 34; b = 22;
      } else if (e === E.ACID) {
        const pu = SIN[(frame * 3 + shade[p] * 2) & 63];
        r = 122 + pu * 30; g = 210 + pu * 30; b = 48;
      } else if (e === E.TAP) {
        const s = ((x + y + (frame >> 3)) & 3) < 2;
        r = s ? 108 : 62; g = s ? 182 : 132; b = s ? 250 : 214;
      } else if (e === E.VOID) {
        const pu = SIN[(frame * 2 + ((x * 31 + y * 17) & 63)) & 63];
        r = 40 + pu * 26; g = 16; b = 66 + pu * 40;
      } else {
        const c = COLOR[e], v = VARY[e], t = shade[p] * 0.007843 - 1;
        r = c[0] + t * v; g = c[1] + t * v; b = c[2] + t * v;
      }
      buf[p] = 0xFF000000 | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return count;
}

/* --------------------------------- input -------------------------------- */

let drawing = false, eraseDrag = false, replaceMode = false;
let lastX = 0, lastY = 0, curX = -1, curY = -1;

function toCell(ev) {
  const rect = canvas.getBoundingClientRect();
  const x = Math.max(0, Math.min(W - 1, Math.floor((ev.clientX - rect.left) / rect.width * W)));
  const y = Math.max(0, Math.min(H - 1, Math.floor((ev.clientY - rect.top) / rect.height * H)));
  return [x, y];
}

canvas.addEventListener('pointerdown', ev => {
  ev.preventDefault();
  canvas.setPointerCapture(ev.pointerId);
  drawing = true;
  eraseDrag = ev.button === 2;
  replaceMode = ev.shiftKey;
  [lastX, lastY] = toCell(ev);
  [curX, curY] = [lastX, lastY];
  paintLine(lastX, lastY, lastX, lastY, eraseDrag ? ERASER : selected, replaceMode);
});

canvas.addEventListener('pointermove', ev => {
  const [x, y] = toCell(ev);
  [curX, curY] = [x, y];
  if (!drawing) return;
  paintLine(lastX, lastY, x, y, eraseDrag ? ERASER : selected, replaceMode);
  [lastX, lastY] = [x, y];
});

for (const evName of ['pointerup', 'pointercancel']) {
  canvas.addEventListener(evName, () => { drawing = false; });
}
canvas.addEventListener('pointerleave', () => { if (!drawing) { curX = -1; curY = -1; } });
canvas.addEventListener('contextmenu', ev => ev.preventDefault());

/* ---------------------------------- UI ----------------------------------- */

const GROUPS = [
  ['Powders', [E.SAND, E.GUNPOWDER]],
  ['Liquids', [E.WATER, E.OIL, E.ACID, E.LAVA]],
  ['Fire & gas', [E.FIRE, E.STEAM, E.SMOKE]],
  ['Solids', [E.WALL, E.STONE, E.WOOD, E.PLANT, E.ICE, E.GLASS]],
  ['Tools', [E.TAP, E.VOID, ERASER]],
];

const KEY = {
  '1': E.SAND, '2': E.WATER, '3': E.FIRE, '4': E.WALL, '5': E.WOOD,
  '6': E.PLANT, '7': E.OIL, '8': E.LAVA, '9': E.ACID, '0': E.GUNPOWDER, 'e': ERASER,
};

const paletteEl = document.getElementById('palette');
const chips = new Map();

for (const [label, ids] of GROUPS) {
  const group = document.createElement('div');
  group.className = 'group';
  const lab = document.createElement('span');
  lab.className = 'group-label';
  lab.textContent = label;
  group.appendChild(lab);
  for (const id of ids) {
    const btn = document.createElement('button');
    btn.className = 'chip';
    const dot = document.createElement('span');
    if (id === ERASER) {
      dot.className = 'dot dot-eraser';
      btn.append(dot, 'Eraser');
    } else {
      dot.className = 'dot';
      const [r, g, b] = COLOR[id];
      dot.style.background = `rgb(${r},${g},${b})`;
      btn.append(dot, NAME[id]);
    }
    const key = Object.keys(KEY).find(k => KEY[k] === id);
    btn.title = key ? `${id === ERASER ? 'Eraser' : NAME[id]} — key ${key.toUpperCase()}` : (id === ERASER ? 'Eraser' : NAME[id]);
    btn.addEventListener('click', () => select(id));
    chips.set(id, btn);
    group.appendChild(btn);
  }
  paletteEl.appendChild(group);
}

function select(id) {
  selected = id;
  for (const [cid, btn] of chips) btn.classList.toggle('sel', cid === id);
}

const brushInput = document.getElementById('brush');
const brushVal = document.getElementById('brush-val');
function brushSet(v) {
  brush = Math.max(1, Math.min(24, v));
  brushInput.value = brush;
  brushVal.textContent = brush;
}
brushInput.addEventListener('input', () => brushSet(+brushInput.value));

let speed = 1;
const speedEl = document.getElementById('speed');
speedEl.addEventListener('click', ev => {
  const btn = ev.target.closest('button[data-speed]');
  if (!btn) return;
  speed = +btn.dataset.speed;
  for (const b of speedEl.querySelectorAll('button')) b.classList.toggle('active', b === btn);
});

let paused = false;
const pauseBtn = document.getElementById('pause');
function togglePause() {
  paused = !paused;
  pauseBtn.textContent = paused ? '▶ Play' : '⏸ Pause';
}
pauseBtn.addEventListener('click', togglePause);

document.getElementById('step').addEventListener('click', () => {
  if (!paused) togglePause();
  step();
});
document.getElementById('clear').addEventListener('click', clearAll);
document.getElementById('scene').addEventListener('click', demoScene);

document.getElementById('save').addEventListener('click', () => {
  const off = document.createElement('canvas');
  off.width = W * 3; off.height = H * 3;
  const octx = off.getContext('2d');
  octx.imageSmoothingEnabled = false;
  octx.drawImage(canvas, 0, 0, off.width, off.height);
  off.toBlob(blob => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'elemental.png';
    a.click();
    URL.revokeObjectURL(a.href);
  });
});

addEventListener('keydown', ev => {
  const k = ev.key.toLowerCase();
  if (k === ' ') { togglePause(); ev.preventDefault(); }
  else if (k === '[') brushSet(brush - 1);
  else if (k === ']') brushSet(brush + 1);
  else if (k === 'c') clearAll();
  else if (KEY[k] !== undefined) select(KEY[k]);
});

/* -------------------------------- main loop ------------------------------ */

const statsEl = document.getElementById('stats');
let fpsFrames = 0, fpsTime = performance.now(), particles = 0;

function tick(now) {
  if (!paused) for (let s = 0; s < speed; s++) step();
  if (drawing) paintLine(lastX, lastY, lastX, lastY, eraseDrag ? ERASER : selected, replaceMode);
  particles = render();
  if (curX >= 0) {
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(curX + 0.5, curY + 0.5, brush + 0.5, 0, Math.PI * 2);
    ctx.stroke();
  }
  fpsFrames++;
  if (now - fpsTime > 500) {
    const fps = Math.round(fpsFrames * 1000 / (now - fpsTime));
    fpsFrames = 0; fpsTime = now;
    statsEl.textContent = `${fps} fps · ${particles.toLocaleString()} cells`;
  }
  requestAnimationFrame(tick);
}

select(E.SAND);
demoScene();
requestAnimationFrame(tick);
