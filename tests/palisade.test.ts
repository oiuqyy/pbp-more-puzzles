import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { edgeBetween } from '../src/engine/grid.ts';
import { JOIN, WALL } from '../src/engine/state.ts';
import { solveLogically } from '../src/engine/logical.ts';
import { palisadeRotations, rotateSides } from '../src/engine/rules/topo.ts';
import { countSolutions } from '../src/engine/solver.ts';
import type { Puzzle } from '../src/engine/types.ts';
import { findViolations } from '../src/web/analysis.ts';
import { PlayerState, WALL as PLAYER_WALL } from '../src/web/model.ts';

/** Labels from a letter grid like "AAB\nAAB". */
function labelsOf(text: string): Int32Array {
  const rows = text.trim().split(/[\n/]/).map((r) => r.trim());
  const out = new Int32Array(rows.join('').length);
  let i = 0;
  for (const r of rows) for (const ch of r) out[i++] = ch.charCodeAt(0) - 65;
  return out;
}

const accepts = (puzzle: Puzzle, text: string) => verify(createEngine(puzzle), labelsOf(text));

test('palisade masks rotate in quarter turns', () => {
  assert.equal(rotateSides(1, 1), 2, 'N becomes E');
  assert.equal(rotateSides(1, 2), 4, 'N becomes S');
  assert.equal(rotateSides(2, 3), 1, 'E becomes N');
  const sorted = (m: number) => palisadeRotations(m).sort((a, b) => a - b);
  assert.deepEqual(sorted(1), [1, 2, 4, 8]);
  assert.deepEqual(sorted(3), [3, 6, 9, 12], 'adjacent pair has four distinct rotations');
  assert.deepEqual(sorted(5), [5, 10], 'opposite pair has two');
  assert.deepEqual(palisadeRotations(15), [15]);
});

test('one bordered side (F1) accepts any rotation and rejects two borders', () => {
  const p: Puzzle = { width: 3, height: 3, clues: [{ type: 'palisade', cell: 4, sides: 1 }] };
  // centre cell 4 has exactly one border, in each of the four directions
  assert.ok(accepts(p, 'ABA/AAA/AAA'), 'north');
  assert.ok(accepts(p, 'AAA/AAB/AAA'), 'east');
  assert.ok(accepts(p, 'AAA/AAA/ABA'), 'south');
  assert.ok(accepts(p, 'AAA/BAA/AAA'), 'west');
  // no borders at all
  assert.ok(!accepts(p, 'AAA/AAA/AAA'));
  // two borders: adjacent and opposite
  assert.ok(!accepts(p, 'ABB/AAC/AAA'), 'north + east');
  assert.ok(!accepts(p, 'ABA/AAA/ACA'), 'north + south');
  // three and four borders
  assert.ok(!accepts(p, 'ABB/AAC/ADC'), 'north, east and south');
  assert.ok(!accepts(p, 'BBB/CAD/CED'), 'all four');
});

test('two adjacent sides (F7) allow all four rotations but not opposite sides', () => {
  const p: Puzzle = { width: 3, height: 3, clues: [{ type: 'palisade', cell: 4, sides: 1 | 2 }] };
  assert.ok(accepts(p, 'ABB/AAC/AAA'), 'north + east');
  assert.ok(accepts(p, 'AAA/AAC/ABC'), 'east + south');
  assert.ok(accepts(p, 'AAA/BAA/BCA'), 'south + west');
  assert.ok(accepts(p, 'BBA/CAA/AAA'), 'west + north');
  // opposite sides, one side and three sides are not this pattern
  assert.ok(!accepts(p, 'ABA/AAA/ACA'), 'north + south');
  assert.ok(!accepts(p, 'AAA/BAC/AAA'), 'west + east');
  assert.ok(!accepts(p, 'AAA/AAB/AAA'), 'east only');
  assert.ok(!accepts(p, 'ABB/AAC/ADC'), 'three sides');
});

test('two opposite sides (F2), three sides and four sides', () => {
  const opposite: Puzzle = { width: 3, height: 3, clues: [{ type: 'palisade', cell: 4, sides: 1 | 4 }] };
  assert.ok(accepts(opposite, 'ABA/AAA/ACA'), 'north + south');
  assert.ok(accepts(opposite, 'AAA/BAC/AAA'), 'west + east');
  assert.ok(!accepts(opposite, 'ABB/AAC/AAA'), 'north + east');
  assert.ok(!accepts(opposite, 'ABA/AAA/AAA'), 'north only');

  const three: Puzzle = { width: 3, height: 3, clues: [{ type: 'palisade', cell: 4, sides: 1 | 2 | 4 }] };
  assert.ok(accepts(three, 'ABB/AAC/ADC'), 'north, east and south');
  assert.ok(accepts(three, 'AAA/BAC/BDC'), 'east, south and west');
  assert.ok(!accepts(three, 'ABB/AAC/AAA'), 'north + east only');
  assert.ok(!accepts(three, 'BBB/CAD/CED'), 'all four');

  const four: Puzzle = { width: 3, height: 3, clues: [{ type: 'palisade', cell: 4, sides: 15 }] };
  assert.ok(accepts(four, 'AAA/ABA/AAA'), 'a single cell is surrounded on all four sides');
  assert.ok(!accepts(four, 'AAA/AAA/AAA'));
});

