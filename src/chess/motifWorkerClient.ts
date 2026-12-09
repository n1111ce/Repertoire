import {
  generateMotifById,
  randomSeed,
  type GeneratedMotif,
  type MotifDifficulty,
} from './motifGenerator';
import type { MotifWorkerRequest, MotifWorkerResponse } from './motifWorker';

let worker: Worker | null = null;
let workerFailed = false;
let nextId = 1;
const inflight = new Map<
  number,
  { resolve: (m: GeneratedMotif) => void; reject: (err: unknown) => void }
>();

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined' || typeof window === 'undefined') {
    return null;
  }
  if (worker) return worker;
  try {
    const w = new Worker(new URL('./motifWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<MotifWorkerResponse>) => {
      const { id, motif, error } = e.data;
      const entry = inflight.get(id);
      if (!entry) return;
      inflight.delete(id);
      if (motif) entry.resolve(motif);
      else entry.reject(new Error(error ?? 'Motif worker error'));
    };
    w.onerror = () => {
      workerFailed = true;
      worker = null;
      for (const [, entry] of inflight) {
        entry.reject(new Error('Motif worker crashed'));
      }
      inflight.clear();
    };
    worker = w;
    return w;
  } catch {
    workerFailed = true;
    return null;
  }
}

/**
 * Generates a procedural motif candidate off the main thread when Web Workers are available,
 * falling back transparently to synchronous `generateMotifById` (e.g. in tests/Node).
 */
export async function generateMotifAsync(
  recipeId: string,
  difficulty: MotifDifficulty = 1,
  seed: number = randomSeed()
): Promise<GeneratedMotif> {
  const w = getWorker();
  if (!w) {
    return generateMotifById(recipeId, difficulty, seed);
  }
  const id = nextId++;
  return new Promise<GeneratedMotif>((resolve) => {
    inflight.set(id, {
      resolve,
      reject: () => resolve(generateMotifById(recipeId, difficulty, seed)),
    });
    const req: MotifWorkerRequest = { id, recipeId, difficulty, seed };
    w.postMessage(req);
  });
}
