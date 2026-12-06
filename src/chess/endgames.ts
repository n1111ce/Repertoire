import type { Side } from '../types';

export type EndgameCategory = 'Checkmates' | 'Pawn Endgames' | 'Rook Endgames';

export type EndgameGoal = 'mate' | 'win' | 'draw';

export interface EndgameDrill {
  id: string;
  name: string;
  category: EndgameCategory;
  fen: string;
  side: Side;
  goal: EndgameGoal;
  /** Short 1-line principle shown above the board */
  tip: string;
  /** For 'draw' drills: number of user moves to survive cleanly if not already drawn */
  targetMoves?: number;
}

export const ENDGAME_DRILLS: EndgameDrill[] = [
  // --- Basic Checkmates ---
  {
    id: 'mate-queen',
    name: 'Queen Checkmate',
    category: 'Checkmates',
    fen: '8/8/8/4k3/8/8/3Q4/4K3 w - - 0 1',
    side: 'white',
    goal: 'mate',
    tip: 'Box the king to the edge with the queen, then bring your king in.',
  },
  {
    id: 'mate-rook',
    name: 'Rook Checkmate',
    category: 'Checkmates',
    fen: '8/8/8/4k3/8/8/R7/4K3 w - - 0 1',
    side: 'white',
    goal: 'mate',
    tip: 'Cut off the king, take opposition, and push it rank by rank.',
  },
  {
    id: 'mate-two-rooks',
    name: 'Two Rooks Ladder',
    category: 'Checkmates',
    fen: '8/8/4k3/8/8/8/R6R/4K3 w - - 0 1',
    side: 'white',
    goal: 'mate',
    tip: 'Alternate rook checks to walk the king straight to the edge.',
  },

  // --- Pawn Endgames ---
  {
    id: 'pawn-key-squares',
    name: 'Key Squares (K+P vs K)',
    category: 'Pawn Endgames',
    fen: '8/8/3k4/8/3P4/3K4/8/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Lead with your king to d5/c5/e5 — never push the pawn too early.',
  },
  {
    id: 'pawn-opposition',
    name: 'Direct Opposition',
    category: 'Pawn Endgames',
    fen: '4k3/8/8/8/4P3/8/4K3/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Step in front of your pawn and seize opposition to outflank.',
  },
  {
    id: 'pawn-square',
    name: 'Rule of the Square',
    category: 'Pawn Endgames',
    fen: '8/8/8/7k/1P6/8/8/6K1 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'The enemy king is outside the square — sprint the pawn home.',
  },
  {
    id: 'pawn-outside',
    name: 'Outside Passed Pawn',
    category: 'Pawn Endgames',
    fen: '8/5pp1/6k1/8/P4P2/6P1/6K1/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Push the a-pawn to decoy the black king, then invade the kingside.',
  },
  {
    id: 'pawn-draw-opposition',
    name: 'Hold the Draw',
    category: 'Pawn Endgames',
    fen: '8/4k3/8/4P3/4K3/8/8/8 b - - 0 1',
    side: 'black',
    goal: 'draw',
    tip: 'Retreat straight back to e8, then step in front of White’s king.',
    targetMoves: 10,
  },

  // --- Rook Endgames ---
  {
    id: 'rook-lucena',
    name: 'Lucena Position',
    category: 'Rook Endgames',
    fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Check the king away, lift the rook to the 4th rank, and build the bridge.',
  },
  {
    id: 'rook-philidor',
    name: 'Philidor Defense',
    category: 'Rook Endgames',
    fen: '4k3/R7/8/4PK2/8/8/r7/8 b - - 0 1',
    side: 'black',
    goal: 'draw',
    tip: 'Keep your rook on the 6th rank until e6, then check from behind.',
    targetMoves: 10,
  },
  {
    id: 'rook-cutoff',
    name: 'Cut Off the King',
    category: 'Rook Endgames',
    fen: '8/8/2k5/4P3/4K3/8/7r/3R4 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Keep Black’s king cut off on the c-file while advancing king and pawn.',
  },
];
