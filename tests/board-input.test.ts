import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canvasPoint, effectiveButton, fitBoard } from '../src/web/board.ts';

test('a 12x12 grid shrinks its cells to fit a 390px phone instead of overflowing', () => {
  // #board-wrap content box on a 390x844 phone: 390 - 24 padding wide, and
  // 60vh (506) minus 10+12 padding tall while the goal strip is in view.
  const fit = fitBoard(12, 12, 366, 484);
  assert.equal(fit.pad, 12);
  assert.equal(fit.cell, 27);
  assert.ok(12 * fit.cell + 2 * fit.pad <= 366);
  assert.ok(12 * fit.cell + 2 * fit.pad <= 484);
});

test('a 12x12 grid also fits a 320px phone', () => {
  const fit = fitBoard(12, 12, 296, 319);
  assert.equal(fit.pad, 12);
  assert.equal(fit.cell, 22);
  assert.ok(12 * fit.cell + 2 * fit.pad <= 296);
  assert.ok(12 * fit.cell + 2 * fit.pad <= 319);
});

test('the same cell size is used on both axes, whatever the grid aspect', () => {
  for (const [gw, gh] of [
    [3, 3],
    [5, 5],
    [6, 6],
    [10, 10],
    [12, 12],
    [12, 3],
    [3, 12],
    [7, 11],
    [11, 7],
  ]) {
    for (const [aw, ah] of [
      [366, 484],
      [296, 319],
      [390, 800],
      [800, 334],
      [640, 700],
      [200, 160],
      [150, 150],
    ]) {
      const { cell, pad } = fitBoard(gw, gh, aw, ah);
      assert.ok(gw * cell + 2 * pad <= aw, `${gw}x${gh} in ${aw}x${ah}: width ${gw * cell + 2 * pad} > ${aw}`);
      assert.ok(gh * cell + 2 * pad <= ah, `${gw}x${gh} in ${aw}x${ah}: height ${gh * cell + 2 * pad} > ${ah}`);
      assert.ok(Number.isInteger(cell) && cell >= 1, `${gw}x${gh} in ${aw}x${ah}: cell ${cell}`);
    }
  }
});

test('the cell is capped and the frame padding is only given up when the box is very tight', () => {
  assert.equal(fitBoard(5, 5, 2000, 2000).cell, 72);
  assert.deepEqual(fitBoard(12, 12, 200, 160), { cell: 12, pad: 4 });
  assert.deepEqual(fitBoard(12, 12, 100, 100), { cell: 7, pad: 0 });
});

test('canvasPoint maps a scaled display back to the logical board geometry', () => {
  const w = 12;
  const cell = 27;
  const pad = 12;
  const logical = w * cell + 2 * pad; // 348
  // The browser squeezed the 348px canvas into a 300px box at (10, 20).
  const rect = { left: 10, top: 20, width: 300, height: 300 };
  const lx = pad + 11.5 * cell; // centre of the bottom-right cell
  const ly = pad + 11.5 * cell;
  const [x, y] = canvasPoint(rect, logical, logical, rect.left + (lx * rect.width) / logical, rect.top + (ly * rect.height) / logical);
  assert.ok(Math.abs(x - lx) < 1e-9, `x ${x}`);
  assert.ok(Math.abs(y - ly) < 1e-9, `y ${y}`);
  assert.equal(Math.floor((x - pad) / cell), 11);
  assert.equal(Math.floor((y - pad) / cell), 11);
});

test('canvasPoint is the plain offset when nothing is scaled, and tolerates a zero box', () => {
  const rect = { left: 5, top: 7, width: 348, height: 348 };
  assert.deepEqual(canvasPoint(rect, 348, 348, 5 + 322.5, 7 + 100), [322.5, 100]);
  // A hidden or collapsed canvas cannot be mapped; the raw offset is the best guess.
  assert.deepEqual(canvasPoint({ left: 5, top: 7, width: 0, height: 0 }, 348, 348, 25, 47), [20, 40]);
  // Displayed larger than logical (a CSS scale-up) maps back down.
  const [x, y] = canvasPoint({ left: 0, top: 0, width: 696, height: 696 }, 348, 348, 645, 200);
  assert.deepEqual([x, y], [322.5, 100]);
});

test('effectiveButton: swap turns the primary button into erase, the secondary is always erase', () => {
  assert.equal(effectiveButton(0, false), 'paint');
  assert.equal(effectiveButton(0, true), 'erase');
  assert.equal(effectiveButton(2, false), 'erase');
  assert.equal(effectiveButton(2, true), 'erase');
  assert.equal(effectiveButton(1, false), null);
  assert.equal(effectiveButton(1, true), null);
  assert.equal(effectiveButton(3, true), null);
});
