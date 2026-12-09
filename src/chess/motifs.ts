import type { Side } from '../types';

export type MotifCourseId = 'mating-nets' | 'forks-skewers' | 'pins-discoveries' | 'sacrifices';

export interface MotifCourse {
  id: MotifCourseId;
  title: string;
  subtitle: string;
  ideas: string[];
}

export interface MotifDrill {
  id: string;
  courseId: MotifCourseId;
  name: string;
  fen: string;
  side: Side;
  /** Exact alternating SAN move sequence starting with the user's move */
  moves: string[];
  /** Short 1-line tactical cue */
  tip: string;
  /** True if the final move in `moves` delivers checkmate */
  isMate?: boolean;
}

export const MOTIF_COURSES: MotifCourse[] = [
  {
    id: 'mating-nets',
    title: 'Mating Patterns',
    subtitle: 'Classic checkmate nets to spot instantly',
    ideas: [
      'Always scan for back-rank weakness when a king has no escape square.',
      'Knight + Rook (Arabian & Anastasia’s) and Queen + Knight (Smothered) weave lethal nets.',
      'Two criss-crossing bishops (Boden’s) punish queenside castling with open diagonals.',
    ],
  },
  {
    id: 'forks-skewers',
    title: 'Forks & Skewers',
    subtitle: 'Double attacks & X-ray tactics',
    ideas: [
      'Look for undefended pieces or king + queen sitting on the same knight color.',
      'Skewers work like reverse pins: attack the high-value piece to win the one behind it.',
      'Check first — forcing checks leave the opponent no time to save both pieces.',
    ],
  },
  {
    id: 'pins-discoveries',
    title: 'Pins & Discoveries',
    subtitle: 'Freeze defenders & unleash hidden attacks',
    ideas: [
      'Pile up attackers on a pinned piece — a pinned piece cannot legally move.',
      'A discovered check gives the moving piece a free tempo to capture anything.',
      'Double check forces the king to move — no piece can block or capture both attackers.',
    ],
  },
  {
    id: 'sacrifices',
    title: 'Deflection, Decoy & Removal',
    subtitle: 'Overload defenders & clear key squares',
    ideas: [
      'Spot overworked defenders guarding two critical squares or pieces at once.',
      'Decoy the king or queen onto a fatal square (fork, skewer, or mate).',
      'Remove the guard when a single piece holds the whole position together.',
    ],
  },
];

