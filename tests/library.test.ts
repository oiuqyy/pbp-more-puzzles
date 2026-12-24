import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LibraryError, groupEntries, parseLibrary, sortEntries, validRating } from '../src/web/library.ts';

const puzzle = { width: 2, height: 1, clues: [] };

function fails(fn: () => unknown, code: string, index?: number): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof LibraryError);
    assert.equal(e.code, code);
    if (index !== undefined) assert.equal(e.index, index);
    return true;
  });
}

test('validRating accepts positive finite numbers and numeric strings only', () => {
  assert.equal(validRating(3), 3);
  assert.equal(validRating('3'), 3);
  assert.equal(validRating(' 2.5 '), 2.5);
  assert.equal(validRating(0), null);
  assert.equal(validRating(-1), null);
  assert.equal(validRating('hard'), null);
  assert.equal(validRating(''), null);
  assert.equal(validRating(null), null);
  assert.equal(validRating(undefined), null);
  assert.equal(validRating(Infinity), null);
  assert.equal(validRating(NaN), null);
  assert.equal(validRating(true), null);
});

test('a plain array uses explicit metadata and id-derived fallbacks', () => {
  const lib = parseLibrary([
    { id: 'Zone1/10-same-shape-no-touch/1065', puzzle, solution: [0, 1] },
    { id: 'Zone1/1-single-shape/0008', title: 'B', number: 8, group: 'G', difficulty: 1, puzzle, solution: [0, 0] },
    { id: 'foo/bar-42', name: 'Named', difficulty: 'hard', stars: null, puzzle, labels: [0, 0] },
  ]);
  assert.equal(lib.name, '');
  assert.deepEqual(
    lib.entries.map((e) => ({ title: e.title, number: e.number, group: e.group, difficulty: e.difficulty })),
    [
      { title: 'Zone1/10-same-shape-no-touch/1065', number: '1065', group: 'Zone1/10-same-shape-no-touch', difficulty: null },
      { title: 'B', number: '8', group: 'G', difficulty: 1 },
      { title: 'Named', number: '42', group: 'foo', difficulty: null },
    ],
  );
  // A missing rating is unrated, never silently one star.
  assert.equal(lib.entries[0].stars, 0);
  assert.equal(lib.entries[1].numberValue, 8);
  assert.equal(lib.entries[0].numberValue, 1065);
  assert.equal(lib.entries[2].numberValue, 42);
});

test('wrappers, labels, numeric-string solutions and stars fallback are accepted', () => {
  const lib = parseLibrary({
    name: '示例题库',
    puzzles: [{ id: 'Zone1/10-x/7', stars: '3', puzzle, labels: ['0', '1'] }],
  });
  assert.equal(lib.name, '示例题库');
  assert.equal(lib.entries.length, 1);
  const entry = lib.entries[0];
  assert.equal(entry.title, 'Zone1/10-x/7');
  assert.equal(entry.difficulty, 3);
  assert.equal(entry.stars, 3);
  assert.deepEqual(entry.record.solution, [0, 1]);
  assert.deepEqual(parseLibrary({ id: 'solo', puzzle, solution: [0, 1] }).entries[0].title, 'solo');
});

test('a bare puzzle object is a one-entry library', () => {
  const entry = parseLibrary({ width: 2, height: 1, clues: [], solution: [0, 1] }).entries[0];
  assert.equal(entry.title, '#1');
  assert.equal(entry.group, '');
  assert.equal(entry.number, '');
  assert.equal(entry.difficulty, null);
  // The record handed to the existing loader still has the `{ puzzle, solution }` shape.
  const loaded = entry.record.puzzle as { width: number; height: number; clues: unknown[] };
  assert.equal(loaded.width, 2);
  assert.equal(loaded.height, 1);
  assert.deepEqual(loaded.clues, []);
  assert.deepEqual(entry.record.solution, [0, 1]);
});

test('invalid library shapes fail with a typed, located error', () => {
  fails(() => parseLibrary([]), 'empty');
  fails(() => parseLibrary({ name: 'empty', puzzles: [] }), 'empty');
  fails(() => parseLibrary({ name: 'wrong' }), 'shape');
  fails(() => parseLibrary('nope'), 'shape');
  fails(() => parseLibrary([null]), 'entry', 0);
  fails(() => parseLibrary([{ id: 'x', solution: [0, 0] }]), 'puzzle', 0);
  fails(() => parseLibrary([{ id: 'x', puzzle, solution: [0] }]), 'solution', 0);
  fails(() => parseLibrary([{ id: 'x', puzzle, labels: 'bad' }]), 'solution', 0);
  fails(() => parseLibrary([{ puzzle, solution: [0, 1] }, 42]), 'entry', 1);
});

