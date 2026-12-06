import { Chess, type Move } from 'chess.js';

const PIECE_VALUES: Record<string, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 0,
};

// Center distance (0 in center d4/d5/e4/e5, 3 on corners)
function centerDistance(file: number, rank: number): number {
  const df = Math.max(3 - file, file - 4);
  const dr = Math.max(3 - rank, rank - 4);
  return df + dr;
}

function manhattan(f1: number, r1: number, f2: number, r2: number): number {
  return Math.abs(f1 - f2) + Math.abs(r1 - r2);
}

/**
 * Endgame-tuned static evaluation from White's perspective (centipawns).
 * Understands passed pawns, king centralization, and mop-up checkmate geometry.
 */
export function evaluateEndgame(chess: Chess): number {
  if (chess.isCheckmate()) {
    return chess.turn() === 'w' ? -99999 : 99999;
  }
  if (chess.isDraw() || chess.isStalemate() || chess.isInsufficientMaterial()) {
    return 0;
  }

  const board = chess.board();
  let whiteMat = 0;
  let blackMat = 0;
  let wkFile = 4, wkRank = 0;
  let bkFile = 4, bkRank = 7;

  const whitePawns: Array<{ f: number; r: number }> = [];
  const blackPawns: Array<{ f: number; r: number }> = [];

  for (let row = 0; row < 8; row++) {
    const rank = 7 - row; // 0 = rank 1, 7 = rank 8
    for (let col = 0; col < 8; col++) {
      const sq = board[row][col];
      if (!sq) continue;
      const val = PIECE_VALUES[sq.type] ?? 0;
      if (sq.color === 'w') {
        whiteMat += val;
        if (sq.type === 'k') {
          wkFile = col;
          wkRank = rank;
        } else if (sq.type === 'p') {
          whitePawns.push({ f: col, r: rank });
        }
      } else {
        blackMat += val;
        if (sq.type === 'k') {
          bkFile = col;
          bkRank = rank;
        } else if (sq.type === 'p') {
          blackPawns.push({ f: col, r: rank });
        }
      }
    }
  }

  let score = whiteMat - blackMat;

  // King centralization (crucial in pawn & rook endgames)
  score += (3 - centerDistance(wkFile, wkRank)) * 12;
  score -= (3 - centerDistance(bkFile, bkRank)) * 12;

  // Pawn advancement & passed pawn evaluation
  const passedBonus = [0, 10, 20, 40, 75, 130, 240, 0];
  for (const p of whitePawns) {
    score += p.r * 10;
    const isPassed = !blackPawns.some(
      (bp) => bp.r > p.r && Math.abs(bp.f - p.f) <= 1
    );
    if (isPassed) {
      score += passedBonus[p.r];
      // Friendly king supporting pawn, enemy king chasing pawn
      score += (7 - manhattan(wkFile, wkRank, p.f, Math.min(7, p.r + 1))) * 8;
      score -= (7 - manhattan(bkFile, bkRank, p.f, Math.min(7, p.r + 1))) * 10;
    }
  }

  for (const p of blackPawns) {
    const adv = 7 - p.r;
    score -= adv * 10;
    const isPassed = !whitePawns.some(
      (wp) => wp.r < p.r && Math.abs(wp.f - p.f) <= 1
    );
    if (isPassed) {
      score -= passedBonus[adv];
      score -= (7 - manhattan(bkFile, bkRank, p.f, Math.max(0, p.r - 1))) * 8;
      score += (7 - manhattan(wkFile, wkRank, p.f, Math.max(0, p.r - 1))) * 10;
    }
  }

  // Mop-up evaluation when one side has a big material advantage (drives king to edge & brings kings together)
  const kingDist = manhattan(wkFile, wkRank, bkFile, bkRank);
  if (whiteMat - blackMat >= 300) {
    score += centerDistance(bkFile, bkRank) * 28;
    score += (14 - kingDist) * 14;
  } else if (blackMat - whiteMat >= 300) {
    score -= centerDistance(wkFile, wkRank) * 28;
    score -= (14 - kingDist) * 14;
  }

  return score;
}

function orderMoves(moves: Move[]): Move[] {
  return moves.sort((a, b) => {
    const scoreOf = (m: Move) => {
      let s = 0;
      if (m.promotion) s += 800;
      if (m.captured) s += 400 + (PIECE_VALUES[m.captured] ?? 0);
      if (m.san.includes('+')) s += 150;
      return s;
    };
    return scoreOf(b) - scoreOf(a);
  });
}

function negamax(
  chess: Chess,
  depth: number,
  alpha: number,
  beta: number,
  ply: number,
  deadline: number
): number {
  if (chess.isCheckmate()) {
    return -100000 + ply;
  }
  if (chess.isDraw() || chess.isStalemate() || chess.isInsufficientMaterial()) {
    return 0;
  }
  if (depth === 0 || Date.now() >= deadline) {
    const raw = evaluateEndgame(chess);
    return chess.turn() === 'w' ? raw : -raw;
  }

  const moves = orderMoves(chess.moves({ verbose: true }));
  let best = -Infinity;

  for (const m of moves) {
    chess.move(m);
    const val = -negamax(chess, depth - 1, -beta, -alpha, ply + 1, deadline);
    chess.undo();

    if (val > best) best = val;
    if (val > alpha) alpha = val;
    if (alpha >= beta || Date.now() >= deadline) break;
  }

  return best;
}

/**
 * Picks the best move using iterative deepening with a strict time budget (~220ms)
 * so endgame replies and hints always feel instant on mobile.
 */
export function findBestEndgameMove(
  fen: string,
  maxDepth = 4,
  timeBudgetMs = 220
): Move | null {
  const chess = new Chess(fen);
  const moves = orderMoves(chess.moves({ verbose: true }));
  if (moves.length === 0) return null;
  if (moves.length === 1) return moves[0];

  // Instant checkmate-in-1 short-circuit
  for (const m of moves) {
    chess.move(m);
    const mate = chess.isCheckmate();
    chess.undo();
    if (mate) return m;
  }

  const deadline = Date.now() + timeBudgetMs;
  let bestMove = moves[0];

  for (let depth = 1; depth <= maxDepth; depth++) {
    let iterBest = bestMove;
    let iterBestScore = -Infinity;
    let alpha = -Infinity;
    const beta = Infinity;
    let completed = true;

    // Search previous iteration's best move first for maximum alpha-beta pruning
    const ordered = [bestMove, ...moves.filter((m) => m.lan !== bestMove.lan)];

    for (const m of ordered) {
      if (depth > 1 && Date.now() >= deadline) {
        completed = false;
        break;
      }
      chess.move(m);
      const score = -negamax(chess, depth - 1, -beta, -alpha, 1, deadline);
      chess.undo();

      if (score > iterBestScore) {
        iterBestScore = score;
        iterBest = m;
      }
      if (score > alpha) {
        alpha = score;
      }
      if (iterBestScore > 90000) break; // Forced mate found
    }

    if (completed || depth === 1) {
      bestMove = iterBest;
      if (iterBestScore > 90000) break;
    } else {
      break;
    }
  }

  return bestMove;
}
