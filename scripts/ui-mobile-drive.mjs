/**
 * Drive the built web app in headless Chrome over the DevTools protocol and
 * verify the mobile board layout and the touch left/right button swap.
 *
 *   npm run build
 *   npx vite preview --port 4173 --strictPort &
 *   chrome --headless=new --disable-gpu --remote-debugging-port=9333 \
 *          --user-data-dir=/tmp/pbp-chrome about:blank &
 *   node scripts/ui-mobile-drive.mjs [url] [screenshot-dir]
 *
 * It loads a generated 12x12 block puzzle (3x3 area-number regions) straight
 * from localStorage, then checks on real touch events:
 *  - the canvas is never wider/taller than its box, with square cells and no
 *    CSS squash (a 12x12 grid used to overflow a 390px phone and get its width
 *    clamped by `max-width:100%`, turning cells into rectangles and shifting
 *    every touch);
 *  - touches at the four cell corners and the centre paint the intended cells;
 *  - a vertex drag at the bottom-right corner walls exactly the expected edges;
 *  - #swap-buttons is hidden with a mouse and visible on touch, toggles the
 *    primary button to the right button's erasing job (cells and drawn walls),
 *    and toggles back to painting; the real right mouse button still erases.
 * It also covers 320x568, phone landscape (844x390), a normal 5x5 and desktop.
 *
 * CDP endpoint: CDP_URL (default http://127.0.0.1:9333). Exit code 1 on failure.
 */
import { mkdirSync, writeFileSync } from 'node:fs';

const CDP_URL = process.env.CDP_URL ?? 'http://127.0.0.1:9333';
const BASE = process.argv[2] ?? 'http://localhost:4173/';
const SHOTS = process.argv[3] ?? null;
/** optional comma-separated scenario filter: 390,320,landscape,5x5,desktop */
const ONLY = (process.argv[4] ?? '').split(',').filter(Boolean);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const PAD = 12;
const W = 12;
const H = 12;
const HASH = '#w=6&h=6&rules=areaNumber,gemini,delta&stars=1-3&mask=0&walls=0&rose=2&seed=3';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A 12x12 window of 3x3 rectangular regions, each with its area number. */
function blocks(w, h, block) {
  const clues = [];
  for (let y = 0; y < h; y += block) for (let x = 0; x < w; x += block) clues.push({ type: 'areaNumber', cell: y * w + x, value: block * block });
  const solution = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) solution.push(Math.floor(y / block) * (w / block) + Math.floor(x / block));
  return { puzzle: { width: w, height: h, clues }, solution };
}
const PUZZLE_12 = blocks(12, 12, 3);
const PUZZLE_5 = { puzzle: { width: 5, height: 5, clues: [] }, solution: Array(25).fill(0) };

/** Edge number of the edge between cells a and b on a full w×h grid (engine's link order). */
function edgeOf(w, h, a, b) {
  let e = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = y * w + x;
      if (x < w - 1) {
        if ((a === c && b === c + 1) || (a === c + 1 && b === c)) return e;
        e++;
      }
      if (y < h - 1) {
        if ((a === c && b === c + w) || (a === c + w && b === c)) return e;
        e++;
      }
    }
  }
  return -1;
}

// -- CDP plumbing ---------------------------------------------------------------

const targets = await (await fetch(`${CDP_URL}/json`)).json();
const target = targets.find((t) => t.type === 'page');
if (!target) throw new Error('no page target on ' + CDP_URL);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = () => reject(new Error('cannot connect to ' + CDP_URL));
});

