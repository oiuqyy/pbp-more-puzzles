/**
 * Puzzle difficulty that drives the stage background. Only a real number that
 * is an integer from 1 to 7 counts; anything missing, rounded, clamped or
 * otherwise unreliable must stay gray instead of guessing a colour.
 */
export const DIFFICULTY_LEVELS = [1, 2, 3, 4, 5, 6, 7] as const;
export type DifficultyLevel = (typeof DIFFICULTY_LEVELS)[number];

/** Validate a raw difficulty value without coercing or rounding it. */
export function difficultyLevel(value: unknown): DifficultyLevel | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  return value >= 1 && value <= 7 ? (value as DifficultyLevel) : null;
}

/**
 * Difficulty of an imported puzzle record. `difficulty` is the canonical field
 * used by the library, with `stars` as its fallback. Values are used as-is; a
 * record without either (or with an invalid one) has no level, even though the
 * star display later defaults it to 1.
 */
export function recordLevel(record: { stars?: unknown; difficulty?: unknown }): DifficultyLevel | null {
  return difficultyLevel(record.difficulty) ?? difficultyLevel(record.stars);
}
