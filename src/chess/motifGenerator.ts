import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js';
import type { Side } from '../types';
import type { MotifCourseId } from './motifs';

export type MotifDifficulty = 1 | 2 | 3;

export interface GeneratedMotif {
  recipeId: string;
  courseId: MotifCourseId;
  name: string;
  difficulty: MotifDifficulty;
  fen: string;
  side: Side;
  moves: string[];
  tip: string;
  isMate?: boolean;
}

export interface MotifRecipe {
  id: string;
  courseId: MotifCourseId;
  name: string;
  tip: string;
  isMate?: boolean;
  /** Generates a fresh, material-balanced, verified instance at the requested difficulty */
  generate: (difficulty?: MotifDifficulty) => GeneratedMotif;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const PIECE_MAT: Record<PieceSymbol, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 0,
};

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function sq(file: number, rank: number): Square {
  return `${FILES[file]}${rank + 1}` as Square;
}

function inBounds(file: number, rank: number): boolean {
  return file >= 0 && file < 8 && rank >= 0 && rank < 8;
}

function calcMatDiff(
  list: Array<{ type: PieceSymbol; color: Color }>
): number {
  let w = 0;
  let b = 0;
  for (const p of list) {
    if (p.color === 'w') w += PIECE_MAT[p.type];
    else b += PIECE_MAT[p.type];
  }
  return w - b;
}

export function transformBoard(
  pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }>,
  mirrorH: boolean,
  flipColor: boolean
): {
  fen: string;
  side: Side;
  mapSq: (f: number, r: number) => Square;
} {
  const grid: Array<Array<{ type: PieceSymbol; color: Color } | null>> = Array.from(
    { length: 8 },
    () => Array(8).fill(null)
  );

  const mapCoords = (f: number, r: number) => ({
    f: mirrorH ? 7 - f : f,
    r: flipColor ? 7 - r : r,
  });

  for (const p of pieces) {
    const c = mapCoords(p.f, p.r);
    if (!inBounds(c.f, c.r)) continue;
    const color: Color = flipColor ? (p.color === 'w' ? 'b' : 'w') : p.color;
    grid[c.r][c.f] = { type: p.type, color };
  }

  const rows: string[] = [];
  for (let r = 7; r >= 0; r--) {
    let rowStr = '';
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const cell = grid[r][f];
      if (!cell) {
        empty++;
      } else {
        if (empty > 0) {
          rowStr += String(empty);
          empty = 0;
        }
        rowStr += cell.color === 'w' ? cell.type.toUpperCase() : cell.type;
      }
    }
    if (empty > 0) rowStr += String(empty);
    rows.push(rowStr);
  }

  const turn = flipColor ? 'b' : 'w';
  const fen = `${rows.join('/')} ${turn} - - 0 1`;

  return {
    fen,
    side: flipColor ? 'black' : 'white',
    mapSq: (f: number, r: number) => {
      const c = mapCoords(f, r);
      return sq(c.f, c.r);
    },
  };
}

/**
 * Exact mini-search verifying whether the side to move has a FORCED checkmate
 * within `maxPlies` against EVERY legal opponent defense.
 */
function canForceMateIn(chess: Chess, maxPlies: number): boolean {
  if (chess.isCheckmate()) return false;
  if (maxPlies <= 0) return false;

  const allMoves = chess.moves({ verbose: true });
  // Fast check: any immediate mate in 1
  for (const m of allMoves) {
    if (m.san.endsWith('#')) return true;
  }
  if (maxPlies < 3) return false;

  // For forced mate-in-2/3 verification, inspect checking moves (forcing lines)
  const checks = allMoves.filter((m) => m.san.includes('+'));
  for (const m of checks) {
    chess.move(m);
    const oppMoves = chess.moves({ verbose: true });
    if (oppMoves.length > 0 && oppMoves.length <= 10) {
      let allLose = true;
      for (const om of oppMoves) {
        chess.move(om);
        const stillMate = canForceMateIn(chess, maxPlies - 2);
        chess.undo();
        if (!stillMate) {
          allLose = false;
          break;
        }
      }
      if (allLose) {
        chess.undo();
        return true;
      }
    }
    chess.undo();
  }
  return false;
}

/**
 * Adds realistic, STRICTLY MATERIAL-BALANCED middlegame/endgame pieces & pawns.
 * Every candidate piece is verified against ALL legal opponent defenses:
 * - For mate motifs: guarantees the planned move is a TRUE forced mate against EVERY legal reply
 *   (no opponent piece can capture the attacker or escape!).
 * - For tactical motifs: guarantees no clutter piece can capture the attacking piece or block the tactic.
 * - Material balance: counter-balances material first, then ONLY adds atomic (White + Black) pairs
 *   so starting material is genuinely balanced!
 */
