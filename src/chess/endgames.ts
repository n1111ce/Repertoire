import type { Side } from '../types';

export type EndgameCourseId = 'checkmates' | 'king-pawn' | 'king-rook' | 'minor-pieces';

export type EndgameGoal = 'mate' | 'win' | 'draw';

export interface EndgameCourse {
  id: EndgameCourseId;
  title: string;
  subtitle: string;
  /** Concise book-inspired principles (Silman / Dvoretsky / Muller) */
  ideas: string[];
}

export interface EndgameDrill {
  id: string;
  courseId: EndgameCourseId;
  name: string;
  fen: string;
  side: Side;
  goal: EndgameGoal;
  /** Short 1-line key idea shown above the board */
  tip: string;
  /** For 'draw' drills: number of user moves to survive cleanly if not already drawn */
  targetMoves?: number;
}

export const ENDGAME_COURSES: EndgameCourse[] = [
  {
    id: 'checkmates',
    title: 'Basic Checkmates',
    subtitle: 'Essential mating techniques',
    ideas: [
      'Restrict the enemy king to a smaller and smaller box.',
      'Bring your own king up to help deliver mate — pieces alone rarely suffice.',
      'Always watch for stalemate when the enemy king has only 1–2 squares left.',
    ],
  },
  {
    id: 'king-pawn',
    title: 'King & Pawn Endgames',
    subtitle: 'Opposition, key squares & breakthroughs',
    ideas: [
      'King first, pawn second: reach the key squares in front of your pawn.',
      'Direct opposition (kings 1 square apart) forces the defender to give way.',
      'On the 6th rank, a king in front of its pawn wins regardless of opposition.',
      'An outside passed pawn decoys the enemy king while you sweep the other wing.',
    ],
  },
  {
    id: 'king-rook',
    title: 'King & Rook Endgames',
    subtitle: 'Lucena, Philidor & active rooks',
    ideas: [
      'Rooks belong behind passed pawns — both yours and your opponent’s.',
      'Lucena (winning): cut off the king, lift your rook to the 4th rank, build the bridge.',
      'Philidor (drawing): keep your rook on the 6th rank until the pawn pushes, then check from behind.',
      'Keep your defending king on the short side of the pawn, and your rook on the long side.',
    ],
  },
  {
    id: 'minor-pieces',
    title: 'Minor Piece Endgames',
    subtitle: 'Bishops, knights & fortresses',
    ideas: [
      'Bishops shine when pawns are on both wings; knights love closed, single-wing positions.',
      'Wrong-color bishop + rook pawn is a dead draw if the defending king reaches the corner.',
      'Opposite-colored bishops create strong blockading fortresses even 1–2 pawns down.',
    ],
  },
];

