import { describe, it, expect, afterEach } from 'vitest';
import {
  generateMotifById,
  generateStockfishVerifiedMotif,
  getMotifGenStats,
  resetMotifGenStats,
  verifyMotifLine,
} from '../chess/motifGenerator';
import {
  isMotifDue,
  recommendedDifficulty,
  reviewMotifProgress,
} from '../srs/motifSrs';
import type { EngineEval, EngineLike, EngineLine } from '../chess/stockfish';

function makeEval(
  lines: EngineLine[],
  overrides: Partial<EngineEval> = {}
): EngineEval {
  const top = lines[0];
  return {
    bestMove: top?.move ?? null,
    scoreCp: top?.scoreCp ?? 0,
    mateIn: top?.mateIn ?? null,
    depth: 12,
    engine: 'stockfish-19',
    lines,
    ...overrides,
  };
}

describe('Seeded Motif Generation', () => {
  it('reproduces the exact same puzzle given the same seed', () => {
    const a = generateMotifById('motif-back-rank', 2, 123456);
    const b = generateMotifById('motif-back-rank', 2, 123456);
    expect(a.seed).toBe(123456);
    expect(a.fen).toBe(b.fen);
    expect(a.moves).toEqual(b.moves);
    expect(a.side).toBe(b.side);
    expect(a.blunderMove).toEqual(b.blunderMove);
  });

  it('produces varied puzzles across different seeds', () => {
    const fens = new Set<string>();
    for (let s = 1; s <= 8; s++) {
      fens.add(generateMotifById('motif-royal-fork', 1, s * 997).fen);
    }
    expect(fens.size).toBeGreaterThan(1);
  });
});

