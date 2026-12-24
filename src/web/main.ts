import { createEngine, verify } from '../engine/engine.ts';
import { shapeName } from '../engine/shape.ts';
import { RULE_KINDS, type Puzzle, type RuleKind } from '../engine/types.ts';
import { ruleConflict, type GenerateOptions } from '../engine/generator/generate.ts';
import { checkCompletion, findViolations, nextHint } from './analysis.ts';
import { Board, shapeIcon, solutionView } from './board.ts';
import { PlayerState, WALL } from './model.ts';
import type { WorkerIn, WorkerOut } from './worker.ts';
import { M, applyStatic, lang, nextLang, setLang } from './i18n.ts';
import {
  LibraryError,
  buildDirectoryTree,
  directoryAncestors,
  groupEntries,
  libraryRowFlags,
  parseLibrary,
  sortEntries,
  validRating,
  type LibraryDirectoryNode,
  type LibraryDocument,
  type LibraryDirection,
  type LibraryEntry,
  type LibraryGrouping,
  type LibrarySort,
} from './library.ts';
import { difficultyLevel, recordLevel, type DifficultyLevel } from './difficulty.ts';

applyStatic();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const form = $<HTMLFormElement>('gen-form');
const genBtn = $<HTMLButtonElement>('generate');
const genStatus = $('gen-status');
const info = $('info');
const starsEl = $('stars');
const rulesInfo = $('rules-info');
const statusEl = $('status');
const doneEl = $('done');
const errorMode = $<HTMLSelectElement>('error-mode');
const goalDialog = $<HTMLDialogElement>('goal-dialog');
const goalArea = $('goal-area');
const goalBar = $('goal-bar');
const coach = $('coach');
const revealDialog = $<HTMLDialogElement>('reveal-dialog');
const revealBtn = $<HTMLButtonElement>('reveal');
const warnDialog = $<HTMLDialogElement>('warn-dialog');
const libraryDialog = $<HTMLDialogElement>('library-dialog');
const boardWrap = $('board-wrap');

/**
 * Tint the stone wall behind the window for a rated puzzle. Without a valid
 * difficulty (1..7) the attribute is removed and the CSS default gray shows.
 */
function setDifficultyBackground(level: DifficultyLevel | null): void {
  if (level === null) delete boardWrap.dataset.difficulty;
  else boardWrap.dataset.difficulty = String(level);
}

/** A warning the user has to see: shown as a modal, not a status line. */
function warn(text: string, title = M.warnTitle): void {
  $('warn-title').textContent = title;
  $('warn-text').textContent = text;
  warnDialog.showModal();
}
$('warn-close').addEventListener('click', () => warnDialog.close());
$('lang').addEventListener('click', () => setLang(nextLang(lang)));

interface Current {
  puzzle: Puzzle;
  solution: Int32Array;
  engine: ReturnType<typeof createEngine>;
  ps: PlayerState;
  key: string;
}
let current: Current | null = null;
let worker: Worker | null = null;

const board = new Board($<HTMLCanvasElement>('board'), {
  onChange: () => onChange(),
  onArea: (info) => {
    if (info) setStatus(M.areaOf(info.count));
    else refreshStatus();
  },
});

// -- options / URL -------------------------------------------------------------

function readOptions(): GenerateOptions {
  const num = (id: string) => Number($<HTMLInputElement>(id).value);
  const rules = [...form.querySelectorAll<HTMLInputElement>('#rules input:checked')].map((i) => i.value as RuleKind);
  const seedText = $<HTMLInputElement>('seed').value.trim();
  return {
    width: num('w'),
    height: num('h'),
    rules,
    stars: [num('starLo'), num('starHi')],
    seed: seedText ? Number(seedText) >>> 0 : undefined,
    mask: $<HTMLInputElement>('mask').checked ? 'symmetric' : 'rect',
    walls: $<HTMLInputElement>('walls').checked,
    roseSymbols: Math.min(4, Math.max(1, num('rose') || 2)),
    attempts: 300,
  };
}

function writeOptions(o: GenerateOptions): void {
  $<HTMLInputElement>('w').value = String(o.width);
  $<HTMLInputElement>('h').value = String(o.height);
  $<HTMLInputElement>('starLo').value = String(o.stars?.[0] ?? 1);
  $<HTMLInputElement>('starHi').value = String(o.stars?.[1] ?? 7);
  $<HTMLInputElement>('mask').checked = o.mask === 'symmetric';
  $<HTMLInputElement>('walls').checked = !!o.walls;
  $<HTMLInputElement>('rose').value = String(o.roseSymbols ?? 2);
  for (const i of form.querySelectorAll<HTMLInputElement>('#rules input')) i.checked = o.rules.includes(i.value as RuleKind);
  $('rose-row').hidden = !o.rules.includes('rose');
}

function optionsToHash(o: GenerateOptions): string {
  const q = new URLSearchParams({
    w: String(o.width),
    h: String(o.height),
    rules: o.rules.join(','),
    stars: `${o.stars?.[0] ?? 1}-${o.stars?.[1] ?? 7}`,
    mask: o.mask === 'symmetric' ? '1' : '0',
    walls: o.walls ? '1' : '0',
    rose: String(o.roseSymbols ?? 2),
    seed: String(o.seed ?? ''),
  });
  // region size is chosen by the generator; kept in the link only when set explicitly (older links)
  if (o.minSize !== undefined) q.set('min', String(o.minSize));
  if (o.maxSize !== undefined) q.set('max', String(o.maxSize));
  return `#${q}`;
}