test('frame and hole sides must be borders in every allowed rotation', () => {
  // top-left corner: F2 (opposite sides) can never put borders on both N and W
  const cornerOpposite: Puzzle = { width: 3, height: 3, clues: [{ type: 'palisade', cell: 0, sides: 1 | 4 }] };
  assert.equal(countSolutions(cornerOpposite, 10), 0);
  assert.equal(initialState(createEngine(cornerOpposite)), null);
  // at the corner, an adjacent pair can turn to N+W, leaving its E and S sides open
  const cornerAdjacent: Puzzle = { width: 3, height: 3, clues: [{ type: 'palisade', cell: 0, sides: 1 | 2 }] };
  const state = initialState(createEngine(cornerAdjacent));
  assert.ok(state);
  const g = state.grid;
  assert.equal(state.edge[edgeBetween(g, 0, 1)], JOIN);
  assert.equal(state.edge[edgeBetween(g, 0, 3)], JOIN);
  // on a top edge (not a corner), F2 can still stand upright with N on the frame
  const topEdge: Puzzle = { width: 3, height: 3, clues: [{ type: 'palisade', cell: 1, sides: 1 | 4 }] };
  const edgeState = initialState(createEngine(topEdge));
  assert.ok(edgeState);
  assert.equal(edgeState.edge[edgeBetween(edgeState.grid, 1, 4)], WALL, 'south side is forced');
  // a hole is a frame too: cell 0 of a 3x1 with a hole at cell 1 has all four sides ruled out
  const hole: Puzzle = { width: 3, height: 1, holes: [1], clues: [{ type: 'palisade', cell: 0, sides: 2 }] };
  assert.equal(countSolutions(hole, 10), 0);
  assert.equal(initialState(createEngine(hole)), null);
});

test('a known side settles the rest, and conflicting rotations are a contradiction', () => {
  // F1 with its north side pinned by a fixed wall: the other three sides must join
  const p: Puzzle = { width: 3, height: 3, walls: [{ a: 1, b: 4 }], clues: [{ type: 'palisade', cell: 4, sides: 1 }] };
  const state = initialState(createEngine(p));
  assert.ok(state);
  const g = state.grid;
  assert.equal(state.edge[edgeBetween(g, 4, 5)], JOIN);
  assert.equal(state.edge[edgeBetween(g, 4, 7)], JOIN);
  assert.equal(state.edge[edgeBetween(g, 4, 3)], JOIN);
  assert.equal(state.edge[edgeBetween(g, 4, 1)], WALL);

  // F1 and an all-borders tile at the same cell: no rotation of F1 can fit four borders
  const clash: Puzzle = {
    width: 3,
    height: 3,
    clues: [
      { type: 'palisade', cell: 4, sides: 1 },
      { type: 'palisade', cell: 4, sides: 15 },
    ],
  };
  assert.equal(initialState(createEngine(clash)), null);
  assert.equal(countSolutions(clash, 10), 0);

  // the deductions are tier-1 palisade steps, as before
  const logical = solveLogically(p);
  assert.ok((logical.techniques['palisade'] ?? 0) >= 3, 'the three remaining sides are palisade deductions');
});

test('player error checking accepts a valid rotation of the tile', () => {
  const puzzle: Puzzle = { width: 3, height: 3, clues: [{ type: 'palisade', cell: 4, sides: 1 | 2 }] };
  const ps = new PlayerState(puzzle);
  const g = ps.grid;
  // the representative is N+E; the player marks the rotated E+S pair
  ps.setEdge(edgeBetween(g, 4, 5), PLAYER_WALL);
  ps.setEdge(edgeBetween(g, 4, 7), PLAYER_WALL);
  assert.equal(findViolations(puzzle, ps).cells.size, 0, 'E+S is a rotation of N+E');
  // adding an opposite north border makes the pattern impossible
  ps.setEdge(edgeBetween(g, 1, 4), PLAYER_WALL);
  assert.ok(findViolations(puzzle, ps).cells.has(4));

  // paint across two sides of the tile (E+S) is fine: the W+N rotation has them open
  const ps2 = new PlayerState(puzzle);
  const id = ps2.newRegion(4);
  ps2.extend(5, id);
  ps2.extend(7, id);
  assert.equal(findViolations(puzzle, ps2).cells.size, 0, 'E+S joined is the W+N rotation');
  // joining N as well leaves no rotation of the adjacent pair
  ps2.extend(1, id);
  assert.ok(findViolations(puzzle, ps2).cells.has(4));
});

test('player error checking still catches paint across a four-side tile', () => {
  const puzzle: Puzzle = { width: 3, height: 3, clues: [{ type: 'palisade', cell: 4, sides: 15 }] };
  const ps = new PlayerState(puzzle);
  const id = ps.newRegion(4);
  ps.extend(5, id);
  assert.ok(findViolations(puzzle, ps).cells.has(4));
});
