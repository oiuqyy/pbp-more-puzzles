import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlayerState, WALL } from '../src/web/model.ts';
import { edgeBetween } from '../src/engine/grid.ts';
import type { Puzzle } from '../src/engine/types.ts';

const puzzle = { width: 4, height: 1, clues: [] };

test('dragging over another region absorbs it whole', () => {
  const ps = new PlayerState(puzzle);
  const a = ps.newRegion(0);
  const b = ps.newRegion(3);
  assert.ok(ps.extend(2, b)); // b = {2,3}
  assert.ok(ps.extend(1, a)); // a = {0,1}
  assert.ok(ps.extend(2, a)); // touches b -> b absorbed
  assert.deepEqual(Array.from(ps.paint), [a, a, a, a]);
  assert.equal(ps.hue[b], undefined);
});

test('a wall blocks extending and splits a region', () => {
  const ps = new PlayerState(puzzle);
  const a = ps.newRegion(0);
  ps.extend(1, a);
  ps.extend(2, a);
  const e = edgeBetween(ps.grid, 1, 2);
  ps.setEdge(e, WALL);
  assert.notEqual(ps.paint[2], a, 'cell beyond the wall gets a new id');
  assert.equal(ps.paint[1], a);
  assert.ok(!ps.extend(3, a), 'cannot extend across the wall');
});

test('undo restores the previous snapshot', () => {
  const ps = new PlayerState(puzzle);
  ps.beginChange();
  ps.newRegion(0);
  assert.ok(ps.undo());
  assert.equal(ps.paint[0], 0);
  assert.ok(ps.redo());
  assert.notEqual(ps.paint[0], 0);
});

test('a fixed wall blocks the brush like a drawn one', () => {
  const ps = new PlayerState({ ...puzzle, walls: [{ a: 1, b: 2 }] });
  const a = ps.newRegion(0);
  assert.ok(ps.extend(1, a));
  assert.ok(!ps.extend(2, a), 'cannot paint across a fixed wall');
  assert.equal(ps.paint[2], 0);
  const b = ps.newRegion(3);
  assert.ok(ps.extend(2, b), 'the other side is reachable from its own region');
  assert.ok(!ps.extend(1, b), 'nor can the brush cross back and absorb a region');
  assert.equal(ps.paint[1], a);
});

test('areaOf: a painted region as a whole, or the empty cells joined without crossing walls or paint', () => {
  const ps = new PlayerState({ width: 4, height: 4, clues: [] });
  const id = ps.newRegion(0);
  ps.extend(1, id);
  ps.extend(4, id);
  ps.setEdge(edgeBetween(ps.grid, 2, 3), WALL);
  assert.deepEqual(ps.areaOf(1), { count: 3, cells: [0, 1, 4] });
  // every empty cell is still joined (3 is reached through 7), never through the paint
  assert.equal(ps.areaOf(5).count, 13);
  assert.equal(ps.areaOf(2).count, 13);
  ps.setEdge(edgeBetween(ps.grid, 3, 7), WALL);
  assert.deepEqual(ps.areaOf(3), { count: 1, cells: [3] });
});

test('wallAround: walls every border of a region, and takes them away again when they are all there', () => {
  const ps = new PlayerState({ width: 4, height: 4, clues: [] });
  const id = ps.newRegion(0);
  ps.extend(1, id);
  ps.extend(4, id);
  const border = [[1, 2], [1, 5], [4, 5], [4, 8]].map(([a, b]) => edgeBetween(ps.grid, a, b));
  assert.equal(ps.wallAround(id), 4);
  assert.ok(border.every((e) => ps.isWall(e)));
  assert.deepEqual(Array.from(ps.paint).filter((x) => x === id).length, 3, 'the region itself is untouched');
  // one wall removed by hand: the next call completes the ring rather than clearing it
  ps.setEdge(border[0], 0);
  assert.equal(ps.wallAround(id), 1);
  assert.ok(border.every((e) => ps.isWall(e)));
  // fully walled: toggles the drawn walls off
  assert.equal(ps.wallAround(id), 4);
  assert.ok(border.every((e) => !ps.isWall(e)));
});

