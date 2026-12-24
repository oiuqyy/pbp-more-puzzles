import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, initialState, propagate, verify } from '../src/engine/engine.ts';
import { edgeBetween } from '../src/engine/grid.ts';
import { JOIN, State, WALL } from '../src/engine/state.ts';
import { solve } from '../src/engine/solver.ts';
import { shapeFromName } from '../src/engine/shape.ts';
import type { CompassClue, Puzzle } from '../src/engine/types.ts';
import { findViolations } from '../src/web/analysis.ts';
import { PlayerState, WALL as PLAYER_WALL } from '../src/web/model.ts';

/** Labels from a letter grid like "AAB\nABB". */
function labelsOf(text: string): Int32Array {
  const rows = text.trim().split('\n').map((r) => r.trim());
  return Int32Array.from(rows.join(''), (ch) => ch.charCodeAt(0) - 65);
}

// A 7-cell I shape: top row, centre cell, bottom row. The clue cell is 4.
const I7 = 'AAA\nCAB\nAAA';

test('compass counts same-region cells strictly above/below/left/right (7-cell I example)', () => {
  const labels = labelsOf(I7);
  const ok: Puzzle = {
    width: 3,
    height: 3,
    clues: [{ type: 'compass', cell: 4, up: 3, down: 3, left: 2, right: 2 }],
  };
  assert.equal(verify(createEngine(ok), labels), true);
  // A cell in a quadrant counts for both directions, so left is 2 (not 0 or 1)
  // and up is 3 (the whole top row), not 1.
  for (const clue of [
    { type: 'compass' as const, cell: 4, up: 2 },
    { type: 'compass' as const, cell: 4, down: 2 },
    { type: 'compass' as const, cell: 4, left: 1 },
    { type: 'compass' as const, cell: 4, left: 3 },
    { type: 'compass' as const, cell: 4, right: 3 },
  ]) {
    assert.equal(verify(createEngine({ width: 3, height: 3, clues: [clue] }), labels), false, JSON.stringify(clue));
  }
});

test('compass: an omitted direction is unconstrained, an explicit 0 is a real constraint', () => {
  const full = labelsOf('AAA\nAAA\nAAA');
  // One 9-cell region: above the centre are 3 cells, and so are the other directions.
  assert.equal(verify(createEngine({ width: 3, height: 3, clues: [{ type: 'compass', cell: 4, up: 3 }] }), full), true);
  assert.equal(verify(createEngine({ width: 3, height: 3, clues: [{ type: 'compass', cell: 4, up: 2 }] }), full), false);

  // Three rows as three regions: the clue in the middle row sees 0 above/below, 1 left/right.
  const rows = labelsOf('AAA\nBBB\nCCC');
  const zeroOk: Puzzle = { width: 3, height: 3, clues: [{ type: 'compass', cell: 4, up: 0, down: 0, left: 1, right: 1 }] };
  assert.equal(verify(createEngine(zeroOk), rows), true);
  const zeroBad: Puzzle = { width: 3, height: 3, clues: [{ type: 'compass', cell: 4, up: 0, left: 0 }] };
  assert.equal(verify(createEngine(zeroBad), rows), false);
});

test('compass propagation: an explicit 0 walls off the open edges into that half-plane', () => {
  const puzzle: Puzzle = { width: 3, height: 1, clues: [{ type: 'compass', cell: 1, left: 0, right: 0 }] };
  const engine = createEngine(puzzle);
  const state = initialState(engine);
  assert.ok(state);
  assert.equal(state.edge[edgeBetween(engine.grid, 0, 1)], WALL);
  assert.equal(state.edge[edgeBetween(engine.grid, 1, 2)], WALL);
  assert.ok(verify(engine, state.labels()));
});

