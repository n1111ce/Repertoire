import { Chess } from 'chess.js';
import { evaluateEndgame, findBestEndgameMove } from './endgameAi';

export interface EngineEval {
  bestMove: string | null; // UCI e.g. "e2e4" or "e7e8q"
  /** Evaluation in centipawns from the side-to-move's perspective */
  scoreCp: number;
  /** Forced mate in N moves for side-to-move (positive = winning mate, negative = getting mated) */
  mateIn: number | null;
  depth: number;
  engine: 'stockfish-19' | 'fallback';
}

interface PendingSearch {
  resolve: (res: EngineEval) => void;
  bestMove: string | null;
  scoreCp: number;
  mateIn: number | null;
  depth: number;
  timer: number | null;
}

class StockfishService {
  private worker: Worker | null = null;
  private ready = false;
  private failed = false;
  private bootPromise: Promise<boolean> | null = null;
  private pending: PendingSearch | null = null;

  private init(): Promise<boolean> {
    if (this.ready) return Promise.resolve(true);
    if (this.failed || typeof Worker === 'undefined' || typeof window === 'undefined') {
      return Promise.resolve(false);
    }
    if (this.bootPromise) return this.bootPromise;

    this.bootPromise = new Promise<boolean>((resolve) => {
      try {
        const workerUrl = new URL('./engine/stockfish-19-lite-single.js', window.location.href);
        const w = new Worker(workerUrl);
        this.worker = w;

        const bootTimeout = window.setTimeout(() => {
          if (!this.ready) {
            this.failed = true;
            resolve(false);
          }
        }, 6000);

        w.onmessage = (e: MessageEvent) => {
          const line = typeof e.data === 'string' ? e.data.trim() : '';
          if (!line) return;

          if (line === 'uciok') {
            // Tuned for flagship Android (S24 Ultra Snapdragon 8 Gen 3 / 12GB RAM)
            w.postMessage('setoption name Hash value 64');
            w.postMessage('setoption name Ponder value false');
            w.postMessage('isready');
            return;
          }

          if (line === 'readyok' && !this.ready) {
            this.ready = true;
            window.clearTimeout(bootTimeout);
            resolve(true);
            return;
          }

          this.handleSearchLine(line);
        };

        w.onerror = () => {
          window.clearTimeout(bootTimeout);
          this.failed = true;
          this.ready = false;
          resolve(false);
        };

        w.postMessage('uci');
      } catch {
        this.failed = true;
        resolve(false);
      }
    });

    return this.bootPromise;
  }

  private handleSearchLine(line: string): void {
    const p = this.pending;
    if (!p) return;

    if (line.startsWith('info ')) {
      const depthMatch = /\bdepth\s+(\d+)/.exec(line);
      if (depthMatch) p.depth = parseInt(depthMatch[1], 10);

      const mateMatch = /\bscore\s+mate\s+(-?\d+)/.exec(line);
      if (mateMatch) {
        p.mateIn = parseInt(mateMatch[1], 10);
        p.scoreCp = p.mateIn > 0 ? 100000 - p.mateIn * 10 : -100000 - p.mateIn * 10;
      } else {
        const cpMatch = /\bscore\s+cp\s+(-?\d+)/.exec(line);
        if (cpMatch) {
          p.mateIn = null;
          p.scoreCp = parseInt(cpMatch[1], 10);
        }
      }
      return;
    }

    if (line.startsWith('bestmove ')) {
      const parts = line.split(/\s+/);
      const bm = parts[1] && parts[1] !== '(none)' ? parts[1] : null;
      p.bestMove = bm;
      if (p.timer !== null) window.clearTimeout(p.timer);
      this.pending = null;
      p.resolve({
        bestMove: p.bestMove,
        scoreCp: p.scoreCp,
        mateIn: p.mateIn,
        depth: p.depth,
        engine: 'stockfish-19',
      });
    }
  }

  public stop(): void {
    if (this.pending) {
      if (this.pending.timer !== null) window.clearTimeout(this.pending.timer);
      const p = this.pending;
      this.pending = null;
      p.resolve({
        bestMove: p.bestMove,
        scoreCp: p.scoreCp,
        mateIn: p.mateIn,
        depth: p.depth,
        engine: 'stockfish-19',
      });
    }
    this.worker?.postMessage('stop');
  }

  public async warmup(): Promise<boolean> {
    return this.init();
  }

  public async analyze(
    fen: string,
    opts: { depth?: number; movetimeMs?: number } = {}
  ): Promise<EngineEval> {
    const ok = await this.init();
    if (!ok || !this.worker) {
      return this.fallbackAnalyze(fen);
    }

    // Cancel any in-flight search cleanly
    if (this.pending) {
      this.stop();
    }

    const depth = opts.depth ?? 12;
    const movetimeMs = opts.movetimeMs ?? 350;

    return new Promise<EngineEval>((resolve) => {
      const pending: PendingSearch = {
        resolve,
        bestMove: null,
        scoreCp: 0,
        mateIn: null,
        depth: 0,
        timer: window.setTimeout(() => {
          this.worker?.postMessage('stop');
        }, movetimeMs + 1500),
      };
      this.pending = pending;

      this.worker!.postMessage(`position fen ${fen}`);
      this.worker!.postMessage(`go depth ${depth} movetime ${movetimeMs}`);
    });
  }

  private fallbackAnalyze(fen: string): EngineEval {
    const chess = new Chess(fen);
    const best = findBestEndgameMove(fen, 4, 220);
    const rawWhite = evaluateEndgame(chess);
    const scoreCp = chess.turn() === 'w' ? rawWhite : -rawWhite;
    return {
      bestMove: best ? `${best.from}${best.to}${best.promotion ?? ''}` : null,
      scoreCp,
      mateIn: null,
      depth: 4,
      engine: 'fallback',
    };
  }
}

export const stockfish = new StockfishService();

const MAT_VAL: Record<string, number> = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

/** Pure material balance (centipawns) from `side`'s perspective. */
export function materialBalance(fen: string, side: 'white' | 'black'): number {
  const chess = new Chess(fen);
  let w = 0;
  let b = 0;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq) continue;
      if (sq.color === 'w') w += MAT_VAL[sq.type] ?? 0;
      else b += MAT_VAL[sq.type] ?? 0;
    }
  }
  return side === 'white' ? w - b : b - w;
}
