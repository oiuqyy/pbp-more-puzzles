/**
 * Puzzle-library import. A library file is deliberately accepted in several
 * shapes:
 *
 *   [ { id, title?, name?, number?, group?, stars?, difficulty?, puzzle, solution?/labels? }, ... ]
 *   { name?, puzzles: [ ... ] }
 *   a single record or a bare puzzle object
 *
 * Metadata is normalised for browsing. Nothing is invented: a record without
 * a usable rating is "unrated" (`difficulty: null`) rather than one star.
 */
import type { Puzzle } from '../engine/types.ts';

export type LibrarySort = 'title' | 'number' | 'difficulty';
export type LibraryGrouping = 'none' | 'group' | 'difficulty' | 'directory';
export type LibraryDirection = 'asc' | 'desc';

export interface LibraryEntry {
  /** Position in the source file; stable across sorting and grouping. */
  index: number;
  /** Original record shape accepted by the puzzle loader (`puzzle`, `solution`). */
  record: Record<string, unknown>;
  puzzle: Puzzle;
  solution: number[];
  id: string;
  title: string;
  number: string;
  numberValue: number | null;
  group: string;
  /** Effective rating: `difficulty`, else `stars`; `null` when neither is valid. */
  difficulty: number | null;
  /** Star count for the loaded puzzle (0 when unrated; never used as difficulty). */
  stars: number;
}

export interface LibraryDocument {
  /** Name from a `{ name, puzzles }` wrapper, or ''. */
  name: string;
  entries: LibraryEntry[];
}

export interface LibrarySection {
  key: string;
  /** Group name when grouping by category; null for the ungrouped bucket or other modes. */
  group: string | null;
  /** Difficulty when grouping by difficulty; null for the unrated bucket or other modes. */
  difficulty: number | null;
  entries: LibraryEntry[];
}

/**
 * One folder of the directory view. The tree is built from entry ids (the
 * folder path of the source file), never from the explicit `group` metadata.
 */
export interface LibraryDirectoryNode {
  /** Folder name; '' for the synthetic root. */
  name: string;
  /** Folder path from the root, joined with '/'; '' for the root. */
  path: string;
  /** 0 for the root, 1 for top-level folders, and so on. */
  depth: number;
  /** Subfolders in natural order (folders always come before loose files). */
  folders: LibraryDirectoryNode[];
  /** File rows directly in this folder, in the order they were given. */
  entries: LibraryEntry[];
}

/** Whether a library row is the preview selection, the puzzle being played and/or permanently solved. */
export interface LibraryRowFlags {
  selected: boolean;
  active: boolean;
  solved: boolean;
}

export type LibraryErrorCode = 'empty' | 'shape' | 'entry' | 'puzzle' | 'solution';

export class LibraryError extends Error {
  readonly code: LibraryErrorCode;
  /** 0-based entry index, or null when the error is about the whole file. */
  readonly index: number | null;