function optionsFromHash(): GenerateOptions | null {
  if (!location.hash || location.hash.length < 2) return null;
  const q = new URLSearchParams(location.hash.slice(1));
  const rules = (q.get('rules') ?? '').split(',').filter((r): r is RuleKind => RULE_KINDS.includes(r as RuleKind));
  if (!rules.length || !q.get('seed')) return null;
  const [lo, hi] = (q.get('stars') ?? '1-7').split('-').map(Number);
  return {
    width: Number(q.get('w') ?? 6),
    height: Number(q.get('h') ?? 6),
    rules,
    stars: [lo, hi ?? lo],
    mask: q.get('mask') === '1' ? 'symmetric' : 'rect',
    walls: q.get('walls') === '1',
    roseSymbols: Number(q.get('rose') ?? 2),
    seed: Number(q.get('seed')),
    attempts: 300,
    ...(q.has('min') ? { minSize: Number(q.get('min')) } : {}),
    ...(q.has('max') ? { maxSize: Number(q.get('max')) } : {}),
  };
}

// -- generation ------------------------------------------------------------------

function startGenerate(opts: GenerateOptions, scrollUp = false): void {
  if (worker) worker.terminate();
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  genBtn.disabled = true;
  genStatus.textContent = M.generating;
  const t0 = Date.now();
  worker.onmessage = (ev: MessageEvent<WorkerOut>) => {
    const m = ev.data;
    if (m.type === 'progress') {
      genStatus.textContent = M.generatingAttempt(m.attempt);
      return;
    }
    genBtn.disabled = false;
    if (m.type === 'none') {
      genStatus.textContent = '';
      warn(M.warnNoPuzzle);
      return;
    }
    genStatus.textContent = M.generatedIn(((Date.now() - t0) / 1000).toFixed(1), m.seed);
    const shared = { ...opts, seed: m.seed };
    history.replaceState(null, '', optionsToHash(shared));
    const level = difficultyLevel(m.analysis.stars);
    loadPuzzle(m.puzzle, Int32Array.from(m.solution), m.analysis.stars, m.analysis.difficulty, level);
    // asked for from the form at the bottom of a phone screen: bring the new window into view
    if (scrollUp) window.scrollTo({ top: 0, behavior: 'smooth' });
    saveLast({ puzzle: m.puzzle, solution: m.solution, stars: m.analysis.stars, difficulty: m.analysis.difficulty, level, hash: location.hash });
    // The requested difficulty was not reached: say so instead of passing the
    // closest miss off as what was asked for.
    const [lo, hi] = opts.stars ?? [1, 7];
    if (m.missed) warn(M.warnStarsMissed(lo, hi, m.analysis.stars), M.warnStarsMissedTitle);
  };
  worker.onerror = (e) => {
    genBtn.disabled = false;
    genStatus.textContent = M.error(e.message);
  };
  worker.postMessage({ type: 'generate', opts } satisfies WorkerIn);
}

// -- persistence -----------------------------------------------------------------

interface LastPuzzle {
  puzzle: Puzzle;
  solution: number[];
  stars: number;
  difficulty?: number;
  /** valid 1..7 rating for the background; absent in saves made before backgrounds existed */
  level?: number | null;
  hash: string;
}

function saveLast(l: LastPuzzle): void {
  try {
    localStorage.setItem('pbp:last', JSON.stringify(l));
  } catch {
    /* ignore */
  }
}

function loadLast(): LastPuzzle | null {
  try {
    const t = localStorage.getItem('pbp:last');
    return t ? (JSON.parse(t) as LastPuzzle) : null;
  } catch {
    return null;
  }
}

/**
 * Background level of a saved puzzle. New saves store it explicitly. Older
 * saves only have `stars`, which the imported-record loader defaulted to 1, so
 * trust those stars only when the saved hash proves it was generated (has a seed).
 */
function savedLevel(last: LastPuzzle): DifficultyLevel | null {
  if ('level' in last) return difficultyLevel(last.level);
  return /[?&]seed=/.test(last.hash) ? difficultyLevel(last.stars) : null;
}

function puzzleKey(p: Puzzle): string {
  const s = JSON.stringify(p);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `pbp:marks:${(h >>> 0).toString(36)}`;
}

function saveMarks(): void {
  if (!current) return;
  try {
    localStorage.setItem(current.key, current.ps.serialize());
  } catch {
    /* ignore */
  }
}

// -- puzzle screen ----------------------------------------------------------------

