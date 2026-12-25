import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ARCHIVE_VERSION,
  MINE_BOOK_ID,
  addRecordToBook,
  bookIdForEntries,
  bookIdForEntriesAndName,
  buildImportedBook,
  deserializeArchive,
  libraryNameFromFile,
  makeGeneratedRecord,
  serializeArchive,
  singleArchiveRecord,
  upsertArchiveBook,
  type ArchiveBook,
} from '../src/web/archive.ts';
import { parseLibrary } from '../src/web/library.ts';
import { hashString, puzzleFingerprint } from '../src/web/puzzleId.ts';

const entryA = parseLibrary([{ id: 'A', puzzle: { width: 2, height: 1, clues: [] }, solution: [0, 1], title: 'Alpha' }]).entries[0];
const entryB = parseLibrary([{ id: 'B', puzzle: { width: 1, height: 2, clues: [] }, solution: [0, 1], title: 'Beta' }]).entries[0];
const puzzleA = entryA.puzzle;
const puzzleB = entryB.puzzle;

function recordFor(puzzle: typeof puzzleA, solution: number[], title: string): Record<string, unknown> {
  return { puzzle, solution, stars: 3, title };
}

test('puzzle fingerprints are stable and content-based', () => {
  assert.equal(puzzleFingerprint(puzzleA), puzzleFingerprint({ ...puzzleA }));
  assert.equal(puzzleFingerprint(puzzleA), hashString(JSON.stringify(puzzleA)));
  assert.notEqual(puzzleFingerprint(puzzleA), puzzleFingerprint(puzzleB));
  // A different clue set is a different puzzle even at the same size.
  assert.notEqual(
    puzzleFingerprint(puzzleA),
    puzzleFingerprint({ width: 2, height: 1, clues: [{ type: 'areaNumber', cell: 0, value: 1 }] }),
  );
});

test('library file names become book names without the .json suffix', () => {
  assert.equal(libraryNameFromFile('Default.json'), 'Default');
  assert.equal(libraryNameFromFile('Example.JSON'), 'Example');
  assert.equal(libraryNameFromFile('C:\\puzzles\\books\\Night.json'), 'Night');
  assert.equal(libraryNameFromFile('/tmp/books/Set A.json'), 'Set A');
  assert.equal(libraryNameFromFile('plain'), 'plain');
  assert.equal(libraryNameFromFile('.json'), '');
  assert.equal(libraryNameFromFile('   '), '');
});

test('imported book name: wrapper name wins, then the file base name, then the fallback', () => {
  const wrapper = parseLibrary({ name: '示例题库', puzzles: [{ id: 'x', puzzle: puzzleA, solution: [0, 1] }] });
  assert.equal(buildImportedBook(wrapper, 'Default.json', 'Fallback').name, '示例题库');

  const bare = parseLibrary([{ id: 'x', puzzle: puzzleA, solution: [0, 1] }]);
  assert.equal(buildImportedBook(bare, 'Default.json', 'Fallback').name, 'Default');
  assert.equal(buildImportedBook(bare, '', 'Fallback').name, 'Fallback');
  assert.equal(buildImportedBook(bare, '.json', 'Fallback').name, 'Fallback');
});

