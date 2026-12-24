import { otherCell, type Grid } from '../grid.ts';
import { UNKNOWN, WALL, type Comp, type State } from '../state.ts';
import type { CompassClue, Labels } from '../types.ts';
import type { Deduction, Rule } from './rule.ts';

type Dir = 'up' | 'down' | 'left' | 'right';
const DIRS: readonly Dir[] = ['up', 'down', 'left', 'right'];
type Counts = Record<Dir, number>;

interface CompassItem {
  clue: CompassClue;
  x: number;
  y: number;
  /** Active cells of the whole board strictly in each direction (the most a region could hold). */
  avail: Counts;
}

/** Counts of `cells` strictly above / below / left / right of the clue cell. Quadrant cells count twice. */
function directional(cells: readonly number[], item: CompassItem, grid: Grid): Counts {
  const out: Counts = { up: 0, down: 0, left: 0, right: 0 };
  for (const c of cells) {
    const x = c % grid.w;
    const y = (c - x) / grid.w;
    if (y < item.y) out.up++;
    if (y > item.y) out.down++;
    if (x < item.x) out.left++;
    if (x > item.x) out.right++;
  }
  return out;
}

/**
 * Compass: for the region containing the clue cell, the number of its cells
 * strictly above, below, left or right of the clue must equal each given
 * number. Directions without a number are unconstrained; an explicit 0 is a
 * real constraint.
 *
 * Propagation is deliberately conservative. It detects contradictions (a
 * component already holds more cells in a direction than allowed, a closed
 * region no longer matches, or a count exceeds the whole board's cells in
 * that direction), narrows the region's area bounds, and walls off open edges
 * whose far cell lies in a direction that has already reached its count. It
 * never guesses a join.
 */
export class CompassRule implements Rule {
  readonly kind = 'compass';
  private items: CompassItem[];

  constructor(clues: CompassClue[], grid: Grid) {
    this.items = clues.map((clue) => {
      const x = clue.cell % grid.w;
      const y = (clue.cell - x) / grid.w;
      const avail: Counts = { up: 0, down: 0, left: 0, right: 0 };
      for (let c = 0; c < grid.cells; c++) {
        if (!grid.active[c]) continue;
        const cx = c % grid.w;
        const cy = (c - cx) / grid.w;
        if (cy < y) avail.up++;
        if (cy > y) avail.down++;
        if (cx < x) avail.left++;
        if (cx > x) avail.right++;
      }
      return { clue, x, y, avail };
    });
  }

  /**
   * Area bounds implied by the counts: a region is its clue cell plus at
   * least max(count) other cells, and — when every direction is given — at
   * most its clue cell plus the sum of the counts (every non-clue cell lies in
   * at least one direction).
   */
  private narrow(state: State, item: CompassItem): boolean {
    const { clue } = item;
    let max = 0;
    let sum = 0;
    let all = true;
    for (const d of DIRS) {
      const k = clue[d];
      if (k === undefined) {
        all = false;
        continue;
      }
      if (k > max) max = k;
      sum += k;
    }
    const comp = state.comp(clue.cell);
    const hi = all ? Math.min(comp.hi, 1 + sum) : comp.hi;
    return state.narrow(comp, 1 + max, hi);
  }

  init(state: State): boolean {
    for (const item of this.items) {
      for (const d of DIRS) {
        const k = item.clue[d];
        if (k !== undefined && k > item.avail[d]) return false;
      }
      if (!this.narrow(state, item)) return false;
    }
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    const seen = new Set<number>();
    for (const item of this.items) {
      const { clue } = item;
      const comp = state.comp(clue.cell);
      if (!this.narrow(state, item)) return false;
      const counts = directional(comp.cells, item, g);
      for (const d of DIRS) {
        const k = clue[d];
        if (k !== undefined && counts[d] > k) return false;
      }
      if (state.isClosed(comp)) {
        // No room to grow: the component is the final region.
        for (const d of DIRS) {
          const k = clue[d];
          if (k !== undefined && counts[d] !== k) return false;
        }
        continue;
      }
      const full: Record<Dir, boolean> = { up: false, down: false, left: false, right: false };
      let any = false;
      for (const d of DIRS) {
        const k = clue[d];
        if (k !== undefined && counts[d] === k) {
          full[d] = true;
          any = true;
        }
      }
      if (!any) continue;
      // A direction that already holds its full count can accept no more
      // cells of this region, so any open edge into that half-plane is a wall.
      for (const cell of comp.cells) {
        const es = g.adjEdge[cell];
        for (let i = 0; i < es.length; i++) {
          const e = es[i];
          if (state.edge[e] !== UNKNOWN || seen.has(e)) continue;
          const o = otherCell(g, e, cell);
          if (state.compOf[o] === comp.id) continue;
          const x = o % g.w;
          const y = (o - x) / g.w;
          if ((full.up && y < item.y) || (full.down && y > item.y) || (full.left && x < item.x) || (full.right && x > item.x)) {
            seen.add(e);
            out.push({ edge: e, value: WALL, technique: 'compass', tier: 1 });
          }
        }
      }
    }
    return true;
  }

  mergeConflict(state: State, A: Comp, B: Comp): boolean {
    const g = state.grid;
    for (const item of this.items) {
      const at = state.compOf[item.clue.cell];
      if (at !== A.id && at !== B.id) continue;
      const ca = directional(A.cells, item, g);
      const cb = directional(B.cells, item, g);
      for (const d of DIRS) {
        const k = item.clue[d];
        if (k !== undefined && ca[d] + cb[d] > k) return true;
      }
    }
    return false;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[], inside: Int32Array, stamp: number): boolean {
    const g = state.grid;
    for (const item of this.items) {
      if (inside[item.clue.cell] !== stamp) continue;
      const counts = directional(cells, item, g);
      for (const d of DIRS) {
        const k = item.clue[d];
        if (k !== undefined && counts[d] !== k) return true;
      }
    }
    return false;
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    for (const item of this.items) {
      const region = regions[labels[item.clue.cell]];
      const counts = directional(region, item, grid);
      for (const d of DIRS) {
        const k = item.clue[d];
        if (k !== undefined && counts[d] !== k) return false;
      }
    }
    return true;
  }
}
