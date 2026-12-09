import type { MotifDifficulty } from '../chess/motifGenerator';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface MotifProgress {
  recipeId: string;
  /** User's tactical Elo rating for this motif (starts at 1200). */
  rating: number;
  reps: number;
  lapses: number;
  ease: number;
  intervalDays: number;
  dueAt: number;
  lastReviewedAt: number | null;
  solved: number;
  failed: number;
}

const PUZZLE_ELO: Record<MotifDifficulty, number> = {
  1: 1100,
  2: 1400,
  3: 1700,
};

export function createMotifProgress(recipeId: string): MotifProgress {
  return {
    recipeId,
    rating: 1200,
    reps: 0,
    lapses: 0,
    ease: 2.5,
    intervalDays: 0,
    dueAt: 0,
    lastReviewedAt: null,
    solved: 0,
    failed: 0,
  };
}

/**
 * Updates a motif's Elo rating (K=32) and SM-2 spaced-repetition schedule after a puzzle attempt.
 * `cleanSolve = true` means solved with zero mistakes and no hints.
 */
export function reviewMotifProgress(
  prev: MotifProgress | undefined,
  recipeId: string,
  difficulty: MotifDifficulty,
  cleanSolve: boolean,
  now: number = Date.now()
): MotifProgress {
  const cur = prev ?? createMotifProgress(recipeId);
  const puzzleElo = PUZZLE_ELO[difficulty];
  const expected = 1 / (1 + Math.pow(10, (puzzleElo - cur.rating) / 400));
  const actual = cleanSolve ? 1 : 0;
  const nextRating = Math.max(600, Math.min(2600, Math.round(cur.rating + 32 * (actual - expected))));

  if (cleanSolve) {
    const reps = cur.reps + 1;
    let intervalDays: number;
    if (reps === 1) intervalDays = 1;
    else if (reps === 2) intervalDays = 4;
    else intervalDays = Math.max(1, Math.round(cur.intervalDays * cur.ease));
    const ease = Math.min(3.0, +(cur.ease + 0.08).toFixed(2));
    return {
      ...cur,
      rating: nextRating,
      reps,
      ease,
      intervalDays,
      dueAt: now + intervalDays * DAY_MS,
      lastReviewedAt: now,
      solved: cur.solved + 1,
    };
  }

  const ease = Math.max(1.3, +(cur.ease - 0.2).toFixed(2));
  return {
    ...cur,
    rating: nextRating,
    reps: 0,
    lapses: cur.lapses + 1,
    ease,
    intervalDays: 0,
    dueAt: now + 10 * 60 * 1000,
    lastReviewedAt: now,
    failed: cur.failed + 1,
  };
}

/** Maps a user's motif Elo rating to the recommended puzzle difficulty level. */
export function recommendedDifficulty(progress?: MotifProgress): MotifDifficulty {
  const r = progress?.rating ?? 1200;
  if (r < 1260) return 1;
  if (r < 1560) return 2;
  return 3;
}

/** Returns true if a motif is due for spaced-repetition review (never reviewed or past `dueAt`). */
export function isMotifDue(progress: MotifProgress | undefined, now: number = Date.now()): boolean {
  if (!progress || progress.lastReviewedAt === null) return true;
  return progress.dueAt <= now;
}
