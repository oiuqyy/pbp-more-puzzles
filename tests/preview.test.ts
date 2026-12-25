import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeGrid } from '../src/engine/grid.ts';
import { readSolutionLabels, regionColor } from '../src/web/preview.ts';

const g = makeGrid(3, 2, [4]);
// cells 0..5, cell 4 is a hole
const valid = [0, 1, 2, 3, 99, 4];

test('no solution means a puzzle-only preview', () => {
  assert.equal(readSolutionLabels(g, undefined), null);
  assert.equal(readSolutionLabels(g, null), null);
});

test('unusable solutions fall back to the puzzle-only preview', () => {
  for (const bad of [
    [], // wrong length
    [0, 1, 2], // too short
    [0, 1, 2, 3, 4, 5, 6], // too long
    { length: 4, 0: 0, 1: 1, 2: 2, 3: 3 }, // right shape, wrong length
    '012345', // string, not an array
    { length: 6 }, // missing entries
    [0, 1, NaN, 3, 0, 4], // non-finite
    [0, 1, Infinity, 3, 0, 4], // non-finite
    [0, 1, 1.5, 3, 0, 4], // non-integer label
    [0, 1, -1, 3, 0, 4], // negative label on an active cell
    [0, 1, undefined, 3, 0, 4], // missing label on an active cell
    [0, 1, '2', 3, 0, 4], // string label
  ]) {
    assert.equal(readSolutionLabels(g, bad as unknown as number[]), null, JSON.stringify(bad));
  }
});

test('valid solutions are copied per cell; hole values are ignored', () => {
  const labels = readSolutionLabels(g, valid);
  assert.ok(labels);
  assert.deepEqual(Array.from(labels), [0, 1, 2, 3, 0, 4]);
  // Hole entry may also be negative or undefined.
  const withHoleJunk = [...valid];
  withHoleJunk[4] = -7;
  assert.deepEqual(Array.from(readSolutionLabels(g, withHoleJunk)!), [0, 1, 2, 3, 0, 4]);
  const sparse = [0, 1, 2, 3, undefined, 4];
  assert.deepEqual(Array.from(readSolutionLabels(g, sparse as unknown as number[])!), [0, 1, 2, 3, 0, 4]);
  // Typed arrays work like plain arrays (the loaded puzzle keeps an Int32Array).
  assert.deepEqual(Array.from(readSolutionLabels(g, Int32Array.from(valid))!), [0, 1, 2, 3, 0, 4]);
});

test('the input solution is never mutated', () => {
  const input = [0, 1, 2, 3, 4];
  const before = [...input];
  const grid = makeGrid(5, 1);
  readSolutionLabels(grid, input);
  assert.deepEqual(input, before);
});

test('region colours are deterministic, spread out and valid CSS hsl', () => {
  assert.equal(regionColor(0), regionColor(0));
  assert.equal(regionColor(0), 'hsl(18 48% 62%)');
  for (let label = 0; label < 12; label++) {
    assert.match(regionColor(label), /^hsl\(\d+(\.\d+)? 48% 62%\)$/);
    assert.notEqual(regionColor(label), regionColor(label + 1));
    assert.notEqual(regionColor(label), regionColor(label + 2));
  }
});