function loadPuzzle(p: Puzzle, solution: Int32Array, stars: number, difficulty: number | undefined, level: DifficultyLevel | null = null): void {
  const ps = new PlayerState(p);
  const key = puzzleKey(p);
  try {
    const saved = localStorage.getItem(key);
    if (saved) ps.deserialize(saved);
  } catch {
    /* ignore */
  }
  current = { puzzle: p, solution, engine: createEngine(p), ps, key };
  // Any puzzle load leaves the library: only a library row's play button marks
  // an entry active again right after this call.
  libraryActiveIndex = null;
  board.eraser = false;
  setDifficultyBackground(level);
  board.setPuzzle(p, ps);
  resetHint();
  revealBtn.textContent = M.reveal;
  info.hidden = false;
  const starText = '★'.repeat(stars) + '☆'.repeat(7 - stars);
  starsEl.textContent = starText;
  starsEl.title = difficulty === undefined ? M.unrated : M.difficultyLabel(String(stars), String(difficulty));
  $('goal-stars').textContent = difficulty === undefined ? M.unrated : M.difficultyLabel(starText, String(difficulty));
  rulesInfo.replaceChildren();
  const add = (name: string, text: string, extra?: HTMLElement[]) => {
    const div = document.createElement('div');
    div.className = 'rule';
    const b = document.createElement('b');
    b.textContent = name;
    div.append(b, text, ...(extra ?? []));
    rulesInfo.append(div);
  };
  const kinds = new Set(p.clues.map((c) => c.type));
  if (p.walls?.length) add(M.rule.fixedWalls, M.desc.fixedWalls);
  if (kinds.has('areaNumber')) add(M.rule.areaNumber, M.desc.areaNumber);
  for (const c of p.clues) {
    if (c.type === 'range') {
      const lo = c.min;
      const hi = c.max;
      if (lo !== undefined && hi !== undefined && lo === hi) add(M.rule.precision, M.desc.precision(lo));
      else add(M.rule.range, M.desc.range(lo, hi));
    } else if (c.type === 'shapeBank') {
      const icons = c.shapes.map((k) => {
        const el = shapeIcon(k);
        el.title = shapeName(k);
        return el;
      });
      add(M.rule.shapeBank, M.desc.shapeBank, icons);
    } else if (c.type === 'rose') {
      add(M.rule.rose, M.desc.rose(['○', '△', '□', '☆'].slice(0, c.symbolCount).join(' ')));
    } else if (c.type === 'sizeSeparation') {
      add(M.rule.sizeSeparation, M.desc.sizeSeparation);
    } else if (c.type === 'solitude') {
      add(M.rule.solitude, M.desc.solitude);
    } else if (c.type === 'boxy') {
      add(M.rule.boxy, M.desc.boxy);
    } else if (c.type === 'nonBoxy') {
      add(M.rule.nonBoxy, M.desc.nonBoxy);
    } else if (c.type === 'mingle') {
      add(M.rule.mingle, M.desc.mingle);
    } else if (c.type === 'match') {
      add(M.rule.match, M.desc.match);
    } else if (c.type === 'mismatch') {
      add(M.rule.mismatch, M.desc.mismatch);
    } else if (c.type === 'bricky') {
      add(M.rule.bricky, M.desc.bricky);
    } else if (c.type === 'loopy') {
      add(M.rule.loopy, M.desc.loopy);
    }
  }
  if (kinds.has('polyomino')) add(M.rule.polyomino, M.desc.polyomino);
  if (kinds.has('gemini')) add(M.rule.gemini, M.desc.gemini);
  if (kinds.has('delta')) add(M.rule.delta, M.desc.delta);
  if (kinds.has('inequality')) add(M.rule.inequality, M.desc.inequality);
  if (kinds.has('difference')) add(M.rule.difference, M.desc.difference);
  if (kinds.has('palisade')) add(M.rule.palisade, M.desc.palisade);
  if (kinds.has('watchtower')) add(M.rule.watchtower, M.desc.watchtower);
  if (kinds.has('compass')) add(M.rule.compass, M.desc.compass);
  buildGoalBar(p, stars);
  refreshStatus();
  updateButtons();
  if (!coachSeen()) showCoach();
}

/** The goal strip: one short chip per rule so the goal is in view without opening the dialog. */
function buildGoalBar(p: Puzzle, stars: number): void {
  goalBar.replaceChildren();
  const chip = (text: string, extra?: HTMLElement[], cls = ''): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `chip ${cls}`.trim();
    b.title = M.chip.open;
    b.append(text, ...(extra ?? []));
    b.addEventListener('click', openGoal);
    goalBar.append(b);
    return b;
  };
  chip(stars ? '★'.repeat(stars) + '☆'.repeat(7 - stars) : M.unrated, [], 'stars');
  // one chip per rule kind, in a fixed order (area first, then shapes, then relations)
  const specs = new Map<string, () => void>();
  for (const c of p.clues) {
    if (c.type === 'areaNumber') specs.set('areaNumber', () => chip(M.chip.areaNumber));
    else if (c.type === 'range') {
      const { min, max } = c;
      specs.set('range', () => chip(min !== undefined && min === max ? M.chip.precision(min) : M.chip.range(min, max)));
    } else if (c.type === 'shapeBank') specs.set('shapeBank', () => chip(M.chip.shapeBank, c.shapes.map((k) => shapeIcon(k, 5, '#f3eee6'))));
    else if (c.type === 'rose') specs.set('rose', () => chip(M.chip.rose(['○', '△', '□', '☆'].slice(0, c.symbolCount).join(''))));
    else if (c.type === 'polyomino') specs.set('polyomino', () => chip(M.chip.polyomino));
    else if (c.type === 'gemini') specs.set('gemini', () => chip(M.chip.gemini));
    else if (c.type === 'delta') specs.set('delta', () => chip(M.chip.delta));
    else if (c.type === 'sizeSeparation') specs.set('sizeSeparation', () => chip(M.chip.sizeSeparation));
    else if (c.type === 'solitude') specs.set('solitude', () => chip(M.chip.solitude));
    else if (c.type === 'boxy') specs.set('boxy', () => chip(M.chip.boxy));
    else if (c.type === 'nonBoxy') specs.set('nonBoxy', () => chip(M.chip.nonBoxy));
    else if (c.type === 'inequality') specs.set('inequality', () => chip(M.chip.inequality));
    else if (c.type === 'difference') specs.set('difference', () => chip(M.chip.difference));
    else if (c.type === 'mingle') specs.set('mingle', () => chip(M.chip.mingle));
    else if (c.type === 'match') specs.set('match', () => chip(M.chip.match));
    else if (c.type === 'mismatch') specs.set('mismatch', () => chip(M.chip.mismatch));
    else if (c.type === 'palisade') specs.set('palisade', () => chip(M.chip.palisade));
    else if (c.type === 'bricky') specs.set('bricky', () => chip(M.chip.bricky));
    else if (c.type === 'loopy') specs.set('loopy', () => chip(M.chip.loopy));
    else if (c.type === 'watchtower') specs.set('watchtower', () => chip(M.chip.watchtower));
    else if (c.type === 'compass') specs.set('compass', () => chip(M.chip.compass));
  }
  for (const k of ['areaNumber', 'range', 'shapeBank', 'rose', 'solitude', 'polyomino', 'boxy', 'nonBoxy', 'gemini', 'delta', 'inequality', 'difference', 'mingle', 'match', 'mismatch', 'palisade', 'watchtower', 'compass', 'bricky', 'loopy', 'sizeSeparation']) specs.get(k)?.();
  chip('?', [], 'info').setAttribute('aria-label', M.chip.open);
  goalArea.hidden = false;
  board.layout();
}