let nextId = 0;
const pending = new Map();
const loadWaiters = [];
const pageErrors = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
    return;
  }
  if (msg.method === 'Page.loadEventFired') {
    for (const done of loadWaiters.splice(0)) done();
  } else if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    pageErrors.push(`exception: ${d.exception?.description ?? d.text}`);
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    pageErrors.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
  } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    pageErrors.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}`);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('evaluate failed: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
  return r.result?.value;
};
await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');

function waitLoad(ms = 20000) {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const i = loadWaiters.indexOf(done);
      if (i >= 0) loadWaiters.splice(i, 1);
      reject(new Error('page load timeout'));
    }, ms);
    loadWaiters.push(done);
  });
}

async function waitFor(expr, ms = 20000, what = expr) {
  const t0 = Date.now();
  for (;;) {
    let ok = false;
    try {
      ok = await evaluate(`!!(${expr})`);
    } catch {
      /* the page may be between documents */
    }
    if (ok) return;
    if (Date.now() - t0 > ms) throw new Error('waitFor timeout: ' + what);
    await sleep(100);
  }
}

async function snapshot(name) {
  if (!SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.data, 'base64'));
}

// -- checks ---------------------------------------------------------------------

let failures = 0;
function check(ok, message) {
  if (ok) console.log('  ok   ' + message);
  else {
    failures++;
    console.log('  FAIL ' + message);
  }
}
const near = (a, b, eps) => Math.abs(a - b) <= eps;

// -- boot / geometry ------------------------------------------------------------

async function boot({ width, height, dpr = 2, mobile = true, touch = true, puzzle }) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile, screenWidth: width, screenHeight: height });
  await send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
  let loaded = waitLoad();
  // A fresh URL each scenario: navigating to the same URL with the same hash
  // is a same-document navigation and would not fire a load event.
  await send('Page.navigate', { url: `${BASE}${BASE.includes('?') ? '&' : '?'}run=${Date.now()}${HASH}` });
  await loaded;
  await waitFor(`document.readyState === 'complete' && !!document.getElementById('board')`, 10000, 'page ready');
  await evaluate(`(() => {
    try { localStorage.clear(); } catch {}
    localStorage.setItem('pbp:lang', 'en');
    localStorage.setItem('pbp:coach', '1');
    const last = ${JSON.stringify(puzzle)};
    last.hash = location.hash || ${JSON.stringify(HASH)};
    localStorage.setItem('pbp:last', JSON.stringify(last));
    return last.hash;
  })()`);
  loaded = waitLoad();
  await send('Page.reload', {});
  await loaded;
  await waitFor(
    `!document.getElementById('info').hidden && !document.getElementById('goal-area').hidden && document.getElementById('board').getBoundingClientRect().width > 0`,
    20000,
    'puzzle loaded',
  );
  await sleep(300);
}

const GEO_EXPR = `(() => {
  const c = document.getElementById('board');
  const r = c.getBoundingClientRect();
  const wrap = document.getElementById('board-wrap');
  const wr = wrap.getBoundingClientRect();
  const cs = getComputedStyle(wrap);
  const goal = document.getElementById('goal-area');
  const gr = goal.hidden ? null : goal.getBoundingClientRect();
  const btn = document.getElementById('swap-buttons');
  const br = btn.getBoundingClientRect();
  return {
    rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
    styleW: parseFloat(c.style.width), styleH: parseFloat(c.style.height),
    attrW: c.width, attrH: c.height, dpr: devicePixelRatio,
    wrap: {
      left: wr.left, top: wr.top, right: wr.right, bottom: wr.bottom,
      padL: parseFloat(cs.paddingLeft), padR: parseFloat(cs.paddingRight),
      padT: parseFloat(cs.paddingTop), padB: parseFloat(cs.paddingBottom),
      scrollW: wrap.scrollWidth, clientW: wrap.clientWidth,
    },
    panel: (() => { const p = document.getElementById('panel'); return { scrollW: p.scrollWidth, clientW: p.clientWidth }; })(),
    goal: gr ? { top: gr.top, bottom: gr.bottom } : null,
    btn: { display: getComputedStyle(btn).display, w: br.width, h: br.height, text: btn.textContent, pressed: btn.getAttribute('aria-pressed') },
    coarse: matchMedia('(pointer: coarse)').matches,
    scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth,
    offenders: [...document.querySelectorAll('body *')].map((el) => {
      const q = el.getBoundingClientRect();
      return { el, q };
    }).filter(({ q }) => q.width > 0 && q.right > document.documentElement.clientWidth + 1).slice(0, 6).map(({ el, q }) => el.tagName + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.split(' ')[0] : '') + ' right=' + Math.round(q.right) + ' w=' + Math.round(q.width)),
  };
})()`;

const geometry = () => evaluate(GEO_EXPR);

function assertGeometry(geo, { label, w, h, mobile }) {
  const cellW = (geo.styleW - 2 * PAD) / w;
  const cellH = (geo.styleH - 2 * PAD) / h;
  check(near(cellW, Math.round(cellW), 0.02), `${label}: cell width ${cellW.toFixed(2)}px is a whole number with a 12px frame`);
  check(near(cellH, Math.round(cellH), 0.02), `${label}: cell height ${cellH.toFixed(2)}px is a whole number with a 12px frame`);
  check(near(cellW, cellH, 0.02), `${label}: cells are square (${cellW.toFixed(2)} x ${cellH.toFixed(2)})`);
  check(near(geo.rect.width, geo.styleW, 0.6), `${label}: displayed width ${geo.rect.width.toFixed(2)} equals CSS width ${geo.styleW} (no max-width squash)`);
  check(near(geo.rect.height, geo.styleH, 0.6), `${label}: displayed height ${geo.rect.height.toFixed(2)} equals CSS height ${geo.styleH}`);
  check(near(geo.attrW, geo.styleW * geo.dpr, 1.5) && near(geo.attrH, geo.styleH * geo.dpr, 1.5), `${label}: backing store matches CSS size x dpr (${geo.attrW}x${geo.attrH})`);
  const innerLeft = geo.wrap.left + geo.wrap.padL;
  const innerRight = geo.wrap.right - geo.wrap.padR;
  const innerTop = geo.wrap.top + geo.wrap.padT;
  const innerBottom = geo.wrap.bottom - geo.wrap.padB;
  check(geo.rect.left >= innerLeft - 0.6 && geo.rect.right <= innerRight + 0.6, `${label}: canvas fits the wrap content width (${geo.rect.left.toFixed(1)}..${geo.rect.right.toFixed(1)} in ${innerLeft.toFixed(1)}..${innerRight.toFixed(1)})`);
  check(geo.rect.top >= innerTop - 0.6 && geo.rect.bottom <= innerBottom + 0.6, `${label}: canvas fits the wrap content height (${geo.rect.top.toFixed(1)}..${geo.rect.bottom.toFixed(1)} in ${innerTop.toFixed(1)}..${innerBottom.toFixed(1)})`);
  if (geo.goal) check(geo.rect.top >= geo.goal.bottom - 0.6, `${label}: goal strip (ends ${geo.goal.bottom.toFixed(1)}) does not overlap the canvas (starts ${geo.rect.top.toFixed(1)})`);
  check(geo.wrap.scrollW <= geo.wrap.clientW + 1, `${label}: #board-wrap has no horizontal overflow (${geo.wrap.scrollW} <= ${geo.wrap.clientW})`);
  check(geo.panel.scrollW <= geo.panel.clientW + 1, `${label}: #panel has no horizontal overflow (${geo.panel.scrollW} <= ${geo.panel.clientW})`);
  if (geo.scrollW > geo.clientW + 1) {
    // The header's four icon buttons are wider than a 320px phone; that is a
    // pre-existing page issue outside the board, reported here but not failed.
    console.log(`  note ${label}: page scrollWidth ${geo.scrollW} > ${geo.clientW} (outside the board: ${geo.offenders.join(', ')})`);
  }
  if (mobile) check(geo.btn.display !== 'none' && geo.btn.w > 0 && geo.btn.h > 0, `${label}: swap button is visible (${geo.btn.display}, ${geo.btn.w.toFixed(0)}x${geo.btn.h.toFixed(0)})`);
  else check(geo.btn.display === 'none' && geo.btn.w === 0, `${label}: swap button is hidden on desktop`);
  console.log(`       canvas ${geo.styleW}x${geo.styleH} displayed ${geo.rect.width.toFixed(1)}x${geo.rect.height.toFixed(1)} cell ${cellW.toFixed(1)}px coarse=${geo.coarse}`);
}

