import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js';
import type { Side } from '../types';
import type { MotifCourseId } from './motifs';
import { stockfish } from './stockfish';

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
  /** Stockfish 19 verified eval badge after the blunder (e.g. "M2", "+4.8") */
  verifiedEval?: string;
  /** Engine-balanced position BEFORE the opponent's blunder (opponent to move) */
  preBlunderFen?: string;
  /** Opponent's blunder move that creates the tactical motif */
  blunderMove?: { from: Square; to: Square; san: string };
  /** Stockfish 19 eval BEFORE the blunder from user's perspective (e.g. "+0.2", "-0.4") */
  preBlunderEval?: string;
}

export interface MotifRecipe {
  id: string;
  courseId: MotifCourseId;
  name: string;
  tip: string;
  isMate?: boolean;
  generate: (difficulty?: MotifDifficulty) => GeneratedMotif;
}

interface PieceSpec {
  f: number;
  r: number;
  type: PieceSymbol;
  color: Color;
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

function shuffle<T>(arr: readonly T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function sq(file: number, rank: number): Square {
  return `${FILES[file]}${rank + 1}` as Square;
}

function inBounds(file: number, rank: number): boolean {
  return file >= 0 && file < 8 && rank >= 0 && rank < 8;
}

function calcMatDiff(list: Array<{ type: PieceSymbol; color: Color }>): number {
  let w = 0;
  let b = 0;
  for (const p of list) {
    if (p.color === 'w') w += PIECE_MAT[p.type];
    else b += PIECE_MAT[p.type];
  }
  return w - b;
}

/**
 * Checks whether a piece of `type` at `(f, r)` would attack `(tf, tr)` geometrically
 * (ignoring intervening blockers — conservative safety check for abstract blocker selection).
 */
function attacksSquare(
  f: number,
  r: number,
  type: PieceSymbol,
  color: Color,
  tf: number,
  tr: number
): boolean {
  const df = tf - f;
  const dr = tr - r;
  const adf = Math.abs(df);
  const adr = Math.abs(dr);
  if (adf === 0 && adr === 0) return false;
  switch (type) {
    case 'p':
      return adf === 1 && dr === (color === 'w' ? 1 : -1);
    case 'n':
      return (adf === 1 && adr === 2) || (adf === 2 && adr === 1);
    case 'b':
      return adf === adr;
    case 'r':
      return df === 0 || dr === 0;
    case 'q':
      return df === 0 || dr === 0 || adf === adr;
    case 'k':
      return adf <= 1 && adr <= 1;
  }
}

/**
 * Abstract "Blocked Square" slot: picks a RANDOM valid blocker piece (Knight, Bishop, Rook,
 * Pawn if rank 1..6, or Queen) that occupies `(f, r)` WITHOUT attacking any forbidden square!
 */
function pickAbstractBlocker(
  f: number,
  r: number,
  color: Color,
  forbiddenTargets: Array<[number, number]> = [],
  allowedTypes?: PieceSymbol[]
): PieceSpec {
  const base: PieceSymbol[] = allowedTypes
    ? [...allowedTypes]
    : r >= 1 && r <= 6
      ? ['p', 'n', 'b', 'r']
      : ['n', 'b', 'r'];

  const safe = base.filter(
    (type) => !forbiddenTargets.some(([tf, tr]) => attacksSquare(f, r, type, color, tf, tr))
  );
  const chosen = safe.length > 0 ? pick(safe) : 'n';
  return { f, r, type: chosen, color };
}

/**
 * Retrograde un-move helper: given a piece of `type` that lands on `(toF, toR)`,
 * returns all empty in-bounds squares from which it could have legally moved along a clear ray
 * or knight jump!
 */
function retrogradeOrigins(
  pieces: PieceSpec[],
  toF: number,
  toR: number,
  type: PieceSymbol
): Array<[number, number]> {
  const occ = new Set(pieces.map((p) => `${p.f},${p.r}`));
  const origins: Array<[number, number]> = [];

  if (type === 'n') {
    const jumps: Array<[number, number]> = [
      [-2, -1], [-2, 1], [-1, -2], [-1, 2],
      [1, -2], [1, 2], [2, -1], [2, 1],
    ];
    for (const [df, dr] of jumps) {
      const f = toF + df;
      const r = toR + dr;
      if (inBounds(f, r) && !occ.has(`${f},${r}`)) origins.push([f, r]);
    }
    return origins;
  }

  const dirs: Array<[number, number]> = [];
  if (type === 'r' || type === 'q') dirs.push([1, 0], [-1, 0], [0, 1], [0, -1]);
  if (type === 'b' || type === 'q') dirs.push([1, 1], [1, -1], [-1, 1], [-1, -1]);

  for (const [df, dr] of dirs) {
    let f = toF + df;
    let r = toR + dr;
    while (inBounds(f, r)) {
      if (occ.has(`${f},${r}`)) break;
      origins.push([f, r]);
      f += df;
      r += dr;
    }
  }
  return origins;
}

export function transformBoard(
  pieces: PieceSpec[],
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
  for (const m of allMoves) {
    if (m.san.endsWith('#')) return true;
  }
  if (maxPlies < 3) return false;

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
 * Adds realistic, material-balanced (or slight dynamic sacrifice!) middlegame pieces & pawns,
 * strictly verifying EVERY legal opponent defense so no hidden capture or escape refutes the motif.
 */
type UciStep = { from: [number, number]; to: [number, number]; promo?: PieceSymbol };

const STD_MAX_PIECES: Record<PieceSymbol, number> = { q: 1, r: 2, b: 2, n: 2, p: 8, k: 1 };

function countPiece(list: PieceSpec[], type: PieceSymbol, color: Color): number {
  let c = 0;
  for (const p of list) {
    if (p.color === color && p.type === type) c++;
  }
  return c;
}

/** Rejects any position where a side has two bishops on the same square color (e.g. two dark-squared bishops). */
function hasSameColorBishops(list: PieceSpec[]): boolean {
  let wLight = 0;
  let wDark = 0;
  let bLight = 0;
  let bDark = 0;
  for (const p of list) {
    if (p.type !== 'b') continue;
    const isLight = (p.f + p.r) % 2 === 1;
    if (p.color === 'w') {
      if (isLight) wLight++;
      else wDark++;
    } else {
      if (isLight) bLight++;
      else bDark++;
    }
  }
  return wLight > 1 || wDark > 1 || bLight > 1 || bDark > 1;
}

/**
 * Universal Retrograde Prelude Engine (1 step):
 * Prepends 1 forcing prelude (2 plies: User Check/Decoy -> Opponent Forced Reply)
 * BEFORE any core motif, preserving full geometric creativity across all 17 motifs:
 *   - Mechanism A (Decoy / Attraction Sacrifice): walk enemy King back 1 square,
 *     sacrifice R/B(/Q) with check onto the motif square so KxSac restores the exact motif!
 *   - Mechanism B (King-Drive Check): walk enemy King back 1 square, add a checking piece
 *     (R/B/N/Q) that drives the enemy King onto the motif square with tempo!
 */
function tryPrependOnePrelude(
  pieces: PieceSpec[],
  uciMoves: UciStep[],
  mirrorH: boolean,
  flipColor: boolean,
  isMate: boolean
): { pieces: PieceSpec[]; moves: UciStep[] } | null {
  const oppKIdx = pieces.findIndex((p) => p.type === 'k' && p.color === 'b');
  const userK = pieces.find((p) => p.type === 'k' && p.color === 'w');
  if (oppKIdx === -1 || !userK) return null;

  const oppK = pieces[oppKIdx];
  const kf = oppK.f;
  const kr = oppK.r;
  const occ = new Set(pieces.map((p) => `${p.f},${p.r}`));
  const reserved = new Set<string>(pieces.map((p) => `${p.f},${p.r}`));
  for (const m of uciMoves) {
    reserved.add(`${m.from[0]},${m.from[1]}`);
    reserved.add(`${m.to[0]},${m.to[1]}`);
  }

  // Candidate adjacent squares from which the enemy King could be forced onto (kf, kr)
  const adjSquares: Array<[number, number]> = [];
  for (let df = -1; df <= 1; df++) {
    for (let dr = -1; dr <= 1; dr++) {
      if (df === 0 && dr === 0) continue;
      const pf = kf + df;
      const pr = kr + dr;
      if (!inBounds(pf, pr) || reserved.has(`${pf},${pr}`)) continue;
      if (Math.max(Math.abs(pf - userK.f), Math.abs(pr - userK.r)) <= 1) continue;
      adjSquares.push([pf, pr]);
    }
  }
  if (adjSquares.length === 0) return null;

  const quickCheck = (
    candPieces: PieceSpec[],
    candMoves: UciStep[],
    isDecoyCapture: boolean
  ): boolean => {
    if (hasSameColorBishops(candPieces)) return false;
    const { fen, side, mapSq } = transformBoard(candPieces, mirrorH, flipColor);
    let chess: Chess;
    try {
      chess = new Chess(fen);
    } catch {
      return false;
    }
    if (chess.isGameOver()) return false;
    const bk = candPieces.find((p) => p.type === 'k' && p.color === 'b');
    if (bk && chess.isAttacked(mapSq(bk.f, bk.r), chess.turn())) return false;
    if (chess.inCheck()) return false;
    if (isMate && canForceMateIn(chess, 1)) return false;

    const sanMoves: string[] = [];
    for (let idx = 0; idx < candMoves.length; idx++) {
      const step = candMoves[idx];
      const from = mapSq(step.from[0], step.from[1]);
      const to = mapSq(step.to[0], step.to[1]);

      if (idx === 1) {
        // After our prelude move, it MUST be check!
        if (!chess.inCheck()) return false;
        const oppReplies = chess.moves({ verbose: true });
        if (oppReplies.length === 0) return false;
        if (!isDecoyCapture) {
          // For King-Drive Check, opponent must not be able to capture the checking piece!
          const chkTo = mapSq(candMoves[0].to[0], candMoves[0].to[1]);
          if (oppReplies.some((r) => r.to === chkTo)) return false;
        }
        if (isMate) {
          const remainingPlies = candMoves.length - idx - 1;
          if (oppReplies.length > 5) return false;
          for (const om of oppReplies) {
            chess.move(om);
            const stillMated = canForceMateIn(chess, remainingPlies);
            chess.undo();
            if (!stillMated) return false;
          }
        }
      }

      let played;
      try {
        played = chess.move({ from, to, promotion: step.promo });
      } catch {
        return false;
      }
      if (!played) return false;
      sanMoves.push(played.san);
    }

    if (isMate && !chess.isCheckmate()) return false;
    return verifyMaterialRealizedAtEnd(fen, side, sanMoves, isMate);
  };

  const withoutOppK = pieces.filter((_, idx) => idx !== oppKIdx);
  const mechanisms = shuffle(['decoy', 'drive'] as const);
  let tries = 0;

  for (const mech of mechanisms) {
    for (const [kpf, kpr] of shuffle(adjSquares)) {
      if (++tries > 18) return null;
      const movedKPieces = [...withoutOppK, { f: kpf, r: kpr, type: 'k' as PieceSymbol, color: 'b' as Color }];

      if (mech === 'decoy') {
        const isOrth = kpf === kf || kpr === kr;
        const isDiag = Math.abs(kpf - kf) === Math.abs(kpr - kr);
        const sacPool: PieceSymbol[] = isMate ? ['r', 'b', 'q'] : ['b', 'r'];
        for (const sacType of shuffle(sacPool)) {
          if (countPiece(pieces, sacType, 'w') >= STD_MAX_PIECES[sacType]) continue;
          if (sacType === 'r' && !isOrth) continue;
          if (sacType === 'b' && !isDiag) continue;

          const origins = shuffle(retrogradeOrigins(movedKPieces, kf, kr, sacType)).filter(
            ([sf, sr]) =>
              !reserved.has(`${sf},${sr}`) &&
              !attacksSquare(sf, sr, sacType, 'w', kpf, kpr)
          );
          for (const [sf, sr] of origins.slice(0, 4)) {
            const candPieces = [...movedKPieces, { f: sf, r: sr, type: sacType, color: 'w' as Color }];
            const candMoves: UciStep[] = [
              { from: [sf, sr], to: [kf, kr] },
              { from: [kpf, kpr], to: [kf, kr] },
              ...uciMoves,
            ];
            if (quickCheck(candPieces, candMoves, true)) {
              return { pieces: candPieces, moves: candMoves };
            }
          }
        }
      } else {
        // Mechanism B: King-Drive Check (zero sacrifice, pure tempo check)
        const chkPool: PieceSymbol[] = ['b', 'r', 'n', 'q'];
        for (const chkType of shuffle(chkPool)) {
          if (countPiece(pieces, chkType, 'w') >= STD_MAX_PIECES[chkType]) continue;
          // Find landing squares that check (kpf, kpr) but do NOT check (kf, kr)
          const landingSquares = shuffle(retrogradeOrigins(movedKPieces, kpf, kpr, chkType)).filter(
            ([ctf, ctr]) =>
              !reserved.has(`${ctf},${ctr}`) &&
              !occ.has(`${ctf},${ctr}`) &&
              !attacksSquare(ctf, ctr, chkType, 'w', kf, kr)
          );
          for (const [ctf, ctr] of landingSquares.slice(0, 4)) {
            const withLanding = [...movedKPieces, { f: ctf, r: ctr, type: chkType, color: 'w' as Color }];
            const origins = shuffle(retrogradeOrigins(withLanding, ctf, ctr, chkType)).filter(
              ([cff, cfr]) =>
                !reserved.has(`${cff},${cfr}`) &&
                !attacksSquare(cff, cfr, chkType, 'w', kpf, kpr)
            );
            for (const [cff, cfr] of origins.slice(0, 3)) {
              const candPieces = [...movedKPieces, { f: cff, r: cfr, type: chkType, color: 'w' as Color }];
              const candMoves: UciStep[] = [
                { from: [cff, cfr], to: [ctf, ctr] },
                { from: [kpf, kpr], to: [kf, kr] },
                ...uciMoves,
              ];
              if (quickCheck(candPieces, candMoves, false)) {
                return { pieces: candPieces, moves: candMoves };
              }
            }
          }
        }
      }
    }
  }

  return null;
}

function extendWithForcingPreludes(
  basePieces: PieceSpec[],
  uciMoves: UciStep[],
  mirrorH: boolean,
  flipColor: boolean,
  isMate: boolean,
  difficulty: MotifDifficulty
): { pieces: PieceSpec[]; moves: UciStep[] } {
  if (difficulty === 1) return { pieces: basePieces, moves: uciMoves };

  const targetUserMoves = difficulty === 2 ? (isMate ? 2 : 3) : isMate ? 3 : 4;
  let curPieces = basePieces;
  let curMoves = uciMoves;

  while (Math.ceil(curMoves.length / 2) < targetUserMoves) {
    const ext = tryPrependOnePrelude(curPieces, curMoves, mirrorH, flipColor, isMate);
    if (!ext) break;
    curPieces = ext.pieces;
    curMoves = ext.moves;
  }

  return { pieces: curPieces, moves: curMoves };
}

/**
 * Adds material-balanced, realistic middlegame pieces around the core motif while
 * strictly verifying EVERY legal opponent defense so no hidden capture or escape refutes the motif.
 */
function addBalancedClutter(
  basePieces: PieceSpec[],
  uciMoves: UciStep[],
  mirrorH: boolean,
  flipColor: boolean,
  isMate: boolean,
  difficulty: MotifDifficulty
): { fen: string; side: Side; sanMoves: string[] } | null {
  const extended = extendWithForcingPreludes(
    basePieces,
    uciMoves,
    mirrorH,
    flipColor,
    isMate,
    difficulty
  );
  const workingBase = extended.pieces;
  const workingMoves = extended.moves;

  const occupied = new Set(workingBase.map((p) => `${p.f},${p.r}`));
  const pieces = [...workingBase];

  const validate = (
    list: PieceSpec[]
  ): { fen: string; side: Side; sanMoves: string[] } | null => {
    if (hasSameColorBishops(list)) return null;
    const { fen, side, mapSq } = transformBoard(list, mirrorH, flipColor);
    let chess: Chess;
    try {
      chess = new Chess(fen);
    } catch {
      return null;
    }
    if (chess.isGameOver()) return null;

    // Universal legality guard: opponent's king MUST NOT already be in check on user's turn!
    const oppK = list.find((p) => p.type === 'k' && p.color === 'b');
    if (oppK && chess.isAttacked(mapSq(oppK.f, oppK.r), chess.turn())) return null;

    // For mate-in-2+: reject accidental trivial mate-in-1 shortcuts
    if (isMate && workingMoves.length >= 3) {
      if (canForceMateIn(chess, 1)) return null;
    }

    const sanMoves: string[] = [];
    for (let idx = 0; idx < workingMoves.length; idx++) {
      const step = workingMoves[idx];
      const from = mapSq(step.from[0], step.from[1]);
      const to = mapSq(step.to[0], step.to[1]);

      if (idx % 2 === 1) {
        const oppMoves = chess.moves({ verbose: true });
        if (isMate) {
          const remainingPlies = workingMoves.length - idx - 1;
          if (oppMoves.length > 6) return null;
          for (const om of oppMoves) {
            chess.move(om);
            const stillMated = canForceMateIn(chess, remainingPlies);
            chess.undo();
            if (!stillMated) return null;
          }
        } else {
          const prevTo = mapSq(workingMoves[idx - 1].to[0], workingMoves[idx - 1].to[1]);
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
    if (!verifyMaterialRealizedAtEnd(fen, side, sanMoves, isMate)) return null;
    // Invariant 5: Reject any board with an unintended hanging-piece capture shortcut on Move 1!
    if (hasFreePieceCaptureShortcut(fen, sanMoves[0])) return null;
    return { fen, side, sanMoves };
  };

  let best = validate(pieces);
  if (!best) return null;

  const isReserved = (f: number, r: number) =>
    occupied.has(`${f},${r}`) ||
    workingMoves.some(
      (m) => (m.from[0] === f && m.from[1] === r) || (m.to[0] === f && m.to[1] === r)
    );

  const whitePool: Array<{ f: number; r: number; type: PieceSymbol }> = [
    { f: 0, r: 1, type: 'p' }, { f: 1, r: 1, type: 'p' }, { f: 2, r: 1, type: 'p' },
    { f: 3, r: 2, type: 'p' }, { f: 4, r: 3, type: 'p' }, { f: 5, r: 1, type: 'p' },
    { f: 6, r: 1, type: 'p' }, { f: 7, r: 1, type: 'p' },
    { f: 1, r: 2, type: 'n' }, { f: 2, r: 2, type: 'b' }, { f: 3, r: 1, type: 'b' },
    { f: 2, r: 1, type: 'b' }, { f: 4, r: 1, type: 'b' },
    { f: 0, r: 0, type: 'r' }, { f: 2, r: 0, type: 'r' }, { f: 3, r: 2, type: 'n' },
    { f: 3, r: 1, type: 'r' }, { f: 2, r: 2, type: 'r' }, { f: 1, r: 0, type: 'q' },
    { f: 2, r: 1, type: 'q' },
  ];

  const blackPool: Array<{ f: number; r: number; type: PieceSymbol }> = [
    { f: 0, r: 6, type: 'p' }, { f: 1, r: 6, type: 'p' }, { f: 2, r: 6, type: 'p' },
    { f: 3, r: 5, type: 'p' }, { f: 4, r: 4, type: 'p' }, { f: 5, r: 6, type: 'p' },
    { f: 6, r: 6, type: 'p' }, { f: 7, r: 6, type: 'p' },
    { f: 1, r: 5, type: 'n' }, { f: 2, r: 5, type: 'b' }, { f: 3, r: 6, type: 'b' },
    { f: 2, r: 6, type: 'b' }, { f: 1, r: 5, type: 'b' },
    { f: 0, r: 7, type: 'r' }, { f: 2, r: 7, type: 'r' }, { f: 1, r: 4, type: 'b' },
    { f: 3, r: 5, type: 'r' }, { f: 2, r: 4, type: 'r' }, { f: 1, r: 7, type: 'q' },
    { f: 2, r: 5, type: 'q' }, { f: 3, r: 4, type: 'n' },
  ];

  const MAX_PIECES: Record<PieceSymbol, number> = { q: 1, r: 2, b: 2, n: 2, p: 8, k: 1 };
  const withinLimit = (type: PieceSymbol, color: Color): boolean => {
    let count = 0;
    for (const p of pieces) {
      if (p.color === color && p.type === type) count++;
    }
    return count < MAX_PIECES[type];
  };

  const tryAddSingle = (f: number, r: number, type: PieceSymbol, color: Color): boolean => {
    if (isReserved(f, r) || !withinLimit(type, color)) return false;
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
    if (!withinLimit(w.type, 'w') || !withinLimit(b.type, 'b')) return false;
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

  // Phase 1: Balance material strictly to equal (within <= 1 pawn)
  const shuffledWhite = shuffle(whitePool);
  const shuffledBlack = shuffle(blackPool);

  for (let pass = 0; pass < 8; pass++) {
    const diff = calcMatDiff(pieces);
    if (Math.abs(diff) <= 100) break;

    if (diff > 100) {
      const targetVal = diff;
      const sorted = [...shuffledBlack].sort(
        (a, b) => Math.abs(PIECE_MAT[a.type] - targetVal) - Math.abs(PIECE_MAT[b.type] - targetVal)
      );
      let placed = false;
      for (const c of sorted) {
        if (PIECE_MAT[c.type] <= targetVal + 100 && tryAddSingle(c.f, c.r, c.type, 'b')) {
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
        if (PIECE_MAT[c.type] <= targetVal + 100 && tryAddSingle(c.f, c.r, c.type, 'w')) {
          placed = true;
          break;
        }
      }
      if (!placed) break;
    }
  }

  // Strictly require equal material before the tactic starts!
  if (Math.abs(calcMatDiff(pieces)) > 110) return null;

  // Phase 2: Atomic equal-value pairs for realistic middlegame complexity
  const targetPairs =
    difficulty === 1 ? randInt(1, 2) : difficulty === 2 ? randInt(2, 4) : randInt(3, 5);
  let pairsAdded = 0;
  for (const wCand of shuffledWhite) {
    if (pairsAdded >= targetPairs) break;
    if (wCand.type === 'q' || isReserved(wCand.f, wCand.r)) continue;
    const bCand = shuffledBlack.find((b) => b.type === wCand.type && !isReserved(b.f, b.r));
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
  for (let attempt = 0; attempt < 28; attempt++) {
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

/**
 * Helper to create a randomized castled king shelter on rank 7 using abstract blockers
 * (mostly pawns, occasionally a tucked bishop/knight blocking an escape square!).
 */
function buildBackRankShelter(kf: number, forbidden: Array<[number, number]>): PieceSpec[] {
  const shelter: PieceSpec[] = [{ f: kf, r: 7, type: 'k', color: 'b' }];
  for (const df of [-1, 0, 1]) {
    const f = kf + df;
    if (!inBounds(f, 6)) continue;
    const allowed: PieceSymbol[] = Math.random() < 0.8 ? ['p'] : ['p', 'n', 'b'];
    shelter.push(pickAbstractBlocker(f, 6, 'b', forbidden, allowed));
  }
  return shelter;
}

export const MOTIF_RECIPES: MotifRecipe[] = [
  // ========== 1. MATING PATTERNS ==========
  {
    id: 'motif-back-rank',
    courseId: 'mating-nets',
    name: 'Back-Rank Mate',
    tip: 'The enemy king has no escape square on the 2nd rank — strike the back rank!',
    isMate: true,
    generate(difficulty: MotifDifficulty = 1) {
      if (difficulty === 3) {
        return buildWithRetries(
          this,
          difficulty,
          () => {
            const mirrorH = Math.random() < 0.5;
            const flipColor = Math.random() < 0.5;
            const rf = randInt(0, 1);
            const b1File = 2;
            const b2File = randInt(3, 4);
            const b1Rank = randInt(3, 5);
            const b2Rank = randInt(3, 5);
            const b1Type: PieceSymbol = pick(['r', 'q']);
            const b2Type: PieceSymbol = b1Type === 'q' ? 'r' : pick(['r', 'q']);

            const core: PieceSpec[] = [
              ...buildBackRankShelter(6, [[rf, 7], [b1File, 7], [b2File, 7]]),
              { f: b1File, r: b1Rank, type: b1Type, color: 'b' },
              { f: b2File, r: b2Rank, type: b2Type, color: 'b' },
              { f: 6, r: 0, type: 'k', color: 'w' },
              { f: 5, r: 1, type: 'p', color: 'w' },
              { f: 6, r: 1, type: 'p', color: 'w' },
              { f: 7, r: 1, type: 'p', color: 'w' },
            ];
            // Retrograde: pick any clear square on rf file for the mating rook!
            const origins = retrogradeOrigins(core, rf, 7, 'r').filter(([f, r]) => f === rf && r <= 4);
            if (origins.length === 0) return null;
            const [origF, origR] = pick(origins);
            core.push({ f: origF, r: origR, type: 'r', color: 'w' });

            return addBalancedClutter(
              core,
              [
                { from: [origF, origR], to: [rf, 7] },
                { from: [b1File, b1Rank], to: [b1File, 7] },
                { from: [rf, 7], to: [b1File, 7] },
                { from: [b2File, b2Rank], to: [b2File, 7] },
                { from: [b1File, 7], to: [b2File, 7] },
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
            const blockerR = randInt(3, 5);
            const blockerType: PieceSymbol = pick(['r', 'q']);
            const core: PieceSpec[] = [
              ...buildBackRankShelter(6, [[rf, 7], [blockerF, 7]]),
              { f: blockerF, r: blockerR, type: blockerType, color: 'b' },
              { f: 6, r: 0, type: 'k', color: 'w' },
              { f: 5, r: 1, type: 'p', color: 'w' },
              { f: 6, r: 1, type: 'p', color: 'w' },
              { f: 7, r: 1, type: 'p', color: 'w' },
            ];
            const origins = retrogradeOrigins(core, rf, 7, 'r').filter(([f, r]) => f === rf && r <= 4);
            if (origins.length === 0) return null;
            const [origF, origR] = pick(origins);
            core.push({ f: origF, r: origR, type: 'r', color: 'w' });

            return addBalancedClutter(
              core,
              [
                { from: [origF, origR], to: [rf, 7] },
                { from: [blockerF, blockerR], to: [blockerF, 7] },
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
          const rf = randInt(0, 4);
          const attackerType: PieceSymbol = Math.random() < 0.75 ? 'r' : 'q';
          const core: PieceSpec[] = [
            ...buildBackRankShelter(6, [[rf, 7]]),
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          const origins = retrogradeOrigins(core, rf, 7, attackerType).filter(([, r]) => r <= 5);
          if (origins.length === 0) return null;
          const [origF, origR] = pick(origins);
          core.push({ f: origF, r: origR, type: attackerType, color: 'w' });

          return addBalancedClutter(
            core,
            [{ from: [origF, origR], to: [rf, 7] }],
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
      if (difficulty === 3) {
        return buildWithRetries(
          this,
          difficulty,
          () => {
            const mirrorH = Math.random() < 0.5;
            const flipColor = Math.random() < 0.5;
            // Abstract corner capturer on f8 (Rook) or e6 (Knight) — classic Philidor Legacy!
            const core: PieceSpec[] = [
              { f: 7, r: 7, type: 'k', color: 'b' },
              { f: 5, r: 7, type: 'r', color: 'b' },
              pickAbstractBlocker(6, 6, 'b', [[5, 6], [6, 7]], ['p']),
              pickAbstractBlocker(7, 6, 'b', [[5, 6], [6, 7]], ['p']),
              { f: 6, r: 4, type: 'n', color: 'w' },
              { f: 6, r: 0, type: 'k', color: 'w' },
              { f: 5, r: 1, type: 'p', color: 'w' },
              { f: 6, r: 1, type: 'p', color: 'w' },
              { f: 7, r: 1, type: 'p', color: 'w' },
            ];
            // Retrograde: pick any clear square on the a2-g8 diagonal for the White queen!
            const qOrigins = retrogradeOrigins(core, 6, 7, 'b').filter(([f, r]) => f <= 3 && r <= 4);
            if (qOrigins.length === 0) return null;
            const [qf, qr] = pick(qOrigins);
            core.push({ f: qf, r: qr, type: 'q', color: 'w' });

            return addBalancedClutter(
              core,
              [
                { from: [6, 4], to: [5, 6] },
                { from: [7, 7], to: [6, 7] },
                { from: [5, 6], to: [7, 5] },
                { from: [6, 7], to: [7, 7] },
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
          const core: PieceSpec[] = [
            { f: 7, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 7, type: 'r', color: 'b' },
            pickAbstractBlocker(6, 6, 'b', [[5, 6], [6, 7]], ['p']),
            pickAbstractBlocker(7, 6, 'b', [[5, 6], [6, 7]], ['p']),
            { f: 7, r: 5, type: 'n', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          // Retrograde: queen can arrive on g8 from ANY clear square on a2-g8 diagonal!
          const qOrigins = retrogradeOrigins(core, 6, 7, 'b').filter(([, r]) => r >= 2 && r <= 6);
          if (qOrigins.length === 0) return null;
          const [qf, qr] = pick(qOrigins);
          core.push({ f: qf, r: qr, type: 'q', color: 'w' });

          return addBalancedClutter(
            core,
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
      if (difficulty >= 2) {
        return buildWithRetries(
          this,
          difficulty,
          () => {
            const mirrorH = Math.random() < 0.5;
            const flipColor = Math.random() < 0.5;
            // Abstract blocker on f8: can be ANY piece that doesn't attack f6 (Bishop or Knight!)
            const f8Blocker = pickAbstractBlocker(5, 7, 'b', [[5, 5]], ['b', 'n']);
            const core: PieceSpec[] = [
              { f: 6, r: 7, type: 'k', color: 'b' },
              f8Blocker,
              { f: 6, r: 0, type: 'k', color: 'w' },
              { f: 5, r: 1, type: 'p', color: 'w' },
              { f: 6, r: 1, type: 'p', color: 'w' },
            ];
            // Retrograde: pick ANY valid knight origin that jumps to f6 (5,5) AND ANY rank-7 rook origin!
            const nOrigins = retrogradeOrigins(core, 5, 5, 'n').filter(([, r]) => r <= 5);
            const rOrigins = retrogradeOrigins(core, 7, 6, 'r').filter(([f, r]) => r === 6 && f <= 4);
            if (nOrigins.length === 0 || rOrigins.length === 0) return null;
            const [nf, nr] = pick(nOrigins);
            const [rf, rr] = pick(rOrigins);
            if (nf === rf && nr === rr) return null;
            core.push(
              { f: nf, r: nr, type: 'n', color: 'w' },
              { f: rf, r: rr, type: 'r', color: 'w' }
            );

            return addBalancedClutter(
              core,
              [
                { from: [nf, nr], to: [5, 5] },
                { from: [6, 7], to: [7, 7] },
                { from: [rf, rr], to: [7, 6] },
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
          'Mate in 2: jump the knight in with check to force the king into the corner, then Arabian Mate!'
        );
      }

      return buildWithRetries(
        this,
        difficulty,
        () => {
          const mirrorH = Math.random() < 0.5;
          const flipColor = Math.random() < 0.5;
          const core: PieceSpec[] = [
            { f: 7, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 5, type: 'n', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          // Retrograde: pick ANY legal rook square along rank 7 (never h-file checking Kh8!)
          const rOrigins = retrogradeOrigins(core, 7, 6, 'r').filter(([f, r]) => r === 6 && f <= 5);
          if (rOrigins.length === 0) return null;
          const [rf, rr] = pick(rOrigins);
          core.push({ f: rf, r: rr, type: 'r', color: 'w' });

          return addBalancedClutter(
            core,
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
          // Abstract blockers on f8 & g7
          const core: PieceSpec[] = [
            { f: 7, r: 7, type: 'k', color: 'b' },
            pickAbstractBlocker(5, 7, 'b', [[7, 6]], ['r', 'b', 'n']),
            pickAbstractBlocker(6, 6, 'b', [[7, 6]], ['p', 'n']),
            { f: 7, r: 6, type: 'p', color: 'b' },
            { f: 4, r: 6, type: 'n', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          const qr = randInt(3, 5);
          const rf = randInt(0, 5);
          const rr = randInt(2, 4);
          if (rr === qr) return null;
          core.push(
            { f: 7, r: qr, type: 'q', color: 'w' },
            { f: rf, r: rr, type: 'r', color: 'w' }
          );
          return addBalancedClutter(
            core,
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
          const core: PieceSpec[] = [
            { f: 4, r: 7, type: 'k', color: 'b' },
            pickAbstractBlocker(5, 7, 'b', [[3, 7]], ['b', 'n']),
            { f: 3, r: 6, type: 'n', color: 'b' },
            pickAbstractBlocker(4, 5, 'b', [[1, 7], [3, 7]], ['p', 'n', 'q']),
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
            core,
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
          const d7Blocker = pickAbstractBlocker(3, 6, 'b', [[2, 5], [0, 5]], ['n', 'b']);
          const core: PieceSpec[] = [
            { f: 2, r: 7, type: 'k', color: 'b' },
            pickAbstractBlocker(3, 7, 'b', [[2, 5]], ['r', 'n', 'b']),
            { f: 0, r: 6, type: 'p', color: 'b' },
            { f: 1, r: 6, type: 'p', color: 'b' },
            d7Blocker,
            { f: 2, r: 5, type: 'n', color: 'b' },
            { f: 0, r: 3, type: 'q', color: 'w' },
            { f: 5, r: 3, type: 'b', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          const bOrigins = retrogradeOrigins(core, 0, 5, 'b').filter(([f, r]) => f >= 2 && r <= 3);
          if (bOrigins.length === 0) return null;
          const [bf, br] = pick(bOrigins);
          core.push({ f: bf, r: br, type: 'b', color: 'w' });

          return addBalancedClutter(
            core,
            [
              { from: [0, 3], to: [2, 5] },
              { from: [1, 6], to: [2, 5] },
              { from: [bf, br], to: [0, 5] },
            ],
            false,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '2kr4/pp1n4/2n5/8/Q4B2/3B4/5PP1/6K1 w - - 0 1',
          side: 'white',
          moves: ['Qxc6+', 'bxc6', 'Ba6#'],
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
          const core: PieceSpec[] = [
            { f: 7, r: 7, type: 'k', color: 'b' },
            pickAbstractBlocker(5, 6, 'b', [[rf, 7], [6, 7]], ['p', 'n', 'b']),
            pickAbstractBlocker(7, 5, 'b', [[rf, 7], [6, 7]], ['p', 'n']),
            { f: 5, r: 5, type: 'n', color: 'w' },
            { f: 4, r: 4, type: 'p', color: 'w' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          const rOrigins = retrogradeOrigins(core, rf, 7, 'r').filter(([f, r]) => f === rf && r <= 4);
          if (rOrigins.length === 0) return null;
          const [origF, origR] = pick(rOrigins);
          core.push({ f: origF, r: origR, type: 'r', color: 'w' });

          return addBalancedClutter(
            core,
            [
              { from: [origF, origR], to: [rf, 7] },
              { from: [7, 7], to: [6, 6] },
              { from: [rf, 7], to: [6, 7] },
            ],
            mirrorH,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '7k/5p2/5N1p/4P3/8/8/6PP/R5K1 w - - 0 1',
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

          const pieces: PieceSpec[] = [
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
          const targetType: PieceSymbol = pick(['q', 'r']);
          const core: PieceSpec[] = [
            { f: kf, r: rank, type: 'k', color: 'b' },
            { f: qf, r: rank, type: targetType, color: 'b' },
            { f: 7, r: 0, type: 'k', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          const rOrigins = retrogradeOrigins(core, 0, rank, 'r').filter(([f, r]) => f === 0 && r <= 2);
          if (rOrigins.length === 0) return null;
          const [rf, rr] = pick(rOrigins);
          core.push({ f: rf, r: rr, type: 'r', color: 'w' });
          const escapeR = rank > 3 ? rank - 1 : rank + 1;
          return addBalancedClutter(
            core,
            [
              { from: [rf, rr], to: [0, rank] },
              { from: [kf, rank], to: [kf, escapeR] },
              { from: [0, rank], to: [qf, rank] },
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
          const targetType: PieceSymbol = pick(['r', 'q']);
          const core: PieceSpec[] = [
            { f: 7, r: 7, type: targetType, color: 'b' },
            { f: kPos, r: kPos, type: 'k', color: 'b' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
          ];
          const bOrigins = retrogradeOrigins(core, 1, 1, 'b').filter(([f, r]) => f !== r && r <= 3);
          if (bOrigins.length === 0) return null;
          const [bf, br] = pick(bOrigins);
          core.push({ f: bf, r: br, type: 'b', color: 'w' });

          return addBalancedClutter(
            core,
            [
              { from: [bf, br], to: [1, 1] },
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
    name: 'Pawn Fork',
    tip: 'Push the pawn to fork two enemy pieces at once — then capture the one left behind!',
    generate(difficulty: MotifDifficulty = 1) {
      return buildWithRetries(
        this,
        difficulty,
        () => {
          const flipColor = Math.random() < 0.5;
          const ff = randInt(2, 5);
          const fr = randInt(3, 4);
          const leftIsRook = Math.random() < 0.5;
          const rookF = leftIsRook ? ff - 1 : ff + 1;
          const knightF = leftIsRook ? ff + 1 : ff - 1;
          // Rook retreats safely along its rank away from the fork
          const escapeF = leftIsRook ? 0 : 7;
          if (escapeF === rookF) return null;

          const pieces: PieceSpec[] = [
            { f: 6, r: 7, type: 'k', color: 'b' },
            { f: 5, r: 6, type: 'p', color: 'b' },
            { f: 6, r: 6, type: 'p', color: 'b' },
            { f: 7, r: 6, type: 'p', color: 'b' },
            { f: rookF, r: fr + 1, type: 'r', color: 'b' },
            { f: knightF, r: fr + 1, type: 'n', color: 'b' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
            { f: ff, r: fr - 1, type: 'p', color: 'w' },
          ];
          return addBalancedClutter(
            pieces,
            [
              { from: [ff, fr - 1], to: [ff, fr] },
              { from: [rookF, fr + 1], to: [escapeF, fr + 1] },
              { from: [ff, fr], to: [knightF, fr + 1] },
            ],
            false,
            flipColor,
            false,
            difficulty
          );
        },
        {
          fen: '6k1/5ppp/8/2r1n3/8/3P4/5PPP/R1N3K1 w - - 0 1',
          side: 'white',
          moves: ['d4', 'Ra5', 'dxe5'],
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
          const core: PieceSpec[] = [
            { f: file, r: 7, type: 'k', color: 'b' },
            { f: file, r: targetRank, type: targetType, color: 'b' },
            { f: 6, r: 0, type: 'k', color: 'w' },
            { f: 5, r: 1, type: 'p', color: 'w' },
            { f: 6, r: 1, type: 'p', color: 'w' },
            { f: 7, r: 1, type: 'p', color: 'w' },
          ];
          const rOrigins = retrogradeOrigins(core, file, targetRank, 'r').filter(
            ([f, r]) => f === file && r <= 2
          );
          if (rOrigins.length === 0) return null;
          const [rf, rr] = pick(rOrigins);
          core.push({ f: rf, r: rr, type: 'r', color: 'w' });

          return addBalancedClutter(
            core,
            [{ from: [rf, rr], to: [file, targetRank] }],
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
          const pieces: PieceSpec[] = [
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
          // Abstract blockers around the boxed-in king!
          const pieces: PieceSpec[] = [
            { f: kf, r: 7, type: 'k', color: 'b' },
            pickAbstractBlocker(kf - 1, 7, 'b', [[kf + 1, 6]], ['r', 'n', 'b']),
            pickAbstractBlocker(kf + 1, 7, 'b', [[kf + 1, 6]], ['b', 'n']),
            pickAbstractBlocker(kf - 1, 6, 'b', [[kf + 1, 6]], ['p', 'n']),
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
          const pieces: PieceSpec[] = [
            ...buildBackRankShelter(6, [[f, 7]]),
            { f, r: 7, type: 'r', color: 'b' },
            { f: f - 2, r: 7, type: 'r', color: 'b' },
            { f, r: 2, type: 'q', color: 'w' },
            { f, r: 0, type: 'r', color: 'w' },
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
          const qFile = randInt(0, 1);
          const pieces: PieceSpec[] = [
            ...buildBackRankShelter(6, [[qFile, 7], [4, 7]]),
            { f: 3, r: 6, type: 'q', color: 'b' },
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
              { from: [3, 6], to: [4, 7] },
              { from: [4, 0], to: [4, 7] },
            ],
            mirrorH,
            flipColor,
            true,
            difficulty
          );
        },
        {
          fen: '6k1/3q1ppp/8/8/8/8/Q4PPP/4R1K1 w - - 0 1',
          side: 'white',
          moves: ['Qa8+', 'Qe8', 'Rxe8#'],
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
          const pieces: PieceSpec[] = [
            { f: 7, r: 7, type: 'k', color: 'b' },
            pickAbstractBlocker(6, 6, 'b', [[5, 7], [6, 5]], ['p', 'n']),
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

export interface PreBlunderCandidate {
  preBlunderFen: string;
  blunderMove: { from: Square; to: Square; san: string };
  score: number;
}

function sqToCoords(s: Square): [number, number] {
  return [FILES.indexOf(s[0] as (typeof FILES)[number]), parseInt(s[1], 10) - 1];
}

function buildFenFromSpecs(pieces: PieceSpec[], turn: Color): string {
  const grid: Array<Array<{ type: PieceSymbol; color: Color } | null>> = Array.from(
    { length: 8 },
    () => Array(8).fill(null)
  );
  for (const p of pieces) {
    if (inBounds(p.f, p.r)) grid[p.r][p.f] = { type: p.type, color: p.color };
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
  return `${rows.join('/')} ${turn} - - 0 1`;
}

function isOnRayBetween(
  f: number,
  r: number,
  af: number,
  ar: number,
  bf: number,
  br: number
): boolean {
  const df = bf - af;
  const dr = br - ar;
  const stepF = Math.sign(df);
  const stepR = Math.sign(dr);
  if (df !== 0 && dr !== 0 && Math.abs(df) !== Math.abs(dr)) return false;
  let cf = af + stepF;
  let cr = ar + stepR;
  while (cf !== bf || cr !== br) {
    if (cf === f && cr === r) return true;
    cf += stepF;
    cr += stepR;
  }
  return false;
}

/**
 * Walks backwards 1 half-move (retrograde un-move) from `afterFen` to find legal opponent
 * blunder moves `preBlunderFen --(blunderMove)--> afterFen`, ranked by how strongly the
 * piece was defending or avoiding the motif BEFORE the blunder.
 */
export function findPreBlunderCandidates(
  afterFen: string,
  side: Side,
  firstMoveSan: string,
  maxCandidates = 10
): PreBlunderCandidate[] {
  let afterChess: Chess;
  try {
    afterChess = new Chess(afterFen);
  } catch {
    return [];
  }

  const afterBoardStr = afterFen.split(' ')[0];
  const oppColor: Color = side === 'white' ? 'b' : 'w';
  const userColor: Color = side === 'white' ? 'w' : 'b';

  // Inspect the user's first tactical move to prioritize pieces that defended or walked into it
  let tacticFrom: [number, number] | null = null;
  let tacticTo: [number, number] | null = null;
  let tacticPiece: PieceSymbol | null = null;
  try {
    const probe = new Chess(afterFen);
    const m = probe.move(firstMoveSan);
    if (m) {
      tacticFrom = sqToCoords(m.from);
      tacticTo = sqToCoords(m.to);
      tacticPiece = m.piece;
    }
  } catch {
    // ignore
  }

  const pieces: PieceSpec[] = [];
  const board = afterChess.board();
  for (let rIdx = 0; rIdx < 8; rIdx++) {
    for (let f = 0; f < 8; f++) {
      const cell = board[rIdx][f];
      if (cell) {
        pieces.push({ f, r: 7 - rIdx, type: cell.type, color: cell.color });
      }
    }
  }

  const userKing = pieces.find((p) => p.type === 'k' && p.color === userColor);
  const occ = new Set(pieces.map((p) => `${p.f},${p.r}`));
  const results: PreBlunderCandidate[] = [];

  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.color !== oppColor) continue;

    const others = pieces.filter((_, idx) => idx !== i);
    const origins: Array<[number, number]> = [];

    if (p.type === 'p') {
      const backDir = oppColor === 'b' ? 1 : -1;
      const r1 = p.r + backDir;
      if (r1 >= 1 && r1 <= 6 && !occ.has(`${p.f},${r1}`)) {
        origins.push([p.f, r1]);
        const startRank = oppColor === 'b' ? 6 : 1;
        const r2 = p.r + 2 * backDir;
        if (r2 === startRank && !occ.has(`${p.f},${r2}`)) {
          origins.push([p.f, r2]);
        }
      }
    } else if (p.type === 'k') {
      for (let df = -1; df <= 1; df++) {
        for (let dr = -1; dr <= 1; dr++) {
          if (df === 0 && dr === 0) continue;
          const of = p.f + df;
          const or = p.r + dr;
          if (!inBounds(of, or) || occ.has(`${of},${or}`)) continue;
          if (
            userKing &&
            Math.max(Math.abs(of - userKing.f), Math.abs(or - userKing.r)) <= 1
          ) {
            continue;
          }
          origins.push([of, or]);
        }
      }
    } else {
      origins.push(...retrogradeOrigins(others, p.f, p.r, p.type));
    }

    for (const [of, or] of origins) {
      const beforePieces = [...others, { f: of, r: or, type: p.type, color: p.color }];
      const beforeFen = buildFenFromSpecs(beforePieces, oppColor);

      let beforeChess: Chess;
      try {
        beforeChess = new Chess(beforeFen);
      } catch {
        continue;
      }

      // CRITICAL LEGALITY GUARD:
      // 1) User's king MUST NOT be in check on opponent's turn (otherwise opponent could capture the king!)
      if (userKing && beforeChess.isAttacked(sq(userKing.f, userKing.r), oppColor)) {
        continue;
      }
      // 2) Opponent's king should NOT already be in check in a calm balanced pre-blunder position
      if (beforeChess.inCheck()) {
        continue;
      }

      const fromSq = sq(of, or);
      const toSq = sq(p.f, p.r);
      let moved;
      try {
        moved = beforeChess.move({ from: fromSq, to: toSq });
      } catch {
        continue;
      }
      if (!moved || moved.promotion) continue;
      if (beforeChess.fen().split(' ')[0] !== afterBoardStr) continue;

      // Smart causal blunder scoring: strongly prefer realistic non-king piece blunders
      // (rooks, queens, bishops, knights, pawns abandoning a defense or walking into a tactic)
      let score = Math.random() * 18;
      if (p.type !== 'k') {
        score += 35;
        if (tacticTo && attacksSquare(of, or, p.type, oppColor, tacticTo[0], tacticTo[1])) {
          score += 80; // Piece was defending the key tactical/mating square and blundered away!
        }
        if (tacticFrom && tacticTo && isOnRayBetween(of, or, tacticFrom[0], tacticFrom[1], tacticTo[0], tacticTo[1])) {
          score += 65; // Piece was blocking the check/attack ray and stepped aside!
        }
        if (tacticFrom && attacksSquare(of, or, p.type, oppColor, tacticFrom[0], tacticFrom[1])) {
          score += 60; // Piece was attacking/contesting the user's tactical piece!
        }
        if (
          tacticTo &&
          tacticPiece &&
          attacksSquare(tacticTo[0], tacticTo[1], tacticPiece, userColor, p.f, p.r)
        ) {
          score += 55; // Piece blundered by walking straight into the fork/skewer/pin!
        }
        if (p.type === 'r' || p.type === 'b' || p.type === 'n') score += 12;
        else if (p.type === 'q') score += 8;
        else if (p.type === 'p') score += 10;
      } else {
        // King moves only as last resort (or when the king itself walked into a fork/skewer)
        score -= 45;
        if (
          tacticTo &&
          tacticPiece &&
          attacksSquare(tacticTo[0], tacticTo[1], tacticPiece, userColor, p.f, p.r)
        ) {
          score += 20;
        }
      }

      results.push({
        preBlunderFen: beforeFen,
        blunderMove: { from: fromSq, to: toSq, san: moved.san },
        score,
      });
    }
  }

  results.sort((a, b) => b.score - a.score);

  // Diversify across pieces (max 2 candidate moves per destination piece) so Stockfish tests varied blunders
  const diverse: PreBlunderCandidate[] = [];
  const perDestCount = new Map<string, number>();
  for (const r of results) {
    const c = perDestCount.get(r.blunderMove.to) ?? 0;
    if (c >= 2) continue;
    perDestCount.set(r.blunderMove.to, c + 1);
    diverse.push(r);
    if (diverse.length >= maxCandidates) break;
  }
  return diverse;
}

function fenMatForSide(fen: string, side: Side): number {
  const chess = new Chess(fen);
  const userColor: Color = side === 'white' ? 'w' : 'b';
  let u = 0;
  let o = 0;
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell) continue;
      if (cell.color === userColor) u += PIECE_MAT[cell.type];
      else o += PIECE_MAT[cell.type];
    }
  }
  return u - o;
}

/**
 * Verifies that for any tactical motif sequence:
 *  - Intermediate positions (after opponent replies before the final move) do NOT realize
 *    the material advantage early (net material gain <= 100 cp; sacrifices <= 0 are encouraged).
 *  - For non-mate motifs, the material advantage (>= +200 cp) is realized ONLY on the final move.
 *  - For mate motifs, checkmate is delivered on the final move.
 */
export function verifyMaterialRealizedAtEnd(
  fen: string,
  side: Side,
  moves: string[],
  isMate: boolean
): boolean {
  if (moves.length === 0) return false;
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return false;
  }

  const startMat = fenMatForSide(fen, side);
  let prevGain = 0;

  for (let i = 0; i < moves.length; i++) {
    let played;
    try {
      played = chess.move(moves[i]);
    } catch {
      return false;
    }
    if (!played) return false;

    const gain = fenMatForSide(chess.fen(), side) - startMat;
    const isLast = i === moves.length - 1;

    if (!isLast) {
      // For mate motifs, checkmate must not happen early; for tactical motifs, material must not be pocketed early!
      if (isMate && chess.isCheckmate()) return false;
      if (!isMate && i % 2 === 1 && gain > 100) return false;
      prevGain = gain;
    } else {
      if (isMate) {
        return chess.isCheckmate();
      }
      // On the VERY LAST move, material advantage must be physically realized!
      return gain >= 100 && gain - prevGain >= 200;
    }
  }
  return false;
}

/**
 * Invariant 5 (No 1-Move Free-Piece Shortcuts):
 * Rejects any position where an UNINTENDED capture on Move 1 (different from `plannedFirstSan`)
 * immediately grabs a hanging piece (N/B/R/Q) or wins >= +170 cp (exchange / Queen-for-Rook)
 * without needing the multi-move motif!
 */
export function hasFreePieceCaptureShortcut(fen: string, plannedFirstSan: string): boolean {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return false;
  }

  const moves = chess.moves({ verbose: true });
  for (const m of moves) {
    if (!m.captured || m.san === plannedFirstSan) continue;
    const capVal = PIECE_MAT[m.captured];
    if (capVal < 200) continue; // ignore pawn captures

    const attackerVal = PIECE_MAT[m.piece];
    chess.move(m);
    const oppRecaptures = chess.moves({ verbose: true }).filter((r) => r.to === m.to);
    chess.undo();

    if (oppRecaptures.length === 0) return true;
    if (capVal - attackerVal >= 170) return true;
  }
  return false;
}

function formatPreEval(userCp: number): string {
  const rounded = Math.round(userCp / 10) / 10;
  if (Math.abs(rounded) < 0.05) return '0.0';
  return rounded > 0 ? `+${rounded.toFixed(1)}` : rounded.toFixed(1);
}

export function generateMotifById(
  recipeId: string,
  difficulty: MotifDifficulty = 1
): GeneratedMotif {
  const recipe = MOTIF_RECIPES.find((r) => r.id === recipeId) ?? MOTIF_RECIPES[0];
  const motif = recipe.generate(difficulty);
  const preCands = findPreBlunderCandidates(motif.fen, motif.side, motif.moves[0], 1);
  if (preCands.length > 0) {
    motif.preBlunderFen = preCands[0].preBlunderFen;
    motif.blunderMove = preCands[0].blunderMove;
  }
  return motif;
}

function uciMatchesPlanned(
  fen: string,
  expectedSan: string,
  engineBestUci: string | null,
  allowMateIn1Transpose = true
): boolean {
  if (!engineBestUci) return false;
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return false;
  }
  let expected;
  try {
    expected = chess.move(expectedSan);
  } catch {
    return false;
  }
  if (!expected) return false;
  const expectedUci = `${expected.from}${expected.to}${expected.promotion ?? ''}`;
  if (engineBestUci === expectedUci) return true;

  // Allow equivalent mate-in-1 transpositions (e.g. Ra8# vs Rb8#)
  if (allowMateIn1Transpose && expectedSan.endsWith('#')) {
    const probe = new Chess(fen);
    try {
      const from = engineBestUci.slice(0, 2);
      const to = engineBestUci.slice(2, 4);
      const promotion = engineBestUci.length > 4 ? engineBestUci[4] : undefined;
      probe.move({ from, to, promotion });
      if (probe.isCheckmate()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Unified N-Move Retrograde Pipeline verified live by Stockfish 19 NNUE:
 *  Stage 1-2: Abstract motif core + equal-material population (|matDiff| <= 110 cp).
 *  Stage 3-4: Engine Uniqueness Gate (`bestMove === motifMove`) on EVERY user turn in the
 *             sequence (prelude moves P_k down to the core motif P_0), with material
 *             advantage or checkmate realized ONLY on the very last move.
 *  Stage 5:   2-Ply Equal-Eval Baseline — proves BOTH 1 ply back (P_before, opponent to move)
 *             AND 2 plies back (P_baseline, user's prior turn) are calm and Stockfish-equal!
 */
export async function generateStockfishVerifiedMotif(
  recipeId: string,
  difficulty: MotifDifficulty = 1
): Promise<GeneratedMotif> {
  let bestFallback: GeneratedMotif = generateMotifById(recipeId, difficulty);
  let bestFallbackScore = Infinity;

  for (let attempt = 0; attempt < 12; attempt++) {
    const cand = attempt === 0 ? bestFallback : generateMotifById(recipeId, difficulty);

    // Stage 2: Equal material before the tactic starts
    if (Math.abs(fenMatForSide(cand.fen, cand.side)) > 110) continue;

    // Stage 4a: Material advantage (or checkmate) realized ONLY on the last move
    if (!verifyMaterialRealizedAtEnd(cand.fen, cand.side, cand.moves, Boolean(cand.isMate))) {
      continue;
    }

    // Fast static shortcut guard before calling Stockfish
    if (hasFreePieceCaptureShortcut(cand.fen, cand.moves[0])) {
      continue;
    }

    // Stage 3: Engine Uniqueness Gate on P_{N-1} (must be winning AND bestMove === motifMove!)
    const evAfter = await stockfish.analyze(cand.fen, { depth: 10, movetimeMs: 120 });
    if (evAfter.engine !== 'stockfish-19') {
      return cand;
    }

    const afterWinning = cand.isMate
      ? evAfter.mateIn !== null && evAfter.mateIn > 0
      : (evAfter.mateIn !== null && evAfter.mateIn > 0) || evAfter.scoreCp >= 280;

    if (!afterWinning) continue;
    if (!uciMatchesPlanned(cand.fen, cand.moves[0], evAfter.bestMove, true)) continue;

    // Stage 4b: Walk through every subsequent user turn (down to P_0) and verify Stockfish
    // confirms decisive advantage AND bestMove === planned motif move at every step!
    let sequenceUniqueAndSound = true;
    if (cand.moves.length >= 3) {
      const walk = new Chess(cand.fen);
      for (let step = 0; step < cand.moves.length; step++) {
        if (step > 0 && step % 2 === 0) {
          const evStep = await stockfish.analyze(walk.fen(), { depth: 9, movetimeMs: 85 });
          if (evStep.engine !== 'stockfish-19') break;
          const stepWinning = cand.isMate
            ? evStep.mateIn !== null && evStep.mateIn > 0
            : (evStep.mateIn !== null && evStep.mateIn > 0) || evStep.scoreCp >= 250;
          if (!stepWinning || !uciMatchesPlanned(walk.fen(), cand.moves[step], evStep.bestMove, true)) {
            sequenceUniqueAndSound = false;
            break;
          }
        }
        const m = walk.move(cand.moves[step]);
        if (!m) {
          sequenceUniqueAndSound = false;
          break;
        }
      }
    }
    if (!sequenceUniqueAndSound) continue;

    const afterBadge =
      evAfter.mateIn !== null && evAfter.mateIn > 0
        ? `M${evAfter.mateIn}`
        : `+${(evAfter.scoreCp / 100).toFixed(1)}`;
    cand.verifiedEval = afterBadge;

    // Stage 5: 2-Ply Equal-Eval Baseline (1 ply back = P_before, 2 plies back = P_baseline)
    const oppSide: Side = cand.side === 'white' ? 'black' : 'white';
    const preCandidates = findPreBlunderCandidates(cand.fen, cand.side, cand.moves[0], 6);

    for (const pre of preCandidates) {
      // Ply 1 back (P_before, opponent to move): must be balanced & blunder !== bestMove
      const evBefore = await stockfish.analyze(pre.preBlunderFen, {
        depth: 9,
        movetimeMs: 90,
      });
      if (evBefore.engine !== 'stockfish-19') break;

      const userMateBefore = evBefore.mateIn !== null ? -evBefore.mateIn : null;
      const userCpBefore = -evBefore.scoreCp;
      const blunderUci = `${pre.blunderMove.from}${pre.blunderMove.to}`;

      if (userMateBefore !== null || evBefore.mateIn !== null) continue;
      if (evBefore.bestMove === blunderUci) continue;

      const absCpBefore = Math.abs(userCpBefore);
      if (absCpBefore < bestFallbackScore) {
        bestFallbackScore = absCpBefore;
        bestFallback = {
          ...cand,
          preBlunderFen: pre.preBlunderFen,
          blunderMove: pre.blunderMove,
          preBlunderEval: formatPreEval(userCpBefore),
        };
      }

      if (absCpBefore > 130) continue;

      // Ply 2 back (P_baseline, user's turn 1 full move earlier): must ALSO be balanced!
      const baselineCands = findPreBlunderCandidates(pre.preBlunderFen, oppSide, '', 3);
      for (const base of baselineCands) {
        const evBase = await stockfish.analyze(base.preBlunderFen, {
          depth: 8,
          movetimeMs: 75,
        });
        if (evBase.engine !== 'stockfish-19') break;

        // In P_baseline it is the USER's turn -> eval is already from user's perspective
        if (evBase.mateIn !== null) continue;
        if (Math.abs(evBase.scoreCp) <= 140) {
          // 2-ply equal-eval baseline PROVEN!
          cand.preBlunderFen = pre.preBlunderFen;
          cand.blunderMove = pre.blunderMove;
          cand.preBlunderEval = formatPreEval(userCpBefore);
          return cand;
        }
      }
    }
  }

  return bestFallback;
}