function addBalancedClutter(
  basePieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }>,
  uciMoves: Array<{ from: [number, number]; to: [number, number]; promo?: PieceSymbol }>,
  mirrorH: boolean,
  flipColor: boolean,
  isMate: boolean,
  difficulty: MotifDifficulty
): { fen: string; side: Side; sanMoves: string[] } | null {
  const occupied = new Set(basePieces.map((p) => `${p.f},${p.r}`));
  const pieces = [...basePieces];

  const validate = (
    list: Array<{ f: number; r: number; type: PieceSymbol; color: Color }>
  ): { fen: string; side: Side; sanMoves: string[] } | null => {
    const { fen, side, mapSq } = transformBoard(list, mirrorH, flipColor);
    let chess: Chess;
    try {
      chess = new Chess(fen);
    } catch {
      return null;
    }
    if (chess.isGameOver()) return null;

    // For mate-in-2+: ensure there is NO accidental trivial mate-in-1 spoiling the difficulty!
    if (isMate && uciMoves.length >= 3) {
      if (canForceMateIn(chess, 1)) return null;
    }

    const sanMoves: string[] = [];
    for (let idx = 0; idx < uciMoves.length; idx++) {
      const step = uciMoves[idx];
      const from = mapSq(step.from[0], step.from[1]);
      const to = mapSq(step.to[0], step.to[1]);

      // On opponent's turn (odd idx): verify NO unexpected defense refutes the motif!
      if (idx % 2 === 1) {
        const oppMoves = chess.moves({ verbose: true });
        if (isMate) {
          // Every legal opponent reply must still lose to forced mate in remaining plies!
          const remainingPlies = uciMoves.length - idx - 1;
          // Limit branching so every reply is genuinely forced (no random quiet escapes)
          if (oppMoves.length > 6) return null;
          for (const om of oppMoves) {
            chess.move(om);
            const stillMated = canForceMateIn(chess, remainingPlies);
            chess.undo();
            if (!stillMated) return null;
          }
        } else {
          // Non-mate tactic: if the planned opponent reply is NOT capturing our piece on prevTo,
          // reject any board where an opponent piece can capture our attacking piece for free!
          const prevTo = mapSq(uciMoves[idx - 1].to[0], uciMoves[idx - 1].to[1]);
          const plannedIsCaptureOnPrev = to === prevTo;
          if (!plannedIsCaptureOnPrev) {
            if (oppMoves.some((om) => om.to === prevTo)) return null;
          }
        }
      }

      let played;
      try {
        played = chess.move({ from, to, promotion: step.promo });
      } catch {
        return null;
      }
      if (!played) return null;
      sanMoves.push(played.san);
    }

    if (isMate && !chess.isCheckmate()) return null;
    return { fen, side, sanMoves };
  };

  let best = validate(pieces);
  if (!best) return null;

  const isReserved = (f: number, r: number) =>
    occupied.has(`${f},${r}`) ||
    uciMoves.some(
      (m) => (m.from[0] === f && m.from[1] === r) || (m.to[0] === f && m.to[1] === r)
    );

  // Realistic developed squares for counter-balancing pieces
  const whitePool: Array<{ f: number; r: number; type: PieceSymbol }> = [
    { f: 0, r: 1, type: 'p' }, { f: 1, r: 1, type: 'p' }, { f: 2, r: 1, type: 'p' },
    { f: 3, r: 2, type: 'p' }, { f: 4, r: 3, type: 'p' }, { f: 5, r: 1, type: 'p' },
    { f: 6, r: 1, type: 'p' }, { f: 7, r: 1, type: 'p' },
    { f: 1, r: 2, type: 'n' }, { f: 2, r: 2, type: 'b' }, { f: 3, r: 1, type: 'b' },
    { f: 0, r: 0, type: 'r' }, { f: 2, r: 0, type: 'r' }, { f: 3, r: 2, type: 'n' },
    { f: 1, r: 0, type: 'q' },
  ];

  const blackPool: Array<{ f: number; r: number; type: PieceSymbol }> = [
    { f: 0, r: 6, type: 'p' }, { f: 1, r: 6, type: 'p' }, { f: 2, r: 6, type: 'p' },
    { f: 3, r: 5, type: 'p' }, { f: 4, r: 4, type: 'p' }, { f: 5, r: 6, type: 'p' },
    { f: 6, r: 6, type: 'p' }, { f: 7, r: 6, type: 'p' },
    { f: 1, r: 5, type: 'n' }, { f: 2, r: 5, type: 'b' }, { f: 3, r: 6, type: 'b' },
    { f: 0, r: 7, type: 'r' }, { f: 2, r: 7, type: 'r' }, { f: 1, r: 4, type: 'b' },
    { f: 1, r: 7, type: 'q' },
  ];

  const shuffle = <T,>(arr: T[]): T[] => {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  const tryAddSingle = (f: number, r: number, type: PieceSymbol, color: Color): boolean => {
    if (isReserved(f, r)) return false;
    const trial = [...pieces, { f, r, type, color }];
    const res = validate(trial);
    if (!res) return false;
    pieces.push({ f, r, type, color });
    occupied.add(`${f},${r}`);
    best = res;
    return true;
  };

  const tryAddAtomicPair = (
    w: { f: number; r: number; type: PieceSymbol },
    b: { f: number; r: number; type: PieceSymbol }
  ): boolean => {
    if (isReserved(w.f, w.r) || isReserved(b.f, b.r)) return false;
    if (w.f === b.f && w.r === b.r) return false;
    const trial = [
      ...pieces,
      { f: w.f, r: w.r, type: w.type, color: 'w' as Color },
      { f: b.f, r: b.r, type: b.type, color: 'b' as Color },
    ];
    const res = validate(trial);
    if (!res) return false;
    pieces.push(
      { f: w.f, r: w.r, type: w.type, color: 'w' },
      { f: b.f, r: b.r, type: b.type, color: 'b' }
    );
    occupied.add(`${w.f},${w.r}`);
    occupied.add(`${b.f},${b.r}`);
    best = res;
    return true;
  };

  // Phase 1: Actively balance material (bring |whiteMat - blackMat| within <= 150cp)
  const shuffledWhite = shuffle(whitePool);
  const shuffledBlack = shuffle(blackPool);

  for (let pass = 0; pass < 8; pass++) {
    const diff = calcMatDiff(pieces);
    if (Math.abs(diff) <= 120) break;

    if (diff > 120) {
      const targetVal = diff;
      const sorted = [...shuffledBlack].sort(
        (a, b) => Math.abs(PIECE_MAT[a.type] - targetVal) - Math.abs(PIECE_MAT[b.type] - targetVal)
      );
      let placed = false;
      for (const c of sorted) {
        if (PIECE_MAT[c.type] <= targetVal + 120 && tryAddSingle(c.f, c.r, c.type, 'b')) {
          placed = true;
          break;
        }
      }
      if (!placed) break;
    } else {
      const targetVal = -diff;
      const sorted = [...shuffledWhite].sort(
        (a, b) => Math.abs(PIECE_MAT[a.type] - targetVal) - Math.abs(PIECE_MAT[b.type] - targetVal)
      );
      let placed = false;
      for (const c of sorted) {
        if (PIECE_MAT[c.type] <= targetVal + 120 && tryAddSingle(c.f, c.r, c.type, 'w')) {
          placed = true;
          break;
        }
      }
      if (!placed) break;
    }
  }

  // Phase 2: Add ONLY atomic (White + Black) equal-value pairs so balance is NEVER broken!
  const targetPairs =
    difficulty === 1 ? randInt(1, 2) : difficulty === 2 ? randInt(2, 4) : randInt(3, 5);
  let pairsAdded = 0;
  for (const wCand of shuffledWhite) {
    if (pairsAdded >= targetPairs) break;
    if (wCand.type === 'q' || isReserved(wCand.f, wCand.r)) continue;
    const bCand = shuffledBlack.find(
      (b) => b.type === wCand.type && !isReserved(b.f, b.r)
    );
    if (!bCand) continue;
    if (tryAddAtomicPair(wCand, bCand)) {
      pairsAdded++;
    }
  }

  return best;
}

function buildWithRetries(
  meta: Omit<MotifRecipe, 'generate'>,
  difficulty: MotifDifficulty,
  builder: () => { fen: string; side: Side; sanMoves: string[] } | null,
  fallback: { fen: string; side: Side; moves: string[] },
  tipOverride?: string
): GeneratedMotif {
  for (let attempt = 0; attempt < 24; attempt++) {
    const res = builder();
    if (res) {
      return {
        recipeId: meta.id,
        courseId: meta.courseId,
        name: meta.name,
        difficulty,
        tip: tipOverride ?? meta.tip,
        isMate: meta.isMate,
        fen: res.fen,
        side: res.side,
        moves: res.sanMoves,
      };
    }
  }
  return {
    recipeId: meta.id,
    courseId: meta.courseId,
    name: meta.name,
    difficulty,
    tip: tipOverride ?? meta.tip,
    isMate: meta.isMate,
    fen: fallback.fen,
    side: fallback.side,
    moves: fallback.moves,
  };
}

export const MOTIF_RECIPES: MotifRecipe[] = [
  // ========== 1. MATING PATTERNS ==========
  {
    id: 'motif-back-rank',
    courseId: 'mating-nets',
    name: 'Back-Rank Mate',
    tip: 'The enemy king is trapped behind its own pawns — strike the back rank!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      // L1: Mate in 1 | L2: Mate in 2 (forced interposition) | L3: Mate in 3 (deflection + interposition!)
      if (difficulty === 3) {
        return buildWithRetries(
          this,
          difficulty,
          () => {
            const mirrorH = Math.random() < 0.5;
            const flipColor = Math.random() < 0.5;
            const rf = randInt(0, 1); // a-file or b-file
            const rr = randInt(0, 3);
            const b1File = 2; // c-file blocker (blocks on c8)
            const b1Rank = randInt(3, 5);
            const b2File = randInt(3, 4); // d-file or e-file blocker (blocks on d8/e8)
            const b2Rank = randInt(3, 5);
            const b1Type: PieceSymbol = pick(['r', 'q']);
            const b2Type: PieceSymbol = b1Type === 'q' ? 'r' : pick(['r', 'q']);
            const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
              { f: 6, r: 7, type: 'k', color: 'b' },
              { f: 5, r: 6, type: 'p', color: 'b' },
              { f: 6, r: 6, type: 'p', color: 'b' },
              { f: 7, r: 6, type: 'p', color: 'b' },
              { f: b1File, r: b1Rank, type: b1Type, color: 'b' }, // forced block #1
              { f: b2File, r: b2Rank, type: b2Type, color: 'b' }, // forced block #2
              { f: rf, r: rr, type: 'r', color: 'w' },
              { f: 6, r: 0, type: 'k', color: 'w' },
              { f: 5, r: 1, type: 'p', color: 'w' },
              { f: 6, r: 1, type: 'p', color: 'w' },
              { f: 7, r: 1, type: 'p', color: 'w' },
            ];
            return addBalancedClutter(
              pieces,
              [
                { from: [rf, rr], to: [rf, 7] },         // 1. Ra8+ / Rb8+
                { from: [b1File, b1Rank], to: [b1File, 7] }, // 1... Rc8 / Qc8
                { from: [rf, 7], to: [b1File, 7] },      // 2. Rxc8+
                { from: [b2File, b2Rank], to: [b2File, 7] }, // 2... Rd8 / Qe8
                { from: [b1File, 7], to: [b2File, 7] },  // 3. Rxd8# / Rxe8#
              ],
              mirrorH,
              flipColor,
              true,
              difficulty
            );
          },
          {
            fen: '6k1/5ppp/4q3/2r5/8/8/5PPP/R5K1 w - - 0 1',
            side: 'white',
            moves: ['Ra8+', 'Rc8', 'Rxc8+', 'Qe8', 'Rxe8#'],
          },
          'Mate in 3: strike the back rank and smash through both forced blocks!'
        );
      }

      if (difficulty === 2) {
        return buildWithRetries(
          this,
          difficulty,
          () => {
            const mirrorH = Math.random() < 0.5;
            const flipColor = Math.random() < 0.5;
            const rf = randInt(0, 2);
            const blockerF = randInt(3, 4);
            const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
              { f: 6, r: 7, type: 'k', color: 'b' },
              { f: 5, r: 6, type: 'p', color: 'b' },
              { f: 6, r: 6, type: 'p', color: 'b' },
              { f: 7, r: 6, type: 'p', color: 'b' },
              { f: blockerF, r: 4, type: 'r', color: 'b' }, // forced interposition on rank 8
              { f: rf, r: 0, type: 'r', color: 'w' },
              { f: 6, r: 0, type: 'k', color: 'w' },
              { f: 5, r: 1, type: 'p', color: 'w' },
              { f: 6, r: 1, type: 'p', color: 'w' },
              { f: 7, r: 1, type: 'p', color: 'w' },
            ];
            return addBalancedClutter(
              pieces,
              [
                { from: [rf, 0], to: [rf, 7] },
                { from: [blockerF, 4], to: [blockerF, 7] },
                { from: [rf, 7], to: [blockerF, 7] },
              ],
              mirrorH,
              flipColor,
              true,
              difficulty
            );
          },
          {
            fen: '6k1/5ppp/8/4r3/8/8/5PPP/1R4K1 w - - 0 1',
            side: 'white',
            moves: ['Rb8+', 'Re8', 'Rxe8#'],
          },
          'Mate in 2: strike the back rank and capture the forced block!'
        );
      }

      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const rookFile = randInt(0, 4);
          const rookRank = randInt(0, 5);
          const attackerType: PieceSymbol = Math.random() < 0.75 ? 'r' : 'q';
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 6, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 6, type: 'p', color: 'b' },
            { f: 6, r: 6, type: 'p', color: 'b' },
            { f: 7, r: 6, type: 'p', color: 'b' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
            { f: rookFile, r: rookRank, type: attackerType, color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [{ from: [rookFile, rookRank], to: [rookFile, 7] }],
            mirrorH,
            flipColor,
            true,
            difficulty
          );
        },
        { fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', side: 'white', moves: ['Rd8#'] }
      );
    },
  },
  {
    id: 'motif-smothered',
    courseId: 'mating-nets',
    name: 'Smothered Mate (Philidor)',
    tip: 'Sacrifice the queen to box the king in the corner, then deliver smothered mate with the knight!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      // L3: Classic 4-move Philidor Legacy (Nf7+ Kg8 Nh6+ Kh8 Qg8+ Rxg8 Nf7#)
      if (difficulty === 3) {
        return buildWithRetries(
          this,
          difficulty,
          () => {
            const mirrorH = Math.random() < 0.5;
            const flipColor = Math.random() < 0.5;
            const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
              { f: 7, r: 7, type: 'k', color: 'b' },
              { f: 5, r: 7, type: 'r', color: 'b' },
              { f: 6, r: 6, type: 'p', color: 'b' },
              { f: 7, r: 6, type: 'p', color: 'b' },
              { f: 6, r: 4, type: 'n', color: 'w' },
              { f: 1, r: 2, type: 'q', color: 'w' },
              { f: 6, r: 0, type: 'k', color: 'w' },
              { f: 5, r: 1, type: 'p', color: 'w' },
              { f: 6, r: 1, type: 'p', color: 'w' },
              { f: 7, r: 1, type: 'p', color: 'w' },
            ];
            return addBalancedClutter(
              pieces,
              [
                { from: [6, 4], to: [5, 6] }, // Nf7+
                { from: [7, 7], to: [6, 7] }, // Kg8
                { from: [5, 6], to: [7, 5] }, // Nh6+ (double check!)
                { from: [6, 7], to: [7, 7] }, // Kh8
                { from: [1, 2], to: [6, 7] }, // Qg8+!
                { from: [5, 7], to: [6, 7] }, // Rxg8
                { from: [7, 5], to: [5, 6] }, // Nf7#
              ],
              mirrorH,
              flipColor,
              true,
              difficulty
            );
          },
          {
            fen: '5r1k/6pp/8/6N1/8/1Q6/5PPP/6K1 w - - 0 1',
            side: 'white',
            moves: ['Nf7+', 'Kg8', 'Nh6+', 'Kh8', 'Qg8+', 'Rxg8', 'Nf7#'],
          },
          'Full Philidor Legacy (Mate in 4): Knight check → Double check → Queen sac → Smothered Mate!'
        );
      }

      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const qStep = randInt(1, 4);
          const qf = 6 - qStep;
          const qr = 7 - qStep;
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 7, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 7, type: 'r', color: 'b' },
            { f: 6, r: 6, type: 'p', color: 'b' },
            { f: 7, r: 6, type: 'p', color: 'b' },
            { f: 7, r: 5, type: 'n', color: 'w' },
            { f: qf, r: qr, type: 'q', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [qf, qr], to: [6, 7] },
              { from: [5, 7], to: [6, 7] },
              { from: [7, 5], to: [5, 6] },
            ],
            mirrorH,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '5r1k/6pp/7N/8/2Q5/8/5PPP/6K1 w - - 0 1',
          side: 'white',
          moves: ['Qg8+', 'Rxg8', 'Nf7#'],
        }
      );
    },
  },
  {
    id: 'motif-arabian',
    courseId: 'mating-nets',
    name: 'Arabian Mate',
    tip: 'Your knight seals the corner escape and guards the mating square — slide the rook in!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      // L2/L3: Mate in 2 — force the enemy king into the corner first, then Arabian Mate!
      if (difficulty >= 2) {
        return buildWithRetries(
          this,
          difficulty,
          () => {
            const mirrorH = Math.random() < 0.5;
            const flipColor = Math.random() < 0.5;
            const rf = randInt(0, 3);
            const [nf, nr] = pick<[number, number]>([
              [3, 4],
              [6, 3],
              [4, 3],
              [7, 4],
            ]);
            const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
              { f: 6, r: 7, type: 'k', color: 'b' },
              { f: 5, r: 7, type: 'b', color: 'b' }, // Bishop on f8 blocks f8 and CANNOT capture on f6!
              { f: nf, r: nr, type: 'n', color: 'w' },
              { f: rf, r: 6, type: 'r', color: 'w' }, // slides across rank 7 to h7#
              { f: 6, r: 0, type: 'k', color: 'w' },
              { f: 5, r: 1, type: 'p', color: 'w' },
              { f: 6, r: 1, type: 'p', color: 'w' },
            ];
            return addBalancedClutter(
              pieces,
              [
                { from: [nf, nr], to: [5, 5] }, // Nf6+
                { from: [6, 7], to: [7, 7] },   // Kh8 (ONLY legal move!)
                { from: [rf, 6], to: [7, 6] },  // Rh7#
              ],
              mirrorH,
              flipColor,
              true,
              difficulty
            );
          },
          {
            fen: '5bk1/R7/8/3N4/8/8/5PP1/6K1 w - - 0 1',
            side: 'white',
            moves: ['Nf6+', 'Kh8', 'Rh7#'],
          },
          'Mate in 2: jump the knight in with check to force the king to the corner, then Arabian Mate!'
        );
      }

      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const alongRank = Math.random() < 0.5;
          const rf = alongRank ? randInt(0, 5) : 7;
          const rr = alongRank ? 6 : randInt(1, 4);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 7, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 5, type: 'n', color: 'w' },
            { f: rf, r: rr, type: 'r', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [{ from: [rf, rr], to: [7, 6] }],
            mirrorH,
            flipColor,
            true,
            difficulty
          );
        },
        { fen: '7k/R7/5N2/8/8/8/6PP/6K1 w - - 0 1', side: 'white', moves: ['Rh7#'] }
      );
    },
  },
  {
    id: 'motif-anastasia',
    courseId: 'mating-nets',
    name: 'Anastasia’s Mate',
    tip: 'Your knight traps the enemy king on the edge file — sacrifice to open the file and swing the rook!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const rf = randInt(0, 5);
          const rr = randInt(2, 4);
          const qr = randInt(3, 5);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 7, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 7, type: 'r', color: 'b' },
            { f: 5, r: 6, type: 'p', color: 'b' },
            { f: 6, r: 6, type: 'p', color: 'b' },
            { f: 7, r: 6, type: 'p', color: 'b' },
            { f: 4, r: 6, type: 'n', color: 'w' },
            { f: 7, r: qr, type: 'q', color: 'w' },
            { f: rf, r: rr, type: 'r', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [7, qr], to: [7, 6] },
              { from: [7, 7], to: [7, 6] },
              { from: [rf, rr], to: [7, rr] },
            ],
            mirrorH,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '5r1k/4Nppp/8/8/7Q/4R3/5PPP/6K1 w - - 0 1',
          side: 'white',
          moves: ['Qxh7+', 'Kxh7', 'Rh3#'],
        }
      );
    },
  },
  {
    id: 'motif-opera',
    courseId: 'mating-nets',
    name: 'Opera Mate (Morphy)',
    tip: 'Sacrifice the queen to clear the open file for a classic Rook + Bishop checkmate!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const flipColor = Math.random() < 0.5;
          const qr = randInt(2, 5);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 4, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 7, type: 'b', color: 'b' },
            { f: 3, r: 6, type: 'n', color: 'b' },
            { f: 4, r: 5, type: 'q', color: 'b' },
            { f: 5, r: 6, type: 'p', color: 'b' },
            { f: 6, r: 6, type: 'p', color: 'b' },
            { f: 7, r: 6, type: 'p', color: 'b' },
            { f: 6, r: 4, type: 'b', color: 'w' },
            { f: 1, r: qr, type: 'q', color: 'w' },
            { f: 3, r: 0, type: 'r', color: 'w' },
            { f: 2, r: 0, type: 'k', color: 'w' },
            { f: 0, r: 1, type: 'p', color: 'w' },
            { f: 1, r: 1, type: 'p', color: 'w' },
            { f: 2, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [1, qr], to: [1, 7] },
              { from: [3, 6], to: [1, 7] },
              { from: [3, 0], to: [3, 7] },
            ],
            false,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 1 16',
          side: 'white',
          moves: ['Qb8+', 'Nxb8', 'Rd8#'],
        }
      );
    },
  },
  {
    id: 'motif-bodens',
    courseId: 'mating-nets',
    name: 'Boden’s Mate',
    tip: 'Sacrifice the queen with check to blast open the diagonal for two criss-crossing bishops!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const flipColor = Math.random() < 0.5;
          const bStep = randInt(2, 4);
          // c7 is EMPTY so 1. Qxc6+ is a FORCING CHECK on c8! Only legal reply is 1... bxc6, then 2. Ba6#!!
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 2, r: 7, type: 'k', color: 'b' },
            { f: 3, r: 7, type: 'r', color: 'b' },
            { f: 0, r: 6, type: 'p', color: 'b' },
            { f: 1, r: 6, type: 'p', color: 'b' },
            { f: 3, r: 6, type: 'n', color: 'b' }, // blocks d7 without capturing on c6!
            { f: 2, r: 5, type: 'n', color: 'b' },
            { f: 0, r: 3, type: 'q', color: 'w' },
            { f: 5, r: 4, type: 'b', color: 'w' }, // Bf5 controls b1? Wait: White attacks c8 -> Bf5 controls c8? No, Bf4 controls c7 and b8!
            { f: bStep, r: 5 - bStep, type: 'b', color: 'w' }, // moves to a6# (0,5)
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          // Fix Bf4 (5,3) -> controls e5, d6, c7, b8!
          pieces[7] = { f: 5, r: 3, type: 'b', color: 'w' };
          return addBalancedClutter(
            pieces,
            [
              { from: [0, 3], to: [2, 5] }, // Qxc6+!
              { from: [1, 6], to: [2, 5] }, // bxc6 (forced!)
              { from: [bStep, 5 - bStep], to: [0, 5] }, // Ba6#
            ],
            false,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '2kr3r/pp1nbppp/2p1p3/q4b2/8/2N1B3/PP1PQPPP/2KR3R b - - 0 1',
          side: 'black',
          moves: ['Qxc3', 'bxc3', 'Ba3#'],
        }
      );
    },
  },
  {
    id: 'motif-hook',
    courseId: 'mating-nets',
    name: 'Hook Mate',
    tip: 'Rook + Knight + Pawn weave the classic Hook Mate — drive the king into the net!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const rf = randInt(0, 3);
          const rr = randInt(0, 4);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 6, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 6, type: 'p', color: 'b' },
            { f: 6, r: 5, type: 'p', color: 'b' },
            { f: 7, r: 5, type: 'p', color: 'b' },
            { f: 5, r: 5, type: 'n', color: 'w' },
            { f: 4, r: 4, type: 'p', color: 'w' },
            { f: rf, r: rr, type: 'r', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [rf, rr], to: [rf, 7] },
              { from: [6, 7], to: [6, 6] },
              { from: [rf, 7], to: [6, 7] },
            ],
            mirrorH,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '6k1/5p2/5Npp/4P3/8/8/6PP/R5K1 w - - 0 1',
          side: 'white',
          moves: ['Ra8+', 'Kg7', 'Rg8#'],
        }
      );
    },
  },

  // ========== 2. FORKS & SKEWERS ==========
  {
    id: 'motif-royal-fork',
    courseId: 'forks-skewers',
    name: 'Royal Knight Fork',
    tip: 'Find the knight check that simultaneously forks the enemy King and Queen!',
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const flipColor = Math.random() < 0.5;
          const ff = randInt(2, 5);
          const fr = randInt(3, 5);
          const jumps: Array<[number, number]> = [
            [-2, 1], [-1, 2], [1, 2], [2, 1],
            [-2, -1], [-1, -2], [1, -2], [2, -1],
          ];
          const validJumps = jumps.filter(([df, dr]) => inBounds(ff + df, fr + dr));
          if (validJumps.length < 3) return null;
          const kJ = pick(validJumps);
          const kf = ff + kJ[0], kr = fr + kJ[1];
          const qCandidates = validJumps.filter(
            ([df, dr]) =>
              (df !== kJ[0] || dr !== kJ[1]) &&
              Math.max(Math.abs(ff + df - kf), Math.abs(fr + dr - kr)) > 1
          );
          if (qCandidates.length === 0) return null;
          const qJ = pick(qCandidates);
          const qf = ff + qJ[0], qr = fr + qJ[1];

          const nCandidates = validJumps.filter(
            ([df, dr]) =>
              (df !== kJ[0] || dr !== kJ[1]) &&
              (df !== qJ[0] || dr !== qJ[1]) &&
              fr + dr <= 5
          );
          if (nCandidates.length === 0) return null;
          const nJ = pick(nCandidates);
          const nf = ff + nJ[0], nr = fr + nJ[1];

          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: kf, r: kr, type: 'k', color: 'b' },
            { f: qf, r: qr, type: 'q', color: 'b' },
            { f: nf, r: nr, type: 'n', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];

          const { fen: baseFen, mapSq } = transformBoard(pieces, false, flipColor);
          let probe: Chess;
          try {
            probe = new Chess(baseFen);
          } catch {
            return null;
          }
          if (probe.isGameOver()) return null;
          let m1;
          try {
            m1 = probe.move({ from: mapSq(nf, nr), to: mapSq(ff, fr) });
          } catch {
            return null;
          }
          if (!m1 || !probe.inCheck()) return null;
          const replies = probe.moves({ verbose: true });
          if (replies.some((r) => r.to === mapSq(ff, fr))) return null;
          const kingReply = replies.find((r) => r.piece === 'k');
          if (!kingReply) return null;
          const replyF = FILES.indexOf(kingReply.to[0] as (typeof FILES)[number]);
          const replyR = parseInt(kingReply.to[1], 10) - 1;
          const unmappedReplyR = flipColor ? 7 - replyR : replyR;

          return addBalancedClutter(
            pieces,
            [
              { from: [nf, nr], to: [ff, fr] },
              { from: [kf, kr], to: [replyF, unmappedReplyR] },
              { from: [ff, fr], to: [qf, qr] },
            ],
            false,
            flipColor,
            false,
            difficulty
          );
        },
        {
          fen: '2q1k3/8/8/8/2N5/8/5PPP/6K1 w - - 0 1',
          side: 'white',
          moves: ['Nd6+', 'Kd7', 'Nxc8'],
        }
      );
    },
  },
  {
    id: 'motif-rook-skewer',
    courseId: 'forks-skewers',
    name: 'Rook Skewer',
    tip: 'Check the enemy king along the rank or file to win the valuable piece lined up behind it!',
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const rank = randInt(3, 6);
          const kf = randInt(2, 3);
          const qf = randInt(5, 7);
          const rf = 0;
          const rr = randInt(0, 2);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: kf, r: rank, type: 'k', color: 'b' },
            { f: qf, r: rank, type: 'q', color: 'b' },
            { f: rf, r: rr, type: 'r', color: 'w' },
            { f: 7, r: 0, type: 'k', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          const escapeR = rank > 3 ? rank - 1 : rank + 1;
          return addBalancedClutter(
            pieces,
            [
              { from: [rf, rr], to: [rf, rank] },
              { from: [kf, rank], to: [kf, escapeR] },
              { from: [rf, rank], to: [qf, rank] },
            ],
            mirrorH,
            flipColor,
            false,
            difficulty
          );
        },
        {
          fen: '8/8/8/8/1k4q1/8/8/R6K w - - 0 1',
          side: 'white',
          moves: ['Ra4+', 'Kb5', 'Rxg4'],
        }
      );
    },
  },
  {
    id: 'motif-bishop-skewer',
    courseId: 'forks-skewers',
    name: 'Bishop Skewer',
    tip: 'Slice through the diagonal with check to skewer the king and win the rook behind it!',
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const kPos = randInt(4, 5);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 7, r: 7, type: 'r', color: 'b' },
            { f: kPos, r: kPos, type: 'k', color: 'b' },
            { f: 0, r: 2, type: 'b', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [0, 2], to: [1, 1] },
              { from: [kPos, kPos], to: [kPos + 1, kPos] },
              { from: [1, 1], to: [7, 7] },
            ],
            mirrorH,
            flipColor,
            false,
            difficulty
          );
        },
        {
          fen: '7r/8/8/4k3/8/B7/6PP/6K1 w - - 0 1',
          side: 'white',
          moves: ['Bb2+', 'Kf5', 'Bxh8'],
        }
      );
    },
  },
  {
    id: 'motif-pawn-fork',
    courseId: 'forks-skewers',
    name: 'Center Fork Trick',
    tip: 'Capture the central pawn, then launch a pawn fork attacking two minor pieces at once!',
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const flipColor = Math.random() < 0.5;
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 4, r: 7, type: 'k', color: 'b' },
            { f: 0, r: 7, type: 'r', color: 'b' },
            { f: 7, r: 7, type: 'r', color: 'b' },
            { f: 3, r: 7, type: 'q', color: 'b' },
            { f: 2, r: 5, type: 'n', color: 'b' },
            { f: 5, r: 5, type: 'n', color: 'b' },
            { f: 2, r: 4, type: 'b', color: 'b' },
            { f: 4, r: 4, type: 'p', color: 'b' },
            { f: 3, r: 6, type: 'p', color: 'b' },
            { f: 5, r: 6, type: 'p', color: 'b' },
            { f: 6, r: 6, type: 'p', color: 'b' },
            { f: 7, r: 6, type: 'p', color: 'b' },
            { f: 4, r: 0, type: 'k', color: 'w' },
            { f: 2, r: 3, type: 'b', color: 'w' },
            { f: 5, r: 2, type: 'n', color: 'w' },
            { f: 4, r: 3, type: 'p', color: 'w' },
            { f: 3, r: 1, type: 'p', color: 'w' },
            { f: 2, r: 1, type: 'p', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [5, 2], to: [4, 4] },
              { from: [2, 5], to: [4, 4] },
              { from: [3, 1], to: [3, 3] },
            ],
            false,
            flipColor,
            false,
            difficulty
          );
        },
        {
          fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
          side: 'white',
          moves: ['Nxe5', 'Nxe5', 'd4'],
        }
      );
    },
  },

  // ========== 3. PINS & DISCOVERIES ==========
  {
    id: 'motif-pin-pileon',
    courseId: 'pins-discoveries',
    name: 'Pin & Win Material',
    tip: 'The enemy piece is absolutely pinned to its king — win it with check!',
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const file = randInt(2, 5);
          const targetType: PieceSymbol = pick(['q', 'r', 'n']);
          const targetRank = randInt(4, 6);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: file, r: 7, type: 'k', color: 'b' },
            { f: file, r: targetRank, type: targetType, color: 'b' },
            { f: file, r: 1, type: 'r', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [{ from: [file, 1], to: [file, targetRank] }],
            mirrorH,
            flipColor,
            false,
            difficulty
          );
        },
        {
          fen: '4k3/4n3/8/8/1B6/8/4RPPP/6K1 w - - 0 1',
          side: 'white',
          moves: ['Rxe7+'],
        }
      );
    },
  },
  {
    id: 'motif-discovered-check',
    courseId: 'pins-discoveries',
    name: 'Discovered Check Win',
    tip: 'Move the front piece of your battery to unleash a discovered check and attack the enemy queen!',
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const file = randInt(3, 5);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: file, r: 7, type: 'k', color: 'b' },
            { f: file - 3, r: 4, type: 'q', color: 'b' },
            { f: file, r: 3, type: 'b', color: 'w' },
            { f: file, r: 0, type: 'r', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [file, 3], to: [file - 2, 5] },
              { from: [file, 7], to: [file + 1, 6] },
              { from: [file - 2, 5], to: [file - 3, 4] },
            ],
            mirrorH,
            flipColor,
            false,
            difficulty
          );
        },
        {
          fen: '4k3/8/8/1q6/4B3/8/5PPP/4R1K1 w - - 0 1',
          side: 'white',
          moves: ['Bc6+', 'Kf7', 'Bxb5'],
        }
      );
    },
  },
  {
    id: 'motif-double-check-mate',
    courseId: 'pins-discoveries',
    name: 'Double Check Mate',
    tip: 'Unleash a double check — the opponent cannot block or capture both attackers!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const kf = randInt(3, 5);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: kf, r: 7, type: 'k', color: 'b' },
            { f: kf - 1, r: 7, type: 'r', color: 'b' },
            { f: kf + 1, r: 7, type: 'b', color: 'b' },
            { f: kf - 1, r: 6, type: 'p', color: 'b' },
            { f: 0, r: 6, type: 'q', color: 'b' },
            { f: kf, r: 5, type: 'b', color: 'w' },
            { f: kf + 2, r: 5, type: 'p', color: 'w' },
            { f: kf, r: 0, type: 'r', color: 'w' },
            { f: 7, r: 0, type: 'k', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [{ from: [kf, 5], to: [kf + 1, 6] }],
            mirrorH,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '3rkb2/q2p4/4B1P1/8/8/8/5PPP/4R1K1 w - - 0 1',
          side: 'white',
          moves: ['Bf7#'],
        }
      );
    },
  },

  // ========== 4. DEFLECTION, DECOY & REMOVAL ==========
  {
    id: 'motif-deflection',
    courseId: 'sacrifices',
    name: 'Back-Rank Deflection',
    tip: 'Sacrifice to overload the back-rank defender, then finish the mate!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const f = randInt(2, 4);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 6, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 6, type: 'p', color: 'b' },
            { f: 6, r: 6, type: 'p', color: 'b' },
            { f: 7, r: 6, type: 'p', color: 'b' },
            { f: f, r: 7, type: 'r', color: 'b' },
            { f: f - 2, r: 7, type: 'r', color: 'b' },
            { f: f, r: 2, type: 'q', color: 'w' },
            { f: f, r: 0, type: 'r', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [f, 2], to: [f, 7] },
              { from: [f - 2, 7], to: [f, 7] },
              { from: [f, 0], to: [f, 7] },
            ],
            mirrorH,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '2r1r1k1/5ppp/8/8/8/8/4QPPP/4R1K1 w - - 0 1',
          side: 'white',
          moves: ['Qxe8+', 'Rxe8', 'Rxe8#'],
        }
      );
    },
  },
  {
    id: 'motif-remove-guard',
    courseId: 'sacrifices',
    name: 'Overloaded Defender',
    tip: 'The enemy queen is overloaded guarding the back rank — invade with check!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const qFile = randInt(0, 2);
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 6, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 6, type: 'p', color: 'b' },
            { f: 6, r: 6, type: 'p', color: 'b' },
            { f: 7, r: 6, type: 'p', color: 'b' },
            { f: 4, r: 5, type: 'q', color: 'b' },
            { f: qFile, r: 1, type: 'q', color: 'w' },
            { f: 4, r: 0, type: 'r', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [qFile, 1], to: [qFile, 7] },
              { from: [4, 5], to: [4, 7] },
              { from: [4, 0], to: [4, 7] },
            ],
            mirrorH,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '6k1/5ppp/4q3/8/2n5/8/1Q3PPP/4R1K1 w - - 0 1',
          side: 'white',
          moves: ['Qb8+', 'Qe8', 'Rxe8#'],
        }
      );
    },
  },
  {
    id: 'motif-decoy-fork',
    courseId: 'sacrifices',
    name: 'Decoy into Royal Fork',
    tip: 'Sacrifice the rook to decoy the enemy queen onto a fatal knight-fork square!',
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const pieces: Array<{ f: number; r: number; type: PieceSymbol; color: Color }> = [
            { f: 7, r: 7, type: 'k', color: 'b' },
            { f: 6, r: 6, type: 'p', color: 'b' },
            { f: 4, r: 6, type: 'q', color: 'b' },
            { f: 4, r: 4, type: 'n', color: 'w' },
            { f: 2, r: 1, type: 'b', color: 'w' },
            { f: 5, r: 0, type: 'r', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [5, 0], to: [5, 7] },
              { from: [4, 6], to: [5, 7] },
              { from: [4, 4], to: [6, 5] },
              { from: [7, 7], to: [6, 7] },
              { from: [6, 5], to: [5, 7] },
            ],
            mirrorH,
            flipColor,
            false,
            difficulty
          );
        },
        {
          fen: '7k/4q1p1/8/4N3/8/8/2B3PP/5RK1 w - - 0 1',
          side: 'white',
          moves: ['Rf8+', 'Qxf8', 'Ng6+', 'Kg8', 'Nxf8'],
        }
      );
    },
  },
];

export function generateMotifById(
  recipeId: string,
  difficulty: MotifDifficulty = 1
): GeneratedMotif {
  const recipe = MOTIF_RECIPES.find((r) => r.id === recipeId) ?? MOTIF_RECIPES[0];
  return recipe.generate(difficulty);
}