function openGoal(): void {
  if (!current) return;
  dismissCoach();
  goalDialog.showModal();
}

// -- first-visit note ------------------------------------------------------------

function coachSeen(): boolean {
  try {
    return localStorage.getItem('pbp:coach') === '1';
  } catch {
    return true;
  }
}

function showCoach(): void {
  coach.hidden = false;
}

function dismissCoach(): void {
  if (coach.hidden) return;
  coach.hidden = true;
  try {
    localStorage.setItem('pbp:coach', '1');
  } catch {
    /* ignore */
  }
}
$('coach-ok').addEventListener('click', dismissCoach);

function setStatus(text: string, cls = ''): void {
  statusEl.textContent = text;
  statusEl.className = cls;
}

function refreshStatus(): void {
  if (!current) return;
  const c = checkCompletion(current.engine, current.ps);
  board.setComplete(c.done && !board.reveal);
  doneEl.hidden = !c.done;
  if (c.done) setStatus(M.complete, 'ok');
  else if (c.reason === 'dangling') setStatus(M.dangling);
  else if (c.reason === 'wrong') setStatus(M.wrong);
  else setStatus('');
}

function onChange(): void {
  if (!current) return;
  dismissCoach();
  if (board.reveal) hideSolution();
  resetHint();
  const v = errorMode.value === 'always' ? findViolations(current.puzzle, current.ps) : { cells: new Set<number>(), edges: new Set<number>() };
  board.errors = v.cells;
  board.errorEdges = v.edges;
  board.draw();
  refreshStatus();
  updateButtons();
  saveMarks();
}

function updateButtons(): void {
  for (const id of ['undo', 'redo', 'clear']) $<HTMLButtonElement>(id).disabled = !current;
  if (!current) return;
  $<HTMLButtonElement>('undo').disabled = !current.ps.canUndo;
  $<HTMLButtonElement>('redo').disabled = !current.ps.canRedo;
  $<HTMLButtonElement>('clear').disabled = current.ps.isEmpty();
}

// -- wiring --------------------------------------------------------------------------

const bankBox = form.querySelector<HTMLInputElement>('#rules input[value="shapeBank"]')!;
const roseBox = form.querySelector<HTMLInputElement>('#rules input[value="rose"]')!;
const syncRows = () => {
  $('rose-row').hidden = !roseBox.checked;
};
bankBox.addEventListener('change', syncRows);
roseBox.addEventListener('change', syncRows);
syncRows();

form.addEventListener('submit', (e) => {
  e.preventDefault();
  generateFromForm();
});

/** Build a window from the form, after the checks that need a word from the user. */
function generateFromForm(): void {
  const o = readOptions();
  if (!o.rules.length) {
    warn(M.warnNoRules);
    return;
  }
  const conflict = ruleConflict(o.rules);
  if (conflict) {
    warn({ 'gemini-sizeSeparation': M.warnGeminiSizeSep, 'rose-solitude': M.warnRoseSolitude, 'boxy-nonBoxy': M.warnBoxyNonBoxy, 'solitude-needs-symbols': M.warnSolitudeNeedsSymbols, 'boxy-needs-size': M.warnBoxyNeedsSize, 'gemini-mingle': M.warnGeminiMingle, 'match-mismatch': M.warnMatchMismatch, 'match-shapes': M.warnMatchShapes, 'mismatch-gemini': M.warnMismatchGemini, 'loopy-needs-size': M.warnLoopyNeedsSize }[conflict]);
    return;
  }
  startGenerate(o, true);
}

