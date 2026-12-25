import { edgeBetween, vertexEdges, type Grid } from '../engine/grid.ts';
import { parseKey, type ShapeKey } from '../engine/shape.ts';
import type { CompassClue, Puzzle } from '../engine/types.ts';
import type { Hint, Mistake } from './analysis.ts';
import { Haptics } from './haptics.ts';
import { HUES, NONE, PlayerState, WALL, huePool } from './model.ts';

/** colour of borders drawn by the player: a graphite sketch line, unlike the dark lead of the window */
const PLAYER_WALL = '#5b5560';
/** lead came: fixed walls, the frame, and the player's borders once the window is done */
const LEAD = '#1d1c21';
const LEAD_LIGHT = 'rgba(255,255,255,0.28)';
/** glass with no colour yet */
const CLEAR_GLASS = '#e4e9ef';
/** clue ink */
const INK = '#17161a';
const CLUE_FONT = "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif";
const REDUCED_MOTION = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const ROSE_GLYPHS = ['○', '△', '□', '☆', '◇', '♡'];
const LONG_PRESS_MS = 450;
const MOVE_SLOP = 8;
/** a second tap on a just-cleared painted cell within this time walls its region instead */
const DOUBLE_TAP_MS = 320;
/** Radius of the circle around a grid vertex that starts a wall drag, in cell units. */
const VERTEX_HIT_RADIUS = 0.3;
/** Distance within which a right-button stroke removes a player-drawn wall, in cell units. */
const WALL_ERASE_RADIUS = 0.15;
/** Smallest cell edge the layout tries to keep; an extremely tight box may shrink below it. */
const MIN_CELL = 12;
/** Largest cell edge the layout allows. */
const MAX_CELL = 72;
/** Frame around the grid inside the canvas, in CSS pixels. */
const BOARD_PAD = 12;
/** Clearance kept between the canvas and the content box of the stone wall. */
const BOARD_GAP = 8;

export type BoardButton = 'paint' | 'erase';

/**
 * Which action a pointer button performs. The secondary button always erases;
 * the primary button paints, or erases while the touch UI's left/right swap is
 * on (a finger has no secondary button). Other buttons do nothing.
 */
export function effectiveButton(button: number, swap: boolean): BoardButton | null {
  if (button === 2) return 'erase';
  if (button !== 0) return null;
  return swap ? 'erase' : 'paint';
}

/** The displayed box of the canvas (`getBoundingClientRect`). */
export interface CanvasRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * A pointer position in board coordinates (CSS pixels of the logical canvas).
 * The canvas is drawn at logicalW × logicalH but may be displayed larger or
 * smaller (a CSS `max-width`, page zoom, an ancestor transform): scale the
 * pointer with the displayed box so the cell under the finger is the cell hit.
 */
export function canvasPoint(rect: CanvasRect, logicalW: number, logicalH: number, clientX: number, clientY: number): [number, number] {
  const sx = rect.width > 0 ? logicalW / rect.width : 1;
  const sy = rect.height > 0 ? logicalH / rect.height : 1;
  return [(clientX - rect.left) * sx, (clientY - rect.top) * sy];
}

export interface BoardFit {
  cell: number;
  pad: number;
}

/**
 * Cell edge and frame padding for a grid that must fit a w×h area (CSS px).
 * The cell is always square; when the grid does not fit at its preferred size
 * the cell shrinks instead of the canvas overflowing its box (which the browser
 * would otherwise squash non-uniformly under `max-width: 100%`, leaving the
 * drawing and the hit-test geometry out of step).
 *
 * A tight box first gives up the frame padding to keep MIN_CELL, and only when
 * not even a 1px cell fits does the result exceed the box.
 */
export function fitBoard(
  gridW: number,
  gridH: number,
  areaW: number,
  areaH: number,
  pad = BOARD_PAD,
  gap = BOARD_GAP,
  minCell = MIN_CELL,
  maxCell = MAX_CELL,
): BoardFit {
  const w = Math.max(1, gridW);
  const h = Math.max(1, gridH);
  const fit = (p: number) => Math.min(maxCell, Math.floor((areaW - gap - 2 * p) / w), Math.floor((areaH - gap - 2 * p) / h));
  let p = pad;
  let cell = fit(p);
  if (cell < minCell) {
    // Too tight for a readable cell: trim the frame first.
    const room = Math.min((areaW - gap - minCell * w) / 2, (areaH - gap - minCell * h) / 2);
    p = Math.max(0, Math.min(pad, Math.floor(room)));
    cell = fit(p);
  }
  if (cell < 1) {
    // Nothing fits at a usable size: use the whole box and the smallest possible cell.
    p = 0;
    cell = fit(0);
  }
  return { cell: Math.max(1, Math.min(maxCell, cell)), pad: p };
}

/**
 * Grid vertex under a board-canvas point (CSS pixels), or null. The whole
 * 30%-cell-circle around a vertex starts a wall drag, including the part that
 * falls in the frame padding outside the grid; only the pointer itself has to
 * stay on the board canvas. Vertices with no non-fixed incident edge (outer
 * corners, vertices boxed in by fixed walls) cannot start a wall.
 */
export function vertexAtPoint(g: Grid, fixed: ArrayLike<number>, cell: number, pad: number, px: number, py: number): [number, number] | null {
  if (px < 0 || py < 0 || px > g.w * cell + 2 * pad || py > g.h * cell + 2 * pad) return null;
  const x = (px - pad) / cell;
  const y = (py - pad) / cell;
  // `+ 0` normalises -0 (a point just before the first vertex) to 0.
  const vx = Math.round(x) + 0;
  const vy = Math.round(y) + 0;
  if (vx < 0 || vx > g.w || vy < 0 || vy > g.h) return null;
  if ((x - vx) ** 2 + (y - vy) ** 2 > VERTEX_HIT_RADIUS ** 2) return null;
  if (!vertexEdges(g, vx, vy).some((e) => fixed[e] !== 1)) return null;
  return [vx, vy];
}

function distSqToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2)) : 0;
  const qx = x1 + t * dx;
  const qy = y1 + t * dy;
  return (px - qx) ** 2 + (py - qy) ** 2;
}

function segmentsCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const cross = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = cross(ax, ay, bx, by, cx, cy);
  const d2 = cross(ax, ay, bx, by, dx, dy);
  const d3 = cross(cx, cy, dx, dy, ax, ay);
  const d4 = cross(cx, cy, dx, dy, bx, by);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function strokeTouchesWall(ax: number, ay: number, bx: number, by: number, wx1: number, wy1: number, wx2: number, wy2: number): boolean {
  if (segmentsCross(ax, ay, bx, by, wx1, wy1, wx2, wy2)) return true;
  const r2 = WALL_ERASE_RADIUS ** 2;
  return (
    distSqToSegment(ax, ay, wx1, wy1, wx2, wy2) <= r2 ||
    distSqToSegment(bx, by, wx1, wy1, wx2, wy2) <= r2 ||
    distSqToSegment(wx1, wy1, ax, ay, bx, by) <= r2 ||
    distSqToSegment(wx2, wy2, ax, ay, bx, by) <= r2
  );
}