/** Logical canvas pixel -> client point, scaled like the browser displays the canvas. */
function mapper(geo, w, h) {
  const sx = geo.rect.width / geo.styleW;
  const sy = geo.rect.height / geo.styleH;
  const cellX = (geo.styleW - 2 * PAD) / w;
  const cellY = (geo.styleH - 2 * PAD) / h;
  const point = (lx, ly) => ({ x: geo.rect.left + lx * sx, y: geo.rect.top + ly * sy });
  return {
    cellX,
    cellY,
    cell: (cx, cy) => point(PAD + (cx + 0.5) * cellX, PAD + (cy + 0.5) * cellY),
    vertex: (vx, vy) => point(PAD + vx * cellX, PAD + vy * cellY),
  };
}

// -- input ----------------------------------------------------------------------

const tp = (p) => ({ x: p.x, y: p.y, id: 1, radiusX: 4, radiusY: 4, force: 1 });
const touchDown = (p) => send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [tp(p)] });
const touchMove = (p) => send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [tp(p)] });
const touchUp = () => send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

async function tap(p, hold = 50) {
  await touchDown(p);
  await sleep(hold);
  await touchUp();
  await sleep(120);
}

async function drag(points, steps = 5) {
  await touchDown(points[0]);
  await sleep(30);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    for (let k = 1; k <= steps; k++) {
      await touchMove({ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps });
      await sleep(12);
    }
  }
  await sleep(30);
  await touchUp();
  await sleep(130);
}