describe('verifyMotifLine (MultiPV uniqueness, mate length, defender replies)', () => {
  const forkCand = {
    fen: '2q1k3/8/8/8/2N5/8/5PPP/6K1 w - - 0 1',
    moves: ['Nd6+', 'Kd7', 'Nxc8'],
    isMate: false,
  };

  it('accepts a unique winning tactic with a sound defender reply', async () => {
    let call = 0;
    const analyze = async () => {
      call++;
      if (call === 1) {
        // User move 1: Nd6+ wins cleanly, 2nd move is equal
        return makeEval([
          { move: 'c4d6', scoreCp: 750, mateIn: null },
          { move: 'c4e5', scoreCp: 40, mateIn: null },
        ]);
      }
      if (call === 2) {
        // Defender reply: Kd7 is within 60 cp of best defence
        return makeEval([
          { move: 'e8f8', scoreCp: -720, mateIn: null },
          { move: 'e8d7', scoreCp: -750, mateIn: null },
        ]);
      }
      // User move 2: Nxc8 wins uniquely
      return makeEval([
        { move: 'd6c8', scoreCp: 850, mateIn: null },
        { move: 'd6f7', scoreCp: 20, mateIn: null },
      ]);
    };

    const res = await verifyMotifLine(forkCand, analyze);
    expect(res.verdict).toBe('ok');
    expect(res.firstEval?.bestMove).toBe('c4d6');
  });

  it('rejects a tactic when a second-best move also wins (non-unique)', async () => {
    const analyze = async () =>
      makeEval([
        { move: 'c4d6', scoreCp: 750, mateIn: null },
        { move: 'c4e5', scoreCp: 320, mateIn: null },
      ]);

    const res = await verifyMotifLine(forkCand, analyze);
    expect(res.verdict).toBe('fail');
  });

  it('rejects a tactic when the scripted defender reply is far worse than best defence', async () => {
    let call = 0;
    const analyze = async () => {
      call++;
      if (call === 1) {
        return makeEval([
          { move: 'c4d6', scoreCp: 750, mateIn: null },
          { move: 'c4e5', scoreCp: 20, mateIn: null },
        ]);
      }
      // Best defence is Kf8 (-200), scripted Kd7 (-750) is way worse -> not forced!
      return makeEval([
        { move: 'e8f8', scoreCp: -200, mateIn: null },
        { move: 'e8d7', scoreCp: -750, mateIn: null },
      ]);
    };

    const res = await verifyMotifLine(forkCand, analyze);
    expect(res.verdict).toBe('fail');
  });

  const mate2Cand = {
    fen: '6k1/5ppp/8/4r3/8/8/5PPP/1R4K1 w - - 0 1',
    moves: ['Rb8+', 'Re8', 'Rxe8#'],
    isMate: true,
  };

  it('rejects a mate puzzle when engine mate length does not match advertised mate-in-N', async () => {
    const analyze = async () =>
      makeEval([{ move: 'b1b8', scoreCp: 99970, mateIn: 3 }]);

    const res = await verifyMotifLine(mate2Cand, analyze);
    expect(res.verdict).toBe('fail');
  });

  it('rejects a mate-in-2 when a second move also forces mate in 2', async () => {
    const analyze = async () =>
      makeEval([
        { move: 'b1b8', scoreCp: 99980, mateIn: 2 },
        { move: 'b1d1', scoreCp: 99980, mateIn: 2 },
      ]);

    const res = await verifyMotifLine(mate2Cand, analyze);
    expect(res.verdict).toBe('fail');
  });

  it('accepts a mate-in-2 with exact mate length and sound defender reply', async () => {
    let call = 0;
    const analyze = async () => {
      call++;
      if (call === 1) {
        return makeEval([
          { move: 'b1b8', scoreCp: 99980, mateIn: 2 },
          { move: 'b1b7', scoreCp: 100, mateIn: null },
        ]);
      }
      if (call === 2) {
        // Defender is mated in 1 regardless
        return makeEval([{ move: 'e5e8', scoreCp: -99990, mateIn: -1 }]);
      }
      return makeEval([{ move: 'b8e8', scoreCp: 99990, mateIn: 1 }]);
    };

    const res = await verifyMotifLine(mate2Cand, analyze);
    expect(res.verdict).toBe('ok');
  });

  it('marks puzzle as unverified when Stockfish is unavailable', async () => {
    const fallbackEngine: EngineLike = {
      async analyze() {
        return makeEval([{ move: 'a1a8', scoreCp: 500, mateIn: null }], {
          engine: 'fallback',
        });
      },
    };
    const motif = await generateStockfishVerifiedMotif('motif-back-rank', 1, {
      engine: fallbackEngine,
    });
    expect(motif.verified).toBe(false);
    expect(motif.verifiedEval).toBeUndefined();
  });
});

