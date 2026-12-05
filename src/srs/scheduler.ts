import { getTrainableNodeIds } from '../chess/tree';
import type { PracticeFilter, Repertoire, SrsCard } from '../types';

const DAY_MS = 24 * 60 * 60 * 1000;

export function cardKey(repertoireId: string, nodeId: string): string {
  return `${repertoireId}:${nodeId}`;
}

export function createNewCard(repertoireId: string, nodeId: string): SrsCard {
  return {
    key: cardKey(repertoireId, nodeId),
    repertoireId,
    nodeId,
    ease: 2.5,
    intervalDays: 0,
    reps: 0,
    lapses: 0,
    dueAt: 0,
    lastReviewedAt: null,
  };
}

/**
 * Updates an SRS card using an SM-2 variant tuned for chess opening drills.
 * - `correctFirstTry = true`: progresses interval (1d -> 4d -> interval * ease).
 * - `correctFirstTry = false`: resets reps, lowers ease slightly, schedules for 10 min later
 *   (and in-session requeue handles immediate reinforcement).
 */
export function reviewCard(
  card: SrsCard,
  correctFirstTry: boolean,
  now: number = Date.now()
): SrsCard {
  if (correctFirstTry) {
    const reps = card.reps + 1;
    let intervalDays: number;
    if (reps === 1) {
      intervalDays = 1;
    } else if (reps === 2) {
      intervalDays = 4;
    } else {
      intervalDays = Math.max(1, Math.round(card.intervalDays * card.ease));
    }
    const ease = Math.min(3.0, +(card.ease + 0.08).toFixed(2));
    return {
      ...card,
      reps,
      ease,
      intervalDays,
      dueAt: now + intervalDays * DAY_MS,
      lastReviewedAt: now,
    };
  } else {
    const ease = Math.max(1.3, +(card.ease - 0.2).toFixed(2));
    return {
      ...card,
      reps: 0,
      lapses: card.lapses + 1,
      ease,
      intervalDays: 0,
      dueAt: now + 10 * 60 * 1000, // due again in 10 minutes
      lastReviewedAt: now,
    };
  }
}

export interface RepertoireStats {
  total: number;
  due: number;
  newCount: number;
  learned: number;
}

export function getRepertoireStats(
  rep: Repertoire,
  cards: Record<string, SrsCard>,
  now: number = Date.now()
): RepertoireStats {
  const trainable = getTrainableNodeIds(rep);
  let due = 0;
  let newCount = 0;
  let learned = 0;

  for (const nodeId of trainable) {
    const c = cards[cardKey(rep.id, nodeId)];
    if (!c || c.lastReviewedAt === null) {
      newCount++;
      due++;
    } else if (c.dueAt <= now) {
      due++;
    } else {
      learned++;
    }
  }

  return { total: trainable.length, due, newCount, learned };
}

/**
 * Builds an ordered queue of nodeIds to drill for a repertoire.
 * Prioritizes overdue cards first, then new cards (by shallower ply first so you
 * learn opening moves in natural order from move 1!).
 */
export function buildPracticeQueue(
  rep: Repertoire,
  cards: Record<string, SrsCard>,
  filter: PracticeFilter,
  branchNodeId?: string,
  now: number = Date.now()
): string[] {
  const startId = filter === 'branch' && branchNodeId && rep.nodes[branchNodeId]
    ? branchNodeId
    : rep.rootId;

  const trainable = getTrainableNodeIds(rep, startId);

  if (filter === 'all' || filter === 'branch') {
    // Natural opening order: shallower moves first
    return trainable.sort((a, b) => (rep.nodes[a]?.ply ?? 0) - (rep.nodes[b]?.ply ?? 0));
  }

  const overdue: Array<{ id: string; dueAt: number; ply: number }> = [];
  const fresh: Array<{ id: string; ply: number }> = [];

  for (const id of trainable) {
    const c = cards[cardKey(rep.id, id)];
    const ply = rep.nodes[id]?.ply ?? 0;
    if (!c || c.lastReviewedAt === null) {
      fresh.push({ id, ply });
    } else if (c.dueAt <= now) {
      overdue.push({ id, dueAt: c.dueAt, ply });
    }
  }

  overdue.sort((a, b) => a.ply - b.ply || a.dueAt - b.dueAt);
  fresh.sort((a, b) => a.ply - b.ply);

  return [...overdue.map((x) => x.id), ...fresh.map((x) => x.id)];
}