const mouseButton = (button) => (button === 'right' ? { name: 'right', mask: 2 } : { name: 'left', mask: 1 });

async function mouseTap(p, button = 'left') {
  const b = mouseButton(button);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: b.name, buttons: b.mask, clickCount: 1, pointerType: 'mouse' });
  await sleep(40);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: b.name, buttons: 0, clickCount: 1, pointerType: 'mouse' });
  await sleep(110);
}

async function mouseDrag(points, button = 'left', steps = 5) {
  const b = mouseButton(button);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, button: b.name, buttons: b.mask, clickCount: 1, pointerType: 'mouse' });
  await sleep(30);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const c = points[i];
    for (let k = 1; k <= steps; k++) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + ((c.x - a.x) * k) / steps, y: a.y + ((c.y - a.y) * k) / steps, button: b.name, buttons: b.mask, pointerType: 'mouse' });
      await sleep(12);
    }
  }
  await sleep(30);
  const last = points[points.length - 1];
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: last.x, y: last.y, button: b.name, buttons: 0, clickCount: 1, pointerType: 'mouse' });
  await sleep(130);
}

// -- board state ----------------------------------------------------------------

/** The player's marks as saved to localStorage after the gesture. */
async function readMarks() {
  return evaluate(`(() => {
    const last = JSON.parse(localStorage.getItem('pbp:last'));
    let h = 2166136261;
    const s = JSON.stringify(last.puzzle);
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    const raw = localStorage.getItem('pbp:marks:' + (h >>> 0).toString(36));
    return raw ? JSON.parse(raw) : null;
  })()`);
}
const paintAt = (marks, c) => (marks?.paint?.[c] > 0 ? 1 : 0);
const wallCount = (marks) => (marks?.edge ?? []).filter((v) => v === 1).length;

async function buttonCenter() {
  await evaluate(`document.getElementById('swap-buttons').scrollIntoView({ block: 'center' })`);
  await sleep(250);
  return evaluate(`(() => {
    const b = document.getElementById('swap-buttons');
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text: b.textContent, pressed: b.getAttribute('aria-pressed'), title: b.title, active: b.classList.contains('active') };
  })()`);
}

async function buttonTap() {
  const b = await buttonCenter();
  check(b.w > 0 && b.h > 0, `swap button has a tappable box (${b.w.toFixed(0)}x${b.h.toFixed(0)})`);
  await tap({ x: b.x, y: b.y });
  await sleep(200);
  return evaluate(`(() => {
    const b = document.getElementById('swap-buttons');
    return { text: b.textContent, pressed: b.getAttribute('aria-pressed'), title: b.title, active: b.classList.contains('active') };
  })()`);
}

async function scrollBoard() {
  await evaluate(`document.getElementById('board').scrollIntoView({ block: 'center' })`);
  await sleep(250);
  return geometry();
}

// -- scenarios ------------------------------------------------------------------