/** Load one imported puzzle record through the same path as generated windows. */
function loadPuzzleRecord(record: Record<string, unknown>): void {
  const p = record.puzzle as Puzzle | undefined;
  const sol = record.solution ?? record.labels;
  if (!p || !Number.isInteger(p.width) || !Number.isInteger(p.height) || !Array.isArray(p.clues)) throw new Error('missing puzzle');
  if (!Array.isArray(sol) || sol.length !== p.width * p.height) throw new Error('solution missing or wrong size');
  const solution = Int32Array.from(sol);
  if (!verify(createEngine(p), solution)) throw new Error('solution does not satisfy the rules');
  // An absent/invalid rating stays unrated; it is not silently turned into one star.
  const difficulty = validRating(record.difficulty) ?? validRating(record.stars) ?? undefined;
  const starsRaw = validRating(record.stars) ?? validRating(record.difficulty);
  const stars = starsRaw === null ? 0 : Math.max(1, Math.min(7, Math.round(starsRaw)));
  const level = recordLevel(record);
  if (worker) {
    worker.terminate();
    worker = null;
  }
  genBtn.disabled = false;
  genStatus.textContent = '';
  history.replaceState(null, '', '#');
  loadPuzzle(p, solution, stars, difficulty, level);
  saveLast({ puzzle: p, solution: Array.from(solution), stars, difficulty, level, hash: location.hash });
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// -- puzzle library ------------------------------------------------------------------

let library: LibraryDocument | null = null;
/** Source index (`entry.index`) of the row shown in the detail panel. */
let librarySelection: number | null = null;
/** Source index (`entry.index`) of the library entry loaded by its ▶ button, if any. */
let libraryActiveIndex: number | null = null;
/** Folder keys of the directory view the user collapsed (everything else is open). */
const libraryCollapsed = new Set<string>();
let librarySort: LibrarySort = 'number';
let libraryDir: LibraryDirection = 'asc';
let libraryGrouping: LibraryGrouping = 'group';

const librarySortEl = $<HTMLSelectElement>('library-sort');
const libraryGroupEl = $<HTMLSelectElement>('library-group');
const libraryDirBtn = $<HTMLButtonElement>('library-dir');
const libraryList = $('library-list');
const nextPuzzleBtn = $<HTMLButtonElement>('next-puzzle');

function errorText(e: unknown): string {
  if (e instanceof LibraryError) {
    const at = (e.index ?? 0) + 1;
    switch (e.code) {
      case 'empty':
        return M.libraryErrEmpty;
      case 'shape':
        return M.libraryErrShape;
      case 'entry':
        return M.libraryErrEntry(at);
      case 'puzzle':
        return M.libraryErrPuzzle(at);
      case 'solution':
        return M.libraryErrSolution(at);
    }
  }
  return e instanceof Error ? e.message : String(e);
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

function starText(rating: number): string {
  const n = Math.max(1, Math.min(7, Math.round(rating)));
  return '★'.repeat(n) + '☆'.repeat(7 - n);
}

/** Compact rating for list rows; unrated entries stay visibly unrated. */
function ratingText(difficulty: number | null): string {
  return difficulty === null ? M.unrated : `${'★'.repeat(Math.max(1, Math.min(7, Math.round(difficulty))))} ${formatNumber(difficulty)}`;
}

function ruleNamesFor(p: Puzzle): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const add = (name: string | undefined) => {
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  };
  if (p.walls?.length) add(M.rule.fixedWalls);
  const byKind = M.rule as unknown as Record<string, string>;
  for (const clue of p.clues) add(byKind[clue.type] ?? clue.type);
  return names;
}

/** Paint a region map from the solution labels: thumbnails and the detail preview. */
function drawThumbnail(canvas: HTMLCanvasElement, puzzle: Puzzle, labels: number[]): void {
  const dpr = window.devicePixelRatio || 1;
  const pad = 8;
  const cell = Math.max(5, Math.min(18, Math.floor(196 / Math.max(puzzle.width, puzzle.height))));
  const w = puzzle.width * cell + pad * 2;
  const h = puzzle.height * cell + pad * 2;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#34333a';
  ctx.fillRect(0, 0, w, h);
  const holes = new Set(puzzle.holes ?? []);
  const region = (x: number, y: number): number | null => {
    if (x < 0 || y < 0 || x >= puzzle.width || y >= puzzle.height) return null;
    const i = y * puzzle.width + x;
    if (holes.has(i)) return null;
    const label = labels[i];
    return label === undefined || label < 0 ? null : label;
  };
  for (let y = 0; y < puzzle.height; y++) {
    for (let x = 0; x < puzzle.width; x++) {
      const label = region(x, y);
      if (label === null) continue;
      ctx.fillStyle = `hsl(${(label * 137.508 + 18) % 360} 48% 62%)`;
      ctx.fillRect(pad + x * cell + 0.5, pad + y * cell + 0.5, cell - 1, cell - 1);
    }
  }
  const differs = (a: number | null, b: number | null) => a !== b && (a !== null || b !== null);
  ctx.strokeStyle = 'rgba(255, 252, 246, 0.9)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let y = 0; y < puzzle.height; y++) {
    for (let x = 0; x <= puzzle.width; x++) {
      if (differs(region(x - 1, y), region(x, y))) {
        const px = pad + x * cell;
        ctx.moveTo(px, pad + y * cell);
        ctx.lineTo(px, pad + (y + 1) * cell);
      }
    }
  }
  for (let y = 0; y <= puzzle.height; y++) {
    for (let x = 0; x < puzzle.width; x++) {
      if (differs(region(x, y - 1), region(x, y))) {
        const py = pad + y * cell;
        ctx.moveTo(pad + x * cell, py);
        ctx.lineTo(pad + (x + 1) * cell, py);
      }
    }
  }
  ctx.stroke();
}

function selectedLibraryEntry(): LibraryEntry | null {
  if (!library || librarySelection === null) return null;
  return library.entries.find((entry) => entry.index === librarySelection) ?? null;
}