export interface BoardCallbacks {
  /** called after any change to the player's marks */
  onChange(): void;
  /** area counter shown/hidden (long press on a cell) */
  onArea(info: { cell: number; count: number } | null): void;
}

type Hit = { cell: number };

/**
 * Canvas board with touch-first gestures. Nothing changes on pointer-down;
 * the gesture is decided by what happens next. A left press within the 30%
 * radius circle around a grid vertex starts a wall gesture instead of painting.
 *   tap empty cell          start a new paint region (auto colour)
 *   tap painted cell        erase that cell
 *   double-tap painted cell walls the whole region (the first tap's erase is taken back)
 *   left-drag (from anywhere) paint: extend the region of the start cell (never across a wall);
 *                           reaching another painted region merges that whole region into it
 *   right button            erase every cell the pointer touches, and remove any drawn
 *                           wall the stroke touches or crosses
 *   drag between vertices   starting within a 30%-cell-radius circle of a grid vertex, drag through
 *                           adjacent vertices to toggle the walls along the way
 *   long-press on a cell    show the size of its paint region, or of the empty area around it
 *   eraser mode             tap/drag removes paint (walls are removed by tapping them)
 *   swapped buttons (mobile) the primary touch/pen does the right button's job above
 */
export class Board {
  readonly canvas: HTMLCanvasElement;
  /** wraps the canvas; receives the gestures (on iOS a switch on top of the canvas gets the touches) */
  private stage: HTMLElement;
  /** the stone wall around the window (#board-wrap) */
  private wrap: HTMLElement;
  private haptics: Haptics;
  private ctx: CanvasRenderingContext2D;
  puzzle: Puzzle | null = null;
  grid: Grid | null = null;
  ps: PlayerState | null = null;
  eraser = false;
  /** Touch/mobile: the primary button erases cells and drawn walls like the right button. */
  swapButtons = false;
  /** when set, this state is drawn instead of the player's and input is ignored (solution reveal) */
  reveal: PlayerState | null = null;
  hint: Hint | Mistake | null = null;
  /** 1 = where to look, 2 = what to do */
  hintStage = 1;
  /** cells violating a rule (drawn with dark-red hatching) */
  errors: Set<number> = new Set();
  /** fixed walls the player painted across (drawn hatched) */
  errorEdges: Set<number> = new Set();
  private hatch: CanvasPattern | null = null;
  private grain: CanvasPattern | null = null;
  /** the window is finished by the player (lights up) */
  private complete = false;
  /** 0 = puzzle in progress, 1 = finished window; animated between the two */
  private lit = 0;
  private litFrom = 0;
  private litT0 = 0;
  private litDur = 1;
  /** when the play of light on the finished window began */
  private shineT0 = 0;
  private now = 0;
  private anim: number | null = null;
  private cell = 64;
  private pad = BOARD_PAD;
  /** logical CSS size of the canvas as laid out; the displayed box may be scaled from it */
  private cssW = 0;
  private cssH = 0;
  private cb: BoardCallbacks;

  // gesture state
  private pointerId = -1;
  private downPos: [number, number] = [0, 0];
  private lastPos: [number, number] = [0, 0];
  private downHit: Hit | null = null;
  private moved = false;
  private changed = false;
  private gesture: 'none' | 'paint' | 'consumed' | 'wall' = 'none';
  /** left button paints, right button erases */
  private button: 'paint' | 'erase' = 'paint';
  /** the vertex the current wall-drag gesture last reached, in grid-vertex coordinates */
  private wallVertex: [number, number] | null = null;
  private brush = 0;
  private longTimer: number | null = null;
  private areaCells: number[] | null = null;
  /** the painted cell a tap just cleared, for the double-tap that walls its region */
  private lastErase: { cell: number; at: number } | null = null;

  constructor(canvas: HTMLCanvasElement, cb: BoardCallbacks) {
    this.canvas = canvas;
    this.stage = canvas.parentElement!;
    this.wrap = this.stage.parentElement!;
    this.ctx = canvas.getContext('2d')!;
    this.cb = cb;
    this.haptics = new Haptics(this.stage, canvas);
    const stage = this.stage;
    stage.addEventListener('pointerdown', (e) => this.onDown(e));
    stage.addEventListener('pointermove', (e) => this.onMove(e));
    stage.addEventListener('pointerup', (e) => this.onUp(e));
    stage.addEventListener('pointercancel', (e) => this.onUp(e));
    stage.addEventListener('contextmenu', (e) => e.preventDefault());
    // Block the browser's own touch gestures on the board (pinch zoom, double-tap
    // zoom, long-press magnifier/selection); pointer events still fire. With the
    // haptic switch in place the touches must keep their default handling (that
    // is what ticks), and CSS touch-action / user-select do the blocking.
    if (!this.haptics.overlay) for (const t of ['touchstart', 'touchmove', 'touchend'] as const) stage.addEventListener(t, (e) => e.preventDefault(), { passive: false });
    window.addEventListener('resize', () => this.layout());
  }

  setPuzzle(p: Puzzle, ps: PlayerState): void {
    this.puzzle = p;
    this.ps = ps;
    this.grid = ps.grid;
    this.reveal = null;
    this.hint = null;
    this.errors = new Set();
    this.errorEdges = new Set();
    this.brush = 0;
    this.setComplete(false);
    this.lit = 0;
    this.layout();
  }

  // -- geometry ----------------------------------------------------------------