test('compass contradiction: more cells in a direction than allowed', () => {
  // Force cell 0 into the same component as the clue at cell 1, which says left: 0.
  const puzzle: Puzzle = { width: 3, height: 1, clues: [{ type: 'compass', cell: 1, left: 0 }] };
  const engine = createEngine(puzzle);
  const state = new State(engine.grid);
  assert.equal(state.setEdge(edgeBetween(engine.grid, 0, 1), JOIN), true);
  assert.equal(propagate(engine, state), false);

  // A closed (walled-off) region must already match exactly.
  const walled: Puzzle = { width: 2, height: 1, walls: [{ a: 0, b: 1 }], clues: [{ type: 'compass', cell: 1, left: 1 }] };
  assert.equal(initialState(createEngine(walled)), null);

  // Shape Bank forces a 2-cell region across a left: 0 compass clue.
  const forced: Puzzle = {
    width: 2,
    height: 1,
    clues: [{ type: 'shapeBank', shapes: [shapeFromName('I2')] }, { type: 'compass', cell: 1, left: 0 }],
  };
  assert.equal(initialState(createEngine(forced)), null);

  // A count larger than the whole board has in that direction is impossible at once.
  const impossible: Puzzle = { width: 3, height: 3, clues: [{ type: 'compass', cell: 0, up: 1 }] };
  assert.equal(initialState(createEngine(impossible)), null);
});

test('compass clues are validated by createEngine', () => {
  const bad: CompassClue[] = [
    { type: 'compass', cell: -1 },
    { type: 'compass', cell: 9 },
    { type: 'compass', cell: 0, up: -1 },
    { type: 'compass', cell: 0, down: 1.5 },
    { type: 'compass', cell: 0, left: Number.NaN },
    { type: 'compass', cell: 0, right: Infinity },
  ];
  for (const clue of bad) {
    assert.throws(() => createEngine({ width: 3, height: 3, clues: [clue] }), /bad compass clue/, JSON.stringify(clue));
  }
  // A hole is not a valid clue cell.
  assert.throws(() => createEngine({ width: 2, height: 1, holes: [1], clues: [{ type: 'compass', cell: 1 }] }), /bad compass clue/);
});

test('compass participates in engine creation, the complete solver and verify', () => {
  const puzzle: Puzzle = { width: 3, height: 3, clues: [{ type: 'compass', cell: 4, up: 3, left: 2 }] };
  const engine = createEngine(puzzle);
  assert.deepEqual(engine.rules.map((r) => r.kind), ['compass', 'core']);
  const r = solve(engine, { limit: 5 });
  assert.ok(r.solutions.length > 0);
  for (const s of r.solutions) assert.equal(verify(engine, s), true);
  // The 7-cell I is one of the valid solutions.
  const iLabels = labelsOf(I7);
  assert.equal(verify(engine, iLabels), true);
  assert.equal(verify(engine, labelsOf('AAA\nAAA\nABA')), false);
});

test('compass counts as a cell clue for solitude', () => {
  const puzzle: Puzzle = { width: 3, height: 1, clues: [{ type: 'solitude' }, { type: 'compass', cell: 0, left: 0 }] };
  const engine = createEngine(puzzle);
  assert.equal(verify(engine, labelsOf('AAA')), true);
  assert.equal(verify(engine, labelsOf('AAB')), false);
});

test('findViolations: a wall region too small in a compass direction is flagged', () => {
  const puzzle: Puzzle = { width: 3, height: 3, clues: [{ type: 'compass', cell: 4, up: 1 }] };
  const ps = new PlayerState(puzzle);
  const g = ps.grid;
  // Wall off the whole top row; the clue's wall region now has no cell above it.
  for (const c of [0, 1, 2]) {
    for (const n of g.adj[c]) if (n >= 3) ps.setEdge(edgeBetween(g, c, n), PLAYER_WALL);
  }
  const v = findViolations(puzzle, ps);
  for (const c of [3, 4, 5, 6, 7, 8]) assert.ok(v.cells.has(c), `row-1/2 cell ${c} flagged`);
  assert.equal(v.cells.has(0), false);
});

test('findViolations: a claimed region already too large in a compass direction is flagged', () => {
  const puzzle: Puzzle = { width: 3, height: 3, clues: [{ type: 'compass', cell: 4, left: 0 }] };
  const ps = new PlayerState(puzzle);
  const id = ps.newRegion(3);
  assert.equal(ps.extend(4, id), true);
  const v = findViolations(puzzle, ps);
  assert.ok(v.cells.has(3));
  assert.ok(v.cells.has(4));
});