test('library content and name both feed the book id, entry order does not', () => {
  const first = parseLibrary([{ id: 'a', puzzle: puzzleA, solution: [0, 1] }, { id: 'b', puzzle: puzzleB, solution: [0, 1] }]);
  const reversed = parseLibrary([{ id: 'b', puzzle: puzzleB, solution: [0, 1] }, { id: 'a', puzzle: puzzleA, solution: [0, 1] }]);
  const other = parseLibrary([{ id: 'a', puzzle: puzzleA, solution: [0, 1] }]);
  assert.equal(bookIdForEntries(first.entries), bookIdForEntries(reversed.entries));
  assert.notEqual(bookIdForEntries(first.entries), bookIdForEntries(other.entries));
  assert.match(bookIdForEntries(first.entries), /^book:/);

  assert.equal(bookIdForEntriesAndName(first.entries, 'Alpha'), bookIdForEntriesAndName(reversed.entries, 'Alpha'));
  assert.equal(bookIdForEntriesAndName(first.entries, ' Alpha '), bookIdForEntriesAndName(first.entries, 'Alpha'));
  assert.notEqual(bookIdForEntriesAndName(first.entries, 'Alpha'), bookIdForEntriesAndName(first.entries, 'Beta'));
  assert.notEqual(bookIdForEntriesAndName(first.entries, 'Alpha'), bookIdForEntriesAndName(other.entries, 'Alpha'));
  assert.notEqual(bookIdForEntriesAndName(first.entries, 'Alpha'), bookIdForEntries(first.entries));
});

test('same puzzles under a different name become a separate book card', () => {
  const original = buildImportedBook(parseLibrary([{ id: 'a', puzzle: puzzleA, solution: [0, 1] }]), 'Default.json', 'Fallback');
  const copy = buildImportedBook(parseLibrary([{ id: 'a', puzzle: puzzleA, solution: [0, 1], title: 'Renamed' }]), 'Copy.json', 'Fallback');
  assert.notEqual(original.id, copy.id);
  const once = upsertArchiveBook([], original);
  const twice = upsertArchiveBook(once, copy);
  assert.equal(twice.length, 2);
  assert.deepEqual(twice.map((book) => book.name), ['Default', 'Copy']);
  assert.deepEqual(twice.map((book) => book.id), [original.id, copy.id]);

  // Wrapper names count the same way as file names.
  const wrapped = buildImportedBook(
    parseLibrary({ name: 'Night', puzzles: [{ id: 'a', puzzle: puzzleA, solution: [0, 1] }] }),
    'Default.json',
    'Fallback',
  );
  assert.notEqual(wrapped.id, original.id);
});

test('re-importing the same name and content updates the existing card instead of adding one', () => {
  const original = buildImportedBook(parseLibrary([{ id: 'a', puzzle: puzzleA, solution: [0, 1] }]), 'Default.json', 'Fallback');
  const copy = buildImportedBook(parseLibrary([{ id: 'a', puzzle: puzzleA, solution: [0, 1], title: 'Renamed' }]), 'Default.json', 'Fallback');
  assert.equal(original.id, copy.id);
  const once = upsertArchiveBook([], original);
  assert.equal(once.length, 1);
  const twice = upsertArchiveBook(once, copy);
  assert.equal(twice.length, 1);
  assert.equal(twice[0].name, 'Default');
  assert.equal(twice[0].entries[0].title, 'Renamed');
});

test('legacy content-only book ids migrate to content+name on load and upsert', () => {
  const records = [{ id: 'a', puzzle: puzzleA, solution: [0, 1] }, { id: 'b', puzzle: puzzleB, solution: [0, 1] }];
  const entries = parseLibrary(records).entries;
  const legacyId = bookIdForEntries(entries);
  const first = { id: legacyId, name: 'First', records };
  const second = { id: legacyId, name: 'Second', records };
  const loaded = deserializeArchive({ v: 1, books: [first, second], currentBookId: legacyId, solved: [] });
  assert.deepEqual(
    loaded.books.map((book) => book.name),
    ['First', 'Second'],
  );
  assert.deepEqual(
    loaded.books.map((book) => book.id),
    [bookIdForEntriesAndName(entries, 'First'), bookIdForEntriesAndName(entries, 'Second')],
  );
  assert.equal(loaded.currentBookId, bookIdForEntriesAndName(entries, 'First'));

  const legacyBook: ArchiveBook = { id: legacyId, name: 'Default', entries };
  const imported = buildImportedBook(parseLibrary(records), 'Default.json', 'Fallback');
  const upserted = upsertArchiveBook([legacyBook], imported);
  assert.equal(upserted.length, 1);
  assert.equal(upserted[0].id, imported.id);
  assert.equal(upserted[0].name, 'Default');
});

