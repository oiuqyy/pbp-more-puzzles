import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIFFICULTY_LEVELS, difficultyLevel, recordLevel } from '../src/web/difficulty.ts';

test('only integers 1..7 are valid background levels', () => {
  for (const level of DIFFICULTY_LEVELS) assert.equal(difficultyLevel(level), level);
  for (const bad of [0, 8, -1, 1.5, 3.0000001, NaN, Infinity, -Infinity, '3', null, undefined, true, [3], { level: 3 }]) {
    assert.equal(difficultyLevel(bad), null, `expected ${String(bad)} to be rejected`);
  }
});

test('imported records use their own stars/difficulty without defaulting', () => {
  assert.equal(recordLevel({ stars: 4, difficulty: 4 }), 4);
  assert.equal(recordLevel({ stars: 6 }), 6);
  assert.equal(recordLevel({ difficulty: 2 }), 2);
  // difficulty first (the library's canonical field), then stars; invalid values never fall back to 1
  assert.equal(recordLevel({ difficulty: 1, stars: 4 }), 1);
  assert.equal(recordLevel({ stars: 9, difficulty: 5 }), 5);
  assert.equal(recordLevel({ stars: 2.5, difficulty: 3 }), 3);
  assert.equal(recordLevel({ stars: 0, difficulty: 8 }), null);
  assert.equal(recordLevel({ stars: '4', difficulty: '4' }), null);
  assert.equal(recordLevel({}), null);
});
