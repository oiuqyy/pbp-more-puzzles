/**
 * Stable, content-based identifiers for puzzles. Used for saved progress
 * (localStorage marks), the permanent solved set and the archive book content
 * hash, so the same puzzle found in two places is recognised as one puzzle.
 */
import type { Puzzle } from '../engine/types.ts';

/** FNV-1a 32-bit hash of a string, base 36 (short and deterministic). */
export function hashString(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** Identity of a puzzle by its JSON content (clues, walls, size and rules). */
export function puzzleFingerprint(puzzle: Puzzle): string {
  return hashString(JSON.stringify(puzzle));
}
