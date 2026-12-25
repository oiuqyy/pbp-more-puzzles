import { edgeBetween, makeGrid } from '../engine/grid.ts';
import { parseKey, type ShapeKey } from '../engine/shape.ts';
import type { CompassClue, EdgeRef, Puzzle } from '../engine/types.ts';

const BACKGROUND = '#34333a';
const LEAD = '#1d1c21';
const GLASS = '#e4e9ef';
const INK = '#17161a';
const CLUE_FONT = "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif";
const ROSE_GLYPHS = ['○', '△', '□', '☆', '◇', '♡'];
const SOLUTION_BORDER = 'rgba(255,252,246,0.9)';

/**
 * Deterministic region colour for a solution label: the golden angle spreads
 * consecutive labels around the hue wheel, so neighbours in a compact puzzle
 * are easy to tell apart. Mirrors the old solution thumbnail palette.
 */
export function regionColor(label: number): string {
  const hue = (((label * 137.508 + 18) % 360) + 360) % 360;
  return `hsl(${hue} 48% 62%)`;
}

/**
 * Validate an optional solution/labels array for the preview. Returns one
 * label per cell (holes ignored), or null when the array is absent or unusable
 * — wrong length, non-integer/non-finite labels, missing values on active
 * cells, negative labels on active cells — so the caller draws puzzle-only.
 */
export function readSolutionLabels(
  grid: { readonly cells: number; readonly active: Uint8Array },
  solution?: ArrayLike<number> | null,
): Int32Array | null {
  if (solution === null || solution === undefined) return null;
  if (typeof solution !== 'object') return null;
  if ((solution as ArrayLike<number>).length !== grid.cells) return null;
  const labels = new Int32Array(grid.cells);
  for (let c = 0; c < grid.cells; c++) {
    if (!grid.active[c]) continue;
    const v = (solution as ArrayLike<number>)[c];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 0x7fffffff) return null;
    labels[c] = v;
  }
  return labels;
}

/**
 * Draw a library thumbnail: empty glass cells, holes, the frame, fixed walls
 * and the clues that live on the board. By default it is puzzle-only — player
 * marks and answers are never consulted, so the preview cannot give the
 * answer away.
 *
 * When `solution` (a valid label per cell) is supplied, the same thumbnail
 * additionally paints the correct answer: the glass is filled with the
 * region colours and the region boundaries are drawn on top. Fixed walls,
 * the frame and every clue stay in the foreground. A missing or invalid
 * solution falls back to the puzzle-only view.
 */