export const ENDGAME_DRILLS: EndgameDrill[] = [
  // ========== 1. BASIC CHECKMATES ==========
  {
    id: 'mate-queen',
    courseId: 'checkmates',
    name: 'Queen Checkmate',
    fen: '8/8/8/4k3/8/8/3Q4/4K3 w - - 0 1',
    side: 'white',
    goal: 'mate',
    tip: 'Keep a knight’s jump away with the queen to herd the king to the edge, then bring your king.',
  },
  {
    id: 'mate-rook',
    courseId: 'checkmates',
    name: 'Rook Checkmate',
    fen: '8/8/8/4k3/8/8/R7/4K3 w - - 0 1',
    side: 'white',
    goal: 'mate',
    tip: 'Cut off the king, take opposition, and check it back rank by rank.',
  },
  {
    id: 'mate-two-rooks',
    courseId: 'checkmates',
    name: 'Two Rooks Ladder',
    fen: '8/8/4k3/8/8/8/R6R/4K3 w - - 0 1',
    side: 'white',
    goal: 'mate',
    tip: 'Alternate rook checks to push the king straight to the back rank.',
  },
  {
    id: 'mate-two-bishops',
    courseId: 'checkmates',
    name: 'Two Bishops Mate',
    fen: '8/8/8/4k3/8/8/2BB4/4K3 w - - 0 1',
    side: 'white',
    goal: 'mate',
    tip: 'Place bishops side by side to slice the board diagonally, then drive the king to a corner.',
  },

  // ========== 2. KING & PAWN ENDGAMES (Silman / Dvoretsky Core) ==========
  {
    id: 'pawn-key-squares',
    courseId: 'king-pawn',
    name: 'Key Squares (4th Rank)',
    fen: '8/8/3k4/8/3P4/3K4/8/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Lead with your king onto c5/d5/e5 — never push d5 before your king dominates.',
  },
  {
    id: 'pawn-6th-rank',
    courseId: 'king-pawn',
    name: 'The 6th-Rank Rule',
    fen: '4k3/8/4K3/4P3/8/8/8/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Your king is on the 6th rank in front of the pawn — you win even without opposition.',
  },
  {
    id: 'pawn-opposition',
    courseId: 'king-pawn',
    name: 'Direct Opposition',
    fen: '4k3/8/8/8/4P3/8/4K3/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Advance your king in front of the pawn and seize opposition to outflank.',
  },
  {
    id: 'pawn-distant-opposition',
    courseId: 'king-pawn',
    name: 'Distant Opposition',
    fen: '4k3/8/8/4P3/8/8/8/4K3 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Keep an odd number of squares between kings (Ke2!) to win the distant opposition.',
  },
  {
    id: 'pawn-outflanking',
    courseId: 'king-pawn',
    name: 'Outflanking the King',
    fen: '3k4/8/3K4/3P4/8/8/8/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Step aside (Kc6 or Ke6) to outflank and clear the promotion path.',
  },
  {
    id: 'pawn-square',
    courseId: 'king-pawn',
    name: 'Rule of the Square',
    fen: '8/8/8/7k/1P6/8/8/6K1 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Black’s king is outside the pawn’s square — sprint b4–b8 immediately.',
  },
  {
    id: 'pawn-outside',
    courseId: 'king-pawn',
    name: 'Outside Passed Pawn',
    fen: '8/5pp1/6k1/8/P4P2/6P1/6K1/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Push the a-pawn to lure Black’s king away, then invade and eat the kingside pawns.',
  },
  {
    id: 'pawn-protected',
    courseId: 'king-pawn',
    name: 'Protected Passed Pawn',
    fen: '8/p7/k7/1p1P4/2P5/8/1K6/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Your protected d5-pawn chains Black’s king to the square while your king raids.',
  },
  {
    id: 'pawn-triangulation',
    courseId: 'king-pawn',
    name: 'Triangulation (Zugzwang)',
    fen: '8/2k5/8/1p1K4/1P6/8/8/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Use a 3-move king triangle to lose a tempo and put Black in zugzwang.',
  },
  {
    id: 'pawn-breakthrough',
    courseId: 'king-pawn',
    name: '3-vs-3 Pawn Breakthrough',
    fen: '8/5ppp/8/5PPP/8/8/6K1/2k5 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Sacrifice g6! then f6/h6 to burst a pawn through before Black’s king arrives.',
  },
  {
    id: 'pawn-draw-opposition',
    courseId: 'king-pawn',
    name: 'Hold the Draw (Opposition)',
    fen: '8/4k3/8/4P3/4K3/8/8/8 b - - 0 1',
    side: 'black',
    goal: 'draw',
    tip: 'Retreat straight back to e8, then step directly in front of White’s king.',
    targetMoves: 10,
  },
  {
    id: 'pawn-rook-pawn-draw',
    courseId: 'king-pawn',
    name: 'Rook Pawn Corner Fortress',
    fen: '8/7k/8/7P/6K1/8/8/8 b - - 0 1',
    side: 'black',
    goal: 'draw',
    tip: 'Stay in the h8/g8/h7 corner — White can never force you out without stalemate.',
    targetMoves: 10,
  },

  // ========== 3. KING & ROOK ENDGAMES ==========
  {
    id: 'rook-lucena',
    courseId: 'king-rook',
    name: 'Lucena Position (Bridge)',
    fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Cut the king off with Rc1-c4 / Rd1+, lift the rook to the 4th rank, and shield checks.',
  },
  {
    id: 'rook-philidor',
    courseId: 'king-rook',
    name: 'Philidor Defense',
    fen: '4k3/R7/8/4PK2/8/8/r7/8 b - - 0 1',
    side: 'black',
    goal: 'draw',
    tip: 'Put your rook on the 6th rank (Ra6!). Once White plays e6, drop to a1 and check from behind.',
    targetMoves: 10,
  },
  {
    id: 'rook-cutoff',
    courseId: 'king-rook',
    name: 'Cut Off the King',
    fen: '8/8/2k5/4P3/4K3/8/7r/3R4 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Keep Black’s king cut off on the c-file while marching your king and e-pawn.',
  },
  {
    id: 'rook-behind-pawn',
    courseId: 'king-rook',
    name: 'Rook Behind the Passer',
    fen: '8/P7/8/1K6/8/8/5k2/r6R w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Use your active king and rook to escort the pawn while neutralizing side checks.',
  },
  {
    id: 'rook-short-side',
    courseId: 'king-rook',
    name: 'Short-Side King Defense',
    fen: '5k2/8/3PK3/8/8/8/r7/7R b - - 0 1',
    side: 'black',
    goal: 'draw',
    tip: 'Keep your king on the short side (f8/g8) and give harassing checks from the long side.',
    targetMoves: 10,
  },
  {
    id: 'rook-vancura',
    courseId: 'king-rook',
    name: 'Vancura Side-Check Draw',
    fen: '8/R7/P4k2/8/8/1r6/8/4K3 b - - 0 1',
    side: 'black',
    goal: 'draw',
    tip: 'Attack the a6-pawn laterally from the 6th rank (Rb6!) to tie down White’s rook.',
    targetMoves: 10,
  },

  // ========== 4. MINOR PIECE ENDGAMES ==========
  {
    id: 'minor-wrong-bishop',
    courseId: 'minor-pieces',
    name: 'Wrong-Color Rook Pawn Draw',
    fen: '8/7k/8/6B1/7P/6K1/8/8 b - - 0 1',
    side: 'black',
    goal: 'draw',
    tip: 'The bishop can’t control h8 — park your king in the corner for an effortless draw.',
    targetMoves: 10,
  },
  {
    id: 'minor-good-vs-bad-bishop',
    courseId: 'minor-pieces',
    name: 'Good Bishop vs Bad Bishop',
    fen: '8/5p2/4pk2/3p1p2/3P1P2/2B1P3/5K2/2b5 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Black’s pawns are fixed on light squares — invade with your king on the dark squares.',
  },
  {
    id: 'minor-knight-fork-win',
    courseId: 'minor-pieces',
    name: 'Knight vs Pawns Technique',
    fen: '8/8/4k3/4p3/4N3/4K3/4P3/8 w - - 0 1',
    side: 'white',
    goal: 'win',
    tip: 'Use your knight to control key squares and push Black’s king away from the e5-pawn.',
  },
  {
    id: 'minor-opp-bishops-draw',
    courseId: 'minor-pieces',
    name: 'Opposite Bishops Fortress',
    fen: '8/4k3/4p3/3pP3/3P4/2B5/4K3/5b2 b - - 0 1',
    side: 'black',
    goal: 'draw',
    tip: 'Blockade on dark squares with your bishop and king — White cannot break through.',
    targetMoves: 10,
  },
];
