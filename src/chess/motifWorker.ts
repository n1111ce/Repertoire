import {
  generateMotifById,
  type GeneratedMotif,
  type MotifDifficulty,
} from './motifGenerator';

export interface MotifWorkerRequest {
  id: number;
  recipeId: string;
  difficulty: MotifDifficulty;
  seed: number;
}

export interface MotifWorkerResponse {
  id: number;
  motif?: GeneratedMotif;
  error?: string;
}

self.onmessage = (e: MessageEvent<MotifWorkerRequest>) => {
  const { id, recipeId, difficulty, seed } = e.data;
  try {
    const motif = generateMotifById(recipeId, difficulty, seed);
    const resp: MotifWorkerResponse = { id, motif };
    self.postMessage(resp);
  } catch (err) {
    const resp: MotifWorkerResponse = {
      id,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(resp);
  }
};