async function phone390() {
  console.log('\n== phone 390x844 dpr2 touch: 12x12 grid ==');
  await boot({ width: 390, height: 844, puzzle: PUZZLE_12 });
  let geo = await geometry();
  assertGeometry(geo, { label: '390x844 12x12', w: 12, h: 12, mobile: true });
  check(geo.btn.text === 'Left button mode' && geo.btn.pressed === 'false', `swap button starts as left mode (${geo.btn.text}, aria-pressed=${geo.btn.pressed})`);

  let m = mapper(geo, 12, 12);
  const touched = [
    [0, 0],
    [11, 0],
    [0, 11],
    [11, 11],
    [5, 6],
  ];
  for (const [x, y] of touched) await tap(m.cell(x, y));
  let marks = await readMarks();
  for (const [x, y] of touched) check(paintAt(marks, y * 12 + x) === 1, `touch tap paints cell (${x},${y})`);
  check(marks.paint.filter((v) => v > 0).length === touched.length, `only the 5 tapped cells are painted (${marks.paint.filter((v) => v > 0).length})`);
  await snapshot('390-taps');

  await drag([m.cell(2, 4), m.cell(5, 4)]);
  marks = await readMarks();
  check([2, 3, 4, 5].every((x) => paintAt(marks, 4 * 12 + x) === 1), 'touch drag paints cells (2,4)..(5,4)');
  await snapshot('390-drag');

  const e1 = edgeOf(12, 12, 130, 131);
  const e2 = edgeOf(12, 12, 118, 130);
  check(e1 >= 0 && e2 >= 0, `expected wall edges exist (${e1}, ${e2})`);
  await drag([m.vertex(11, 11), m.vertex(11, 10), m.vertex(10, 10)]);
  marks = await readMarks();
  const walls = (marks.edge ?? []).map((v, i) => (v === 1 ? i : -1)).filter((i) => i >= 0);
  check(walls.includes(e1) && walls.includes(e2), `vertex drag at the bottom-right corner draws the expected walls (${walls.join(',')})`);
  check(walls.length === 2, `exactly two walls were drawn (${walls.length})`);
  await snapshot('390-walls');

  console.log('  -- swap to right-button mode (real touch on the toolbar button)');
  let state = await buttonTap();
  check(state.pressed === 'true' && state.text === 'Right button mode' && state.active, `tap toggles to right-button mode (${JSON.stringify(state)})`);
  check(/erase/i.test(state.title), `title describes the erase behavior: ${state.title}`);

  geo = await scrollBoard();
  m = mapper(geo, 12, 12);

  await tap(m.cell(0, 0));
  marks = await readMarks();
  check(paintAt(marks, 0) === 0, 'primary tap on a painted cell erases it in right-button mode');

  await tap(m.cell(6, 6));
  marks = await readMarks();
  check(paintAt(marks, 6 * 12 + 6) === 0, 'primary tap on an empty cell does not paint in right-button mode');

  await drag([m.cell(2, 4), m.cell(5, 4)]);
  marks = await readMarks();
  check([2, 3, 4, 5].every((x) => paintAt(marks, 4 * 12 + x) === 0), 'primary drag erases each painted cell it crosses in right-button mode');

  await drag([m.vertex(11, 11), m.vertex(11, 10), m.vertex(10, 10)]);
  marks = await readMarks();
  check(wallCount(marks) === 0, `primary drag along the drawn walls removes them in right-button mode (${wallCount(marks)} left)`);

  await drag([m.vertex(3, 3), m.vertex(4, 3)]);
  marks = await readMarks();
  check(wallCount(marks) === 0, 'primary vertex drag in right-button mode draws no walls');
  await snapshot('390-swapped');

  console.log('  -- swap back to left-button mode');
  state = await buttonTap();
  check(state.pressed === 'false' && state.text === 'Left button mode' && !state.active, `tap toggles back to left-button mode (${JSON.stringify(state)})`);

  geo = await scrollBoard();
  m = mapper(geo, 12, 12);

  await tap(m.cell(6, 6));
  marks = await readMarks();
  check(paintAt(marks, 6 * 12 + 6) === 1, 'after toggling back, a primary tap paints an empty cell again');

  await mouseTap(m.cell(6, 6), 'right');
  marks = await readMarks();
  check(paintAt(marks, 6 * 12 + 6) === 0, 'the real right mouse button still erases a painted cell (swap off)');
}

async function phone320() {
  console.log('\n== phone 320x568 dpr2 touch: 12x12 grid ==');
  await boot({ width: 320, height: 568, puzzle: PUZZLE_12 });
  const geo = await geometry();
  assertGeometry(geo, { label: '320x568 12x12', w: 12, h: 12, mobile: true });
  let m = mapper(geo, 12, 12);

  const touched = [
    [0, 0],
    [11, 0],
    [0, 11],
    [11, 11],
  ];
  for (const [x, y] of touched) await tap(m.cell(x, y));
  let marks = await readMarks();
  for (const [x, y] of touched) check(paintAt(marks, y * 12 + x) === 1, `touch tap paints corner cell (${x},${y})`);
  check(marks.paint.filter((v) => v > 0).length === touched.length, 'only the 4 tapped corner cells are painted');

  const state = await buttonTap();
  check(state.pressed === 'true' && state.text === 'Right button mode', 'swap button switches to right-button mode on the small phone');
  const geo2 = await scrollBoard();
  m = mapper(geo2, 12, 12);
  await tap(m.cell(11, 11));
  marks = await readMarks();
  check(paintAt(marks, 143) === 0, 'in right-button mode the bottom-right corner cell is erased');
  const back = await buttonTap();
  check(back.pressed === 'false' && back.text === 'Left button mode', 'swap button switches back to left-button mode');
}