test('a generated puzzle record keeps puzzle, solution, rating, level and sensible metadata', () => {
  const record = makeGeneratedRecord({
    puzzle: puzzleA,
    solution: new Int32Array([0, 1]),
    stars: 4,
    difficulty: 4.5,
    level: 4,
    number: 2,
    title: 'Generated puzzle 2',
    group: 'Generated',
  });
  assert.deepEqual(record.solution, [0, 1]);
  assert.equal(record.stars, 4);
  assert.equal(record.difficulty, 4.5);
  assert.equal(record.level, 4);
  assert.equal(record.number, '2');
  assert.equal(record.title, 'Generated puzzle 2');
  assert.equal(record.group, 'Generated');
  const entry = parseLibrary([record]).entries[0];
  assert.equal(entry.title, 'Generated puzzle 2');
  assert.equal(entry.number, '2');
  assert.equal(entry.numberValue, 2);
  assert.equal(entry.group, 'Generated');
  assert.equal(entry.difficulty, 4.5);
  assert.equal(entry.stars, 4, 'the explicit stars value is kept');
  assert.deepEqual(entry.record.puzzle, puzzleA);

  const unrated = makeGeneratedRecord({
    puzzle: puzzleA,
    solution: [0, 1],
    stars: 0,
    difficulty: undefined,
    level: null,
    number: 1,
    title: 'Generated puzzle 1',
    group: 'Generated',
  });
  assert.equal('difficulty' in unrated, false);
  assert.equal('level' in unrated, false);
  assert.equal(parseLibrary([unrated]).entries[0].difficulty, null);
});

test('a single imported record gets a fallback title only when it has none of its own', () => {
  const bare = parseLibrary({ width: 2, height: 1, clues: [], solution: [0, 1] }).entries[0];
  const saved = singleArchiveRecord(bare, 'Untitled puzzle');
  assert.equal(saved.title, 'Untitled puzzle');
  assert.equal(parseLibrary([saved]).entries[0].title, 'Untitled puzzle');
  assert.deepEqual(saved.solution, [0, 1]);

  const withId = parseLibrary([{ id: 'folder/named-by-id', puzzle: puzzleA, solution: [0, 1] }]).entries[0];
  const idRecord = singleArchiveRecord(withId, 'Untitled puzzle');
  assert.equal('title' in idRecord, false, 'the id already supplies the title');
  assert.equal(parseLibrary([idRecord]).entries[0].title, 'folder/named-by-id');

  const withTitle = parseLibrary([{ title: 'Keep me', puzzle: puzzleA, solution: [0, 1] }]).entries[0];
  assert.equal(singleArchiveRecord(withTitle, 'Untitled puzzle').title, 'Keep me');
});

test('records join a book with stable indices and deduplicate by puzzle fingerprint', () => {
  const recordA = recordFor(puzzleA, [0, 1], 'First');
  const recordB = recordFor(puzzleB, [0, 1], 'Second');
  const first = addRecordToBook([], MINE_BOOK_ID, 'My puzzles', recordA, puzzleA);
  assert.equal(first.added, true);
  assert.equal(first.book.name, 'My puzzles');
  assert.equal(first.books.length, 1);
  assert.equal(first.entry.index, 0);

  const second = addRecordToBook(first.books, MINE_BOOK_ID, 'My puzzles', recordB, puzzleB);
  assert.equal(second.added, true);
  assert.equal(second.book.entries.length, 2);
  assert.deepEqual(second.book.entries.map((entry) => entry.index), [0, 1]);
  assert.equal(second.entry.index, 1);
  assert.equal(second.entry.title, 'Second');
  assert.equal(second.book.name, 'My puzzles', 'an existing book keeps its name');

  // The same puzzle with different metadata is still the same row.
  const duplicate = addRecordToBook(second.books, MINE_BOOK_ID, 'My puzzles', recordFor(puzzleA, [0, 1], 'Other title'), puzzleA);
  assert.equal(duplicate.added, false);
  assert.equal(duplicate.book.entries.length, 2);
  assert.equal(duplicate.entry.index, 0);
  assert.equal(duplicate.entry.title, 'First');
  assert.deepEqual(duplicate.books, second.books, 'a duplicate leaves the books unchanged');

  // A different book id creates a separate card even for the same puzzle.
  const otherBook = addRecordToBook(duplicate.books, 'book:x', 'Other book', recordA, puzzleA);
  assert.equal(otherBook.added, true);
  assert.equal(otherBook.books.length, 2);
  assert.equal(otherBook.entry.index, 0);
  assert.equal(otherBook.book.name, 'Other book');
});

