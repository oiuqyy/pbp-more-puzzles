import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeGrid, vertexEdges } from '../src/engine/grid.ts';
import { vertexAtPoint } from '../src/web/board.ts';

// cell 40 and frame pad 12: a 0.25-cell circle overhang (10px) still fits on the canvas.
const cell = 40;
const pad = 12;

function at(g: ReturnType<typeof makeGrid>, fixed: Uint8Array, x: number, y: number): [number, number] | null {
  return vertexAtPoint(g, fixed, cell, pad, pad + x * cell, pad + y * cell);
}

test('the whole 30% vertex circle starts a wall, including its part in the frame padding', () => {
  const g = makeGrid(5, 5);
  const fixed = new Uint8Array(g.edges);
  // A quarter-cell overhang on every side of the grid, still within the 30% radius.
  assert.deepEqual(at(g, fixed, 2.15, -0.25), [2, 0]);
  assert.deepEqual(at(g, fixed, 2.15, 5.25), [2, 5]);
  assert.deepEqual(at(g, fixed, -0.25, 2.15), [0, 2]);
  assert.deepEqual(at(g, fixed, 5.25, 2.15), [5, 2]);
  // A corner-diagonal of the circle in the padding.
  assert.deepEqual(at(g, fixed, 2 - 0.2, -0.2), [2, 0]);
  assert.deepEqual(at(g, fixed, -0.2, 2 - 0.2), [0, 2]);
  // Just outside the circle is a miss.
  assert.equal(at(g, fixed, 2.25, -0.2), null);
  assert.equal(at(g, fixed, 2.5, 0), null);
});

test('the pointer itself must be on the board canvas', () => {
  const g = makeGrid(5, 5);
  const fixed = new Uint8Array(g.edges);
  // With cell 80 a 0.25-cell overhang is 20px, past the 12px frame pad and off the canvas.
  assert.equal(vertexAtPoint(g, fixed, 80, pad, pad + 2 * 80, pad - 0.25 * 80), null);
  assert.deepEqual(vertexAtPoint(g, fixed, 80, pad, pad - 0.125 * 80, pad + 2 * 80), [0, 2]);
  assert.equal(vertexAtPoint(g, fixed, 80, pad, -1, pad + 2 * 80), null);
  assert.equal(vertexAtPoint(g, fixed, 80, pad, pad + 5 * 80 + 21, pad + 2 * 80), null);
});

test('outer corners and vertices with only fixed edges cannot start a wall', () => {
  const g = makeGrid(4, 4);
  const open = new Uint8Array(g.edges);
  for (const [x, y] of [[0, 0], [4, 0], [0, 4], [4, 4]]) {
    assert.equal(at(g, open, x, y), null, `outer corner ${x},${y}`);
  }
  // An interior vertex works through the open edges.
  assert.deepEqual(at(g, open, 2.2, 2.2), [2, 2]);
  const fixed = new Uint8Array(g.edges);
  for (const e of vertexEdges(g, 2, 0)) fixed[e] = 1;
  assert.equal(at(g, fixed, 2.15, -0.25), null);
  // A boundary vertex whose inward edge is fixed stays a no-op as well.
  const fixedInward = new Uint8Array(g.edges);
  fixedInward[vertexEdges(g, 2, 0)[0]] = 1;
  assert.equal(at(g, fixedInward, 2, 0), null);
});