async function landscape() {
  console.log('\n== phone landscape 844x390 dpr2 touch: 12x12 grid ==');
  await boot({ width: 844, height: 390, puzzle: PUZZLE_12 });
  const geo = await geometry();
  assertGeometry(geo, { label: '844x390 12x12', w: 12, h: 12, mobile: true });
  check(geo.coarse, 'touch emulation reports a coarse pointer, so the swap button stays available in landscape');
  const m = mapper(geo, 12, 12);
  for (const [x, y] of [
    [0, 0],
    [11, 11],
    [11, 0],
    [0, 11],
  ])
    await tap(m.cell(x, y));
  const marks = await readMarks();
  check(
    [0, 11, 132, 143].every((c) => paintAt(marks, c) === 1),
    'touches on all four corner cells paint them in landscape',
  );
  await snapshot('844-landscape');
}

async function phone5x5() {
  console.log('\n== phone 390x844 dpr2 touch: normal 5x5 grid ==');
  await boot({ width: 390, height: 844, puzzle: PUZZLE_5 });
  const geo = await geometry();
  assertGeometry(geo, { label: '390x844 5x5', w: 5, h: 5, mobile: true });
  const m = mapper(geo, 5, 5);
  for (const [x, y] of [
    [0, 0],
    [4, 4],
    [4, 0],
    [0, 4],
  ])
    await tap(m.cell(x, y));
  const marks = await readMarks();
  check(
    [0, 4, 20, 24].every((c) => paintAt(marks, c) === 1),
    'touches on the 5x5 corners paint the intended cells',
  );
}

async function desktop() {
  console.log('\n== desktop 1280x800 mouse: 12x12 grid ==');
  await boot({ width: 1280, height: 800, dpr: 1, mobile: false, touch: false, puzzle: PUZZLE_12 });
  const geo = await geometry();
  assertGeometry(geo, { label: 'desktop 12x12', w: 12, h: 12, mobile: false });
  const m = mapper(geo, 12, 12);

  await mouseTap(m.cell(5, 5));
  let marks = await readMarks();
  check(paintAt(marks, 5 * 12 + 5) === 1, 'left click paints cell (5,5)');

  await mouseDrag([m.cell(1, 1), m.cell(3, 1)]);
  marks = await readMarks();
  check([1, 2, 3].every((x) => paintAt(marks, 1 * 12 + x) === 1), 'left drag paints cells (1,1)..(3,1)');

  const e = edgeOf(12, 12, 118, 130); // vertex (10,10) -> (11,10)
  await mouseDrag([m.vertex(10, 10), m.vertex(11, 10)]);
  marks = await readMarks();
  check(marks.edge[e] === 1 && wallCount(marks) === 1, `left vertex drag draws the wall at the bottom edge (edge ${e})`);

  await mouseTap(m.cell(5, 5), 'right');
  marks = await readMarks();
  check(paintAt(marks, 5 * 12 + 5) === 0, 'right click erases cell (5,5)');

  await mouseDrag([m.cell(1, 1), m.cell(3, 1)], 'right');
  marks = await readMarks();
  check([1, 2, 3].every((x) => paintAt(marks, 1 * 12 + x) === 0), 'right drag erases cells (1,1)..(3,1)');

  await mouseDrag([m.vertex(10, 10), m.vertex(11, 10)], 'right');
  marks = await readMarks();
  check(wallCount(marks) === 0, 'right drag removes the drawn wall');
  await snapshot('1280-desktop');
}

// -- run ------------------------------------------------------------------------

try {
  const run = (name, fn) => (ONLY.length && !ONLY.includes(name) ? Promise.resolve() : fn());
  await run('390', phone390);
  await run('320', phone320);
  await run('landscape', landscape);
  await run('5x5', phone5x5);
  await run('desktop', desktop);
} catch (err) {
  failures++;
  console.log('\nSCENARIO ABORTED: ' + (err?.stack ?? err));
}

if (pageErrors.length) {
  failures += pageErrors.length;
  console.log('\nPage errors:');
  for (const e of pageErrors) console.log('  ' + e);
} else {
  console.log('\nNo page exceptions or console errors.');
}
ws.close();
console.log(failures ? `\nFAILED (${failures})` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