test('edge marker clues come pre-walled: gemini, delta, inequality, difference are fixed from the start', () => {
  const marked: [number, number][] = [[0, 1], [1, 2], [0, 3], [3, 4]];
  const puzzle: Puzzle = {
    width: 3,
    height: 2,
    // an ordinary puzzle wall still works alongside the marker walls
    walls: [{ a: 4, b: 5 }],
    clues: [
      { type: 'gemini', edge: { a: 0, b: 1 } },
      { type: 'delta', edge: { a: 1, b: 2 } },
      { type: 'inequality', edge: { a: 0, b: 3 }, larger: 'a' },
      { type: 'difference', edge: { a: 3, b: 4 }, value: 1 },
      { type: 'areaNumber', cell: 5, value: 2 },
    ],
  };
  const ps = new PlayerState(puzzle);
  for (const [a, b] of marked) {
    const e = edgeBetween(ps.grid, a, b);
    assert.equal(ps.fixed[e], 1, `marker edge ${a}-${b} is fixed`);
    assert.ok(ps.isWall(e), `marker edge ${a}-${b} is a wall without any player input`);
    assert.equal(ps.edge[e], 0, 'the marker wall is board lead, not a player mark');
    // neither setEdge nor toggleWall can take the given wall away or double-mark it
    ps.setEdge(e, WALL);
    ps.setEdge(e, 0);
    ps.toggleWall(e);
    assert.equal(ps.fixed[e], 1);
    assert.ok(ps.isWall(e));
    assert.equal(ps.edge[e], 0);
  }
  // the explicit puzzle wall is fixed too
  assert.equal(ps.fixed[edgeBetween(ps.grid, 4, 5)], 1);
  // the brush cannot cross a marker wall
  const id = ps.newRegion(0);
  assert.ok(!ps.extend(1, id), 'gemini wall blocks the brush');
  assert.ok(!ps.extend(3, id), 'inequality wall blocks the brush');
  // edges with no wall or marker clue stay open and player-drawable
  for (const [a, b] of [[1, 4], [2, 5]]) {
    const e = edgeBetween(ps.grid, a, b);
    assert.equal(ps.fixed[e], 0);
    assert.ok(!ps.isWall(e));
  }
  const free = edgeBetween(ps.grid, 1, 4);
  assert.equal(ps.fixed[free], 0);
  ps.toggleWall(free);
  assert.ok(ps.isWall(free), 'an unmarked edge can still be drawn');
  ps.toggleWall(free);
  assert.ok(!ps.isWall(free));
  assert.equal(ps.edge[free], 0);
});

test('marker walls are rebuilt on load and survive saved marks from before the change', () => {
  const puzzle: Puzzle = {
    width: 2,
    height: 1,
    clues: [
      { type: 'gemini', edge: { a: 0, b: 1 } },
      { type: 'delta', edge: { a: 0, b: 1 } },
    ],
  };
  const ps = new PlayerState(puzzle);
  const e = edgeBetween(ps.grid, 0, 1);
  assert.equal(ps.fixed[e], 1);
  // a save from before this change may carry the marker edge as a player wall
  const oldSave = JSON.stringify({ paint: [0, 0], edge: [WALL], hue: [] });
  const restored = new PlayerState(puzzle);
  assert.ok(restored.deserialize(oldSave));
  assert.equal(restored.fixed[e], 1, 'marker wall is restored as lead from the clue');
  assert.ok(restored.isWall(e));
  restored.toggleWall(e);
  assert.ok(restored.isWall(e), 'a marker wall cannot be erased even after restoring an old save');
  // a fresh save round-trips
  const fresh = new PlayerState(puzzle);
  assert.ok(fresh.deserialize(fresh.serialize()));
  assert.equal(fresh.fixed[e], 1);
});