function renderLibraryDetail(): void {
  const entry = selectedLibraryEntry();
  $('library-detail-empty').hidden = entry !== null;
  $('library-detail-content').hidden = entry === null;
  if (!entry) return;
  $('library-meta-title').textContent = entry.title;
  $('library-meta-id').textContent = entry.id || '—';
  $('library-meta-number').textContent = entry.number || '—';
  $('library-meta-group').textContent = entry.group || M.groupUngrouped;
  $('library-meta-difficulty').textContent =
    entry.difficulty === null ? M.unrated : M.difficultyLabel(starText(entry.difficulty), formatNumber(entry.difficulty));
  $('library-meta-size').textContent = `${entry.puzzle.width} × ${entry.puzzle.height}`;
  $('library-meta-rules').textContent = ruleNamesFor(entry.puzzle).join(' · ') || '—';
  drawThumbnail($<HTMLCanvasElement>('library-thumb'), entry.puzzle, entry.solution);
}

function selectLibraryEntry(index: number): void {
  if (!library || !library.entries.some((entry) => entry.index === index)) return;
  librarySelection = index;
  for (const row of libraryList.querySelectorAll<HTMLElement>('.library-row')) {
    const on = Number(row.dataset.index) === index;
    row.classList.toggle('selected', on);
    row.setAttribute('aria-selected', String(on));
  }
  renderLibraryDetail();
}

function syncLibraryControls(): void {
  librarySortEl.value = librarySort;
  libraryGroupEl.value = libraryGrouping;
  const text = libraryDir === 'asc' ? M.sortAsc : M.sortDesc;
  libraryDirBtn.textContent = `${text} ${libraryDir === 'asc' ? '↑' : '↓'}`;
  libraryDirBtn.title = text;
  libraryDirBtn.setAttribute('aria-label', text);
}

/** "Next puzzle" is always visible; it only works once a library is in memory. */
function syncNextButton(): void {
  const hasLibrary = library !== null;
  nextPuzzleBtn.disabled = !hasLibrary;
  const hint = hasLibrary ? M.nextPuzzleTitle : M.nextPuzzleDisabled;
  nextPuzzleBtn.title = hint;
  nextPuzzleBtn.setAttribute('aria-label', `${M.nextPuzzle}: ${hint}`);
}

/** Open every folder on the active entry's path so its green row is not hidden. */
function expandActiveLibraryAncestors(): void {
  if (!library || libraryActiveIndex === null) return;
  const active = library.entries.find((entry) => entry.index === libraryActiveIndex);
  if (!active) return;
  for (const key of directoryAncestors(active.id)) libraryCollapsed.delete(key);
}

function createLibraryRow(entry: LibraryEntry, depth: number): HTMLElement {
  const flags = libraryRowFlags(entry.index, librarySelection, libraryActiveIndex);
  const row = document.createElement('div');
  row.className = 'library-row';
  if (flags.selected) row.classList.add('selected');
  if (flags.active) row.classList.add('active');
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', String(flags.selected));
  if (flags.active) row.setAttribute('aria-current', 'true');
  row.tabIndex = 0;
  row.dataset.index = String(entry.index);
  if (depth > 0) row.style.setProperty('--depth', String(depth));
  row.addEventListener('click', () => selectLibraryEntry(entry.index));
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      selectLibraryEntry(entry.index);
    }
  });

  const main = document.createElement('span');
  main.className = 'library-row-main';
  const title = document.createElement('span');
  title.className = 'library-row-title';
  title.textContent = entry.title;
  const sub = document.createElement('span');
  sub.className = 'library-row-sub';
  sub.textContent = [entry.number ? `#${entry.number}` : '', entry.group, ratingText(entry.difficulty)].filter(Boolean).join(' · ');
  main.append(title, sub);

  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'library-play';
  play.textContent = '▶';
  play.title = M.playTitle;
  play.setAttribute('aria-label', `${M.play}: ${entry.title}`);
  play.addEventListener('click', (e) => {
    e.stopPropagation();
    try {
      loadPuzzleRecord(entry.record);
      // loadPuzzle clears the active entry; this load came from a library row.
      libraryActiveIndex = entry.index;
      libraryDialog.close();
    } catch (err) {
      warn(M.importError(errorText(err)), M.importErrorTitle);
    }
  });
  play.addEventListener('keydown', (e) => e.stopPropagation());

  row.append(main, play);
  return row;
}

/** Render the nested folder tree: folders (expandable) first, then loose files. */
function renderDirectory(root: LibraryDirectoryNode): void {
  let folderSeq = 0;
  const appendLevel = (node: LibraryDirectoryNode, container: HTMLElement): void => {
    for (const folder of node.folders) {
      const wrapper = document.createElement('div');
      wrapper.className = 'library-folder';
      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'library-folder-head';
      head.style.setProperty('--depth', String(folder.depth - 1));
      const chevron = document.createElement('span');
      chevron.className = 'library-folder-chevron';
      chevron.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.className = 'library-folder-name';
      name.textContent = folder.name;
      head.append(chevron, name);
      const children = document.createElement('div');
      children.className = 'library-folder-children';
      children.id = `library-folder-${++folderSeq}`;
      children.setAttribute('role', 'group');
      head.setAttribute('aria-controls', children.id);
      const syncFolder = (): void => {
        const open = !libraryCollapsed.has(folder.path);
        head.setAttribute('aria-expanded', String(open));
        chevron.textContent = open ? '▾' : '▸';
        children.hidden = !open;
        wrapper.classList.toggle('collapsed', !open);
      };
      syncFolder();
      head.addEventListener('click', () => {
        if (libraryCollapsed.has(folder.path)) libraryCollapsed.delete(folder.path);
        else libraryCollapsed.add(folder.path);
        syncFolder();
      });
      wrapper.append(head, children);
      container.append(wrapper);
      appendLevel(folder, children);
    }
    for (const entry of node.entries) container.append(createLibraryRow(entry, node.depth));
  };
  appendLevel(root, libraryList);
}