export function drawPuzzlePreview(
  canvas: HTMLCanvasElement,
  puzzle: Puzzle,
  solution?: ArrayLike<number> | null,
): void {
  const dpr = window.devicePixelRatio || 1;
  const pad = 8;
  const cell = Math.max(5, Math.min(18, Math.floor(196 / Math.max(puzzle.width, puzzle.height))));
  const w = puzzle.width * cell + pad * 2;
  const h = puzzle.height * cell + pad * 2;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const g = makeGrid(puzzle.width, puzzle.height, puzzle.holes ?? []);
  const labels = readSolutionLabels(g, solution);
  const X = (x: number) => pad + x * cell;
  const Y = (y: number) => pad + y * cell;
  const center = (c: number): [number, number] => {
    const x = c % g.w;
    return [X(x) + cell / 2, Y((c - x) / g.w) + cell / 2];
  };
  const segment = (e: number): [number, number, number, number] => {
    const a = g.edgeA[e];
    const x = a % g.w;
    const y = (a - x) / g.w;
    if (g.edgeB[e] === a + 1) return [X(x + 1), Y(y), X(x + 1), Y(y + 1)];
    return [X(x), Y(y + 1), X(x + 1), Y(y + 1)];
  };
  const edgeOf = (ref: EdgeRef): number => {
    if (!(ref.a >= 0 && ref.b >= 0 && ref.a < g.cells && ref.b < g.cells)) return -1;
    return edgeBetween(g, ref.a, ref.b);
  };

  // the stone wall around the window
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, w, h);

  // empty glass, or the answer's region colours; holes stay the stone wall
  for (let c = 0; c < g.cells; c++) {
    if (!g.active[c]) continue;
    const x = c % g.w;
    if (labels) {
      ctx.fillStyle = regionColor(labels[c]);
      ctx.fillRect(X(x), Y((c - x) / g.w), cell, cell);
      continue;
    }
    ctx.fillStyle = GLASS;
    ctx.fillRect(X(x), Y((c - x) / g.w), cell, cell);
  }

  const fixedEdges = new Set<number>();
  for (const ref of puzzle.walls ?? []) {
    const e = edgeOf(ref);
    if (e >= 0) fixedEdges.add(e);
  }
  // Edge-marker clues (Gemini/Delta/Inequality/Difference) are themselves walls
  // in the played puzzle, so show them as given walls in the preview too.
  for (const clue of puzzle.clues) {
    if (clue.type !== 'gemini' && clue.type !== 'delta' && clue.type !== 'inequality' && clue.type !== 'difference') continue;
    const e = edgeOf(clue.edge);
    if (e >= 0) fixedEdges.add(e);
  }

  // undecided cell borders: the cutting lines of the empty window
  ctx.strokeStyle = 'rgba(30,25,40,0.28)';
  ctx.lineWidth = Math.max(0.6, cell * 0.035);
  const dash = Math.max(1, cell * 0.12);
  ctx.setLineDash([dash, dash]);
  ctx.beginPath();
  for (let e = 0; e < g.edges; e++) {
    if (fixedEdges.has(e)) continue;
    const [x1, y1, x2, y2] = segment(e);
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  // the answer's region boundaries, beneath the given walls and the frame
  if (labels) {
    ctx.strokeStyle = SOLUTION_BORDER;
    ctx.lineWidth = Math.max(1.2, Math.min(2, cell * 0.11));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let e = 0; e < g.edges; e++) {
      if (labels[g.edgeA[e]] === labels[g.edgeB[e]]) continue;
      const [x1, y1, x2, y2] = segment(e);
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
  }

  // the frame (every active-cell side facing a hole or the outside) and fixed walls
  const frame: [number, number, number, number][] = [];
  const activeAt = (x: number, y: number) => x >= 0 && y >= 0 && x < g.w && y < g.h && g.active[y * g.w + x] === 1;
  for (let c = 0; c < g.cells; c++) {
    if (!g.active[c]) continue;
    const x = c % g.w;
    const y = (c - x) / g.w;
    const x0 = X(x);
    const y0 = Y(y);
    if (!activeAt(x - 1, y)) frame.push([x0, y0, x0, y0 + cell]);
    if (!activeAt(x + 1, y)) frame.push([x0 + cell, y0, x0 + cell, y0 + cell]);
    if (!activeAt(x, y - 1)) frame.push([x0, y0, x0 + cell, y0]);
    if (!activeAt(x, y + 1)) frame.push([x0, y0 + cell, x0 + cell, y0 + cell]);
  }
  for (const e of fixedEdges) frame.push(segment(e));

  const leadW = Math.max(1.4, Math.min(2.6, cell * 0.16));
  ctx.strokeStyle = LEAD;
  ctx.lineWidth = leadW;
  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of frame) {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
  ctx.lineCap = 'round';

  const text = (t: string, x: number, y: number, font: string, color = INK, halo = true): void => {
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (halo) {
      // On the coloured answer fill the halo needs to be a little stronger.
      ctx.strokeStyle = labels ? 'rgba(255,255,255,0.88)' : 'rgba(255,255,255,0.72)';
      ctx.lineWidth = Math.max(1.5, cell * (labels ? 0.14 : 0.12));
      ctx.lineJoin = 'round';
      ctx.strokeText(t, x, y + 0.5);
    }
    ctx.fillStyle = color;
    ctx.fillText(t, x, y + 0.5);
  };

  const miniShape = (key: ShapeKey, c: number): void => {
    const pts = parseKey(key);
    let sw = 0;
    let sh = 0;
    for (const [px, py] of pts) {
      sw = Math.max(sw, px + 1);
      sh = Math.max(sh, py + 1);
    }
    const unit = (cell * 0.68) / Math.max(sw, sh);
    const [cx, cy] = center(c);
    const ox = cx - (sw * unit) / 2;
    const oy = cy - (sh * unit) / 2;
    const gap = Math.min(1, unit * 0.16);
    ctx.fillStyle = INK;
    for (const [px, py] of pts) ctx.fillRect(ox + px * unit + gap / 2, oy + py * unit + gap / 2, unit - gap, unit - gap);
  };

  const palisadeTile = (sides: number, c: number): void => {
    const [cx, cy] = center(c);
    const r = cell * 0.34;
    const corners: [number, number][] = [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]];
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(23,22,26,0.3)';
    ctx.lineWidth = Math.max(0.7, cell * 0.04);
    ctx.beginPath();
    for (let s = 0; s < 4; s++) {
      ctx.moveTo(...corners[s]);
      ctx.lineTo(...corners[(s + 1) % 4]);
    }
    ctx.stroke();
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(1.4, cell * 0.1);
    ctx.beginPath();
    for (let dir = 0; dir < 4; dir++) {
      if (!((sides >> dir) & 1)) continue;
      ctx.moveTo(...corners[dir]);
      ctx.lineTo(...corners[(dir + 1) % 4]);
    }
    ctx.stroke();
  };

  const compassClue = (clue: CompassClue): void => {
    const [cx, cy] = center(clue.cell);
    const r = cell * 0.42;
    const d = r * Math.SQRT1_2;
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(0.8, cell * 0.04);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.moveTo(cx - d, cy - d);
    ctx.lineTo(cx + d, cy + d);
    ctx.moveTo(cx + d, cy - d);
    ctx.lineTo(cx - d, cy + d);
    ctx.stroke();
    const off = r * 0.54;
    const font = `700 ${Math.max(5, cell * 0.2)}px ${CLUE_FONT}`;
    const sectors: [number | undefined, number, number][] = [
      [clue.up, 0, -off],
      [clue.down, 0, off],
      [clue.left, -off, 0],
      [clue.right, off, 0],
    ];
    for (const [n, dx, dy] of sectors) if (n !== undefined) text(String(n), cx + dx, cy + dy, font);
  };

  // cell clues
  for (const clue of puzzle.clues) {
    if (clue.type === 'areaNumber') {
      const [cx, cy] = center(clue.cell);
      text(String(clue.value), cx, cy, `700 ${Math.max(5.5, cell * 0.58)}px ${CLUE_FONT}`);
    } else if (clue.type === 'rose') {
      for (const sym of clue.symbols) {
        const [cx, cy] = center(sym.cell);
        text(ROSE_GLYPHS[sym.symbol] ?? String(sym.symbol), cx, cy, `${Math.max(5.5, cell * 0.62)}px sans-serif`);
      }
    } else if (clue.type === 'polyomino') {
      miniShape(clue.shape, clue.cell);
    } else if (clue.type === 'palisade') {
      palisadeTile(clue.sides, clue.cell);
    } else if (clue.type === 'compass') {
      compassClue(clue);
    }
  }

  // edge clues: a small badge on the border they mark
  for (const clue of puzzle.clues) {
    if (clue.type !== 'gemini' && clue.type !== 'delta' && clue.type !== 'inequality' && clue.type !== 'difference') continue;
    const e = edgeOf(clue.edge);
    if (e < 0) continue;
    const [x1, y1, x2, y2] = segment(e);
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const r = Math.max(2.6, Math.min(4.5, cell * 0.22));
    ctx.fillStyle = '#fbf7ef';
    ctx.strokeStyle = LEAD;
    ctx.lineWidth = Math.max(0.8, r * 0.35);
    ctx.beginPath();
    ctx.arc(mx, my, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (clue.type === 'difference') {
      text(String(clue.value), mx, my, `700 ${Math.max(5, r * 1.35)}px ${CLUE_FONT}`, INK, false);
      continue;
    }
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(0.8, r * 0.3);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    if (clue.type === 'inequality') {
      const larger = clue.larger === 'a' ? clue.edge.a : clue.edge.b;
      const other = larger === clue.edge.a ? clue.edge.b : clue.edge.a;
      const vertical = x1 === x2;
      // the point of the chevron lies on the side of the larger region
      const toward = vertical ? (larger % g.w < other % g.w ? -1 : 1) : larger < other ? -1 : 1;
      const half = r * 0.5;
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
    } else {
      const half = r * 0.5;
      const gap = r * 0.26;
      ctx.moveTo(mx - half, my - gap);
      ctx.lineTo(mx + half, my - gap);
      ctx.moveTo(mx - half, my + gap);
      ctx.lineTo(mx + half, my + gap);
      if (clue.type === 'delta') {
        ctx.moveTo(mx + r * 0.32, my - r * 0.62);
        ctx.lineTo(mx - r * 0.32, my + r * 0.62);
      }
    }
    ctx.stroke();
  }

  // watchtowers: a dark tag with the region count on the vertex it watches
  for (const clue of puzzle.clues) {
    if (clue.type !== 'watchtower') continue;
    const tx = X(clue.x);
    const ty = Y(clue.y);
    const r = Math.max(2.8, Math.min(4.8, cell * 0.22));
    ctx.fillStyle = '#2b2733';
    ctx.strokeStyle = '#fbf7ef';
    ctx.lineWidth = Math.max(0.8, r * 0.35);
    ctx.beginPath();
    ctx.arc(tx, ty, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    text(String(clue.count), tx, ty, `700 ${Math.max(5, r * 1.35)}px ${CLUE_FONT}`, '#fbf7ef', false);
  }
}
