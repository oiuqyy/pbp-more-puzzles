/**
 * Pure archive helpers: books, the "My puzzles" book, generated/single record
 * shapes and the plain JSON form persisted by storage.ts. No DOM or browser
 * storage here, so everything in this module is unit-testable under Node.
 */
import type { Puzzle } from '../engine/types.ts';
import { asText, parseLibrary, type LibraryDocument, type LibraryEntry } from './library.ts';
import { hashString, puzzleFingerprint } from './puzzleId.ts';

/** Version of the persisted archive payload. */
export const ARCHIVE_VERSION = 1;

/** Book id reserved for generated and singly imported puzzles. */
export const MINE_BOOK_ID = 'mine';

/** A book in memory: its puzzles have been parsed by `parseLibrary`. */
export interface ArchiveBook {
  id: string;
  name: string;
  entries: LibraryEntry[];
}

/** Plain, structured-clone friendly form of one book (records are JSON data). */
export interface StoredBook {
  id: string;
  name: string;
  records: unknown[];
}

/** Plain form of the whole archive, as written to IndexedDB. */
export interface StoredArchive {
  v: typeof ARCHIVE_VERSION;
  books: StoredBook[];
  currentBookId: string | null;
  solved: string[];
}

/** Validated archive after loading (bad books are left out). */
export interface LoadedArchive {
  books: ArchiveBook[];
  currentBookId: string | null;
  solved: string[];
}

/** Content id of a library: same set of puzzles (in any order) = same content. */
export function bookIdForEntries(entries: readonly LibraryEntry[]): string {
  const fingerprints = entries.map((entry) => puzzleFingerprint(entry.puzzle)).sort();
  return `book:${hashString(fingerprints.join('|'))}`;
}

/** Names differing only in surrounding whitespace count as the same name. */
function normalizeBookName(name: string): string {
  return name.trim();
}

/**
 * Id of a named library. The name is part of the id, so two differently named
 * libraries with the same puzzles are separate cards; re-importing the same
 * name and content resolves to the same card and updates it in place.
 */
export function bookIdForEntriesAndName(entries: readonly LibraryEntry[], name: string): string {
  return `book:${hashString(`${bookIdForEntries(entries)}\u0000${normalizeBookName(name)}`)}`;
}

/** Base name of an imported library file without its `.json` suffix. */
export function libraryNameFromFile(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/, '').trim();
  return base.replace(/\.json$/i, '').trim();
}

/**
 * Name and content id of an imported library. A wrapper's own `name` wins;
 * otherwise the file name (without `.json`); otherwise the localized fallback.
 */
export function buildImportedBook(doc: LibraryDocument, fileName: string, fallbackName: string): ArchiveBook {
  const name = doc.name.trim() || libraryNameFromFile(fileName) || fallbackName;
  return { id: bookIdForEntriesAndName(doc.entries, name), name, entries: doc.entries };
}

/**
 * Add a new book, or replace the existing card with the same id. A legacy card
 * still keyed by content alone (and carrying the same name) is matched too, so
 * upgrading does not turn re-imports into duplicates; the incoming id wins.
 */
export function upsertArchiveBook(books: readonly ArchiveBook[], book: ArchiveBook): ArchiveBook[] {
  let at = books.findIndex((candidate) => candidate.id === book.id);
  if (at < 0) {
    at = books.findIndex(
      (candidate) =>
        candidate.id !== MINE_BOOK_ID &&
        candidate.id === bookIdForEntries(candidate.entries) &&
        normalizeBookName(candidate.name) === normalizeBookName(book.name),
    );
  }
  if (at < 0) return [...books, book];
  const next = [...books];
  next[at] = book;
  return next;
}

export interface GeneratedRecordInput {
  puzzle: Puzzle;
  solution: ArrayLike<number>;
  stars: number;
  difficulty?: number;
  /** 1..7 background level, kept alongside the rating. */
  level?: number | null;
  /** 1-based position in "My puzzles", also used in the title. */
  number: number;
  title: string;
  group: string;
}

/** Record saved for a puzzle made by the generator. */
export function makeGeneratedRecord(input: GeneratedRecordInput): Record<string, unknown> {
  const record: Record<string, unknown> = {
    puzzle: input.puzzle,
    solution: Array.from(input.solution),
    stars: input.stars,
    title: input.title,
    number: String(input.number),
    group: input.group,
  };
  if (typeof input.difficulty === 'number' && Number.isFinite(input.difficulty)) record.difficulty = input.difficulty;
  if (typeof input.level === 'number' && Number.isFinite(input.level)) record.level = input.level;
  return record;
}

