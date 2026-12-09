export type Side = 'white' | 'black';

export type BoardTheme = 'brown' | 'green' | 'blue' | 'slate';

export type AppMode = 'practice' | 'build' | 'endgame' | 'motif';

export type PracticeFilter = 'due' | 'all' | 'branch';

export interface SavedShape {
  orig: string;
  dest?: string;
  brush: 'green' | 'red' | 'blue' | 'yellow';
}

export interface MoveNode {
  id: string;
  parentId: string | null;
  /** Standard Algebraic Notation, empty string for root */
  san: string;
  /** UCI move like "e2e4" or "e7e8q", empty string for root */
  uci: string;
  /** Full FEN after this move */
  fen: string;
  /** Ply count (0 for root, 1 for 1.e4, 2 for 1...e5, etc.) */
  ply: number;
  /** Ordered child node IDs; index 0 is main line */
  childrenIds: string[];
  /** Optional short user note */
  note?: string;
  /** Saved Lichess-style arrows/circles */
  shapes?: SavedShape[];
}

export interface Repertoire {
  id: string;
  name: string;
  color: Side;
  rootId: string;
  nodes: Record<string, MoveNode>;
  createdAt: number;
  updatedAt: number;
}

export interface SrsCard {
  /** Keyed by `${repertoireId}:${nodeId}` where nodeId is the position before the user's move */
  key: string;
  repertoireId: string;
  nodeId: string;
  /** SM-2 ease factor (default 2.5, min 1.3) */
  ease: number;
  /** Interval in days (0 = new/learning) */
  intervalDays: number;
  /** Consecutive successful reviews */
  reps: number;
  /** Total times missed */
  lapses: number;
  /** Epoch ms when next review is due */
  dueAt: number;
  /** Epoch ms of last review */
  lastReviewedAt: number | null;
}

export interface AppSettings {
  boardTheme: BoardTheme;
  soundEnabled: boolean;
  hapticsEnabled: boolean;
  showCoordinates: boolean;
  /** Optional GitHub Releases OTA config (for auto-updates) */
  otaRepo: string;
  otaToken: string;
  autoCheckUpdates: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  boardTheme: 'brown',
  soundEnabled: true,
  hapticsEnabled: true,
  showCoordinates: true,
  otaRepo: 'n1111ce/Repertoire',
  otaToken: '',
  autoCheckUpdates: true,
};

export const START_FEN =
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