test('archive serialization round-trips books, current book and solved fingerprints', () => {
  const defaultBook = buildImportedBook(
    parseLibrary([{ id: 'a', puzzle: puzzleA, solution: [0, 1] }, { id: 'b', puzzle: puzzleB, solution: [0, 1] }]),
    'Default.json',
    'Fallback',
  );
  const mine = addRecordToBook([], MINE_BOOK_ID, 'My puzzles', recordFor(puzzleA, [0, 1], 'Mine'), puzzleA).book;
  const books: ArchiveBook[] = [defaultBook, mine];
  const stored = serializeArchive(books, MINE_BOOK_ID, new Set(['solved-a', 'solved-a', 'solved-b']));
  assert.equal(stored.v, ARCHIVE_VERSION);
  assert.equal(stored.currentBookId, MINE_BOOK_ID);
  assert.deepEqual(stored.solved, ['solved-a', 'solved-b']);
  assert.deepEqual(stored.books[0].records, defaultBook.entries.map((entry) => entry.record));
  assert.deepEqual(stored.books[1].records, mine.entries.map((entry) => entry.record));

  const restored = deserializeArchive(JSON.parse(JSON.stringify(stored)));
  assert.equal(restored.books.length, 2);
  assert.equal(restored.books[0].id, defaultBook.id);
  assert.equal(restored.books[0].name, 'Default');
  assert.deepEqual(restored.books[0].entries.map((entry) => entry.title), ['a', 'b']);
  assert.deepEqual(restored.books[0].entries.map((entry) => entry.index), [0, 1]);
  assert.deepEqual(restored.books[1].entries.map((entry) => entry.title), ['Mine']);
  assert.equal(restored.currentBookId, MINE_BOOK_ID);
  assert.deepEqual(restored.solved, ['solved-a', 'solved-b']);
});

test('bad stored books, books and references are skipped without losing good data', () => {
  const good = { id: 'good', name: 'Good book', records: [recordFor(puzzleA, [0, 1], 'Alpha')] };
  const badShape = { id: 'bad-shape', name: 'Bad', records: [{ hello: 'world' }] };
  const noRecords = { id: 'no-records', name: 'Missing' };
  const duplicateId = { id: 'good', name: 'Duplicate', records: [recordFor(puzzleB, [0, 1], 'Beta')] };
  const loaded = deserializeArchive({
    v: 1,
    books: [good, badShape, noRecords, duplicateId, null, 'nope'],
    currentBookId: 'missing',
    solved: ['kept', 3, null, 'kept'],
  });
  assert.deepEqual(loaded.books.map((book) => book.id), ['good']);
  assert.equal(loaded.books[0].name, 'Good book');
  assert.equal(loaded.books[0].entries[0].title, 'Alpha');
  assert.equal(loaded.currentBookId, null);
  assert.deepEqual(loaded.solved, ['kept']);

  assert.deepEqual(deserializeArchive(null), { books: [], currentBookId: null, solved: [] });
  assert.deepEqual(deserializeArchive('nope'), { books: [], currentBookId: null, solved: [] });
  assert.deepEqual(deserializeArchive({ books: 'not-a-list', currentBookId: 7, solved: 'no' }), {
    books: [],
    currentBookId: null,
    solved: [],
  });
});