  layout(): void {
    if (!this.grid) return;
    const wrap = this.wrap;
    // fit the content box of the stage (its padding excluded); the goal strip
    // above the window takes its share of the height
    const cs = getComputedStyle(wrap);
    const strip = wrap.querySelector<HTMLElement>('.goal-area');
    const stripH = strip && !strip.hidden ? strip.offsetHeight + BOARD_GAP : 0;
    const innerW = (wrap.clientWidth || 9999) - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const innerH = (wrap.clientHeight || 9999) - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - stripH;
    const fit = fitBoard(this.grid.w, this.grid.h, innerW, innerH);
    this.cell = fit.cell;
    this.pad = fit.pad;
    const cssW = this.grid.w * this.cell + 2 * this.pad;
    const cssH = this.grid.h * this.cell + 2 * this.pad;
    this.cssW = cssW;
    this.cssH = cssH;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${cssH}px`;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  private hit(px: number, py: number): Hit | null {
    const g = this.grid!;
    const x = (px - this.pad) / this.cell;
    const y = (py - this.pad) / this.cell;
    if (x < 0 || y < 0 || x >= g.w || y >= g.h) return null;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const c = cy * g.w + cx;
    if (!g.active[c]) return null;
    return { cell: c };
  }

  /** Grid vertex under the pointer, within the 30%-cell-radius hit circle. */
  private vertexAt(px: number, py: number): [number, number] | null {
    const g = this.grid;
    const ps = this.ps;
    if (!g || !ps) return null;
    return vertexAtPoint(g, ps.fixed, this.cell, this.pad, px, py);
  }

  /** The wall edge between two orthogonally adjacent grid vertices, or -1. */
  private edgeFromVertices(a: [number, number], b: [number, number]): number {
    const g = this.grid;
    if (!g) return -1;
    if (a[0] === b[0] && Math.abs(a[1] - b[1]) === 1) {
      const x = a[0];
      const y = Math.min(a[1], b[1]);
      if (x <= 0 || x >= g.w) return -1;
      return edgeBetween(g, y * g.w + (x - 1), y * g.w + x);
    }
    if (a[1] === b[1] && Math.abs(a[0] - b[0]) === 1) {
      const x = Math.min(a[0], b[0]);
      const y = a[1];
      if (y <= 0 || y >= g.h) return -1;
      return edgeBetween(g, (y - 1) * g.w + x, y * g.w + x);
    }
    return -1;
  }

  /** Erase any painted cell at the end point and any drawn wall the stroke touches/crosses. */
  private eraseAlong(from: [number, number], to: [number, number]): void {
    const ps = this.ps;
    const g = this.grid;
    if (!ps || !g) return;
    const hit = this.hit(...to);
    if (hit && ps.paint[hit.cell]) this.change(() => ps.erasePaint(hit.cell));
    const ax = (from[0] - this.pad) / this.cell;
    const ay = (from[1] - this.pad) / this.cell;
    const bx = (to[0] - this.pad) / this.cell;
    const by = (to[1] - this.pad) / this.cell;
    for (let e = 0; e < g.edges; e++) {
      if (ps.fixed[e] || ps.edge[e] !== WALL) continue;
      const a = g.edgeA[e];
      const x = a % g.w;
      const y = (a - x) / g.w;
      if (g.edgeB[e] === a + 1) {
        if (strokeTouchesWall(ax, ay, bx, by, x + 1, y, x + 1, y + 1)) this.change(() => ps.setEdge(e, NONE));
      } else {
        if (strokeTouchesWall(ax, ay, bx, by, x, y + 1, x + 1, y + 1)) this.change(() => ps.setEdge(e, NONE));
      }
    }
  }

  private pos(e: PointerEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    const w = this.cssW || r.width;
    const h = this.cssH || r.height;
    return canvasPoint(r, w, h, e.clientX, e.clientY);
  }

  // -- gestures ----------------------------------------------------------------

  private onDown(e: PointerEvent): void {
    if (!this.ps || this.reveal || this.pointerId !== -1) return;
    const action = effectiveButton(e.button, this.swapButtons);
    if (!action) return;
    const p = this.pos(e);
    const vertex = action === 'paint' ? this.vertexAt(...p) : null;
    const hit = vertex ? null : this.hit(...p);
    if (!vertex && !hit) return;
    e.preventDefault();
    this.pointerId = e.pointerId;
    this.stage.setPointerCapture(e.pointerId);
    this.haptics.begin();
    this.downPos = p;
    this.lastPos = p;
    this.downHit = hit;
    this.moved = false;
    this.changed = false;
    this.gesture = 'none';
    this.hint = null;
    this.wallVertex = null;
    const ps = this.ps;
    this.button = action;
    if (this.button === 'erase') {
      // The right button (or a swapped primary button) erases cells it touches
      // and removes drawn walls it crosses.
      this.lastErase = null;
      this.eraseAlong(p, p);
      return;
    }
    if (vertex) {
      // Left press on a vertex: draw a wall path from this vertex.
      this.gesture = 'wall';
      this.wallVertex = vertex;
      this.lastErase = null;
      return;
    }
    const hitCell = hit!.cell;
    // Nothing is changed yet: a wall waits for release, paint waits for a tap or a move.
    this.brush = this.eraser ? 0 : ps.paint[hitCell];
    if (this.eraser) return;
    this.startLongPress(() => {
      const { count, cells } = ps.areaOf(hitCell);
      this.areaCells = cells;
      this.cb.onArea({ cell: hitCell, count });
      this.gesture = 'consumed';
      this.draw();
    });
  }

  /** Toggle the wall from the last reached vertex to an adjacent vertex, then advance. */
  private stepWallTo(v: [number, number]): void {
    const ps = this.ps;
    const current = this.wallVertex;
    if (!ps || !current) return;
    if (Math.abs(v[0] - current[0]) + Math.abs(v[1] - current[1]) !== 1) return;
    const e = this.edgeFromVertices(current, v);
    if (e < 0 || ps.fixed[e]) return;
    this.wallVertex = v;
    this.change(() => ps.toggleWall(e));
  }

  private onMove(e: PointerEvent): void {
    if (!this.ps || e.pointerId !== this.pointerId) return;
    const p = this.pos(e);
    if (this.gesture === 'wall') {
      const v = this.vertexAt(...p);
      if (v) this.stepWallTo(v);
      return;
    }
    if (this.button === 'erase') {
      this.eraseAlong(this.lastPos, p);
      this.lastPos = p;
      return;
    }
    if (!this.moved && Math.hypot(p[0] - this.downPos[0], p[1] - this.downPos[1]) > MOVE_SLOP) {
      this.moved = true;
      this.cancelLongPress();
    }
    if (!this.moved || this.gesture === 'consumed') return;
    const ps = this.ps;
    const start = this.downHit!;
    if (this.gesture === 'none') {
      // Left drag: paint from the start cell (or erase along the stroke in eraser mode).
      this.gesture = 'paint';
      if (this.eraser) {
        if (ps.paint[start.cell]) this.change(() => ps.erasePaint(start.cell));
      } else if (!this.brush) {
        this.change(() => {
          this.brush = ps.newRegion(start.cell);
        });
      }
    }
    const hit = this.hit(...p);
    if (!hit) return;
    if (this.eraser) {
      if (ps.paint[hit.cell]) this.change(() => ps.erasePaint(hit.cell));
      return;
    }
    if (!this.brush) return;
    // `extend` absorbs an entire other region when the stroke reaches it; a cell
    // already in the same region is simply left alone.
    if (ps.canExtend(hit.cell, this.brush)) {
      // A blocked stroke (across a wall) changes nothing and leaves no undo step.
      this.change(() => ps.extend(hit.cell, this.brush));
    }
  }

  private onUp(e: PointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = -1;
    this.cancelLongPress();
    if (this.stage.hasPointerCapture(e.pointerId)) this.stage.releasePointerCapture(e.pointerId);
    if (this.areaCells) {
      this.areaCells = null;
      this.cb.onArea(null);
      this.draw();
    }
    if (this.gesture === 'wall') {
      const v = this.vertexAt(...this.pos(e));
      if (v) this.stepWallTo(v);
      this.wallVertex = null;
      this.haptics.end(this.changed);
      if (this.changed) this.cb.onChange();
      this.draw();
      return;
    }
    const ps = this.ps;
    const hit = this.downHit;
    if (!ps || !hit) return;
    if (this.button === 'erase') {
      this.eraseAlong(this.lastPos, this.pos(e));
      this.haptics.end(this.changed);
      if (this.changed) this.cb.onChange();
      this.draw();
      return;
    }
    const tap = !this.moved && this.gesture === 'none';
    const now = performance.now();
    const doubleTap = tap && this.lastErase !== null && this.lastErase.cell === hit.cell && now - this.lastErase.at < DOUBLE_TAP_MS;
    this.lastErase = null;
    if (doubleTap) {
      // Second tap on the cell the first tap cleared: take the erase back and
      // wall the region instead (the original's Shift+click).
      ps.undo();
      const id = ps.paint[hit.cell];
      if (id) this.change(() => ps.wallAround(id));
      else this.changed = true;
    } else if (tap && ps.paint[hit.cell]) {
      // a plain tap on a painted cell erases it (in eraser mode too)
      this.change(() => ps.erasePaint(hit.cell));
      this.lastErase = { cell: hit.cell, at: now };
    } else if (tap && !this.eraser) {
      this.change(() => ps.newRegion(hit.cell));
    }
    this.haptics.end(this.changed);
    if (this.changed) this.cb.onChange();
    this.draw();
  }

  /** Apply a state change inside one undo step per gesture. */
  private change(fn: () => void): void {
    if (!this.ps) return;
    if (!this.changed) {
      this.ps.beginChange();
      this.changed = true;
    }
    fn();
    this.haptics.tick();
    this.draw();
  }

  private startLongPress(fn: () => void): void {
    this.cancelLongPress();
    this.longTimer = window.setTimeout(() => {
      this.longTimer = null;
      fn();
    }, LONG_PRESS_MS);
  }

  private cancelLongPress(): void {
    if (this.longTimer !== null) {
      clearTimeout(this.longTimer);
      this.longTimer = null;
    }
  }

  // -- drawing -------------------------------------------------------------------

  private edgeSegment(e: number): [number, number, number, number] {
    const g = this.grid!;
    const a = g.edgeA[e];
    const ax = a % g.w;
    const ay = (a - ax) / g.w;
    const s = this.cell;
    const p = this.pad;
    if (g.edgeB[e] === a + 1) {
      const x = p + (ax + 1) * s;
      return [x, p + ay * s, x, p + (ay + 1) * s];
    }
    const y = p + (ay + 1) * s;
    return [p + ax * s, y, p + (ax + 1) * s, y];
  }

  /**
   * Completion: the window "lights up". The player's borders become leading,
   * the glass deepens and glows, cutting lines and clues fade, and light plays
   * over the glass for as long as the window stays finished. Never used for
   * the solution reveal.
   */
  setComplete(done: boolean): void {
    if (done === this.complete) return;
    this.complete = done;
    this.canvas.classList.toggle('lit', done);
    this.wrap.classList.toggle('lit', done);
    this.litFrom = this.lit;
    this.litT0 = performance.now();
    this.litDur = done ? 1100 : 350;
    if (done) this.shineT0 = this.litT0 + 400;
    if (this.anim === null) this.anim = requestAnimationFrame((t) => this.tick(t));
  }

  /** One animation frame: the light ramp, then the play of light while finished. */
  private tick(now: number): void {
    const k = Math.min(1, (now - this.litT0) / this.litDur);
    const ease = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    this.lit = this.litFrom + ((this.complete ? 1 : 0) - this.litFrom) * ease;
    // the play of light is slow: half the frame rate is plenty once the ramp is over
    if (k < 1 || now - this.now >= 30) {
      this.now = now;
      this.draw();
    }
    // keep animating while ramping, and while the finished window shimmers (unless the viewer prefers stillness)
    const more = k < 1 || (this.complete && !REDUCED_MOTION && !this.reveal);
    this.anim = more ? requestAnimationFrame((t) => this.tick(t)) : null;
  }

  /**
   * Light on the finished glass: a sunbeam sweeping across the window (strong
   * once, then faintly every so often) and two soft patches of light that drift
   * slowly, as if clouds were passing outside.
   */
  private drawShine(): void {
    const g = this.grid!;
    const ctx = this.ctx;
    const s = this.cell;
    const pad = this.pad;
    const t = (this.now - this.shineT0) / 1000;
    if (t < 0) return;
    const W = g.w * s;
    const H = g.h * s;
    ctx.save();
    ctx.beginPath();
    for (let c = 0; c < g.cells; c++) if (g.active[c]) ctx.rect(pad + (c % g.w) * s, pad + Math.floor(c / g.w) * s, s, s);
    ctx.clip();

    // drifting patches of light
    const cx = pad + W / 2;
    const cy = pad + H / 2;
    const R = Math.max(W, H);
    const patches: [number, number, number, number][] = [
      [cx + 0.32 * W * Math.sin(t * 0.21), cy + 0.28 * H * Math.cos(t * 0.17 + 1), 0.55 * R, 0.2],
      [cx + 0.3 * W * Math.cos(t * 0.13 + 2), cy + 0.3 * H * Math.sin(t * 0.19 + 3), 0.45 * R, 0.14],
    ];
    const fade = Math.min(1, t / 2.5);
    for (const [px, py, r, a] of patches) {
      const grad = ctx.createRadialGradient(px, py, 0, px, py, r);
      grad.addColorStop(0, `rgba(255,244,220,${a * fade})`);
      grad.addColorStop(1, 'rgba(255,244,220,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(pad, pad, W, H);
    }

    // sunbeam: a soft diagonal band crossing the window from top-left to bottom-right
    const PERIOD = 14;
    const SWEEP = 2.4;
    const phase = t % PERIOD;
    if (phase < SWEEP) {
      const first = t < PERIOD;
      const u = phase / SWEEP;
      const eased = u * u * (3 - 2 * u);
      const d = Math.SQRT1_2;
      const pMin = (pad + pad) * d;
      const pMax = (pad + W + pad + H) * d;
      const w = 0.18 * (pMax - pMin);
      const c = pMin - w + (pMax - pMin + 2 * w) * eased;
      const grad = ctx.createLinearGradient((c - w) * d, (c - w) * d, (c + w) * d, (c + w) * d);
      const a = (first ? 0.8 : 0.4) * Math.sin(Math.PI * u);
      grad.addColorStop(0, 'rgba(255,250,235,0)');
      grad.addColorStop(0.35, `rgba(255,250,235,${a * 0.35})`);
      grad.addColorStop(0.5, `rgba(255,252,240,${a})`);
      grad.addColorStop(0.65, `rgba(255,250,235,${a * 0.35})`);
      grad.addColorStop(1, 'rgba(255,250,235,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(pad, pad, W, H);
    }
    ctx.restore();
  }

  draw(): void {
    const g = this.grid;
    const p = this.puzzle;
    const ps = this.reveal ?? this.ps;
    const ctx = this.ctx;
    if (!g || !p || !ps) return;
    const s = this.cell;
    const pad = this.pad;
    const lit = this.reveal ? 0 : this.lit;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.hatch) this.hatch = makeHatch(ctx);
    if (!this.grain) this.grain = makeGrain(ctx);
    const cellX = (c: number) => pad + (c % g.w) * s;
    const cellY = (c: number) => pad + Math.floor(c / g.w) * s;

    // -- glass ------------------------------------------------------------------
    // Each paint region is one pane: a flat colour, then light coming through
    // from behind (a radial highlight over the pane), then the grain of the glass.
    const panes = new Map<number, { x0: number; y0: number; x1: number; y1: number; cells: number[] }>();
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c]) continue;
      const id = ps.paint[c];
      const x = c % g.w;
      const y = (c - x) / g.w;
      let b = panes.get(id);
      if (!b) panes.set(id, (b = { x0: x, y0: y, x1: x, y1: y, cells: [] }));
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x);
      b.y1 = Math.max(b.y1, y);
      b.cells.push(c);
    }
    for (const [id, b] of panes) {
      const painted = id > 0;
      const base = painted ? HUES[ps.hue[id] ?? 0] : CLEAR_GLASS;
      ctx.save();
      ctx.beginPath();
      for (const c of b.cells) ctx.rect(cellX(c), cellY(c), s, s);
      ctx.clip();
      ctx.fillStyle = painted && lit > 0 ? mix(base, deepen(base), lit) : base;
      ctx.fillRect(pad + b.x0 * s, pad + b.y0 * s, (b.x1 - b.x0 + 1) * s, (b.y1 - b.y0 + 1) * s);
      if (painted) {
        // light behind the pane, centred a little above the middle
        const cx = pad + ((b.x0 + b.x1 + 1) / 2) * s;
        const cy = pad + ((b.y0 + b.y1 + 1) / 2) * s - s * 0.15;
        const r = Math.max(b.x1 - b.x0 + 1, b.y1 - b.y0 + 1) * s * 0.8;
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        grad.addColorStop(0, `rgba(255,255,255,${0.3 + 0.25 * lit})`);
        grad.addColorStop(0.55, `rgba(255,255,255,${0.08 + 0.1 * lit})`);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r);
        ctx.fillStyle = `rgba(20,10,40,${0.05 * (1 - lit)})`;
        ctx.fillRect(pad + b.x0 * s, pad + b.y0 * s, (b.x1 - b.x0 + 1) * s, (b.y1 - b.y0 + 1) * s);
      } else {
        // clear glass: cool, with a faint sheen from the top-left
        const grad = ctx.createLinearGradient(pad + b.x0 * s, pad + b.y0 * s, pad + (b.x1 + 1) * s, pad + (b.y1 + 1) * s);
        grad.addColorStop(0, 'rgba(255,255,255,0.7)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(pad + b.x0 * s, pad + b.y0 * s, (b.x1 - b.x0 + 1) * s, (b.y1 - b.y0 + 1) * s);
      }
      if (this.grain) {
        ctx.globalAlpha = painted ? 0.7 : 0.35;
        ctx.fillStyle = this.grain;
        ctx.fillRect(pad + b.x0 * s, pad + b.y0 * s, (b.x1 - b.x0 + 1) * s, (b.y1 - b.y0 + 1) * s);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }
    // cells that carry a clue: their error hatching leaves the middle clear so the clue stays readable
    const clueCells = new Set<number>();
    for (const clue of p.clues) {
      if (clue.type === 'areaNumber' || clue.type === 'polyomino' || clue.type === 'palisade' || clue.type === 'compass') clueCells.add(clue.cell);
      else if (clue.type === 'rose') for (const sym of clue.symbols) clueCells.add(sym.cell);
    }
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c]) continue;
      if (this.errors.has(c) && this.hatch) {
        ctx.fillStyle = this.hatch;
        const x = cellX(c);
        const y = cellY(c);
        if (clueCells.has(c)) {
          const t = Math.max(6, s * 0.2);
          ctx.fillRect(x, y, s, t);
          ctx.fillRect(x, y + s - t, s, t);
          ctx.fillRect(x, y + t, t, s - 2 * t);
          ctx.fillRect(x + s - t, y + t, t, s - 2 * t);
        } else {
          ctx.fillRect(x, y, s, s);
        }
      }
      if (this.areaCells?.includes(c)) {
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.fillRect(cellX(c), cellY(c), s, s);
      }
    }

    // cutting lines between cells whose border is undecided (they vanish when the window is done)
    if (lit < 1) {
      ctx.strokeStyle = `rgba(30,25,40,${0.28 * (1 - lit)})`;
      ctx.lineWidth = 1;
      const dashes = s >= 56 ? 8 : s >= 40 ? 7 : 6;
      const unit = s / (dashes * 2 - 1);
      ctx.setLineDash([unit, unit]);
      ctx.beginPath();
      for (let e = 0; e < g.edges; e++) {
        if (ps.edge[e] !== NONE || ps.fixed[e]) continue;
        const [x1, y1, x2, y2] = this.edgeSegment(e);
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // clues, etched into the glass (they fade once the window is done)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = 1 - 0.6 * lit;
    const clueFont = `600 ${Math.round(s * 0.42)}px ${CLUE_FONT}`;
    for (const clue of p.clues) {
      if (clue.type === 'areaNumber') this.text(String(clue.value), clue.cell, clueFont);
      else if (clue.type === 'rose') for (const sym of clue.symbols) this.text(ROSE_GLYPHS[sym.symbol] ?? String(sym.symbol), sym.cell, `${Math.round(s * 0.42)}px sans-serif`);
      else if (clue.type === 'polyomino') this.miniShape(clue.shape, clue.cell);
      else if (clue.type === 'palisade') this.palisadeTile(clue.sides, clue.cell);
      else if (clue.type === 'compass') this.compassClue(clue);
    }
    ctx.globalAlpha = 1;
    if (lit > 0 && this.complete) this.drawShine();

    // hint
    if (this.hint?.kind === 'step') {
      const h = this.hint;
      // stage 1: tint the region the reasoning is about
      ctx.fillStyle = 'rgba(255,196,0,0.4)';
      for (const c of h.region) ctx.fillRect(cellX(c), cellY(c), s, s);
      if (this.hintStage >= 2) {
        if (h.value === 'wall') {
          const [x1, y1, x2, y2] = this.edgeSegment(h.edge);
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 7;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        } else if (h.focus >= 0) {
          // the cell to add: outlined, with an arrow-ish dash on the shared edge
          const fx = cellX(h.focus);
          const fy = cellY(h.focus);
          ctx.fillStyle = 'rgba(255,196,0,0.4)';
          ctx.fillRect(fx, fy, s, s);
          ctx.strokeStyle = '#d97706';
          ctx.lineWidth = 3;
          ctx.setLineDash([5, 4]);
          ctx.strokeRect(fx + 3, fy + 3, s - 6, s - 6);
          ctx.setLineDash([]);
        }
      }
    } else if (this.hint?.kind === 'mistake') {
      const m = this.hint;
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 3;
      ctx.setLineDash([5, 4]);
      for (const c of m.cells) ctx.strokeRect(cellX(c) + 3, cellY(c) + 3, s - 6, s - 6);
      ctx.setLineDash([]);
      // a wrong wall is recoloured in the wall pass below
    }

    // -- leading -----------------------------------------------------------------
    // Fixed walls and the frame are the lead came of the window. The player's
    // borders are a graphite sketch until the window is done, then they become lead too.
    const lead: [number, number, number, number][] = [];
    const leadW = 5 + 1.5 * lit;
    for (let e = 0; e < g.edges; e++) {
      if (ps.fixed[e] !== 1) continue;
      const seg = this.edgeSegment(e);
      if (!this.errorEdges.has(e)) lead.push(seg);
    }
    // outer frame: every side of an active cell facing a hole or the outside
    const act = (nx: number, ny: number) => nx >= 0 && ny >= 0 && nx < g.w && ny < g.h && g.active[ny * g.w + nx] === 1;
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c]) continue;
      const x = c % g.w;
      const y = (c - x) / g.w;
      const X0 = pad + x * s;
      const Y0 = pad + y * s;
      const sides: [number, number, number, number][] = [];
      if (!act(x - 1, y)) sides.push([X0, Y0, X0, Y0 + s]);
      if (!act(x + 1, y)) sides.push([X0 + s, Y0, X0 + s, Y0 + s]);
      if (!act(x, y - 1)) sides.push([X0, Y0, X0 + s, Y0]);
      if (!act(x, y + 1)) sides.push([X0, Y0 + s, X0 + s, Y0 + s]);
      for (const seg of sides) lead.push(seg);
    }
    // Player-drawn walls run the full cell edge, vertex to vertex, with butt caps.
    // Two or more of them meeting at a vertex get a square joint of their own width
    // so corners close up; a lone wall ends exactly at the vertex.
    const playerW = 3 + (leadW - 3) * lit;
    const playerColor = lit > 0 ? mix(PLAYER_WALL, LEAD, lit) : PLAYER_WALL;
    const joints = new Map<string, { x: number; y: number; n: number; w: number; bad: boolean; wrong: boolean }>();
    for (let e = 0; e < g.edges; e++) {
      const fixed = ps.fixed[e] === 1;
      if (!fixed && ps.edge[e] !== WALL) continue;
      const bad = this.errorEdges.has(e);
      if (fixed && !bad) continue; // already in `lead`, drawn below
      const seg = this.edgeSegment(e);
      const wrong = this.hint?.kind === 'mistake' && this.hint.edge === e;
      const [x1, y1, x2, y2] = seg;
      const width = fixed ? 5 : wrong ? 7 : playerW;
      ctx.strokeStyle = bad ? '#7f1d1d' : wrong ? '#dc2626' : fixed ? LEAD : playerColor;
      ctx.lineWidth = width;
      ctx.lineCap = fixed ? 'square' : 'butt';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      if (!fixed) {
        for (const [jx, jy] of [[x1, y1], [x2, y2]] as const) {
          const key = `${Math.round(jx)},${Math.round(jy)}`;
          const joint = joints.get(key);
          if (joint) {
            joint.n++;
            joint.w = Math.max(joint.w, width);
            joint.bad = joint.bad || bad;
            joint.wrong = joint.wrong || wrong;
          } else {
            joints.set(key, { x: jx, y: jy, n: 1, w: width, bad, wrong });
          }
        }
      }
      if (bad && this.hatch) {
        // a hatched band across the wall, like the original's error mark
        const t = Math.max(10, s * 0.28);
        ctx.fillStyle = this.hatch;
        if (x1 === x2) ctx.fillRect(x1 - t / 2, y1, t, y2 - y1);
        else ctx.fillRect(x1, y1 - t / 2, x2 - x1, t);
      }
    }
    for (const joint of joints.values()) {
      if (joint.n < 2) continue;
      const half = joint.w / 2;
      ctx.fillStyle = joint.bad ? '#7f1d1d' : joint.wrong ? '#dc2626' : playerColor;
      ctx.fillRect(joint.x - half, joint.y - half, joint.w, joint.w);
      if (joint.bad && this.hatch) {
        ctx.fillStyle = this.hatch;
        ctx.fillRect(joint.x - half, joint.y - half, joint.w, joint.w);
      }
    }
    this.strokeLead(lead, leadW);

    // edge markers (gemini / delta / inequality / difference), like small solder tags on the leading
    for (const clue of p.clues) {
      if (clue.type !== 'gemini' && clue.type !== 'delta' && clue.type !== 'inequality' && clue.type !== 'difference') continue;
      const e = edgeBetween(g, clue.edge.a, clue.edge.b);
      const [x1, y1, x2, y2] = this.edgeSegment(e);
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const r = s * 0.17;
      ctx.fillStyle = '#fbf7ef';
      ctx.strokeStyle = LEAD;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(mx, my, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (clue.type === 'difference') {
        ctx.fillStyle = INK;
        ctx.font = `700 ${Math.round(r * 1.45)}px ${CLUE_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(clue.value), mx, my + r * 0.08);
        continue;
      }
      // The glyph is drawn as strokes, not text: a font's "=" sits on its math
      // axis, which lands above the circle's centre and differs per platform.
      ctx.lineWidth = Math.max(1.2, r * 0.22);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      const half = r * 0.5;
      if (clue.type === 'inequality') {
        // a chevron whose open side faces the larger region: the marked edge is
        // vertical (cells left/right) or horizontal (cells above/below)
        const larger = clue.larger === 'a' ? clue.edge.a : clue.edge.b;
        const vertical = x1 === x2;
        const toward = vertical ? (larger % g.w < (larger === clue.edge.a ? clue.edge.b : clue.edge.a) % g.w ? -1 : 1) : larger < (larger === clue.edge.a ? clue.edge.b : clue.edge.a) ? -1 : 1;
        // the point of the chevron lies on the smaller side
        const tip = half * 0.9;
        if (vertical) {
          ctx.moveTo(mx + toward * tip, my - half);
          ctx.lineTo(mx - toward * tip * 0.55, my);
          ctx.lineTo(mx + toward * tip, my + half);
        } else {
          ctx.moveTo(mx - half, my + toward * tip);
          ctx.lineTo(mx, my - toward * tip * 0.55);
          ctx.lineTo(mx + half, my + toward * tip);
        }
        ctx.stroke();
        continue;
      }
      const gap = r * 0.26;
      ctx.moveTo(mx - half, my - gap);
      ctx.lineTo(mx + half, my - gap);
      ctx.moveTo(mx - half, my + gap);
      ctx.lineTo(mx + half, my + gap);
      if (clue.type === 'delta') {
        ctx.moveTo(mx + r * 0.32, my - r * 0.62);
        ctx.lineTo(mx - r * 0.32, my + r * 0.62);
      }
      ctx.stroke();
    }

    // watchtowers: a small dark tower on the vertex with the number of regions it sees
    for (const clue of p.clues) {
      if (clue.type !== 'watchtower') continue;
      const cx = pad + clue.x * s;
      const cy = pad + clue.y * s;
      const r = s * 0.16;
      ctx.fillStyle = '#2b2733';
      ctx.strokeStyle = '#fbf7ef';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fbf7ef';
      ctx.font = `700 ${Math.round(r * 1.5)}px ${CLUE_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(clue.count), cx, cy + r * 0.08);
    }

    // area counter
    if (this.areaCells && this.areaCells.length) {
      let sx = 0;
      let sy = 0;
      for (const c of this.areaCells) {
        sx += (c % g.w) + 0.5;
        sy += Math.floor(c / g.w) + 0.5;
      }
      const cx = pad + (sx / this.areaCells.length) * s;
      const cy = pad + (sy / this.areaCells.length) * s;
      ctx.fillStyle = 'rgba(28,28,33,0.88)';
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.42, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fbf7ef';
      ctx.font = `bold ${Math.round(s * 0.45)}px sans-serif`;
      ctx.fillText(String(this.areaCells.length), cx, cy + 1);
    }
  }

  /** Lead came: a dark bar with a thin light catching its upper-left edge. */
  private strokeLead(segs: [number, number, number, number][], w: number): void {
    const ctx = this.ctx;
    ctx.lineCap = 'square';
    ctx.strokeStyle = LEAD;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of segs) {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    ctx.strokeStyle = LEAD_LIGHT;
    ctx.lineWidth = 1.2;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    const o = w / 2 - 1.4;
    for (const [x1, y1, x2, y2] of segs) {
      if (x1 === x2) {
        ctx.moveTo(x1 - o, y1 + 1);
        ctx.lineTo(x2 - o, y2 - 1);
      } else {
        ctx.moveTo(x1 + 1, y1 - o);
        ctx.lineTo(x2 - 1, y2 - o);
      }
    }
    ctx.stroke();
    ctx.lineCap = 'round';
  }

  private text(t: string, cell: number, font: string): void {
    const g = this.grid!;
    const x = cell % g.w;
    const y = (cell - x) / g.w;
    const ctx = this.ctx;
    const px = this.pad + (x + 0.5) * this.cell;
    const py = this.pad + (y + 0.5) * this.cell + 1;
    ctx.font = font;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 3;
    ctx.strokeText(t, px, py);
    ctx.fillStyle = INK;
    ctx.fillText(t, px, py);
  }

  /**
   * Palisade tile: a small diamond (a square turned 45°) whose four sides
   * carry the tile's pattern, thick where the representative mask has a
   * border. The diamond is a symbol, not a map of the cell's actual sides:
   * the pattern may be rotated to fit the cell.
   */
  private palisadeTile(sides: number, cell: number): void {
    const g = this.grid!;
    const x = cell % g.w;
    const y = (cell - x) / g.w;
    const ctx = this.ctx;
    const r = this.cell * 0.3;
    const cx = this.pad + (x + 0.5) * this.cell;
    const cy = this.pad + (y + 0.5) * this.cell;
    // corners clockwise from the top; side s is the side facing compass dir s
    const corners: [number, number][] = [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]];
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(23,22,26,0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let s = 0; s < 4; s++) {
      const [ax, ay] = corners[s];
      const [bx, by] = corners[(s + 1) % 4];
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
    ctx.stroke();
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(2.5, this.cell * 0.07);
    ctx.beginPath();
    for (let dir = 0; dir < 4; dir++) {
      if (!((sides >> dir) & 1)) continue;
      const [ax, ay] = corners[dir];
      const [bx, by] = corners[(dir + 1) % 4];
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
    ctx.stroke();
  }

  /**
   * Compass: a small dial split into four sectors by an X. Each specified count
   * sits in its direction's sector (top = up, bottom = down, left = left,
   * right = right); an omitted direction leaves its sector empty.
   */
  private compassClue(c: CompassClue): void {
    const g = this.grid!;
    const x = c.cell % g.w;
    const y = (c.cell - x) / g.w;
    const ctx = this.ctx;
    const cx = this.pad + (x + 0.5) * this.cell;
    const cy = this.pad + (y + 0.5) * this.cell;
    const r = this.cell * 0.42;
    const d = r * Math.SQRT1_2;
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(1.2, this.cell * 0.028);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.moveTo(cx - d, cy - d);
    ctx.lineTo(cx + d, cy + d);
    ctx.moveTo(cx + d, cy - d);
    ctx.lineTo(cx - d, cy + d);
    ctx.stroke();
    ctx.lineJoin = 'round';
    ctx.fillStyle = INK;
    ctx.strokeStyle = 'rgba(255,255,255,0.62)';
    ctx.lineWidth = Math.max(2, this.cell * 0.055);
    const off = r * 0.54;
    const sectors: [number | undefined, number, number][] = [
      [c.up, 0, -off],
      [c.down, 0, off],
      [c.left, -off, 0],
      [c.right, off, 0],
    ];
    for (const [n, dx, dy] of sectors) {
      if (n === undefined) continue;
      const t = String(n);
      const size = Math.round(this.cell * (t.length > 1 ? 0.16 : 0.2));
      ctx.font = `700 ${Math.max(8, size)}px ${CLUE_FONT}`;
      const tx = cx + dx;
      const ty = cy + dy + 0.5;
      ctx.strokeText(t, tx, ty);
      ctx.fillText(t, tx, ty);
    }
  }

  private miniShape(key: ShapeKey, cell: number): void {
    const g = this.grid!;
    const x = cell % g.w;
    const y = (cell - x) / g.w;
    const pts = parseKey(key);
    let w = 0;
    let h = 0;
    for (const [px, py] of pts) {
      w = Math.max(w, px + 1);
      h = Math.max(h, py + 1);
    }
    const unit = (this.cell * 0.62) / Math.max(w, h);
    const ox = this.pad + (x + 0.5) * this.cell - (w * unit) / 2;
    const oy = this.pad + (y + 0.5) * this.cell - (h * unit) / 2;
    this.ctx.fillStyle = INK;
    for (const [px, py] of pts) this.ctx.fillRect(ox + px * unit + 0.5, oy + py * unit + 0.5, unit - 1, unit - 1);
  }
}

/** Hatching used to mark rule violations: dark red with a light stripe so it reads on any glass. */
function makeHatch(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  const c = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  const size = 8;
  c.width = size * dpr;
  c.height = size * dpr;
  const p = c.getContext('2d')!;
  p.scale(dpr, dpr);
  const line = (offset: number, style: string, width: number) => {
    p.strokeStyle = style;
    p.lineWidth = width;
    p.beginPath();
    p.moveTo(-2 + offset, size + 2 + offset);
    p.lineTo(size + 2 + offset, -2 + offset);
    p.moveTo(-2 + offset, 2 + offset);
    p.lineTo(2 + offset, -2 + offset);
    p.moveTo(size - 2 + offset, size + 2 + offset);
    p.lineTo(size + 2 + offset, size - 2 + offset);
    p.stroke();
  };
  line(0, 'rgba(110,20,20,0.75)', 2.2);
  line(1.6, 'rgba(255,255,255,0.55)', 0.8);
  const pat = ctx.createPattern(c, 'repeat');
  if (pat && 'setTransform' in pat) pat.setTransform(new DOMMatrix().scale(1 / dpr));
  return pat;
}

/** The grain of hand-rolled glass: faint diagonal streaks and a little mottling. */
function makeGrain(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  const c = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  const size = 160;
  c.width = size * dpr;
  c.height = size * dpr;
  const p = c.getContext('2d')!;
  p.scale(dpr, dpr);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  p.lineCap = 'round';
  for (let i = 0; i < 22; i++) {
    const x = rnd() * size * 2 - size;
    const len = 40 + rnd() * 100;
    const light = rnd() < 0.6;
    p.strokeStyle = light ? `rgba(255,255,255,${0.03 + rnd() * 0.05})` : `rgba(0,0,30,${0.02 + rnd() * 0.03})`;
    p.lineWidth = 3 + rnd() * 9;
    p.beginPath();
    // streaks are tiled: draw each one three times so the pattern wraps
    for (const dx of [-size, 0, size]) {
      p.moveTo(x + dx, size);
      p.lineTo(x + dx + len, size - len);
    }
    p.stroke();
  }
  for (let i = 0; i < 90; i++) {
    const light = rnd() < 0.65;
    p.fillStyle = light ? `rgba(255,255,255,${0.02 + rnd() * 0.04})` : `rgba(0,0,30,${0.015 + rnd() * 0.025})`;
    const x = rnd() * size;
    const y = rnd() * size;
    const rr = 6 + rnd() * 18;
    // mottling is tiled too: draw near the edges again so the pattern wraps
    for (const dx of [-size, 0, size]) for (const dy of [-size, 0, size]) {
      p.beginPath();
      p.arc(x + dx, y + dy, rr, 0, Math.PI * 2);
      p.fill();
    }
  }
  const pat = ctx.createPattern(c, 'repeat');
  if (pat && 'setTransform' in pat) pat.setTransform(new DOMMatrix().scale(1 / dpr));
  return pat;
}

function hexToRgb(h: string): [number, number, number] {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

/** Linear blend of two hex colours (t = 0 → a, t = 1 → b). */
function mix(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return `rgb(${Math.round(r1 + (r2 - r1) * t)},${Math.round(g1 + (g2 - g1) * t)},${Math.round(b1 + (b2 - b1) * t)})`;
}

/** A richer version of a glass colour: more saturated and a touch darker. */
function deepen(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2 / 255;
  let h = 0;
  const d = (max - min) / 255;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    if (max === r) h = ((g - b) / 255 / d) % 6;
    else if (max === g) h = (b - r) / 255 / d + 2;
    else h = (r - g) / 255 / d + 4;
  }
  const s2 = Math.min(1, sat * 1.25 + 0.1);
  const l2 = Math.max(0, l - 0.08);
  const c = (1 - Math.abs(2 * l2 - 1)) * s2;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l2 - c / 2;
  const [r2, g2, b2] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  const to = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${to(r2)}${to(g2)}${to(b2)}`;
}