/**
 * Record saved for a single puzzle imported through "Import puzzle". The
 * record's own title/name (or its id as title) is kept; only a record with no
 * usable name at all gets the localized fallback title.
 */
export function singleArchiveRecord(entry: LibraryEntry, fallbackTitle: string): Record<string, unknown> {
  const record = { ...entry.record };
  if (!asText(record.title) && !asText(record.name) && !asText(record.id)) record.title = fallbackTitle;
  return record;
}

export interface AddRecordResult {
  books: ArchiveBook[];
  book: ArchiveBook;
  entry: LibraryEntry;
  /** False when a puzzle with the same fingerprint was already in the book. */
  added: boolean;
}

/**
 * Add one record to a book (creating the book when absent), deduplicating by
 * puzzle fingerprint. Existing entries keep their indices; a new entry becomes
 * the last index. Additions re-parse the book's records so every entry index
 * stays correct.
 */
export function addRecordToBook(
  books: readonly ArchiveBook[],
  bookId: string,
  bookName: string,
  record: Record<string, unknown>,
  puzzle: Puzzle,
): AddRecordResult {
  const fingerprint = puzzleFingerprint(puzzle);
  const existing = books.find((book) => book.id === bookId);
  if (existing) {
    const duplicate = existing.entries.find((entry) => puzzleFingerprint(entry.puzzle) === fingerprint);
    if (duplicate) return { books: [...books], book: existing, entry: duplicate, added: false };
    const doc = parseLibrary([...existing.entries.map((entry) => entry.record), record]);
    const book: ArchiveBook = { id: existing.id, name: existing.name, entries: doc.entries };
    return {
      books: books.map((candidate) => (candidate.id === bookId ? book : candidate)),
      book,
      entry: doc.entries[doc.entries.length - 1],
      added: true,
    };
  }
  const doc = parseLibrary([record]);
  const book: ArchiveBook = { id: bookId, name: bookName, entries: doc.entries };
  return { books: [...books, book], book, entry: doc.entries[0], added: true };
}

/** Plain JSON form persisted by storage.ts. */
export function serializeArchive(
  books: readonly ArchiveBook[],
  currentBookId: string | null,
  solved: Iterable<string>,
): StoredArchive {
  return {
    v: ARCHIVE_VERSION,
    books: books.map((book) => ({
      id: book.id,
      name: book.name,
      records: book.entries.map((entry) => entry.record),
    })),
    currentBookId,
    solved: [...new Set(solved)],
  };
}

/**
 * Validate a stored archive. Books are parsed with `parseLibrary`; a malformed
 * book is skipped without discarding the others. A current book that no longer
 * exists becomes null and non-string solved ids are dropped.
 */
export function deserializeArchive(raw: unknown): LoadedArchive {
  const empty: LoadedArchive = { books: [], currentBookId: null, solved: [] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty;
  const obj = raw as Record<string, unknown>;
  const books: ArchiveBook[] = [];
  const seen = new Set<string>();
  const idMap = new Map<string, string>();
  if (Array.isArray(obj.books)) {
    for (const item of obj.books) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const stored = item as Record<string, unknown>;
      const storedId = typeof stored.id === 'string' ? stored.id.trim() : '';
      if (!storedId || !Array.isArray(stored.records)) continue;
      try {
        const doc = parseLibrary(stored.records);
        const name = typeof stored.name === 'string' ? stored.name : '';
        // Older archives keyed an imported book by content alone. Re-key such
        // cards by content + name so same-puzzle libraries under different
        // names can coexist; ids already in the newer form stay untouched.
        const id =
          storedId !== MINE_BOOK_ID && storedId === bookIdForEntries(doc.entries)
            ? bookIdForEntriesAndName(doc.entries, name)
            : storedId;
        if (seen.has(id)) continue;
        seen.add(id);
        books.push({ id, name, entries: doc.entries });
        if (!idMap.has(storedId)) idMap.set(storedId, id);
      } catch {
        // A corrupt book is skipped; the rest of the shelf still loads.
      }
    }
  }
  const solved = Array.isArray(obj.solved)
    ? [...new Set(obj.solved.filter((value): value is string => typeof value === 'string'))]
    : [];
  const wantedRaw = typeof obj.currentBookId === 'string' ? obj.currentBookId : null;
  const wanted = wantedRaw !== null ? idMap.get(wantedRaw) ?? wantedRaw : null;
  const currentBookId = wanted !== null && books.some((book) => book.id === wanted) ? wanted : null;
  return { books, currentBookId, solved };
}