export const MOTIF_DRILLS: MotifDrill[] = [
  // ========== 1. MATING PATTERNS ==========
  {
    id: 'motif-back-rank',
    courseId: 'mating-nets',
    name: 'Back-Rank Mate',
    fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1',
    side: 'white',
    moves: ['Rd8#'],
    tip: 'Black’s king is trapped behind its own pawns — strike the 8th rank.',
    isMate: true,
  },
  {
    id: 'motif-smothered',
    courseId: 'mating-nets',
    name: 'Smothered Mate (Philidor)',
    fen: '5r1k/6pp/7N/8/2Q5/8/5PPP/6K1 w - - 0 1',
    side: 'white',
    moves: ['Qg8+', 'Rxg8', 'Nf7#'],
    tip: 'Sacrifice the queen on g8 to box the king in, then deliver smothered mate with the knight!',
    isMate: true,
  },
  {
    id: 'motif-arabian',
    courseId: 'mating-nets',
    name: 'Arabian Mate',
    fen: '7k/R7/5N2/8/8/8/6PP/6K1 w - - 0 1',
    side: 'white',
    moves: ['Rh7#'],
    tip: 'Knight on f6 covers g8 and protects h7 — slide the rook to h7 for classic Arabian Mate!',
    isMate: true,
  },
  {
    id: 'motif-anastasia',
    courseId: 'mating-nets',
    name: 'Anastasia’s Mate',
    fen: '5r1k/4Nppp/8/8/7Q/4R3/5PPP/6K1 w - - 0 1',
    side: 'white',
    moves: ['Qxh7+', 'Kxh7', 'Rh3#'],
    tip: 'Knight on e7 traps the king on the h-file — sacrifice the queen on h7 and swing the rook to h3!',
    isMate: true,
  },
  {
    id: 'motif-opera',
    courseId: 'mating-nets',
    name: 'Opera Mate (Morphy)',
    fen: '4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 1 16',
    side: 'white',
    moves: ['Qb8+', 'Nxb8', 'Rd8#'],
    tip: 'Sacrifice the queen to clear the d-file for Rook + Bishop mate.',
    isMate: true,
  },
  {
    id: 'motif-bodens',
    courseId: 'mating-nets',
    name: 'Boden’s Mate',
    fen: '2kr3r/pp1nbppp/2p1p3/q4b2/8/2N1B3/PP1PQPPP/2KR3R b - - 0 1',
    side: 'black',
    moves: ['Qxc3', 'bxc3', 'Ba3#'],
    tip: 'Sacrifice the queen on c3 so two criss-crossing bishops seal the king’s fate.',
    isMate: true,
  },
  {
    id: 'motif-hook',
    courseId: 'mating-nets',
    name: 'Hook Mate',
    fen: '6k1/5p2/5Npp/4P3/8/8/6PP/R5K1 w - - 0 1',
    side: 'white',
    moves: ['Ra8+', 'Kg7', 'Rg8#'],
    tip: 'Rook + Knight + Pawn weave the classic Hook Mate.',
    isMate: true,
  },

  // ========== 2. FORKS & SKEWERS ==========
  {
    id: 'motif-royal-fork',
    courseId: 'forks-skewers',
    name: 'Royal Knight Fork',
    fen: '2q1k3/8/8/8/2N5/8/5PPP/6K1 w - - 0 1',
    side: 'white',
    moves: ['Nd6+', 'Kd7', 'Nxc8'],
    tip: 'Jump to d6 with check to fork King and Queen simultaneously!',
  },
  {
    id: 'motif-rook-skewer',
    courseId: 'forks-skewers',
    name: 'Rook Skewer',
    fen: '8/8/8/8/1k4q1/8/8/R6K w - - 0 1',
    side: 'white',
    moves: ['Ra4+', 'Kb5', 'Rxg4'],
    tip: 'Check the king along the 4th rank to win the queen behind it.',
  },
  {
    id: 'motif-bishop-skewer',
    courseId: 'forks-skewers',
    name: 'Bishop Skewer',
    fen: '7r/8/8/4k3/8/B7/6PP/6K1 w - - 0 1',
    side: 'white',
    moves: ['Bb2+', 'Kf5', 'Bxh8'],
    tip: 'Check on the long diagonal to skewer the king and win the rook on h8.',
  },
  {
    id: 'motif-pawn-fork',
    courseId: 'forks-skewers',
    name: 'Center Fork Trick',
    fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
    side: 'white',
    moves: ['Nxe5', 'Nxe5', 'd4'],
    tip: 'Classic Italian center-fork trick: win e5, then fork Bishop and Knight with d4!',
  },

  // ========== 3. PINS & DISCOVERIES ==========
  {
    id: 'motif-pin-pileon',
    courseId: 'pins-discoveries',
    name: 'Pin & Pile On',
    fen: '4k3/4n3/8/8/1B6/8/4RPPP/6K1 w - - 0 1',
    side: 'white',
    moves: ['Rxe7+'],
    tip: 'The knight is pinned to the king — capture it with check!',
  },
  {
    id: 'motif-discovered-check',
    courseId: 'pins-discoveries',
    name: 'Discovered Check Win',
    fen: '4k3/8/8/1q6/4B3/8/5PPP/4R1K1 w - - 0 1',
    side: 'white',
    moves: ['Bc6+', 'Kf7', 'Bxb5'],
    tip: 'Unleash a discovered check with the rook while your bishop attacks the queen!',
  },
  {
    id: 'motif-double-check-mate',
    courseId: 'pins-discoveries',
    name: 'Double Check Mate',
    fen: '3rkb2/q2p4/4B1P1/8/8/8/5PPP/4R1K1 w - - 0 1',
    side: 'white',
    moves: ['Bf7#'],
    tip: 'Unleash a double check with Bf7# — Black’s queen on a7 cannot even capture it!',
    isMate: true,
  },

  // ========== 4. DEFLECTION, DECOY & REMOVAL ==========
  {
    id: 'motif-deflection',
    courseId: 'sacrifices',
    name: 'Back-Rank Deflection',
    fen: '2r1r1k1/5ppp/8/8/8/8/4QPPP/4R1K1 w - - 0 1',
    side: 'white',
    moves: ['Qxe8+', 'Rxe8', 'Rxe8#'],
    tip: 'Sacrifice the queen on e8 to overload the back-rank defender!',
    isMate: true,
  },
  {
    id: 'motif-remove-guard',
    courseId: 'sacrifices',
    name: 'Overloaded Queen',
    fen: '6k1/5ppp/4q3/8/2n5/8/1Q3PPP/4R1K1 w - - 0 1',
    side: 'white',
    moves: ['Qb8+', 'Qe8', 'Rxe8#'],
    tip: 'Black’s queen is overloaded guarding the back rank — invade on b8!',
    isMate: true,
  },
  {
    id: 'motif-decoy-fork',
    courseId: 'sacrifices',
    name: 'Decoy into Royal Fork',
    fen: '7k/4q1p1/8/4N3/8/8/2B3PP/5RK1 w - - 0 1',
    side: 'white',
    moves: ['Rf8+', 'Qxf8', 'Ng6+', 'Kg8', 'Nxf8'],
    tip: 'Sacrifice the rook on f8 to decoy the queen into a deadly knight fork on g6!',
  },
];