  constructor(code: LibraryErrorCode, index: number | null = null) {
    super(index === null ? code : `${code} at entry ${index + 1}`);
    this.name = 'LibraryError';
    this.code = code;
    this.index = index;
  }
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse a real, finite, positive rating. Strings of digits are accepted; anything else is not. */
export function validRating(value: unknown): number | null {
  let n: number;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value.trim());
  else return null;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Text for a metadata field: non-empty strings, or finite numbers as strings. */
export function asText(value: unknown): string | null {
  if (typeof value === 'string') {
    const s = value.trim();
    return s ? s : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function isIntegerLike(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim());
    if (Number.isInteger(n)) return n;
  }
  return null;
}

function isPuzzle(value: unknown): value is Puzzle {
  if (!isObject(value)) return false;
  const { width, height, clues } = value;
  return Number.isInteger(width) && (width as number) > 0 && Number.isInteger(height) && (height as number) > 0 && Array.isArray(clues);
}

function basename(id: string): string {
  const cut = Math.max(id.lastIndexOf('/'), id.lastIndexOf('\\'));
  return cut >= 0 ? id.slice(cut + 1) : id;
}

function dirname(id: string): string {
  const cut = Math.max(id.lastIndexOf('/'), id.lastIndexOf('\\'));
  return cut >= 0 ? id.slice(0, cut).trim() : '';
}

/** Numeric value of a label such as "0008", "A-12" or "1065"; null when it has no number. */
function numericValue(text: string): number | null {
  const m = text.replace(/,/g, '').match(/\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

/**
 * The puzzle number carried by a file name: a leading digit run when there is
 * one ("0008", "1152v1" → 1152), else the trailing digit run ("puzzle-42" → 42).
 */
function numberPart(text: string): string {
  const m = text.match(/^\d+/) ?? text.match(/(\d+)(?!.*\d)/);
  return m ? m[0] : '';
}

function pickSolution(record: Record<string, unknown>, cells: number): number[] | null {
  for (const key of ['solution', 'labels']) {
    const raw = record[key];
    if (!Array.isArray(raw) || raw.length !== cells) continue;
    const nums = raw.map(isIntegerLike);
    if (nums.every((n): n is number => n !== null)) return nums;
  }
  return null;
}

function normalizeEntry(item: unknown, index: number): LibraryEntry {
  if (!isObject(item)) throw new LibraryError('entry', index);
  let record: Record<string, unknown>;
  let puzzle: unknown;
  if ('puzzle' in item) {
    record = item;
    puzzle = item.puzzle;
  } else if (isPuzzle(item)) {
    // A bare puzzle object is a one-puzzle record. Keep its metadata fields and
    // give the loader a `puzzle` property without creating a self-reference.
    puzzle = item;
    record = { ...item, puzzle: item };
  } else {
    throw new LibraryError('puzzle', index);
  }
  if (!isPuzzle(puzzle)) throw new LibraryError('puzzle', index);

  const solution = pickSolution(record, puzzle.width * puzzle.height);
  if (!solution) throw new LibraryError('solution', index);
  // Normalise numeric-string solutions and the `labels` alias once, so both the
  // preview and the existing loader see a `solution`.
  record = { ...record, solution };

  const id = asText(item.id) ?? '';
  const explicitTitle = asText(item.title) ?? asText(item.name);
  const explicitNumber = asText(item.number);
  const explicitGroup = asText(item.group);
  const file = basename(id);
  const fromFile = numberPart(file);
  const number = explicitNumber ?? (fromFile || file);
  const d = validRating(item.difficulty) ?? validRating(item.stars);
  const s = validRating(item.stars);
  const starsRaw = s ?? d;

  return {
    index,
    record,
    puzzle,
    solution,
    id,
    title: explicitTitle ?? (id || `#${index + 1}`),
    number,
    numberValue: numericValue(number),
    group: explicitGroup ?? dirname(id),
    difficulty: d,
    stars: starsRaw === null ? 0 : Math.max(1, Math.min(7, Math.round(starsRaw))),
  };
}

/** Accept a library file's JSON value and normalise it for the browser. */
export function parseLibrary(raw: unknown): LibraryDocument {
  let name = '';
  let items: unknown[];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (isObject(raw) && Array.isArray(raw.puzzles)) {
    items = raw.puzzles;
    name = asText(raw.name) ?? '';
  } else if (isObject(raw) && ('puzzle' in raw || isPuzzle(raw))) {
    items = [raw];
  } else {
    throw new LibraryError('shape');
  }
  if (!items.length) throw new LibraryError('empty');
  return { name, entries: items.map((item, index) => normalizeEntry(item, index)) };
}

function compareMissingLast(
  a: number | string | null,
  b: number | string | null,
  direction: LibraryDirection,
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1; // unrated / no number stays at the end in both directions
  if (b === null) return -1;
  const sign = direction === 'desc' ? -1 : 1;
  if (typeof a === 'number' && typeof b === 'number') return (a - b) * sign;
  return collator.compare(String(a), String(b)) * sign;
}

export function sortEntries(entries: readonly LibraryEntry[], sort: LibrarySort, direction: LibraryDirection): LibraryEntry[] {
  return [...entries].sort((a, b) => {
    let c: number;
    if (sort === 'title') {
      c = compareMissingLast(a.title, b.title, direction);
    } else if (sort === 'number') {
      c = compareMissingLast(a.numberValue, b.numberValue, direction);
    } else {
      c = compareMissingLast(a.difficulty, b.difficulty, direction);
    }
    return c || a.index - b.index;
  });
}

/** Split already-sorted entries into sections. Section order is fixed and predictable. */
export function groupEntries(entries: readonly LibraryEntry[], grouping: Exclude<LibraryGrouping, 'directory'>): LibrarySection[] {
  if (!entries.length) return [];
  if (grouping === 'none') return [{ key: 'all', group: null, difficulty: null, entries: [...entries] }];

  if (grouping === 'difficulty') {
    const buckets = new Map<string, { difficulty: number | null; entries: LibraryEntry[] }>();
    for (const entry of entries) {
      const key = entry.difficulty === null ? 'unrated' : String(entry.difficulty);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { difficulty: entry.difficulty, entries: [] };
        buckets.set(key, bucket);
      }
      bucket.entries.push(entry);
    }
    return [...buckets.values()]
      .sort((a, b) => {
        if (a.difficulty === null && b.difficulty === null) return 0;
        if (a.difficulty === null) return 1;
        if (b.difficulty === null) return -1;
        return a.difficulty - b.difficulty;
      })
      .map((bucket) => ({
        key: bucket.difficulty === null ? 'difficulty:unrated' : `difficulty:${bucket.difficulty}`,
        group: null,
        difficulty: bucket.difficulty,
        entries: bucket.entries,
      }));
  }

  const buckets = new Map<string, LibraryEntry[]>();
  for (const entry of entries) {
    const list = buckets.get(entry.group);
    if (list) list.push(entry);
    else buckets.set(entry.group, [entry]);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => {
      if (a === '' && b === '') return 0;
      if (a === '') return 1;
      if (b === '') return -1;
      return collator.compare(a, b);
    })
    .map(([group, list]) => ({
      key: `group:${group}`,
      group,
      difficulty: null,
      entries: list,
    }));
}

/**
 * Folder segments of an entry id: every part of the path except the file name.
 * `/` and `\` both separate folders; a trailing separator means the whole id
 * names a folder. Ids without a folder yield no segments (loose files).
 */
export function directoryParts(id: string): string[] {
  const trimmed = id.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return [];
  return /[\\/]$/.test(trimmed) ? parts : parts.slice(0, -1);
}

/**
 * Folder keys (root-to-leaf folder paths) that must be open for the row of
 * `id` to be visible, e.g. `['Zone1', 'Zone1/10-same-shape-no-touch']`.
 */
export function directoryAncestors(id: string): string[] {
  const keys: string[] = [];
  let path = '';
  for (const part of directoryParts(id)) {
    path = path ? `${path}/${part}` : part;
    keys.push(path);
  }
  return keys;
}

function sortFolders(node: LibraryDirectoryNode): void {
  node.folders.sort((a, b) => collator.compare(a.name, b.name));
  for (const child of node.folders) sortFolders(child);
}

/**
 * Build the nested directory tree from ids. Entries keep the order they are
 * given in (so callers sort first); siblings folders are ordered naturally.
 */
export function buildDirectoryTree(entries: readonly LibraryEntry[]): LibraryDirectoryNode {
  const root: LibraryDirectoryNode = { name: '', path: '', depth: 0, folders: [], entries: [] };
  const byPath = new Map<string, LibraryDirectoryNode>([['', root]]);
  for (const entry of entries) {
    let parent = root;
    let path = '';
    for (const part of directoryParts(entry.id)) {
      path = path ? `${path}/${part}` : part;
      let node = byPath.get(path);
      if (!node) {
        node = { name: part, path, depth: parent.depth + 1, folders: [], entries: [] };
        byPath.set(path, node);
        parent.folders.push(node);
      }
      parent = node;
    }
    parent.entries.push(entry);
  }
  sortFolders(root);
  return root;
}

/**
 * Which row styles apply: the preview selection, the puzzle being played and
 * the permanent solved mark. Solved is passed per entry (not per index) so it
 * follows the puzzle, not its position in the current book.
 */
export function libraryRowFlags(
  index: number,
  selectedIndex: number | null,
  activeIndex: number | null,
  solved = false,
): LibraryRowFlags {
  return {
    selected: selectedIndex !== null && index === selectedIndex,
    active: activeIndex !== null && index === activeIndex,
    solved,
  };
}