/** Wall edges of a label array. */
export function wallsOf(g: Grid, labels: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(g.edges);
  for (let e = 0; e < g.edges; e++) out[e] = labels[g.edgeA[e]] !== labels[g.edgeB[e]] ? 1 : 0;
  return out;
}

/**
 * A solution as the player would have marked it: every region painted (with
 * neighbouring regions in different hues) and its borders drawn.
 */
export function solutionView(puzzle: Puzzle, labels: ArrayLike<number>): PlayerState {
  const ps = new PlayerState(puzzle);
  const g = ps.grid;
  const hue: number[] = [];
  for (let c = 0; c < g.cells; c++) {
    const l = labels[c];
    if (l < 0) continue;
    if (hue[l] === undefined) {
      // greedy colouring: avoid hues already given to any neighbouring region
      const used = new Set<number>();
      for (let d = 0; d < g.cells; d++) {
        if (labels[d] !== l) continue;
        for (const n of g.adj[d]) if (labels[n] !== l && labels[n] >= 0 && hue[labels[n]] !== undefined) used.add(hue[labels[n]]);
      }
      const pool = huePool(used);
      hue[l] = pool.length ? pool[l % pool.length] : l % HUES.length;
    }
    ps.paint[c] = l + 1;
    ps.hue[l + 1] = hue[l];
  }
  for (let e = 0; e < g.edges; e++) if (labels[g.edgeA[e]] !== labels[g.edgeB[e]]) ps.setEdge(e, WALL);
  return ps;
}

/** Small canvas drawing a shape, for the rules panel. */
export function shapeIcon(key: ShapeKey, unit = 9, fill = '#374151'): HTMLCanvasElement {
  const pts = parseKey(key);
  let w = 0;
  let h = 0;
  for (const [x, y] of pts) {
    w = Math.max(w, x + 1);
    h = Math.max(h, y + 1);
  }
  const c = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  c.width = (w * unit + 6) * dpr;
  c.height = (h * unit + 6) * dpr;
  c.style.width = `${w * unit + 6}px`;
  c.style.height = `${h * unit + 6}px`;
  const ctx = c.getContext('2d')!;
  ctx.scale(dpr, dpr);
  ctx.fillStyle = fill;
  for (const [x, y] of pts) ctx.fillRect(3 + x * unit + 0.5, 3 + y * unit + 0.5, unit - 1, unit - 1);
  return c;
}