test('sorting by title, number and difficulty toggles direction; unrated stays last', () => {
  const entries = parseLibrary([
    { id: 'g/a', title: 'Charlie', number: 30, group: 'G1', difficulty: 2, puzzle, solution: [0, 0] },
    { id: 'g/b', title: 'Alpha', number: 4, group: 'G2', difficulty: null, stars: 'n/a', puzzle, solution: [0, 0] },
    { id: 'g/c', title: 'Bravo', number: 12, group: 'G1', difficulty: 5, puzzle, solution: [0, 0] },
    { id: 'g/d', title: 'Delta', number: 8, group: '', difficulty: 1, puzzle, solution: [0, 0] },
  ]).entries;
  const titles = (list: { title: string }[]) => list.map((e) => e.title);
  assert.deepEqual(titles(sortEntries(entries, 'title', 'asc')), ['Alpha', 'Bravo', 'Charlie', 'Delta']);
  assert.deepEqual(titles(sortEntries(entries, 'title', 'desc')), ['Delta', 'Charlie', 'Bravo', 'Alpha']);
  assert.deepEqual(titles(sortEntries(entries, 'number', 'asc')), ['Alpha', 'Delta', 'Bravo', 'Charlie']);
  assert.deepEqual(titles(sortEntries(entries, 'number', 'desc')), ['Charlie', 'Bravo', 'Delta', 'Alpha']);
  assert.deepEqual(titles(sortEntries(entries, 'difficulty', 'asc')), ['Delta', 'Charlie', 'Bravo', 'Alpha']);
  assert.deepEqual(titles(sortEntries(entries, 'difficulty', 'desc')), ['Bravo', 'Charlie', 'Delta', 'Alpha']);
});

test('grouping by category, difficulty and none', () => {
  const entries = parseLibrary([
    { id: 'g/a', title: 'Charlie', number: 30, group: 'G1', difficulty: 2, puzzle, solution: [0, 0] },
    { id: 'g/b', title: 'Alpha', number: 4, group: 'G2', difficulty: null, stars: 'n/a', puzzle, solution: [0, 0] },
    { id: 'g/c', title: 'Bravo', number: 12, group: 'G1', difficulty: 5, puzzle, solution: [0, 0] },
    { id: 'delta', title: 'Delta', number: 8, group: '', difficulty: 1, puzzle, solution: [0, 0] },
  ]).entries;
  const names = (list: { entries: { title: string }[] }[]) => list.map((s) => s.entries.map((e) => e.title));

  const byGroup = groupEntries(sortEntries(entries, 'title', 'asc'), 'group');
  assert.deepEqual(
    byGroup.map((s) => [s.group, s.entries.map((e) => e.title)]),
    [
      ['G1', ['Bravo', 'Charlie']],
      ['G2', ['Alpha']],
      ['', ['Delta']],
    ],
  );

  const byDifficulty = groupEntries(sortEntries(entries, 'title', 'asc'), 'difficulty');
  assert.deepEqual(
    byDifficulty.map((s) => [s.difficulty, s.entries.map((e) => e.title)]),
    [
      [1, ['Delta']],
      [2, ['Charlie']],
      [5, ['Bravo']],
      [null, ['Alpha']],
    ],
  );

  const none = groupEntries(sortEntries(entries, 'title', 'asc'), 'none');
  assert.equal(none.length, 1);
  assert.deepEqual(names(none), [['Alpha', 'Bravo', 'Charlie', 'Delta']]);
});

test('real Default.json entries normalise as expected', () => {
  // Shape of a record from the 1229-puzzle library: no title/name/number/group.
  const lib = parseLibrary([{ id: 'Zone1/10-same-shape-no-touch/1065', difficulty: 3, stars: 3, puzzle, solution: [0, 1] }]);
  const entry = lib.entries[0];
  assert.equal(entry.title, 'Zone1/10-same-shape-no-touch/1065');
  assert.equal(entry.number, '1065');
  assert.equal(entry.group, 'Zone1/10-same-shape-no-touch');
  assert.equal(entry.difficulty, 3);

  // Suffixed file names keep the puzzle number, not the version suffix.
  const variant = parseLibrary([{ id: 'Zone3/7-finalboss/1152v1', puzzle, solution: [0, 1] }]).entries[0];
  assert.equal(variant.number, '1152');
  assert.equal(variant.numberValue, 1152);
  const trailing = parseLibrary([{ id: 'extra/puzzle-42', puzzle, solution: [0, 1] }]).entries[0];
  assert.equal(trailing.number, '42');
});
