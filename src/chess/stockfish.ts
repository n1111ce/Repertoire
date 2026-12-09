import { Chess } from 'chess.js';
import { evaluateEndgame, findBestEndgameMove } from './endgameAi';

/** One principal variation reported by the engine (MultiPV line). */
export interface EngineLine {
  /** First move of the PV in UCI, e.g. "e2e4" */
  move: string;
  /** Centipawns from the side-to-move's perspective */
  scoreCp: number;
  /** Forced mate in N for side-to-move (positive = winning mate, negative = getting mated) */
  mateIn: number | null;
}

export interface EngineEval {
  bestMove: string | null; // UCI e.g. "e2e4" or "e7e8q"
  /** Evaluation in centipawns from the side-to-move's perspective */
  scoreCp: number;
  /** Forced mate in N moves for side-to-move (positive = winning mate, negative = getting mated) */
  mateIn: number | null;
  depth: number;
  engine: 'stockfish-19' | 'fallback';
  /** MultiPV lines sorted best-first (always at least the best line when bestMove != null). */
  lines: EngineLine[];
  /** True when the search was cancelled via `stop()` before completing; results are partial. */
  aborted?: boolean;
}

/**
 * `user`: someone is waiting on the result (move replies, hints, foreground generation).
 * `background`: prefetch work; transparently pre-empted (and re-run later) by user requests.
 */
export type EnginePriority = 'user' | 'background';

export interface AnalyzeOptions {
  depth?: number;
  movetimeMs?: number;
  multiPv?: number;
  priority?: EnginePriority;
}

/** Minimal engine interface so the motif generator can be driven by other engines (e.g. in tests). */
export interface EngineLike {
  analyze(fen: string, opts?: AnalyzeOptions): Promise<EngineEval>;
}

interface Job {
  fen: string;
  depth: number;
  movetimeMs: number;
  multiPv: number;
  priority: EnginePriority;
  resolve: (res: EngineEval) => void;
}

interface RunningSearch {
  job: Job;
  lines: Array<EngineLine | undefined>;
  depth: number;
  /** Search was stopped because a user job pre-empted it -> re-queue instead of resolving. */
  preempted: boolean;
  /** Search was stopped via `stop()` -> resolve with `aborted: true`. */
  aborted: boolean;
  stopTimer: number | null;
  deadTimer: number | null;
}

/**
 * Stockfish 19 (WASM, single-threaded) behind a strict request queue.
 *
 * Invariants:
 *  - Exactly one search is in flight; the next `position`/`go` is only sent after the previous
 *    search's `bestmove` arrived, so output from a stopped search can never be attributed to a
 *    different request.
 *  - User-priority jobs run before background jobs and pre-empt a running background search; the
 *    pre-empted job is re-queued and re-run, so callers never receive a truncated result unless
 *    they (or someone) called `stop()`.
 */
class StockfishService implements EngineLike {
  private worker: Worker | null = null;
  private ready = false;
  private failed = false;
  private bootPromise: Promise<boolean> | null = null;
  private queue: Job[] = [];
  private running: RunningSearch | null = null;
  private currentMultiPv = 1;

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
          this.markDead();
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

  /** Worker crashed or hung: fail everything over to the built-in fallback evaluator. */
  private markDead(): void {
    this.failed = true;
    this.ready = false;
    try {
      this.worker?.terminate();
    } catch {
      // ignore
    }
    this.worker = null;
    const run = this.running;
    this.running = null;
    if (run) {
      this.clearTimers(run);
      run.job.resolve(this.fallbackAnalyze(run.job.fen));
    }
    const pending = this.queue;
    this.queue = [];
    for (const job of pending) job.resolve(this.fallbackAnalyze(job.fen));
  }

  private clearTimers(run: RunningSearch): void {
    if (run.stopTimer !== null) window.clearTimeout(run.stopTimer);
    if (run.deadTimer !== null) window.clearTimeout(run.deadTimer);
    run.stopTimer = null;
    run.deadTimer = null;
  }

  private handleSearchLine(line: string): void {
    const run = this.running;
    if (!run) return; // no search in flight -> nothing can claim this output

    if (line.startsWith('info ')) {
      if (!/\bscore\s/.test(line) || !/\bpv\s/.test(line)) return;
      const depthMatch = /\bdepth\s+(\d+)/.exec(line);
      const pvIdxMatch = /\bmultipv\s+(\d+)/.exec(line);
      const pvMoveMatch = /\bpv\s+(\S+)/.exec(line);
      if (!pvMoveMatch) return;
      const idx = pvIdxMatch ? parseInt(pvIdxMatch[1], 10) - 1 : 0;
      if (idx < 0 || idx >= run.job.multiPv) return;

      let mateIn: number | null = null;
      let scoreCp = 0;
      const mateMatch = /\bscore\s+mate\s+(-?\d+)/.exec(line);
      if (mateMatch) {
        mateIn = parseInt(mateMatch[1], 10);
        scoreCp = mateIn > 0 ? 100000 - mateIn * 10 : -100000 - mateIn * 10;
      } else {
        const cpMatch = /\bscore\s+cp\s+(-?\d+)/.exec(line);
        if (!cpMatch) return;
        scoreCp = parseInt(cpMatch[1], 10);
      }
      run.lines[idx] = { move: pvMoveMatch[1], scoreCp, mateIn };
      if (idx === 0 && depthMatch) run.depth = parseInt(depthMatch[1], 10);
      return;
    }

    if (line.startsWith('bestmove ')) {
      this.clearTimers(run);
      this.running = null;
      const parts = line.split(/\s+/);
      const bm = parts[1] && parts[1] !== '(none)' ? parts[1] : null;

      if (run.preempted) {
        // Re-run the pre-empted background job after the user jobs that displaced it.
        this.queue.push(run.job);
      } else {
        const lines = run.lines
          .filter((l): l is EngineLine => Boolean(l))
          .sort((a, b) => b.scoreCp - a.scoreCp);
        // Make sure the reported bestmove heads the list (it may differ from a stale PV line).
        if (bm && (lines.length === 0 || lines[0].move !== bm)) {
          const existing = lines.findIndex((l) => l.move === bm);
          if (existing > 0) {
            const [l] = lines.splice(existing, 1);
            lines.unshift(l);
          } else if (existing === -1) {
            lines.unshift({ move: bm, scoreCp: lines[0]?.scoreCp ?? 0, mateIn: lines[0]?.mateIn ?? null });
          }
        }
        const top = lines[0];
        run.job.resolve({
          bestMove: bm,
          scoreCp: top?.scoreCp ?? 0,
          mateIn: top?.mateIn ?? null,
          depth: run.depth,
          engine: 'stockfish-19',
          lines,
          aborted: run.aborted || undefined,
        });
      }
      this.pump();
    }
  }