describe('StockfishService queue & pre-emption', () => {
  const origWindow = globalThis.window;
  const origWorker = globalThis.Worker;

  afterEach(() => {
    (globalThis as Record<string, unknown>).window = origWindow;
    (globalThis as Record<string, unknown>).Worker = origWorker;
  });

  it('serializes searches and pre-empts background jobs without mixing bestmove replies', async () => {
    const sent: string[] = [];
    let workerInstance: FakeWorker | null = null;

    class FakeWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        workerInstance = this;
      }
      postMessage(msg: string) {
        sent.push(msg);
        if (msg === 'uci') {
          queueMicrotask(() => this.emit('uciok'));
        } else if (msg === 'isready') {
          queueMicrotask(() => this.emit('readyok'));
        }
      }
      emit(line: string) {
        this.onmessage?.({ data: line } as MessageEvent);
      }
      terminate() {}
    }

    (globalThis as Record<string, unknown>).Worker = FakeWorker;
    (globalThis as Record<string, unknown>).window = {
      location: { href: 'http://localhost/' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };

    // Dynamically import a fresh instance? Use the singleton only once in this test.
    const { stockfish } = await import('../chess/stockfish');

    // Start a background search
    const bgPromise = stockfish.analyze('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', {
      depth: 10,
      movetimeMs: 200,
      multiPv: 2,
      priority: 'background',
    });

    // Wait for worker boot and bg search to start
    await new Promise((r) => setTimeout(r, 10));
    expect(sent.some((m) => m.startsWith('go '))).toBe(true);

    // Now start a user-priority search while bg is running -> should send `stop` and NOT `go` yet!
    const userPromise = stockfish.analyze('7k/R7/5N2/8/8/8/6PP/6K1 w - - 0 1', {
      depth: 12,
      movetimeMs: 300,
      priority: 'user',
    });

    await new Promise((r) => setTimeout(r, 5));
    expect(sent[sent.length - 1]).toBe('stop');
    const goCountBeforeBestmove = sent.filter((m) => m.startsWith('go ')).length;
    expect(goCountBeforeBestmove).toBe(1);

    // Emit the stopped background search's bestmove -> user search must now start, NOT receive d1d8!
    workerInstance!.emit('bestmove d1d8');
    await new Promise((r) => setTimeout(r, 5));
    expect(sent.filter((m) => m.startsWith('go ')).length).toBe(2);

    // Emit user search's PV and bestmove
    workerInstance!.emit('info depth 12 multipv 1 score mate 1 pv a7h7');
    workerInstance!.emit('bestmove a7h7');

    const userRes = await userPromise;
    expect(userRes.bestMove).toBe('a7h7');
    expect(userRes.mateIn).toBe(1);
    expect(userRes.aborted).toBeUndefined();

    // The pre-empted background search must now be re-running automatically!
    await new Promise((r) => setTimeout(r, 5));
    expect(sent.filter((m) => m.startsWith('go ')).length).toBe(3);

    workerInstance!.emit('info depth 10 multipv 1 score mate 1 pv d1d8');
    workerInstance!.emit('info depth 10 multipv 2 score cp 30 pv d1d2');
    workerInstance!.emit('bestmove d1d8');

    const bgRes = await bgPromise;
    expect(bgRes.bestMove).toBe('d1d8');
    expect(bgRes.lines.length).toBe(2);
    expect(bgRes.lines[0].move).toBe('d1d8');
    expect(bgRes.lines[1].move).toBe('d1d2');
    expect(bgRes.lines[1].scoreCp).toBe(30);
  });
});

describe('Motif SRS, Elo rating & Telemetry', () => {
  it('updates Elo rating, SM-2 intervals, and adaptive difficulty recommendation', () => {
    const now = 1_700_000_000_000;
    expect(isMotifDue(undefined, now)).toBe(true);
    expect(recommendedDifficulty(undefined)).toBe(1);

    let p = reviewMotifProgress(undefined, 'motif-back-rank', 2, true, now);
    expect(p.rating).toBeGreaterThan(1200);
    expect(p.reps).toBe(1);
    expect(p.intervalDays).toBe(1);
    expect(isMotifDue(p, now + 1000)).toBe(false);
    expect(isMotifDue(p, now + 2 * 24 * 60 * 60 * 1000)).toBe(true);

    // Push rating above 1260 -> recommends L2
    for (let i = 0; i < 4; i++) {
      p = reviewMotifProgress(p, 'motif-back-rank', 2, true, now);
    }
    expect(recommendedDifficulty(p)).toBe(2);

    // Mistake resets reps, increments lapses, and lowers rating
    const prevRating = p.rating;
    p = reviewMotifProgress(p, 'motif-back-rank', 2, false, now);
    expect(p.reps).toBe(0);
    expect(p.lapses).toBe(1);
    expect(p.rating).toBeLessThan(prevRating);
  });

  it('records generation telemetry per recipe and difficulty', async () => {
    resetMotifGenStats();
    const fallbackEngine: EngineLike = {
      async analyze() {
        return makeEval([{ move: 'a1a8', scoreCp: 500, mateIn: null }], {
          engine: 'fallback',
        });
      },
    };
    await generateStockfishVerifiedMotif('motif-back-rank', 1, { engine: fallbackEngine });
    const stats = getMotifGenStats();
    expect(stats['motif-back-rank:1']).toBeDefined();
    expect(stats['motif-back-rank:1'].runs).toBe(1);
    expect(stats['motif-back-rank:1'].verified).toBe(0);
  });
});