function renderLibrary(): void {
  if (!library) return;
  $('library-title').textContent = library.name || M.libraryTitle;
  libraryList.replaceChildren();
  const sorted = sortEntries(library.entries, librarySort, libraryDir);
  if (libraryGrouping === 'directory') {
    renderDirectory(buildDirectoryTree(sorted));
  } else {
    for (const section of groupEntries(sorted, libraryGrouping)) {
      const box = document.createElement('div');
      box.className = 'library-section';
      box.setAttribute('role', 'group');
      if (libraryGrouping !== 'none') {
        const heading = document.createElement('div');
        heading.className = 'library-group-head';
        if (libraryGrouping === 'difficulty') {
          heading.textContent = section.difficulty === null ? M.unrated : M.difficultyGroup(formatNumber(section.difficulty));
        } else {
          heading.textContent = section.group || M.groupUngrouped;
        }
        heading.id = `library-heading-${section.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
        box.setAttribute('aria-labelledby', heading.id);
        box.append(heading);
      }
      for (const entry of section.entries) box.append(createLibraryRow(entry, 0));
      libraryList.append(box);
    }
  }
  renderLibraryDetail();
}

/**
 * Show the browser. `replace` is for a freshly imported file (new library, no
 * active row, folders expanded); otherwise the library in memory is reopened
 * as it was, keeping the selection, the active row and collapsed folders.
 */
function openLibrary(lib: LibraryDocument, replace: boolean): void {
  if (replace) {
    library = lib;
    libraryActiveIndex = null;
    librarySelection = lib.entries[0]?.index ?? null;
    libraryCollapsed.clear();
  } else {
    if (!library) return;
    if (librarySelection === null || !library.entries.some((entry) => entry.index === librarySelection)) {
      librarySelection = lib.entries[0]?.index ?? null;
    }
  }
  if (libraryGrouping === 'directory') expandActiveLibraryAncestors();
  syncNextButton();
  syncLibraryControls();
  renderLibrary();
  if (!libraryDialog.open) libraryDialog.showModal();
  if (!replace) libraryList.querySelector('.library-row.active')?.scrollIntoView({ block: 'nearest' });
}

/** "Import puzzle": one record loads at once; arrays/wrappers open the library browser. */
function importPuzzleJson(raw: unknown): void {
  if (Array.isArray(raw)) {
    if (!raw.length) throw new LibraryError('empty');
    const lib = parseLibrary(raw);
    if (lib.entries.length === 1) loadPuzzleRecord(lib.entries[0].record);
    else openLibrary(lib, true);
    return;
  }
  if (raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).puzzles)) {
    openLibrary(parseLibrary(raw), true);
    return;
  }
  const lib = parseLibrary(raw);
  loadPuzzleRecord(lib.entries[0].record);
}

$('import').addEventListener('click', () => $<HTMLInputElement>('import-file').click());
$('import-library').addEventListener('click', () => $<HTMLInputElement>('import-library-file').click());
$('import-file').addEventListener('change', async () => {
  const input = $<HTMLInputElement>('import-file');
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    importPuzzleJson(JSON.parse(await file.text()));
  } catch (e) {
    warn(M.importError(errorText(e)), M.importErrorTitle);
  }
});
$('import-library-file').addEventListener('change', async () => {
  const input = $<HTMLInputElement>('import-library-file');
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    openLibrary(parseLibrary(JSON.parse(await file.text())), true);
  } catch (e) {
    warn(M.libraryImportError(errorText(e)), M.libraryErrorTitle);
  }
});
librarySortEl.addEventListener('change', () => {
  librarySort = librarySortEl.value as LibrarySort;
  renderLibrary();
});
libraryGroupEl.addEventListener('change', () => {
  libraryGrouping = libraryGroupEl.value as LibraryGrouping;
  // Switching to the folder tree should not hide the puzzle being played.
  if (libraryGrouping === 'directory') expandActiveLibraryAncestors();
  renderLibrary();
});
libraryDirBtn.addEventListener('click', () => {
  libraryDir = libraryDir === 'asc' ? 'desc' : 'asc';
  syncLibraryControls();
  renderLibrary();
});
// "Next puzzle": reopen the library already in memory instead of asking for a file.
nextPuzzleBtn.addEventListener('click', () => {
  if (!library) return;
  openLibrary(library, false);
});
$('library-cancel').addEventListener('click', () => libraryDialog.close());
$('library-close').addEventListener('click', () => libraryDialog.close());
libraryDialog.addEventListener('click', (e) => {
  if (e.target === libraryDialog) libraryDialog.close();
});

// The finished window offers the next one (same settings, fresh seed) and a share.
$('done-new').addEventListener('click', () => {
  $<HTMLInputElement>('seed').value = '';
  generateFromForm();
});
$('done-share').addEventListener('click', async () => {
  const url = location.href;
  const btn = $<HTMLButtonElement>('done-share');
  try {
    if (navigator.share) {
      await navigator.share({ title: 'pane by pane', url });
      return;
    }
    await navigator.clipboard.writeText(url);
  } catch {
    return; // cancelled, or no clipboard: the address bar still has the link
  }
  const label = btn.textContent;
  btn.textContent = M.copied;
  setTimeout(() => (btn.textContent = label), 1500);
});

$('goal-close').addEventListener('click', () => goalDialog.close());
goalDialog.addEventListener('click', (e) => {
  if (e.target === goalDialog) goalDialog.close();
});
$('undo').addEventListener('click', () => {
  if (current?.ps.undo()) onChange();
});
$('redo').addEventListener('click', () => {
  if (current?.ps.redo()) onChange();
});
$('clear').addEventListener('click', () => {
  if (!current) return;
  current.ps.clear();
  onChange();
});
$('check').addEventListener('click', () => {
  if (!current) return;
  const v = findViolations(current.puzzle, current.ps);
  board.errors = v.cells;
  board.errorEdges = v.edges;
  board.draw();
  setStatus(M.checkResult(v.cells.size, v.edges.size));
});
errorMode.addEventListener('change', () => onChange());
// Hints come in stages: where to look → what follows and why → apply it.
const hintBtn = $<HTMLButtonElement>('hint');
function resetHint(): void {
  board.hint = null;
  board.hintStage = 1;
  hintBtn.textContent = M.hint;
}
hintBtn.addEventListener('click', () => {
  if (!current) return;
  const h = board.hint;
  if (h?.kind === 'step' && board.hintStage === 1) {
    board.hintStage = 2;
    board.draw();
    setStatus(h.reason);
    hintBtn.textContent = M.hintApply;
    return;
  }
  if (h?.kind === 'step' && board.hintStage === 2) {
    const ps = current.ps;
    ps.beginChange();
    if (h.value === 'wall') ps.setEdge(h.edge, WALL);
    else {
      const g = ps.grid;
      const a = g.edgeA[h.edge];
      const b = g.edgeB[h.edge];
      const from = h.focus === a ? b : a;
      const id = ps.paint[from] || ps.newRegion(from);
      if (ps.paint[h.focus] !== id) ps.extend(h.focus, id);
    }
    onChange();
    return;
  }
  const next = nextHint(current.engine, current.ps, current.solution);
  if (!next) {
    resetHint();
    board.draw();
    setStatus(checkCompletion(current.engine, current.ps).done ? M.hintDone : M.hintNone);
    return;
  }
  board.hint = next;
  board.hintStage = 1;
  board.draw();
  if (next.kind === 'mistake') {
    setStatus(next.edge >= 0 ? M.mistakeWall : next.cells.length ? M.mistakeCells : M.mistakeOther);
    hintBtn.textContent = M.hint;
    return;
  }
  setStatus(next.where);
  hintBtn.textContent = M.hintMore;
});
function showSolution(): void {
  if (!current) return;
  board.reveal = solutionView(current.puzzle, current.solution);
  board.setComplete(false);
  resetHint();
  board.errors = new Set();
  board.errorEdges = new Set();
  board.draw();
  revealBtn.textContent = M.hideSolution;
  for (const id of ['check', 'hint']) $<HTMLButtonElement>(id).disabled = true;
  setStatus(M.revealing);
}

function hideSolution(): void {
  board.reveal = null;
  revealBtn.textContent = M.reveal;
  for (const id of ['check', 'hint']) $<HTMLButtonElement>(id).disabled = false;
}

revealBtn.addEventListener('click', () => {
  if (!current) return;
  if (board.reveal) {
    hideSolution();
    onChange();
    return;
  }
  revealDialog.showModal();
});
$('reveal-cancel').addEventListener('click', () => revealDialog.close());
$('reveal-confirm').addEventListener('click', () => {
  revealDialog.close();
  showSolution();
});
revealDialog.addEventListener('click', (e) => {
  if (e.target === revealDialog) revealDialog.close();
});

document.addEventListener('keydown', (e) => {
  if (!current) return;
  if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
    e.preventDefault();
    if (e.shiftKey) {
      if (current.ps.redo()) onChange();
    } else if (current.ps.undo()) onChange();
  }
});

// Safari pinch-zoom gesture events and double-tap zoom anywhere on the page.
for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });

// -- boot ---------------------------------------------------------------------------------

const fromHash = optionsFromHash();
const last = loadLast();
if (fromHash && last && last.hash === location.hash) {
  writeOptions(fromHash);
  loadPuzzle(last.puzzle, Int32Array.from(last.solution), last.stars, last.difficulty, savedLevel(last));
  genStatus.textContent = `seed ${fromHash.seed}`;
} else if (fromHash) {
  writeOptions(fromHash);
  startGenerate(fromHash);
} else if (last) {
  history.replaceState(null, '', last.hash);
  const o = optionsFromHash();
  if (o) writeOptions(o);
  loadPuzzle(last.puzzle, Int32Array.from(last.solution), last.stars, last.difficulty, savedLevel(last));
} else {
  // First visit: a curated window rather than an empty stage. Shape Bank only,
  // a symmetric outline with three shapes to fit, four stars.
  const intro: GenerateOptions = { width: 7, height: 7, rules: ['shapeBank'], minSize: 2, maxSize: 6, stars: [3, 4], seed: 125, mask: 'symmetric', walls: true, roseSymbols: 2, attempts: 300 };
  writeOptions(intro);
  startGenerate(intro);
}
updateButtons();
syncNextButton();