  /** Starts the next queued job if nothing is running. User jobs always go first. */
  private pump(): void {
    if (this.running || !this.worker || !this.ready) return;
    let idx = this.queue.findIndex((j) => j.priority === 'user');
    if (idx === -1) idx = 0;
    const job = this.queue.splice(idx, 1)[0];
    if (!job) return;

    const run: RunningSearch = {
      job,
      lines: [],
      depth: 0,
      preempted: false,
      aborted: false,
      stopTimer: null,
      deadTimer: null,
    };
    this.running = run;

    // Safety net: force-stop overlong searches, and treat a worker that never answers as dead.
    run.stopTimer = window.setTimeout(() => {
      this.worker?.postMessage('stop');
    }, job.movetimeMs + 1500);
    run.deadTimer = window.setTimeout(() => {
      if (this.running === run) this.markDead();
    }, job.movetimeMs + 5000);

    const w = this.worker;
    if (job.multiPv !== this.currentMultiPv) {
      w.postMessage(`setoption name MultiPV value ${job.multiPv}`);
      this.currentMultiPv = job.multiPv;
    }
    w.postMessage(`position fen ${job.fen}`);
    w.postMessage(`go depth ${job.depth} movetime ${job.movetimeMs}`);
  }

  /**
   * Cancels ALL engine work: the running search resolves with `aborted: true` (partial data) and
   * every queued job resolves immediately with an aborted, empty result.
   */
  public stop(): void {
    const pending = this.queue;
    this.queue = [];
    for (const job of pending) {
      job.resolve({
        bestMove: null,
        scoreCp: 0,
        mateIn: null,
        depth: 0,
        engine: 'stockfish-19',
        lines: [],
        aborted: true,
      });
    }
    if (this.running) {
      this.running.aborted = true;
      this.running.preempted = false;
      this.worker?.postMessage('stop');
      // The job resolves when its `bestmove` arrives (keeps the protocol in lock-step).
    }
  }

  public async warmup(): Promise<boolean> {
    return this.init();
  }

  public async analyze(fen: string, opts: AnalyzeOptions = {}): Promise<EngineEval> {
    const ok = await this.init();
    if (!ok || !this.worker) {
      return this.fallbackAnalyze(fen);
    }

    return new Promise<EngineEval>((resolve) => {
      const job: Job = {
        fen,
        depth: opts.depth ?? 12,
        movetimeMs: opts.movetimeMs ?? 350,
        multiPv: Math.max(1, Math.min(5, opts.multiPv ?? 1)),
        priority: opts.priority ?? 'user',
        resolve,
      };
      this.queue.push(job);

      // A user request pre-empts a running background search (which is re-queued, not lost).
      const run = this.running;
      if (job.priority === 'user' && run && run.job.priority === 'background' && !run.preempted && !run.aborted) {
        run.preempted = true;
        this.worker!.postMessage('stop');
        return;
      }
      this.pump();
    });
  }

  private fallbackAnalyze(fen: string): EngineEval {
    const chess = new Chess(fen);
    const best = findBestEndgameMove(fen, 4, 220);
    const rawWhite = evaluateEndgame(chess);
    const scoreCp = chess.turn() === 'w' ? rawWhite : -rawWhite;
    const bestMove = best ? `${best.from}${best.to}${best.promotion ?? ''}` : null;
    return {
      bestMove,
      scoreCp,
      mateIn: null,
      depth: 4,
      engine: 'fallback',
      lines: bestMove ? [{ move: bestMove, scoreCp, mateIn: null }] : [],
    };
  }
}

export const stockfish = new StockfishService();

export const PIECE_MAT: Record<string, number> = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

/** Pure material balance (centipawns) from `side`'s perspective. */
export function materialBalance(fen: string, side: 'white' | 'black'): number {
  const chess = new Chess(fen);
  let w = 0;
  let b = 0;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq) continue;
      if (sq.color === 'w') w += PIECE_MAT[sq.type] ?? 0;
      else b += PIECE_MAT[sq.type] ?? 0;
    }
  }
  return side === 'white' ? w - b : b - w;
}
