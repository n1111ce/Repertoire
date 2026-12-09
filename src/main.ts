import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import './styles/lichess.css';

import { Chessground } from 'chessground';
import type { Api as CgApi } from 'chessground/api';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { Chess } from 'chess.js';
import { StatusBar, Style } from '@capacitor/status-bar';
import { Capacitor } from '@capacitor/core';

import {
  addMoveToRepertoire,
  createEmptyRepertoire,
  deleteBranch,
  fenTurn,
  formatMoveLabel,
  getLegalDests,
  getPathToNode,
  isInCheck,
  isPromotionMove,
  parseUci,
  promoteVariation,
  uciFromMove,
} from './chess/tree';
import {
  createRepertoireFromPgn,
  exportRepertoireToPgn,
  importPgnIntoRepertoire,
} from './chess/pgn';
import {
  buildPracticeLines,
  cardKey,
  createNewCard,
  getRepertoireStats,
  reviewCard,
  type PracticeLine,
} from './srs/scheduler';
import {
  deleteRepertoireById,
  loadAllData,
  resetRepertoireCards,
  saveActiveRepertoireId,
  saveCard,
  saveMotifProgress,
  saveRepertoire,
  saveSettings,
  saveSolvedEndgames,
  saveSolvedMotifs,
} from './store/db';
import {
  ENDGAME_COURSES,
  ENDGAME_DRILLS,
  type EndgameCourseId,
  type EndgameDrill,
  type EndgameGoal,
} from './chess/endgames';
import { evaluateEndgame } from './chess/endgameAi';
import { materialBalance, stockfish } from './chess/stockfish';
import {
  MOTIF_COURSES,
  MOTIF_DRILLS,
  type MotifCourseId,
} from './chess/motifs';
import {
  MOTIF_RECIPES,
  generateStockfishVerifiedMotif,
  type GeneratedMotif,
  type MotifDifficulty,
} from './chess/motifGenerator';
import { generateMotifAsync } from './chess/motifWorkerClient';
import { reviewMotifProgress, type MotifProgress } from './srs/motifSrs';
import { playSound, triggerHaptic } from './audio/sound';
import { ICONS } from './ui/icons';
import {
  APP_VERSION,
  checkAndApplyOtaUpdate,
  initOtaUpdater,
} from './updater/ota';
import {
  DEFAULT_SETTINGS,
  START_FEN,
  type AppMode,
  type AppSettings,
  type BoardTheme,
  type PracticeFilter,
  type Repertoire,
  type SavedShape,
  type Side,
  type SrsCard,
} from './types';

interface PendingPromotion {
  from: Key;
  to: Key;
}

interface AppState {
  repertoires: Repertoire[];
  cards: Record<string, SrsCard>;
  settings: AppSettings;
  activeRepertoireId: string | null;
  mode: AppMode;
  lastRepMode: 'practice' | 'build';
  lastLearnMode: 'endgame' | 'motif';

  // Build state
  currentNodeId: string;
  showNoteEditor: boolean;

  // Full-Line Practice state
  practiceFilter: PracticeFilter;
  practiceLines: PracticeLine[];
  practiceLineIndex: number;
  practiceStepIndex: number;
  sessionLinesDone: number;
  currentMistakes: number;
  showingHint: boolean;
  locked: boolean;

  // Endgame state
  solvedEndgames: string[];
  endgameDrill: EndgameDrill;
  endgameFen: string;
  endgameHistory: Array<{ fen: string; lastMove?: [Key, Key]; userMoves: number }>;
  endgameLastMove: [Key, Key] | undefined;
  endgameUserMoves: number;
  endgameStatus: 'playing' | 'won' | 'failed';
  endgameMessage: string;
  endgameHintShapes: DrawShape[];
  endgameThinking: boolean;

  // Tactical Motif state (Stockfish 19 + Procedural Infinite Examples)
  solvedMotifs: string[];
  motifProgress: Record<string, MotifProgress>;
  motifDifficulty: MotifDifficulty;
  motifDrill: GeneratedMotif;
  motifFen: string;
  motifStartMat: number;
  motifStep: number;
  /** True once the user plays a winning alternative move off the scripted recipe line. */
  motifOffLine: boolean;
  /** True if the user made a mistake or requested a hint on the current motif. */
  motifHadMistake: boolean;
  motifLastMove: [Key, Key] | undefined;
  motifStatus: 'playing' | 'won';
  motifHintShapes: DrawShape[];
  motifStreak: number;
  motifThinking: boolean;
  motifBlunderAnimating: boolean;
  motifEvalText: string;

  // Learn Hub navigation
  learnTab: 'endgames' | 'motifs';
  selectedEndgameCourse: EndgameCourseId | null;
  selectedMotifCourse: MotifCourseId | null;

  // Overlays
  modal: 'none' | 'repertoires' | 'newRep' | 'importPgn' | 'settings' | 'learnHub' | 'customFen';
  pendingPromo: PendingPromotion | null;
  toastText: string | null;
  updateStatus: string;
}

const initialMotif: GeneratedMotif = {
  recipeId: MOTIF_DRILLS[0].id,
  courseId: MOTIF_DRILLS[0].courseId,
  name: MOTIF_DRILLS[0].name,
  difficulty: 1,
  fen: MOTIF_DRILLS[0].fen,
  side: MOTIF_DRILLS[0].side,
  moves: MOTIF_DRILLS[0].moves,
  tip: MOTIF_DRILLS[0].tip,
  isMate: MOTIF_DRILLS[0].isMate,
};

const state: AppState = {
  repertoires: [],
  cards: {},
  settings: { ...DEFAULT_SETTINGS },
  activeRepertoireId: null,
  mode: 'practice',
  lastRepMode: 'practice',
  lastLearnMode: 'endgame',

  currentNodeId: 'root',
  showNoteEditor: false,

  practiceFilter: 'due',
  practiceLines: [],
  practiceLineIndex: 0,
  practiceStepIndex: 0,
  sessionLinesDone: 0,
  currentMistakes: 0,
  showingHint: false,
  locked: false,

  solvedEndgames: [],
  endgameDrill: ENDGAME_DRILLS[0],
  endgameFen: ENDGAME_DRILLS[0].fen,
  endgameHistory: [],
  endgameLastMove: undefined,
  endgameUserMoves: 0,
  endgameStatus: 'playing',
  endgameMessage: '',
  endgameHintShapes: [],
  endgameThinking: false,

  solvedMotifs: [],
  motifProgress: {},
  motifDifficulty: 1,
  motifDrill: initialMotif,
  motifFen: initialMotif.fen,
  motifStartMat: materialBalance(initialMotif.fen, initialMotif.side),
  motifStep: 0,
  motifOffLine: false,
  motifHadMistake: false,
  motifLastMove: undefined,
  motifStatus: 'playing',
  motifHintShapes: [],
  motifStreak: 0,
  motifThinking: false,
  motifBlunderAnimating: false,
  motifEvalText: '',

  learnTab: 'endgames',
  selectedEndgameCourse: null,
  selectedMotifCourse: null,

  modal: 'none',
  pendingPromo: null,
  toastText: null,
  updateStatus: `v${APP_VERSION}`,
};

let cg: CgApi | null = null;
let boardEl: HTMLElement | null = null;
let toastTimer: number | null = null;
let feedbackTimer: number | null = null;

function activeRep(): Repertoire | null {
  if (!state.activeRepertoireId) return null;
  return state.repertoires.find((r) => r.id === state.activeRepertoireId) ?? null;
}

function isLearnWorld(): boolean {
  return state.mode === 'endgame' || state.mode === 'motif';
}

function showToast(msg: string, ms = 2200): void {
  state.toastText = msg;
  renderOverlayParts();
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    state.toastText = null;
    renderOverlayParts();
  }, ms);
}

function flashFeedback(kind: 'correct' | 'wrong', label: string): void {
  const badge = document.getElementById('feedback-badge');
  const wrap = document.getElementById('board-wrap');
  if (badge) {
    badge.className = `feedback-badge ${kind} show`;
    badge.innerHTML = `${kind === 'correct' ? `<span class="ico">${ICONS.check}</span>` : ''}<span>${label}</span>`;
  }
  if (kind === 'wrong' && wrap) {
    wrap.classList.remove('shake');
    void wrap.offsetWidth;
    wrap.classList.add('shake');
  }
  if (feedbackTimer) window.clearTimeout(feedbackTimer);
  feedbackTimer = window.setTimeout(() => {
    if (badge) badge.classList.remove('show');
  }, 650);
}

function boardOrientation(): Side {
  if (state.mode === 'endgame') return state.endgameDrill.side;
  if (state.mode === 'motif') return state.motifDrill.side;
  return activeRep()?.color ?? 'white';
}

/* ---------- Full-Line Repertoire Practice Engine ---------- */

function currentPracticeLine(): PracticeLine | null {
  return state.practiceLines[state.practiceLineIndex] ?? null;
}

function currentPracticeNodeId(): string | null {
  const line = currentPracticeLine();
  if (!line) return null;
  return line.nodeIds[state.practiceStepIndex] ?? null;
}

function expectedNextNodeId(): string | null {
  const line = currentPracticeLine();
  if (!line) return null;
  return line.nodeIds[state.practiceStepIndex + 1] ?? null;
}

function startPracticeSession(filter: PracticeFilter = state.practiceFilter): void {
  state.practiceFilter = filter;
  state.currentMistakes = 0;
  state.showingHint = false;
  state.locked = false;
  state.practiceLineIndex = 0;
  state.practiceStepIndex = 0;
  state.sessionLinesDone = 0;

  const rep = activeRep();
  if (!rep) {
    state.practiceLines = [];
    renderAll();
    return;
  }

  state.practiceLines = buildPracticeLines(
    rep,
    state.cards,
    filter,
    filter === 'branch' ? state.currentNodeId : undefined
  );

  renderAll();
  stepPracticeLine();
}

function stepPracticeLine(): void {
  const rep = activeRep();
  const line = currentPracticeLine();
  state.currentMistakes = 0;
  state.showingHint = false;

  if (!rep || !line) {
    state.locked = false;
    syncBoard();
    renderPanel();
    return;
  }

  // Reached end of the current line!
  if (state.practiceStepIndex >= line.nodeIds.length - 1) {
    state.locked = true;
    state.sessionLinesDone++;
    flashFeedback('correct', 'Line complete!');
    playSound('correct', state.settings.soundEnabled);
    triggerHaptic('success', state.settings.hapticsEnabled);
    renderTopbar();
    renderPanel();

    const completedLineIdx = state.practiceLineIndex;
    window.setTimeout(() => {
      if (state.mode !== 'practice' || state.practiceLineIndex !== completedLineIdx) return;
      state.practiceLineIndex++;
      state.practiceStepIndex = 0;
      state.locked = false;
      renderAll();
      stepPracticeLine();
    }, 650);
    return;
  }

  const curNode = rep.nodes[line.nodeIds[state.practiceStepIndex]];
  const nextNode = rep.nodes[line.nodeIds[state.practiceStepIndex + 1]];
  if (!curNode || !nextNode) {
    state.locked = false;
    syncBoard();
    renderPanel();
    return;
  }

  // If it is the opponent's turn on this line, animate their move automatically!
  if (fenTurn(curNode.fen) !== rep.color) {
    state.locked = true;
    syncBoard();
    renderPanel();

    const lineIdx = state.practiceLineIndex;
    const stepIdx = state.practiceStepIndex;
    window.setTimeout(() => {
      if (
        state.mode !== 'practice' ||
        state.practiceLineIndex !== lineIdx ||
        state.practiceStepIndex !== stepIdx
      ) {
        return;
      }
      playSound(nextNode.san.includes('x') ? 'capture' : 'move', state.settings.soundEnabled);
      state.practiceStepIndex++;
      state.locked = false;
      syncBoard();
      renderPanel();
      stepPracticeLine();
    }, 260);
  } else {
    // User's turn to play the next move of the line
    state.locked = false;
    syncBoard();
    renderPanel();
  }
}

async function handlePracticeMove(
  from: Key,
  to: Key,
  promotion?: 'q' | 'r' | 'b' | 'n'
): Promise<void> {
  const rep = activeRep();
  const nodeId = currentPracticeNodeId();
  const expectedId = expectedNextNodeId();
  if (!rep || !nodeId || !expectedId || state.locked) return;

  const node = rep.nodes[nodeId];
  const expectedNode = rep.nodes[expectedId];
  if (!node || !expectedNode) return;

  const playedUci = uciFromMove(from, to, promotion);
  const key = cardKey(rep.id, nodeId);
  const existingCard = state.cards[key] ?? createNewCard(rep.id, nodeId);

  if (playedUci === expectedNode.uci) {
    state.locked = true;
    const firstTry = state.currentMistakes === 0 && !state.showingHint;
    const updatedCard = reviewCard(existingCard, firstTry);
    state.cards[key] = updatedCard;
    await saveCard(updatedCard);

    const soundKind = expectedNode.san.includes('+')
      ? 'check'
      : expectedNode.san.includes('x')
        ? 'capture'
        : 'move';
    playSound(soundKind, state.settings.soundEnabled);
    triggerHaptic('light', state.settings.hapticsEnabled);

    state.practiceStepIndex++;
    syncBoard();
    renderTopbar();
    renderPanel();

    window.setTimeout(() => {
      if (state.mode !== 'practice') return;
      state.locked = false;
      stepPracticeLine();
    }, 180);
  } else {
    state.currentMistakes++;
    playSound('wrong', state.settings.soundEnabled);
    triggerHaptic('error', state.settings.hapticsEnabled);
    flashFeedback('wrong', 'Try again');

    if (state.currentMistakes === 1) {
      const updatedCard = reviewCard(existingCard, false);
      state.cards[key] = updatedCard;
      await saveCard(updatedCard);
    }

    if (state.currentMistakes >= 2) {
      state.showingHint = true;
    }

    syncBoard();
    renderPanel();
  }
}

function buildExpectedHintArrow(rep: Repertoire): DrawShape[] {
  const expectedId = expectedNextNodeId();
  if (!expectedId) return [];
  const next = rep.nodes[expectedId];
  if (!next || !next.uci) return [];
  const { from, to } = parseUci(next.uci);
  return [{ orig: from, dest: to, brush: 'green' }];
}

function showPracticeHint(): void {
  const rep = activeRep();
  if (!rep || !expectedNextNodeId()) return;
  state.showingHint = true;
  triggerHaptic('light', state.settings.hapticsEnabled);
  syncBoard();
}

function restartCurrentPracticeLine(): void {
  if (!currentPracticeLine()) return;
  state.practiceStepIndex = 0;
  state.currentMistakes = 0;
  state.showingHint = false;
  state.locked = false;
  renderAll();
  stepPracticeLine();
}

/* ---------- Build Engine ---------- */

async function handleBuildMove(
  from: Key,
  to: Key,
  promotion?: 'q' | 'r' | 'b' | 'n'
): Promise<void> {
  const rep = activeRep();
  if (!rep) return;

  const next = addMoveToRepertoire(rep, state.currentNodeId, { from, to, promotion });
  if (!next) {
    syncBoard();
    return;
  }

  state.currentNodeId = next.id;
  await saveRepertoire(rep);

  const soundKind = next.san.includes('+')
    ? 'check'
    : next.san.includes('x')
      ? 'capture'
      : 'move';
  playSound(soundKind, state.settings.soundEnabled);
  triggerHaptic('light', state.settings.hapticsEnabled);

  syncBoard();
  renderTopbar();
  renderPanel();
}

function goBuildNode(nodeId: string): void {
  const rep = activeRep();
  if (!rep || !rep.nodes[nodeId]) return;
  state.currentNodeId = nodeId;
  syncBoard();
  renderPanel();
}

/* ---------- Endgame Engine ---------- */

function startEndgameDrill(drill: EndgameDrill): void {
  state.mode = 'endgame';
  state.lastLearnMode = 'endgame';
  state.endgameDrill = drill;
  state.endgameFen = drill.fen;
  state.endgameHistory = [];
  state.endgameLastMove = undefined;
  state.endgameUserMoves = 0;
  state.endgameStatus = 'playing';
  state.endgameMessage = '';
  state.endgameHintShapes = [];
  state.endgameThinking = false;
  state.locked = false;

  renderAll();

  if (fenTurn(state.endgameFen) !== drill.side) {
    triggerEndgameAiReply();
  }
}

function nextEndgameDrill(): void {
  const sameCourse = ENDGAME_DRILLS.filter((d) => d.courseId === state.endgameDrill.courseId);
  const pool = sameCourse.length > 0 ? sameCourse : ENDGAME_DRILLS;
  const idx = pool.findIndex((d) => d.id === state.endgameDrill.id);
  const next = pool[(idx + 1) % pool.length];
  startEndgameDrill(next);
}

async function markEndgameSolved(id: string): Promise<void> {
  if (!state.solvedEndgames.includes(id)) {
    state.solvedEndgames.push(id);
    await saveSolvedEndgames(state.solvedEndgames);
  }
}

function evaluateEndgameOutcome(chess: Chess): boolean {
  const drill = state.endgameDrill;
  const userTurnChar = drill.side === 'white' ? 'w' : 'b';

  if (chess.isCheckmate()) {
    const userWon = chess.turn() !== userTurnChar;
    if (userWon) {
      state.endgameStatus = 'won';
      state.endgameMessage = 'Checkmate!';
      playSound('correct', state.settings.soundEnabled);
      triggerHaptic('success', state.settings.hapticsEnabled);
      flashFeedback('correct', 'Checkmate!');
      void markEndgameSolved(drill.id);
    } else {
      state.endgameStatus = 'failed';
      state.endgameMessage = 'Checkmated — try again';
      playSound('wrong', state.settings.soundEnabled);
      triggerHaptic('error', state.settings.hapticsEnabled);
      flashFeedback('wrong', 'Checkmated');
    }
    return true;
  }

  if (chess.isStalemate() || chess.isDraw() || chess.isInsufficientMaterial()) {
    if (drill.goal === 'draw') {
      state.endgameStatus = 'won';
      state.endgameMessage = chess.isStalemate() ? 'Stalemate — Draw held!' : 'Draw held!';
      playSound('correct', state.settings.soundEnabled);
      triggerHaptic('success', state.settings.hapticsEnabled);
      flashFeedback('correct', 'Draw held');
      void markEndgameSolved(drill.id);
    } else {
      state.endgameStatus = 'failed';
      state.endgameMessage = chess.isStalemate() ? 'Stalemate — try again' : 'Draw — try again';
      playSound('wrong', state.settings.soundEnabled);
      triggerHaptic('error', state.settings.hapticsEnabled);
      flashFeedback('wrong', chess.isStalemate() ? 'Stalemate' : 'Draw');
    }
    return true;
  }

  if (drill.goal === 'draw' && drill.targetMoves && state.endgameUserMoves >= drill.targetMoves) {
    const evalWhite = evaluateEndgame(chess);
    const userEval = drill.side === 'white' ? evalWhite : -evalWhite;
    if (userEval > -450) {
      state.endgameStatus = 'won';
      state.endgameMessage = `Held the draw for ${drill.targetMoves} moves!`;
      playSound('correct', state.settings.soundEnabled);
      triggerHaptic('success', state.settings.hapticsEnabled);
      flashFeedback('correct', 'Draw held');
      void markEndgameSolved(drill.id);
      return true;
    }
  }

  return false;
}

function triggerEndgameAiReply(): void {
  const drillId = state.endgameDrill.id;
  const fenBefore = state.endgameFen;
  state.endgameThinking = true;
  state.locked = true;
  renderPanel();

  void stockfish.analyze(fenBefore, { depth: 14, movetimeMs: 420 }).then((res) => {
    if (
      state.mode !== 'endgame' ||
      state.endgameDrill.id !== drillId ||
      state.endgameFen !== fenBefore ||
      state.endgameStatus !== 'playing'
    ) {
      return;
    }

    state.endgameThinking = false;
    state.locked = false;

    if (!res.bestMove) {
      renderAll();
      return;
    }

    const { from, to, promotion } = parseUci(res.bestMove);
    const chess = new Chess(state.endgameFen);
    const played = chess.move({ from, to, promotion });
    if (!played) {
      renderAll();
      return;
    }

    state.endgameFen = chess.fen();
    state.endgameLastMove = [from, to];
    state.endgameHintShapes = [];

    const soundKind = played.san.includes('+')
      ? 'check'
      : played.san.includes('x')
        ? 'capture'
        : 'move';
    playSound(soundKind, state.settings.soundEnabled);

    evaluateEndgameOutcome(chess);
    renderAll();
  });
}

function handleEndgameMove(from: Key, to: Key, promotion?: 'q' | 'r' | 'b' | 'n'): void {
  if (state.locked || state.endgameStatus !== 'playing') return;

  const chess = new Chess(state.endgameFen);
  let played;
  try {
    played = chess.move({ from, to, promotion });
  } catch {
    syncBoard();
    return;
  }
  if (!played) {
    syncBoard();
    return;
  }

  state.endgameHistory.push({
    fen: state.endgameFen,
    lastMove: state.endgameLastMove,
    userMoves: state.endgameUserMoves,
  });

  state.endgameFen = chess.fen();
  state.endgameLastMove = [from, to];
  state.endgameUserMoves++;
  state.endgameHintShapes = [];

  const soundKind = played.san.includes('+')
    ? 'check'
    : played.san.includes('x')
      ? 'capture'
      : 'move';
  playSound(soundKind, state.settings.soundEnabled);
  triggerHaptic('light', state.settings.hapticsEnabled);

  const finished = evaluateEndgameOutcome(chess);
  renderAll();

  if (!finished) {
    triggerEndgameAiReply();
  }
}

function undoEndgameMove(): void {
  if (state.endgameHistory.length === 0) return;
  stockfish.stop();
  const prev = state.endgameHistory.pop()!;
  state.endgameFen = prev.fen;
  state.endgameLastMove = prev.lastMove;
  state.endgameUserMoves = prev.userMoves;
  state.endgameStatus = 'playing';
  state.endgameMessage = '';
  state.endgameHintShapes = [];
  state.endgameThinking = false;
  state.locked = false;
  renderAll();
}

function showEndgameHint(): void {
  if (state.endgameStatus !== 'playing' || state.endgameThinking) return;
  const fenNow = state.endgameFen;
  state.endgameThinking = true;
  renderPanel();
  void stockfish.analyze(fenNow, { depth: 14, movetimeMs: 420 }).then((res) => {
    state.endgameThinking = false;
    if (state.mode !== 'endgame' || state.endgameFen !== fenNow || !res.bestMove) {
      renderPanel();
      return;
    }
    const { from, to } = parseUci(res.bestMove);
    state.endgameHintShapes = [{ orig: from, dest: to, brush: 'green' }];
    triggerHaptic('light', state.settings.hapticsEnabled);
    renderAll();
  });
}

/* ---------- Tactical Motif Engine (Stockfish 19 + Procedural Infinite Examples) ---------- */

let motifPrefetch: { key: string; motif: GeneratedMotif } | null = null;
let motifPrefetchTimer: number | null = null;
let motifBlunderTimer: number | null = null;
let motifLoadSeq = 0;

function cancelMotifTimers(): void {
  if (motifPrefetchTimer !== null) {
    window.clearTimeout(motifPrefetchTimer);
    motifPrefetchTimer = null;
  }
  if (motifBlunderTimer !== null) {
    window.clearTimeout(motifBlunderTimer);
    motifBlunderTimer = null;
  }
}

function scheduleMotifPrefetch(recipeId: string, difficulty: MotifDifficulty): void {
  if (motifPrefetchTimer !== null) {
    window.clearTimeout(motifPrefetchTimer);
    motifPrefetchTimer = null;
  }
  const key = `${recipeId}:${difficulty}`;
  motifPrefetchTimer = window.setTimeout(() => {
    motifPrefetchTimer = null;
    if (
      state.mode !== 'motif' ||
      state.motifThinking ||
      state.motifBlunderAnimating ||
      state.locked ||
      state.motifDrill.recipeId !== recipeId ||
      state.motifDifficulty !== difficulty
    ) {
      return;
    }
    const seqAtStart = motifLoadSeq;
    const isStale = () =>
      seqAtStart !== motifLoadSeq ||
      state.mode !== 'motif' ||
      state.motifDrill.recipeId !== recipeId ||
      state.motifDifficulty !== difficulty;

    void generateStockfishVerifiedMotif(recipeId, difficulty, {
      priority: 'background',
      shouldCancel: isStale,
      synthesize: generateMotifAsync,
    }).then((motif) => {
      if (!isStale()) {
        motifPrefetch = { key, motif };
      }
    });
  }, 180);
}

function applyGeneratedMotif(
  generated: GeneratedMotif,
  resetStreak: boolean,
  seq: number
): void {
  state.mode = 'motif';
  state.lastLearnMode = 'motif';
  state.motifDrill = generated;
  state.motifStartMat = materialBalance(generated.fen, generated.side);
  state.motifStep = 0;
  state.motifOffLine = false;
  state.motifHadMistake = false;
  state.motifStatus = 'playing';
  state.motifHintShapes = [];
  state.motifThinking = false;
  state.motifEvalText = generated.verified
    ? generated.preBlunderEval
      ? `${generated.preBlunderEval} → ?`
      : generated.verifiedEval ?? ''
    : 'Unverified';
  if (resetStreak) state.motifStreak = 0;

  if (generated.preBlunderFen && generated.blunderMove) {
    // 1. Show the balanced position BEFORE the blunder (board locked)
    state.motifFen = generated.preBlunderFen;
    state.motifLastMove = undefined;
    state.motifBlunderAnimating = true;
    state.locked = true;
    renderAll();

    // 2. Animate the opponent's blunder move smoothly, then unlock for the user!
    const blunder = generated.blunderMove;
    motifBlunderTimer = window.setTimeout(() => {
      motifBlunderTimer = null;
      if (seq !== motifLoadSeq || state.mode !== 'motif' || state.motifDrill !== generated) {
        return;
      }
      state.motifFen = generated.fen;
      state.motifLastMove = [blunder.from as Key, blunder.to as Key];
      state.motifBlunderAnimating = false;
      state.locked = false;
      playSound(blunder.san.includes('x') ? 'capture' : 'move', state.settings.soundEnabled);
      triggerHaptic('light', state.settings.hapticsEnabled);
      renderAll();
      scheduleMotifPrefetch(generated.recipeId, generated.difficulty);
    }, 480);
    return;
  }

  state.motifFen = generated.fen;
  state.motifLastMove = undefined;
  state.motifBlunderAnimating = false;
  state.locked = false;
  renderAll();
  scheduleMotifPrefetch(generated.recipeId, generated.difficulty);
}

function formatEvalBadge(userCp: number, userMate: number | null): string {
  if (userMate !== null && userMate > 0) return `M${userMate}`;
  const pawns = (userCp / 100).toFixed(1);
  return userCp >= 0 ? `+${pawns}` : pawns;
}

function startMotifRecipe(recipeId: string, resetStreak = false): void {
  const seq = ++motifLoadSeq;
  cancelMotifTimers();
  stockfish.stop();
  void stockfish.warmup();

  const key = `${recipeId}:${state.motifDifficulty}`;
  if (motifPrefetch && motifPrefetch.key === key) {
    const cached = motifPrefetch.motif;
    motifPrefetch = null;
    applyGeneratedMotif(cached, resetStreak, seq);
    return;
  }

  motifPrefetch = null;
  state.mode = 'motif';
  state.lastLearnMode = 'motif';
  state.motifStatus = 'playing';
  state.motifHintShapes = [];
  state.motifThinking = true;
  state.motifBlunderAnimating = false;
  state.motifEvalText = 'SF19…';
  state.locked = true;
  if (resetStreak) state.motifStreak = 0;
  renderAll();

  void generateStockfishVerifiedMotif(recipeId, state.motifDifficulty, {
    priority: 'user',
    shouldCancel: () => seq !== motifLoadSeq || state.mode !== 'motif',
    synthesize: generateMotifAsync,
  }).then((generated) => {
    if (seq !== motifLoadSeq || state.mode !== 'motif') return;
    applyGeneratedMotif(generated, resetStreak, seq);
  });
}

function nextMotifExample(): void {
  startMotifRecipe(state.motifDrill.recipeId, false);
}

async function markMotifSolved(recipeId: string): Promise<void> {
  if (!state.solvedMotifs.includes(recipeId)) {
    state.solvedMotifs.push(recipeId);
    await saveSolvedMotifs(state.solvedMotifs);
  }
  const updated = reviewMotifProgress(
    state.motifProgress[recipeId],
    recipeId,
    state.motifDrill.difficulty,
    !state.motifHadMistake
  );
  state.motifProgress[recipeId] = updated;
  await saveMotifProgress(state.motifProgress);
  renderPanel();
}

async function handleMotifMove(
  from: Key,
  to: Key,
  promotion?: 'q' | 'r' | 'b' | 'n'
): Promise<void> {
  if (state.locked || state.motifStatus !== 'playing') return;

  const prevFen = state.motifFen;
  const chess = new Chess(prevFen);
  let played;
  try {
    played = chess.move({ from, to, promotion });
  } catch {
    syncBoard();
    return;
  }
  if (!played) {
    syncBoard();
    return;
  }

  const newFen = chess.fen();
  const expectedSan = state.motifOffLine ? undefined : state.motifDrill.moves[state.motifStep];
  const exactMatch = Boolean(expectedSan && played.san === expectedSan);

  // Instant win on checkmate!
  if (chess.isCheckmate()) {
    state.motifFen = newFen;
    state.motifLastMove = [from, to];
    state.motifStep++;
    state.motifHintShapes = [];
    state.motifStatus = 'won';
    state.motifStreak++;
    state.motifEvalText = 'Mate';
    playSound('check', state.settings.soundEnabled);
    triggerHaptic('success', state.settings.hapticsEnabled);
    flashFeedback('correct', 'Checkmate!');
    void markMotifSolved(state.motifDrill.recipeId);
    renderAll();
    return;
  }

  // Case 1: Exact match along the motif's core forcing line
  if (exactMatch) {
    state.motifFen = newFen;
    state.motifLastMove = [from, to];
    state.motifStep++;
    state.motifHintShapes = [];

    const soundKind = played.san.includes('+')
      ? 'check'
      : played.san.includes('x')
        ? 'capture'
        : 'move';
    playSound(soundKind, state.settings.soundEnabled);

    if (state.motifStep >= state.motifDrill.moves.length) {
      const gained = materialBalance(newFen, state.motifDrill.side) - state.motifStartMat;
      state.motifStatus = 'won';
      state.motifStreak++;
      state.motifEvalText = gained >= 100 ? `+${(gained / 100).toFixed(1)}` : 'Solved';
      triggerHaptic('success', state.settings.hapticsEnabled);
      flashFeedback('correct', gained >= 100 ? `+${(gained / 100).toFixed(0)} won!` : 'Solved!');
      void markMotifSolved(state.motifDrill.recipeId);
      renderAll();
      return;
    }

    // Play the opponent's forced reply along the motif line
    state.locked = true;
    renderAll();

    const expectedFenBefore = state.motifFen;
    const replySan = state.motifDrill.moves[state.motifStep];
    window.setTimeout(() => {
      if (state.mode !== 'motif' || state.motifFen !== expectedFenBefore) return;
      const c2 = new Chess(state.motifFen);
      const reply = c2.move(replySan);
      if (reply) {
        state.motifFen = c2.fen();
        state.motifLastMove = [reply.from as Key, reply.to as Key];
        state.motifStep++;
        playSound(reply.san.includes('x') ? 'capture' : 'move', state.settings.soundEnabled);
      }
      state.locked = false;
      renderAll();
    }, 240);
    return;
  }

  // Case 2: Alternate move -> Ask Stockfish 19 whether this move still wins decisively!
  state.locked = true;
  state.motifThinking = true;
  renderPanel();

  const evalRes = await stockfish.analyze(newFen, { depth: 12, movetimeMs: 320, priority: 'user' });
  if (state.mode !== 'motif' || state.motifFen !== prevFen) return;

  state.motifThinking = false;
  if (evalRes.aborted) {
    state.locked = false;
    renderAll();
    return;
  }

  // Eval returned by Stockfish is from opponent's turn -> negate for user's perspective
  const userCp = -evalRes.scoreCp;
  const userMate = evalRes.mateIn !== null ? -evalRes.mateIn : null;
  const keepsWin =
    (userMate !== null && userMate > 0) ||
    (!state.motifDrill.isMate && userCp >= 300);

  if (!keepsWin) {
    state.motifHadMistake = true;
    state.locked = false;
    playSound('wrong', state.settings.soundEnabled);
    triggerHaptic('error', state.settings.hapticsEnabled);
    flashFeedback('wrong', 'Missed tactic');
    renderAll();
    return;
  }

  // Stockfish confirmed the user's move keeps a decisive winning advantage!
  state.motifFen = newFen;
  state.motifLastMove = [from, to];
  state.motifStep++;
  state.motifOffLine = true;
  state.motifHintShapes = [];
  state.motifEvalText = formatEvalBadge(userCp, userMate);

  const soundKind = played.san.includes('+')
    ? 'check'
    : played.san.includes('x')
      ? 'capture'
      : 'move';
  playSound(soundKind, state.settings.soundEnabled);

  // Check if material advantage has now been physically converted (for non-mate tactics)
  const netMatGain = materialBalance(newFen, state.motifDrill.side) - state.motifStartMat;
  if (!state.motifDrill.isMate && netMatGain >= 250 && userCp >= 280) {
    state.locked = false;
    state.motifStatus = 'won';
    state.motifStreak++;
    triggerHaptic('success', state.settings.hapticsEnabled);
    flashFeedback('correct', `+${(netMatGain / 100).toFixed(0)} won!`);
    void markMotifSolved(state.motifDrill.recipeId);
    renderAll();
    return;
  }

  // Otherwise Stockfish 19 plays its best defensive reply so the user must prove the conversion!
  if (evalRes.bestMove) {
    const { from: rf, to: rt, promotion: rp } = parseUci(evalRes.bestMove);
    const c2 = new Chess(newFen);
    const reply = c2.move({ from: rf, to: rt, promotion: rp });
    if (reply) {
      state.motifFen = c2.fen();
      state.motifLastMove = [rf, rt];
      state.motifStep++;
      playSound(reply.san.includes('x') ? 'capture' : 'move', state.settings.soundEnabled);
    }
  }

  state.locked = false;
  renderAll();
}

function showMotifHint(): void {
  if (state.motifStatus !== 'playing' || state.locked || state.motifThinking) return;
  state.motifHadMistake = true;

  // Prefer the motif's planned move if we are still on the recipe line; otherwise ask Stockfish 19
  const expectedSan = state.motifOffLine ? undefined : state.motifDrill.moves[state.motifStep];
  if (expectedSan) {
    const chess = new Chess(state.motifFen);
    try {
      const move = chess.move(expectedSan);
      if (move) {
        state.motifHintShapes = [
          { orig: move.from as Key, dest: move.to as Key, brush: 'green' },
        ];
        triggerHaptic('light', state.settings.hapticsEnabled);
        syncBoard();
        return;
      }
    } catch {
      // Off recipe line -> fall through to Stockfish 19
    }
  }

  const fenNow = state.motifFen;
  state.motifThinking = true;
  renderPanel();
  void stockfish.analyze(fenNow, { depth: 12, movetimeMs: 320, priority: 'user' }).then((res) => {
    state.motifThinking = false;
    if (state.mode !== 'motif' || state.motifFen !== fenNow || res.aborted || !res.bestMove) {
      renderPanel();
      return;
    }
    const { from, to } = parseUci(res.bestMove);
    state.motifHintShapes = [{ orig: from, dest: to, brush: 'green' }];
    triggerHaptic('light', state.settings.hapticsEnabled);
    renderAll();
  });
}

/* ---------- Chessground Sync ---------- */

function toCgShapes(shapes?: SavedShape[]): DrawShape[] {
  if (!shapes) return [];
  return shapes.map((s) => ({
    orig: s.orig as Key,
    dest: s.dest as Key | undefined,
    brush: s.brush,
  }));
}

function onBoardMove(orig: Key, dest: Key): void {
  if (state.mode === 'endgame') {
    if (isPromotionMove(state.endgameFen, orig, dest)) {
      state.pendingPromo = { from: orig, to: dest };
      renderOverlayParts();
      return;
    }
    handleEndgameMove(orig, dest);
    return;
  }

  if (state.mode === 'motif') {
    if (isPromotionMove(state.motifFen, orig, dest)) {
      state.pendingPromo = { from: orig, to: dest };
      renderOverlayParts();
      return;
    }
    handleMotifMove(orig, dest);
    return;
  }

  const rep = activeRep();
  if (!rep) return;
  const nodeId = state.mode === 'build' ? state.currentNodeId : currentPracticeNodeId();
  const node = nodeId ? rep.nodes[nodeId] : null;
  if (!node) return;

  if (isPromotionMove(node.fen, orig, dest)) {
    state.pendingPromo = { from: orig, to: dest };
    renderOverlayParts();
    return;
  }

  if (state.mode === 'build') {
    void handleBuildMove(orig, dest);
  } else {
    void handlePracticeMove(orig, dest);
  }
}

function syncBoard(): void {
  if (!cg) return;

  if (state.mode === 'endgame') {
    const turn = fenTurn(state.endgameFen);
    const canMove =
      state.endgameStatus === 'playing' &&
      !state.endgameThinking &&
      turn === state.endgameDrill.side;

    cg.set({
      fen: state.endgameFen,
      orientation: boardOrientation(),
      turnColor: turn,
      lastMove: state.endgameLastMove,
      check: isInCheck(state.endgameFen),
      movable: {
        color: canMove ? state.endgameDrill.side : undefined,
        free: false,
        dests: canMove ? getLegalDests(state.endgameFen) : new Map(),
      },
      drawable: { enabled: false },
    });
    cg.setShapes([]);
    cg.setAutoShapes(state.endgameHintShapes);
    return;
  }

  if (state.mode === 'motif') {
    const turn = fenTurn(state.motifFen);
    const canMove =
      state.motifStatus === 'playing' &&
      !state.locked &&
      turn === state.motifDrill.side;

    cg.set({
      fen: state.motifFen,
      orientation: boardOrientation(),
      turnColor: turn,
      lastMove: state.motifLastMove,
      check: isInCheck(state.motifFen),
      movable: {
        color: canMove ? state.motifDrill.side : undefined,
        free: false,
        dests: canMove ? getLegalDests(state.motifFen) : new Map(),
      },
      drawable: { enabled: false },
    });
    cg.setShapes([]);
    cg.setAutoShapes(state.motifHintShapes);
    return;
  }

  const rep = activeRep();

  if (!rep) {
    cg.set({
      fen: START_FEN,
      orientation: 'white',
      lastMove: undefined,
      check: false,
      movable: { color: undefined, dests: new Map() },
      drawable: { enabled: false },
    });
    cg.setShapes([]);
    cg.setAutoShapes([]);
    return;
  }

  if (state.mode === 'build') {
    const node = rep.nodes[state.currentNodeId] ?? rep.nodes[rep.rootId];
    const turn = fenTurn(node.fen);
    const lastMove = node.uci
      ? ([parseUci(node.uci).from, parseUci(node.uci).to] as [Key, Key])
      : undefined;

    const childArrows: DrawShape[] = node.childrenIds
      .map((id) => rep.nodes[id])
      .filter((n): n is NonNullable<typeof n> => Boolean(n && n.uci))
      .map((n, idx) => {
        const { from, to } = parseUci(n.uci);
        return {
          orig: from,
          dest: to,
          brush: idx === 0 ? 'paleGreen' : 'paleBlue',
        };
      });

    cg.set({
      fen: node.fen,
      orientation: boardOrientation(),
      turnColor: turn,
      lastMove,
      check: isInCheck(node.fen),
      movable: {
        color: turn,
        free: false,
        dests: getLegalDests(node.fen),
      },
      drawable: { enabled: true },
    });
    cg.setShapes(toCgShapes(node.shapes));
    cg.setAutoShapes(childArrows);
  } else {
    const nodeId = currentPracticeNodeId();
    const node = nodeId ? rep.nodes[nodeId] : rep.nodes[rep.rootId];
    const isUsersTurn =
      Boolean(nodeId && expectedNextNodeId()) &&
      !state.locked &&
      fenTurn(node.fen) === rep.color;

    const lastMove = node.uci
      ? ([parseUci(node.uci).from, parseUci(node.uci).to] as [Key, Key])
      : undefined;

    cg.set({
      fen: node.fen,
      orientation: boardOrientation(),
      turnColor: fenTurn(node.fen),
      lastMove,
      check: isInCheck(node.fen),
      movable: {
        color: isUsersTurn ? rep.color : undefined,
        free: false,
        dests: isUsersTurn ? getLegalDests(node.fen) : new Map(),
      },
      drawable: { enabled: false },
    });
    cg.setShapes([]);
    cg.setAutoShapes(state.showingHint ? buildExpectedHintArrow(rep) : []);
  }
}

function mountBoard(): void {
  boardEl = document.getElementById('cg-board');
  if (!boardEl) return;

  cg = Chessground(boardEl, {
    fen: START_FEN,
    orientation: boardOrientation(),
    coordinates: state.settings.showCoordinates,
    animation: { enabled: true, duration: 180 },
    highlight: { lastMove: true, check: true },
    movable: {
      free: false,
      showDests: true,
      events: {
        after: (orig, dest) => onBoardMove(orig, dest),
      },
    },
    drawable: {
      enabled: true,
      visible: true,
      onChange: (shapes) => {
        if (state.mode !== 'build') return;
        const rep = activeRep();
        const node = rep?.nodes[state.currentNodeId];
        if (!rep || !node) return;
        const saved: SavedShape[] = shapes
          .filter((s) => s.orig)
          .map((s) => ({
            orig: s.orig,
            dest: s.dest,
            brush: (['green', 'red', 'blue', 'yellow'].includes(s.brush || '')
              ? s.brush
              : 'green') as SavedShape['brush'],
          }));
        node.shapes = saved;
        void saveRepertoire(rep);
      },
    },
  });
}

/* ---------- Rendering ---------- */

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatMoveLine(nodes: Array<{ ply: number; san: string }>): string {
  const parts: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!n.san) continue;
    const moveNum = Math.ceil(n.ply / 2);
    const isWhite = n.ply % 2 === 1;
    if (isWhite) {
      parts.push(`${moveNum}. ${n.san}`);
    } else if (i === 0) {
      parts.push(`${moveNum}... ${n.san}`);
    } else {
      parts.push(n.san);
    }
  }
  return parts.join(' ');
}

function renderShell(): void {
  const root = document.getElementById('app')!;
  root.innerHTML = `
    <header class="topbar" id="topbar"></header>
    <main class="panel" id="panel"></main>
    <div class="progress-track"><div class="progress-fill" id="progress-fill" style="width:0%"></div></div>
    <section class="board-section">
      <div class="board-wrap theme-${state.settings.boardTheme} ${state.settings.showCoordinates ? '' : 'hide-coords'}" id="board-wrap">
        <div id="cg-board"></div>
        <div class="feedback-badge" id="feedback-badge"></div>
      </div>
    </section>
    <div class="lower-strip" id="lower-strip"></div>
    <footer class="action-bar" id="action-bar"></footer>
    <div id="overlays"></div>
  `;
  mountBoard();
  renderAll();
}

function renderAll(): void {
  applyBoardClasses();
  renderTopbar();
  renderPanel();
  renderOverlayParts();
  syncBoard();
}

function applyBoardClasses(): void {
  const wrap = document.getElementById('board-wrap');
  if (!wrap) return;
  wrap.className = `board-wrap theme-${state.settings.boardTheme} ${state.settings.showCoordinates ? '' : 'hide-coords'}`;
  cg?.set({ coordinates: state.settings.showCoordinates });
}

function renderTopbar(): void {
  const el = document.getElementById('topbar');
  if (!el) return;
  const rep = activeRep();
  const stats = rep ? getRepertoireStats(rep, state.cards) : null;
  const inLearn = isLearnWorld();

  let pillSide: Side = rep ? rep.color : 'white';
  let pillName = rep ? rep.name : 'No Repertoire';
  let pillBadge = stats
    ? `<span class="due-pill ${stats.due === 0 ? 'zero' : ''}">${stats.due}</span>`
    : '';

  if (state.mode === 'endgame') {
    pillSide = state.endgameDrill.side;
    pillName = state.endgameDrill.name;
    pillBadge = state.solvedEndgames.includes(state.endgameDrill.id)
      ? `<span class="solved-check"><span class="ico">${ICONS.check}</span></span>`
      : '';
  } else if (state.mode === 'motif') {
    pillSide = state.motifDrill.side;
    pillName = state.motifDrill.name;
    pillBadge = state.solvedMotifs.includes(state.motifDrill.recipeId)
      ? `<span class="solved-check"><span class="ico">${ICONS.check}</span></span>`
      : '';
  }

  el.innerHTML = `
    <button class="rep-trigger" id="btn-open-selector" aria-label="${inLearn ? 'Choose course' : 'Switch repertoire'}">
      <span class="side-dot ${pillSide}"></span>
      <span class="rep-name">${esc(pillName)}</span>
      ${pillBadge}
      <span class="ico">${ICONS.chevronDown}</span>
    </button>

    <div class="mode-switch">
      <button class="world-btn rep ${!inLearn ? 'active' : ''}" id="btn-world-rep" title="Repertoires">
        <span class="ico">${ICONS.book}</span>
      </button>
      <button class="world-btn learn ${inLearn ? 'active' : ''}" id="btn-world-learn" title="Learn Endgames & Motifs">
        <span class="ico">${ICONS.crown}</span>
      </button>
    </div>

    <button class="icon-btn" id="btn-settings" aria-label="Settings">
      <span class="ico">${ICONS.settings}</span>
    </button>
  `;

  document.getElementById('btn-open-selector')?.addEventListener('click', () => {
    if (inLearn) {
      state.selectedEndgameCourse = null;
      state.selectedMotifCourse = null;
      state.learnTab = state.mode === 'motif' ? 'motifs' : 'endgames';
      state.modal = 'learnHub';
    } else {
      state.modal = 'repertoires';
    }
    renderOverlayParts();
  });

  document.getElementById('btn-world-rep')?.addEventListener('click', () => {
    if (!inLearn) return;
    state.mode = state.lastRepMode;
    if (state.mode === 'practice') {
      startPracticeSession(state.practiceFilter);
    } else {
      renderAll();
    }
  });

  document.getElementById('btn-world-learn')?.addEventListener('click', () => {
    if (inLearn) {
      // Tapping Learn again opens the clean Course Hub
      state.selectedEndgameCourse = null;
      state.selectedMotifCourse = null;
      state.modal = 'learnHub';
      renderOverlayParts();
      return;
    }
    state.mode = state.lastLearnMode;
    if (state.mode === 'endgame') {
      startEndgameDrill(state.endgameDrill);
    } else {
      startMotifRecipe(state.motifDrill.recipeId, false);
    }
  });

  document.getElementById('btn-settings')?.addEventListener('click', () => {
    state.modal = 'settings';
    renderOverlayParts();
  });
}

function renderPanel(): void {
  const panel = document.getElementById('panel');
  const lowerStrip = document.getElementById('lower-strip');
  const actionBar = document.getElementById('action-bar');
  const progressFill = document.getElementById('progress-fill');
  if (!panel || !lowerStrip || !actionBar) return;

  // ========== ENDGAME MODE ==========
  if (state.mode === 'endgame') {
    const drill = state.endgameDrill;
    const courseDrills = ENDGAME_DRILLS.filter((d) => d.courseId === drill.courseId);
    const solvedInCourse = courseDrills.filter((d) => state.solvedEndgames.includes(d.id)).length;
    const pct = courseDrills.length > 0 ? Math.round((solvedInCourse / courseDrills.length) * 100) : 0;
    if (progressFill) progressFill.style.width = `${pct}%`;

    const goalText =
      drill.goal === 'mate' ? 'Checkmate' : drill.goal === 'draw' ? 'Hold Draw' : 'Win';

    let centerHtml = '';
    if (state.endgameStatus === 'won') {
      centerHtml = `
        <div class="done-state">
          <div class="done-icon"><span class="ico">${ICONS.check}</span></div>
          <div class="done-title">${esc(state.endgameMessage)}</div>
          <div class="row">
            <button class="btn" id="btn-eg-retry">Replay</button>
            <button class="btn btn-primary" id="btn-eg-next">Next Lesson</button>
          </div>
        </div>
      `;
    } else if (state.endgameStatus === 'failed') {
      centerHtml = `
        <div class="done-state">
          <div class="done-title" style="color:#e06666;">${esc(state.endgameMessage)}</div>
          <div class="row">
            <button class="btn" id="btn-eg-undo-fail">Undo</button>
            <button class="btn btn-primary" id="btn-eg-retry">Retry</button>
          </div>
        </div>
      `;
    } else {
      centerHtml = `<div class="endgame-tip">${esc(drill.tip)}</div>`;
    }

    const moveLabel =
      drill.goal === 'draw' && drill.targetMoves
        ? `${state.endgameUserMoves}/${drill.targetMoves}`
        : `Move ${state.endgameUserMoves + 1}`;

    panel.innerHTML = `
      <div class="practice-panel">
        <div class="practice-meta">
          <div class="stat-chips">
            <span class="stat-chip accent">${goalText}</span>
            <span class="stat-chip">${moveLabel}</span>
          </div>
          <div class="filter-pills">
            <button class="filter-pill active" id="btn-sub-endgames">Endgames</button>
            <button class="filter-pill" id="btn-sub-motifs">Motifs</button>
          </div>
        </div>
        <div class="practice-center">${centerHtml}</div>
      </div>
    `;

    lowerStrip.innerHTML =
      state.endgameStatus === 'playing'
        ? `<span class="turn-hint"><span class="side-dot ${drill.side}"></span>${state.endgameThinking ? 'Opponent thinking…' : 'Your move'}</span>`
        : `<span class="turn-hint">${esc(state.endgameMessage)}</span>`;

    actionBar.innerHTML = `
      <button class="icon-btn" id="btn-eg-hint" title="Hint" ${state.endgameStatus !== 'playing' || state.endgameThinking ? 'disabled' : ''}>
        <span class="ico">${ICONS.hint}</span>
      </button>
      <button class="icon-btn" id="btn-eg-undo" title="Undo" ${state.endgameHistory.length === 0 ? 'disabled' : ''}>
        <span class="ico">${ICONS.undo}</span>
      </button>
      <button class="icon-btn" id="btn-eg-restart" title="Restart">
        <span class="ico">${ICONS.refresh}</span>
      </button>
      <button class="icon-btn" id="btn-eg-courses" title="Courses">
        <span class="ico">${ICONS.menu}</span>
      </button>
    `;

    document.getElementById('btn-sub-endgames')?.addEventListener('click', () => {
      state.learnTab = 'endgames';
      state.selectedEndgameCourse = null;
      state.modal = 'learnHub';
      renderOverlayParts();
    });
    document.getElementById('btn-sub-motifs')?.addEventListener('click', () => {
      startMotifRecipe(state.motifDrill.recipeId, false);
    });
    document.getElementById('btn-eg-hint')?.addEventListener('click', showEndgameHint);
    document.getElementById('btn-eg-undo')?.addEventListener('click', undoEndgameMove);
    document.getElementById('btn-eg-undo-fail')?.addEventListener('click', undoEndgameMove);
    document.getElementById('btn-eg-restart')?.addEventListener('click', () => startEndgameDrill(drill));
    document.getElementById('btn-eg-retry')?.addEventListener('click', () => startEndgameDrill(drill));
    document.getElementById('btn-eg-next')?.addEventListener('click', nextEndgameDrill);
    document.getElementById('btn-eg-courses')?.addEventListener('click', () => {
      state.learnTab = 'endgames';
      state.selectedEndgameCourse = null;
      state.modal = 'learnHub';
      renderOverlayParts();
    });
    return;
  }

  // ========== MOTIF MODE (Procedural Infinite Examples) ==========
  if (state.mode === 'motif') {
    const drill = state.motifDrill;
    const courseRecipes = MOTIF_RECIPES.filter((d) => d.courseId === drill.courseId);
    const solvedInCourse = courseRecipes.filter((d) => state.solvedMotifs.includes(d.id)).length;
    const pct = courseRecipes.length > 0 ? Math.round((solvedInCourse / courseRecipes.length) * 100) : 0;
    if (progressFill) progressFill.style.width = `${pct}%`;

    const totalUserMoves = Math.ceil(drill.moves.length / 2);
    const doneUserMoves = Math.min(totalUserMoves, Math.ceil(state.motifStep / 2));

    let centerHtml = '';
    if (state.motifStatus === 'won') {
      centerHtml = `
        <div class="done-state">
          <div class="done-icon"><span class="ico">${ICONS.check}</span></div>
          <div class="done-title">${drill.isMate ? 'Checkmate!' : 'Pattern solved!'}</div>
          <div class="row">
            <button class="btn btn-primary" id="btn-mt-next">Next Example</button>
            <button class="btn" id="btn-mt-switch">Courses</button>
          </div>
        </div>
      `;
    } else {
      centerHtml = `<div class="endgame-tip">${esc(drill.tip)}</div>`;
    }

    panel.innerHTML = `
      <div class="practice-panel">
        <div class="practice-meta">
          <div class="filter-pills">
            <button class="filter-pill ${state.motifDifficulty === 1 ? 'active' : ''}" data-diff="1">L1</button>
            <button class="filter-pill ${state.motifDifficulty === 2 ? 'active' : ''}" data-diff="2">L2</button>
            <button class="filter-pill ${state.motifDifficulty === 3 ? 'active' : ''}" data-diff="3">L3</button>
          </div>
          <div class="stat-chips">
            <span class="stat-chip accent">${state.motifEvalText || (drill.isMate ? 'Mate' : 'Tactic')}</span>
            <span class="stat-chip">${doneUserMoves}/${totalUserMoves}</span>
            ${state.motifProgress[drill.recipeId] ? `<span class="stat-chip">${state.motifProgress[drill.recipeId].rating}</span>` : ''}
            ${state.motifStreak > 0 ? `<span class="stat-chip">×${state.motifStreak}</span>` : ''}
          </div>
          <div class="filter-pills">
            <button class="filter-pill" id="btn-sub-endgames">Endgames</button>
            <button class="filter-pill active" id="btn-sub-motifs">Motifs</button>
          </div>
        </div>
        <div class="practice-center">${centerHtml}</div>
      </div>
    `;

    const oppSide = drill.side === 'white' ? 'black' : 'white';
    const turnLabel = state.motifBlunderAnimating
      ? `<span class="side-dot ${oppSide}"></span>Opponent moving…`
      : state.motifThinking
        ? `<span class="side-dot ${drill.side}"></span>Stockfish 19 verifying…`
        : `<span class="side-dot ${drill.side}"></span>${drill.side === 'white' ? 'White' : 'Black'} to move${drill.blunderMove ? ` · after ${esc(drill.blunderMove.san)}?` : ''}`;

    lowerStrip.innerHTML =
      state.motifStatus === 'playing'
        ? `<span class="turn-hint">${turnLabel}</span>`
        : `<span class="turn-hint">${drill.isMate ? 'Checkmate!' : 'Advantage converted!'}${drill.verified && drill.preBlunderEval && drill.verifiedEval ? ` · ${esc(drill.preBlunderEval)} → ${esc(drill.verifiedEval)}` : ''}</span>`;

    actionBar.innerHTML = `
      <button class="icon-btn" id="btn-mt-hint" title="Stockfish Hint" ${state.motifStatus !== 'playing' || state.locked || state.motifThinking ? 'disabled' : ''}>
        <span class="ico">${ICONS.hint}</span>
      </button>
      <button class="icon-btn" id="btn-mt-new" title="New Example">
        <span class="ico">${ICONS.refresh}</span>
      </button>
      <button class="icon-btn" id="btn-mt-courses" title="Courses">
        <span class="ico">${ICONS.menu}</span>
      </button>
    `;

    panel.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = Number(btn.dataset.diff) as MotifDifficulty;
        if (state.motifDifficulty === d) return;
        state.motifDifficulty = d;
        startMotifRecipe(drill.recipeId, false);
      });
    });

    document.getElementById('btn-sub-endgames')?.addEventListener('click', () => {
      startEndgameDrill(state.endgameDrill);
    });
    document.getElementById('btn-sub-motifs')?.addEventListener('click', () => {
      state.learnTab = 'motifs';
      state.selectedMotifCourse = null;
      state.modal = 'learnHub';
      renderOverlayParts();
    });
    document.getElementById('btn-mt-hint')?.addEventListener('click', showMotifHint);
    document.getElementById('btn-mt-new')?.addEventListener('click', nextMotifExample);
    document.getElementById('btn-mt-next')?.addEventListener('click', nextMotifExample);
    document.getElementById('btn-mt-switch')?.addEventListener('click', () => {
      state.learnTab = 'motifs';
      state.selectedMotifCourse = drill.courseId;
      state.modal = 'learnHub';
      renderOverlayParts();
    });
    document.getElementById('btn-mt-courses')?.addEventListener('click', () => {
      state.learnTab = 'motifs';
      state.selectedMotifCourse = null;
      state.modal = 'learnHub';
      renderOverlayParts();
    });
    return;
  }

  // ========== REPERTOIRE WORLD ==========
  const rep = activeRep();
  if (!rep) {
    if (progressFill) progressFill.style.width = '0%';
    lowerStrip.innerHTML = '';
    actionBar.innerHTML = '';
    panel.innerHTML = `
      <div class="practice-panel">
        <div class="practice-center">
          <div class="done-title">Create or import a repertoire</div>
          <div class="row">
            <button class="btn btn-primary" id="btn-empty-new">New Repertoire</button>
            <button class="btn" id="btn-empty-import">Import PGN</button>
          </div>
        </div>
      </div>
    `;
    document.getElementById('btn-empty-new')?.addEventListener('click', () => {
      state.modal = 'newRep';
      renderOverlayParts();
    });
    document.getElementById('btn-empty-import')?.addEventListener('click', () => {
      state.modal = 'importPgn';
      renderOverlayParts();
    });
    return;
  }

  // ========== REPERTOIRE: FULL-LINE PRACTICE MODE ==========
  if (state.mode === 'practice') {
    const totalLines = state.practiceLines.length;
    const pct =
      totalLines > 0
        ? Math.min(100, Math.round((state.sessionLinesDone / totalLines) * 100))
        : 100;
    if (progressFill) progressFill.style.width = `${pct}%`;

    const line = currentPracticeLine();
    const nodeId = currentPracticeNodeId();
    const stats = getRepertoireStats(rep, state.cards);

    let centerHtml = '';
    if (line && nodeId && rep.nodes[nodeId]) {
      const playedNodes = line.nodeIds
        .slice(1, state.practiceStepIndex + 1)
        .map((id) => rep.nodes[id])
        .filter((n): n is NonNullable<typeof n> => Boolean(n));
      const lineText =
        playedNodes.length > 0 ? formatMoveLine(playedNodes) : 'Move 1 — play from the start';
      const note = rep.nodes[nodeId].note;
      centerHtml = `
        <div class="line-context">${esc(lineText)}</div>
        ${note ? `<div class="note-callout">${esc(note)}</div>` : ''}
      `;
    } else if (stats.total === 0) {
      centerHtml = `
        <div class="done-state">
          <div class="done-title">No moves yet</div>
          <button class="btn btn-blue" id="btn-goto-build">Add Moves</button>
        </div>
      `;
    } else {
      centerHtml = `
        <div class="done-state">
          <div class="done-icon"><span class="ico">${ICONS.check}</span></div>
          <div class="done-title">${state.sessionLinesDone > 0 ? 'All lines complete!' : 'All caught up'}</div>
          <button class="btn btn-primary" id="btn-practice-all">Practice All Lines</button>
        </div>
      `;
    }

    const lineCounter = line
      ? `Line ${state.practiceLineIndex + 1}/${totalLines}`
      : `${stats.learned}/${stats.total}`;

    panel.innerHTML = `
      <div class="practice-panel">
        <div class="practice-meta">
          <div class="filter-pills">
            <button class="filter-pill active" id="btn-sub-practice">Practice</button>
            <button class="filter-pill" id="btn-sub-build">Build</button>
          </div>
          <div class="stat-chips">
            <span class="stat-chip accent">${lineCounter}</span>
          </div>
          <div class="filter-pills">
            <button class="filter-pill ${state.practiceFilter === 'due' ? 'active' : ''}" data-filter="due">Due</button>
            <button class="filter-pill ${state.practiceFilter === 'all' ? 'active' : ''}" data-filter="all">All</button>
          </div>
        </div>
        <div class="practice-center">${centerHtml}</div>
      </div>
    `;

    lowerStrip.innerHTML = line
      ? `<span class="turn-hint"><span class="side-dot ${rep.color}"></span>${state.locked ? 'Opponent moving…' : 'Your move'}</span>`
      : '';

    actionBar.innerHTML = `
      <button class="icon-btn" id="btn-hint" title="Hint" ${!line ? 'disabled' : ''}>
        <span class="ico">${ICONS.hint}</span>
      </button>
      <button class="icon-btn" id="btn-replay" title="Restart Line" ${!line ? 'disabled' : ''}>
        <span class="ico">${ICONS.refresh}</span>
      </button>
      <button class="icon-btn" id="btn-edit-pos" title="Inspect in Build">
        <span class="ico">${ICONS.book}</span>
      </button>
    `;

    document.getElementById('btn-sub-build')?.addEventListener('click', () => {
      state.mode = 'build';
      state.lastRepMode = 'build';
      if (nodeId && rep.nodes[nodeId]) state.currentNodeId = nodeId;
      renderAll();
    });

    panel.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.filter as PracticeFilter;
        startPracticeSession(f);
      });
    });

    document.getElementById('btn-hint')?.addEventListener('click', showPracticeHint);
    document.getElementById('btn-replay')?.addEventListener('click', restartCurrentPracticeLine);
    document.getElementById('btn-edit-pos')?.addEventListener('click', () => {
      state.mode = 'build';
      state.lastRepMode = 'build';
      if (nodeId && rep.nodes[nodeId]) state.currentNodeId = nodeId;
      renderAll();
    });
    document.getElementById('btn-goto-build')?.addEventListener('click', () => {
      state.mode = 'build';
      state.lastRepMode = 'build';
      state.currentNodeId = rep.rootId;
      renderAll();
    });
    document.getElementById('btn-practice-all')?.addEventListener('click', () => {
      startPracticeSession('all');
    });
  } else {
    // ========== REPERTOIRE: BUILD MODE ==========
    if (progressFill) progressFill.style.width = '0%';
    const node = rep.nodes[state.currentNodeId] ?? rep.nodes[rep.rootId];
    const path = getPathToNode(rep, node.id);

    const tail: typeof path = [];
    let cursor = node;
    while (cursor.childrenIds.length > 0) {
      const next = rep.nodes[cursor.childrenIds[0]];
      if (!next) break;
      tail.push(next);
      cursor = next;
    }

    const fullLine = [...path.slice(1), ...tail];
    const chipsHtml =
      fullLine.length === 0
        ? `<span style="color:var(--text-muted);font-size:13px;">Play moves on the board to build your repertoire.</span>`
        : fullLine
            .map(
              (m) => `
            <button class="move-chip ${m.id === node.id ? 'current' : ''}" data-node="${m.id}">
              ${esc(formatMoveLabel(m))}
            </button>
          `
            )
            .join('');

    const childNodes = node.childrenIds
      .map((id) => rep.nodes[id])
      .filter((n): n is NonNullable<typeof n> => Boolean(n));

    const branchBarHtml =
      childNodes.length > 1
        ? `
          <div class="branch-bar">
            <span class="branch-label">Lines</span>
            ${childNodes
              .map(
                (c, i) => `
              <button class="move-chip branch" data-node="${c.id}">
                ${i === 0 ? '★ ' : ''}${esc(c.san)}
              </button>
            `
              )
              .join('')}
          </div>
        `
        : `<span class="turn-hint"><span class="side-dot ${fenTurn(node.fen)}"></span>${fenTurn(node.fen) === 'white' ? 'White' : 'Black'} to move</span>`;

    const noteBarHtml = state.showNoteEditor
      ? `
        <div class="note-bar">
          <input class="note-input" id="note-input" placeholder="Short note for this position…" value="${esc(node.note || '')}" />
        </div>
      `
      : node.note
        ? `<div class="note-bar"><span style="font-size:12px;color:var(--text);">${esc(node.note)}</span></div>`
        : '';

    const parent = node.parentId ? rep.nodes[node.parentId] : null;
    const isAltLine = parent ? parent.childrenIds.indexOf(node.id) > 0 : false;

    panel.innerHTML = `
      <div class="build-panel">
        <div class="practice-meta" style="padding:8px 12px 0;">
          <div class="filter-pills">
            <button class="filter-pill" id="btn-sub-practice">Practice</button>
            <button class="filter-pill active" id="btn-sub-build">Build</button>
          </div>
          <span class="stat-chip">${Object.keys(rep.nodes).length - 1} moves</span>
        </div>
        <div class="move-strip" id="move-strip">${chipsHtml}</div>
        ${noteBarHtml}
      </div>
    `;

    lowerStrip.innerHTML = branchBarHtml;

    actionBar.innerHTML = `
      <button class="icon-btn" id="btn-nav-first" title="Start" ${node.id === rep.rootId ? 'disabled' : ''}>
        <span class="ico">${ICONS.first}</span>
      </button>
      <button class="icon-btn" id="btn-nav-prev" title="Back" ${!node.parentId ? 'disabled' : ''}>
        <span class="ico">${ICONS.prev}</span>
      </button>
      <button class="icon-btn" id="btn-nav-next" title="Forward" ${node.childrenIds.length === 0 ? 'disabled' : ''}>
        <span class="ico">${ICONS.next}</span>
      </button>
      <button class="icon-btn ${state.showNoteEditor || node.note ? 'active' : ''}" id="btn-note" title="Note">
        <span class="ico">${ICONS.note}</span>
      </button>
      ${
        isAltLine
          ? `<button class="icon-btn" id="btn-promote" title="Make main line"><span class="ico">${ICONS.star}</span></button>`
          : `<button class="icon-btn" id="btn-drill-branch" title="Practice this line" ${node.childrenIds.length === 0 ? 'disabled' : ''}><span class="ico">${ICONS.target}</span></button>`
      }
      <button class="icon-btn danger" id="btn-del-branch" title="Delete branch" ${node.id === rep.rootId ? 'disabled' : ''}>
        <span class="ico">${ICONS.trash}</span>
      </button>
    `;

    document.getElementById('btn-sub-practice')?.addEventListener('click', () => {
      state.mode = 'practice';
      state.lastRepMode = 'practice';
      startPracticeSession('due');
    });

    document.querySelectorAll<HTMLButtonElement>('[data-node]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.node) goBuildNode(btn.dataset.node);
      });
    });

    document.getElementById('btn-nav-first')?.addEventListener('click', () => goBuildNode(rep.rootId));
    document.getElementById('btn-nav-prev')?.addEventListener('click', () => {
      if (node.parentId) goBuildNode(node.parentId);
    });
    document.getElementById('btn-nav-next')?.addEventListener('click', () => {
      if (node.childrenIds[0]) goBuildNode(node.childrenIds[0]);
    });
    document.getElementById('btn-note')?.addEventListener('click', () => {
      state.showNoteEditor = !state.showNoteEditor;
      renderPanel();
      if (state.showNoteEditor) {
        document.getElementById('note-input')?.focus();
      }
    });
    document.getElementById('note-input')?.addEventListener('input', (e) => {
      node.note = (e.target as HTMLInputElement).value;
      void saveRepertoire(rep);
    });
    document.getElementById('btn-promote')?.addEventListener('click', async () => {
      promoteVariation(rep, node.id);
      await saveRepertoire(rep);
      showToast('Promoted to main line');
      renderPanel();
    });
    document.getElementById('btn-drill-branch')?.addEventListener('click', () => {
      state.mode = 'practice';
      state.lastRepMode = 'practice';
      startPracticeSession('branch');
    });
    document.getElementById('btn-del-branch')?.addEventListener('click', async () => {
      const parentId = deleteBranch(rep, node.id);
      state.currentNodeId = parentId;
      await saveRepertoire(rep);
      showToast('Branch deleted');
      renderAll();
    });
  }
}

/* ---------- Overlays & Course Hub ---------- */

function renderLearnHubSheet(): string {
  // Step 2: Inside an Endgame Course -> Show Key Ideas + Lessons
  if (state.learnTab === 'endgames' && state.selectedEndgameCourse) {
    const course = ENDGAME_COURSES.find((c) => c.id === state.selectedEndgameCourse)!;
    const drills = ENDGAME_DRILLS.filter((d) => d.courseId === course.id);
    const ideasHtml = course.ideas.map((idea) => `<li>${esc(idea)}</li>`).join('');
    const rowsHtml = drills
      .map((d) => {
        const solved = state.solvedEndgames.includes(d.id);
        const active = state.mode === 'endgame' && state.endgameDrill.id === d.id;
        const goalLabel = d.goal === 'mate' ? 'Mate' : d.goal === 'draw' ? 'Draw' : 'Win';
        return `
          <div class="rep-row ${active ? 'active' : ''}" data-select-eg="${d.id}">
            <span class="side-dot ${d.side}"></span>
            <div class="rep-row-main">
              <div class="rep-row-name">${esc(d.name)}</div>
            </div>
            <span class="goal-tag">${goalLabel}</span>
            ${solved ? `<span class="solved-check"><span class="ico">${ICONS.check}</span></span>` : ''}
          </div>
        `;
      })
      .join('');

    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="sheet">
          <div class="sheet-header">
            <div class="row">
              <button class="icon-btn" id="btn-hub-back" aria-label="Back"><span class="ico">${ICONS.prev}</span></button>
              <span class="sheet-title">${esc(course.title)}</span>
            </div>
            <button class="icon-btn" id="btn-close-modal"><span class="ico">${ICONS.close}</span></button>
          </div>
          <div class="sheet-body">
            <div class="ideas-box">
              <div class="ideas-title">Key Ideas</div>
              <ul class="ideas-list">${ideasHtml}</ul>
            </div>
            ${rowsHtml}
          </div>
        </div>
      </div>
    `;
  }

  // Step 2: Inside a Motif Course -> Show Key Ideas + Procedural Patterns
  if (state.learnTab === 'motifs' && state.selectedMotifCourse) {
    const course = MOTIF_COURSES.find((c) => c.id === state.selectedMotifCourse)!;
    const recipes = MOTIF_RECIPES.filter((d) => d.courseId === course.id);
    const ideasHtml = course.ideas.map((idea) => `<li>${esc(idea)}</li>`).join('');
    const rowsHtml = recipes
      .map((d) => {
        const solved = state.solvedMotifs.includes(d.id);
        const active = state.mode === 'motif' && state.motifDrill.recipeId === d.id;
        return `
          <div class="rep-row ${active ? 'active' : ''}" data-select-mt="${d.id}">
            <span class="ico" style="color:var(--amber);">${ICONS.bolt}</span>
            <div class="rep-row-main">
              <div class="rep-row-name">${esc(d.name)}</div>
            </div>
            <span class="goal-tag">∞ ${d.isMate ? 'Mate' : 'Tactic'}</span>
            ${solved ? `<span class="solved-check"><span class="ico">${ICONS.check}</span></span>` : ''}
          </div>
        `;
      })
      .join('');

    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="sheet">
          <div class="sheet-header">
            <div class="row">
              <button class="icon-btn" id="btn-hub-back" aria-label="Back"><span class="ico">${ICONS.prev}</span></button>
              <span class="sheet-title">${esc(course.title)}</span>
            </div>
            <button class="icon-btn" id="btn-close-modal"><span class="ico">${ICONS.close}</span></button>
          </div>
          <div class="sheet-body">
            <div class="ideas-box">
              <div class="ideas-title">Pattern Ideas</div>
              <ul class="ideas-list">${ideasHtml}</ul>
            </div>
            ${rowsHtml}
          </div>
        </div>
      </div>
    `;
  }

  // Step 1: Clean 4-card Course Menu (Zero Clutter!)
  const cardsHtml =
    state.learnTab === 'endgames'
      ? ENDGAME_COURSES.map((c) => {
          const all = ENDGAME_DRILLS.filter((d) => d.courseId === c.id);
          const solved = all.filter((d) => state.solvedEndgames.includes(d.id)).length;
          return `
            <div class="course-card" data-open-eg-course="${c.id}">
              <div>
                <div class="course-card-title">${esc(c.title)}</div>
                <div class="course-card-sub">${esc(c.subtitle)}</div>
              </div>
              <span class="due-pill ${solved === all.length ? '' : 'zero'}">${solved}/${all.length}</span>
            </div>
          `;
        }).join('') +
        `<button class="btn" style="margin-top:4px;" id="btn-open-custom-fen"><span class="ico">${ICONS.plus}</span> Custom Endgame FEN</button>`
      : MOTIF_COURSES.map((c) => {
          const all = MOTIF_RECIPES.filter((d) => d.courseId === c.id);
          const solved = all.filter((d) => state.solvedMotifs.includes(d.id)).length;
          return `
            <div class="course-card" data-open-mt-course="${c.id}">
              <div>
                <div class="course-card-title">${esc(c.title)}</div>
                <div class="course-card-sub">${esc(c.subtitle)}</div>
              </div>
              <span class="due-pill ${solved === all.length ? '' : 'zero'}">${solved}/${all.length}</span>
            </div>
          `;
        }).join('');

  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="sheet">
        <div class="sheet-header">
          <span class="sheet-title">Learn</span>
          <button class="icon-btn" id="btn-close-modal"><span class="ico">${ICONS.close}</span></button>
        </div>
        <div class="sheet-body">
          <div class="seg-group">
            <button class="seg-btn ${state.learnTab === 'endgames' ? 'active' : ''}" data-hub-tab="endgames">Endgames</button>
            <button class="seg-btn ${state.learnTab === 'motifs' ? 'active' : ''}" data-hub-tab="motifs">Motifs & Patterns</button>
          </div>
          ${cardsHtml}
        </div>
      </div>
    </div>
  `;
}

function renderOverlayParts(): void {
  const container = document.getElementById('overlays');
  if (!container) return;

  let html = '';

  if (state.pendingPromo) {
    html += `
      <div class="promo-overlay" id="promo-overlay">
        <div class="promo-picker">
          <button class="promo-btn" data-promo="q">♕</button>
          <button class="promo-btn" data-promo="r">♖</button>
          <button class="promo-btn" data-promo="b">♗</button>
          <button class="promo-btn" data-promo="n">♘</button>
        </div>
      </div>
    `;
  }

  if (state.modal === 'learnHub') {
    html += renderLearnHubSheet();
  }

  if (state.modal === 'repertoires') {
    const rows = state.repertoires
      .map((r) => {
        const stats = getRepertoireStats(r, state.cards);
        return `
          <div class="rep-row ${r.id === state.activeRepertoireId ? 'active' : ''}" data-select-rep="${r.id}">
            <span class="side-dot ${r.color}"></span>
            <div class="rep-row-main">
              <div class="rep-row-name">${esc(r.name)}</div>
              <div class="rep-row-sub">${stats.total} positions · ${stats.due} due</div>
            </div>
            <button class="icon-btn" data-export-rep="${r.id}" title="Export PGN">
              <span class="ico">${ICONS.exportPgn}</span>
            </button>
            <button class="icon-btn danger" data-delete-rep="${r.id}" title="Delete">
              <span class="ico">${ICONS.trash}</span>
            </button>
          </div>
        `;
      })
      .join('');

    html += `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="sheet">
          <div class="sheet-header">
            <span class="sheet-title">Repertoires</span>
            <button class="icon-btn" id="btn-close-modal"><span class="ico">${ICONS.close}</span></button>
          </div>
          <div class="sheet-body">
            ${rows || '<div style="color:var(--text-muted);text-align:center;padding:12px;">No repertoires yet</div>'}
            <div class="row" style="margin-top:4px;">
              <button class="btn btn-primary" style="flex:1" id="btn-sheet-new">
                <span class="ico">${ICONS.plus}</span> New
              </button>
              <button class="btn" style="flex:1" id="btn-sheet-import">
                <span class="ico">${ICONS.importPgn}</span> Import PGN
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (state.modal === 'newRep') {
    html += `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="sheet">
          <div class="sheet-header">
            <span class="sheet-title">New Repertoire</span>
            <button class="icon-btn" id="btn-close-modal"><span class="ico">${ICONS.close}</span></button>
          </div>
          <div class="sheet-body">
            <div class="field">
              <label>Name</label>
              <input class="input" id="new-rep-name" placeholder="e.g. Sicilian Najdorf, Vienna Gambit" />
            </div>
            <div class="field">
              <label>Play as (board perspective)</label>
              <div class="seg-group">
                <button class="seg-btn active" data-side="white">White</button>
                <button class="seg-btn" data-side="black">Black</button>
              </div>
            </div>
            <button class="btn btn-primary" id="btn-create-rep">Create</button>
          </div>
        </div>
      </div>
    `;
  }

  if (state.modal === 'importPgn') {
    const rep = activeRep();
    html += `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="sheet">
          <div class="sheet-header">
            <span class="sheet-title">Import PGN</span>
            <button class="icon-btn" id="btn-close-modal"><span class="ico">${ICONS.close}</span></button>
          </div>
          <div class="sheet-body">
            <div class="field">
              <label>Target</label>
              <div class="seg-group">
                <button class="seg-btn active" data-target="new">New Repertoire</button>
                ${rep ? `<button class="seg-btn" data-target="merge">Merge into ${esc(rep.name)}</button>` : ''}
              </div>
            </div>
            <div id="import-new-fields" class="field">
              <label>Name & Side</label>
              <input class="input" id="import-name" placeholder="Repertoire name (optional)" />
              <div class="seg-group" style="margin-top:6px;">
                <button class="seg-btn active" data-import-side="white">White</button>
                <button class="seg-btn" data-import-side="black">Black</button>
              </div>
            </div>
            <div class="field">
              <label>Paste PGN or choose file</label>
              <textarea class="textarea" id="import-pgn-text" placeholder="1. e4 e5 2. Nf3 Nc6 (2... Nf6 3. Nxe5) 3. Bc4 ..."></textarea>
              <input type="file" id="import-pgn-file" accept=".pgn,.txt" style="color:var(--text-muted);font-size:12px;" />
            </div>
            <button class="btn btn-primary" id="btn-do-import">Import</button>
          </div>
        </div>
      </div>
    `;
  }

  if (state.modal === 'customFen') {
    html += `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="sheet">
          <div class="sheet-header">
            <span class="sheet-title">Custom Endgame FEN</span>
            <button class="icon-btn" id="btn-close-modal"><span class="ico">${ICONS.close}</span></button>
          </div>
          <div class="sheet-body">
            <div class="field">
              <label>FEN</label>
              <input class="input" id="custom-fen-input" placeholder="8/8/4k3/8/4P3/4K3/8/8 w - - 0 1" />
            </div>
            <div class="field">
              <label>Play as</label>
              <div class="seg-group">
                <button class="seg-btn active" data-eg-side="white">White</button>
                <button class="seg-btn" data-eg-side="black">Black</button>
              </div>
            </div>
            <div class="field">
              <label>Goal</label>
              <div class="seg-group">
                <button class="seg-btn active" data-eg-goal="win">Win</button>
                <button class="seg-btn" data-eg-goal="draw">Hold Draw</button>
              </div>
            </div>
            <button class="btn btn-primary" id="btn-start-custom-fen">Practice Position</button>
          </div>
        </div>
      </div>
    `;
  }

  if (state.modal === 'settings') {
    const s = state.settings;
    const themes: Array<{ id: BoardTheme; light: string; dark: string }> = [
      { id: 'brown', light: '#f0d9b5', dark: '#b58863' },
      { id: 'green', light: '#ffffdd', dark: '#86a666' },
      { id: 'blue', light: '#dee3e6', dark: '#8ca2ad' },
      { id: 'slate', light: '#8c949c', dark: '#4f565d' },
    ];
    html += `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="sheet">
          <div class="sheet-header">
            <span class="sheet-title">Settings</span>
            <button class="icon-btn" id="btn-close-modal"><span class="ico">${ICONS.close}</span></button>
          </div>
          <div class="sheet-body">
            <div class="row-between">
              <span>Board Theme</span>
              <div class="theme-swatches">
                ${themes
                  .map(
                    (t) => `
                  <button class="swatch ${s.boardTheme === t.id ? 'active' : ''}" data-theme="${t.id}" aria-label="${t.id}">
                    <span style="background:${t.light}"></span><span style="background:${t.dark}"></span>
                    <span style="background:${t.dark}"></span><span style="background:${t.light}"></span>
                  </button>
                `
                  )
                  .join('')}
              </div>
            </div>

            <div class="row-between">
              <span>Sound</span>
              <button class="toggle ${s.soundEnabled ? 'on' : ''}" id="tog-sound"></button>
            </div>
            <div class="row-between">
              <span>Haptics</span>
              <button class="toggle ${s.hapticsEnabled ? 'on' : ''}" id="tog-haptics"></button>
            </div>
            <div class="row-between">
              <span>Coordinates</span>
              <button class="toggle ${s.showCoordinates ? 'on' : ''}" id="tog-coords"></button>
            </div>

            <div class="divider"></div>

            <div class="row-between">
              <span style="font-size:12px;color:var(--text-muted);">${esc(state.updateStatus)}</span>
              <button class="btn" id="btn-check-update">Check Update</button>
            </div>

            <div class="divider"></div>

            <div class="row">
              <button class="btn btn-danger" style="flex:1" id="btn-reset-srs">Reset Active SRS</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (state.toastText) {
    html += `<div class="toast">${esc(state.toastText)}</div>`;
  }

  container.innerHTML = html;
  wireOverlayEvents();
}

function wireOverlayEvents(): void {
  // Promotion
  document.getElementById('promo-overlay')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-promo]');
    if (!btn || !state.pendingPromo) {
      state.pendingPromo = null;
      renderOverlayParts();
      syncBoard();
      return;
    }
    const promo = btn.dataset.promo as 'q' | 'r' | 'b' | 'n';
    const { from, to } = state.pendingPromo;
    state.pendingPromo = null;
    renderOverlayParts();
    if (state.mode === 'endgame') {
      handleEndgameMove(from, to, promo);
    } else if (state.mode === 'motif') {
      handleMotifMove(from, to, promo);
    } else if (state.mode === 'build') {
      void handleBuildMove(from, to, promo);
    } else {
      void handlePracticeMove(from, to, promo);
    }
  });

  // Backdrop & Close
  document.getElementById('modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) {
      state.modal = 'none';
      renderOverlayParts();
    }
  });
  document.getElementById('btn-close-modal')?.addEventListener('click', () => {
    state.modal = 'none';
    renderOverlayParts();
  });

  // Learn Hub navigation
  document.querySelectorAll<HTMLButtonElement>('[data-hub-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.learnTab = btn.dataset.hubTab as 'endgames' | 'motifs';
      state.selectedEndgameCourse = null;
      state.selectedMotifCourse = null;
      renderOverlayParts();
    });
  });

  document.getElementById('btn-hub-back')?.addEventListener('click', () => {
    state.selectedEndgameCourse = null;
    state.selectedMotifCourse = null;
    renderOverlayParts();
  });

  document.querySelectorAll<HTMLElement>('[data-open-eg-course]').forEach((card) => {
    card.addEventListener('click', () => {
      state.selectedEndgameCourse = card.dataset.openEgCourse as EndgameCourseId;
      renderOverlayParts();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-open-mt-course]').forEach((card) => {
    card.addEventListener('click', () => {
      state.selectedMotifCourse = card.dataset.openMtCourse as MotifCourseId;
      renderOverlayParts();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-select-eg]').forEach((row) => {
    row.addEventListener('click', () => {
      const drill = ENDGAME_DRILLS.find((d) => d.id === row.dataset.selectEg);
      if (!drill) return;
      state.modal = 'none';
      startEndgameDrill(drill);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-select-mt]').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.dataset.selectMt;
      if (!id) return;
      state.modal = 'none';
      startMotifRecipe(id, true);
    });
  });

  document.getElementById('btn-open-custom-fen')?.addEventListener('click', () => {
    state.modal = 'customFen';
    renderOverlayParts();
    document.getElementById('custom-fen-input')?.focus();
  });

  // Repertoires Sheet
  document.querySelectorAll<HTMLElement>('[data-select-rep]').forEach((row) => {
    row.addEventListener('click', async (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      const id = row.dataset.selectRep!;
      state.activeRepertoireId = id;
      state.currentNodeId = 'root';
      state.modal = 'none';
      await saveActiveRepertoireId(id);
      if (state.mode === 'practice') {
        startPracticeSession('due');
      } else {
        renderAll();
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-export-rep]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const rep = state.repertoires.find((r) => r.id === btn.dataset.exportRep);
      if (!rep) return;
      const pgn = exportRepertoireToPgn(rep);
      try {
        await navigator.clipboard.writeText(pgn);
        showToast('PGN copied to clipboard');
      } catch {
        const blob = new Blob([pgn], { type: 'text/plain' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${rep.name.replace(/\s+/g, '_')}.pgn`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('PGN downloaded');
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-delete-rep]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.deleteRep!;
      await deleteRepertoireById(id);
      state.repertoires = state.repertoires.filter((r) => r.id !== id);
      for (const key of Object.keys(state.cards)) {
        if (state.cards[key].repertoireId === id) delete state.cards[key];
      }
      if (state.activeRepertoireId === id) {
        state.activeRepertoireId = state.repertoires[0]?.id ?? null;
        state.currentNodeId = 'root';
        await saveActiveRepertoireId(state.activeRepertoireId);
      }
      showToast('Deleted');
      renderAll();
    });
  });

  document.getElementById('btn-sheet-new')?.addEventListener('click', () => {
    state.modal = 'newRep';
    renderOverlayParts();
    document.getElementById('new-rep-name')?.focus();
  });

  document.getElementById('btn-sheet-import')?.addEventListener('click', () => {
    state.modal = 'importPgn';
    renderOverlayParts();
  });

  // New Repertoire
  let newSide: Side = 'white';
  document.querySelectorAll<HTMLButtonElement>('[data-side]').forEach((btn) => {
    btn.addEventListener('click', () => {
      newSide = btn.dataset.side as Side;
      document.querySelectorAll('[data-side]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  document.getElementById('btn-create-rep')?.addEventListener('click', async () => {
    const nameInput = document.getElementById('new-rep-name') as HTMLInputElement | null;
    const rep = createEmptyRepertoire(nameInput?.value || '', newSide);
    state.repertoires.unshift(rep);
    state.activeRepertoireId = rep.id;
    state.currentNodeId = rep.rootId;
    state.mode = 'build';
    state.lastRepMode = 'build';
    state.modal = 'none';
    await saveRepertoire(rep);
    await saveActiveRepertoireId(rep.id);
    showToast(`Created ${rep.name}`);
    renderAll();
  });

  // Import PGN
  let importTarget: 'new' | 'merge' = 'new';
  let importSide: Side = 'white';

  document.querySelectorAll<HTMLButtonElement>('[data-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      importTarget = btn.dataset.target as 'new' | 'merge';
      document.querySelectorAll('[data-target]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const newFields = document.getElementById('import-new-fields');
      if (newFields) newFields.style.display = importTarget === 'new' ? 'flex' : 'none';
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-import-side]').forEach((btn) => {
    btn.addEventListener('click', () => {
      importSide = btn.dataset.importSide as Side;
      document.querySelectorAll('[data-import-side]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  document.getElementById('import-pgn-file')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const text = await file.text();
    const ta = document.getElementById('import-pgn-text') as HTMLTextAreaElement | null;
    if (ta) ta.value = text;
  });

  document.getElementById('btn-do-import')?.addEventListener('click', async () => {
    const pgn = (document.getElementById('import-pgn-text') as HTMLTextAreaElement | null)?.value || '';
    if (!pgn.trim()) {
      showToast('Paste a PGN first');
      return;
    }

    if (importTarget === 'merge' && activeRep()) {
      const rep = activeRep()!;
      const { addedMoves } = importPgnIntoRepertoire(rep, pgn);
      await saveRepertoire(rep);
      state.modal = 'none';
      showToast(`Merged ${addedMoves} new moves`);
      if (state.mode === 'practice') startPracticeSession('due');
      else renderAll();
    } else {
      const name = (document.getElementById('import-name') as HTMLInputElement | null)?.value || '';
      const { repertoire, addedMoves } = createRepertoireFromPgn(name, importSide, pgn);
      state.repertoires.unshift(repertoire);
      state.activeRepertoireId = repertoire.id;
      state.currentNodeId = repertoire.rootId;
      state.modal = 'none';
      await saveRepertoire(repertoire);
      await saveActiveRepertoireId(repertoire.id);
      showToast(`Imported ${addedMoves} moves`);
      if (state.mode === 'practice') startPracticeSession('due');
      else renderAll();
    }
  });

  // Custom FEN Sheet
  let customSide: Side = 'white';
  let customGoal: EndgameGoal = 'win';

  document.querySelectorAll<HTMLButtonElement>('[data-eg-side]').forEach((btn) => {
    btn.addEventListener('click', () => {
      customSide = btn.dataset.egSide as Side;
      document.querySelectorAll('[data-eg-side]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-eg-goal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      customGoal = btn.dataset.egGoal as EndgameGoal;
      document.querySelectorAll('[data-eg-goal]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  document.getElementById('btn-start-custom-fen')?.addEventListener('click', () => {
    const fen = (document.getElementById('custom-fen-input') as HTMLInputElement | null)?.value.trim() || '';
    try {
      new Chess(fen);
    } catch {
      showToast('Invalid FEN');
      return;
    }
    state.modal = 'none';
    startEndgameDrill({
      id: `custom-${Date.now()}`,
      courseId: 'king-pawn',
      name: 'Custom Endgame',
      fen,
      side: customSide,
      goal: customGoal,
      tip: customGoal === 'draw' ? 'Hold the draw against accurate defense.' : 'Convert the position to checkmate.',
      targetMoves: customGoal === 'draw' ? 12 : undefined,
    });
  });

  // Settings
  document.querySelectorAll<HTMLButtonElement>('[data-theme]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.settings.boardTheme = btn.dataset.theme as BoardTheme;
      await saveSettings(state.settings);
      applyBoardClasses();
      renderOverlayParts();
    });
  });

  document.getElementById('tog-sound')?.addEventListener('click', async () => {
    state.settings.soundEnabled = !state.settings.soundEnabled;
    await saveSettings(state.settings);
    renderOverlayParts();
  });

  document.getElementById('tog-haptics')?.addEventListener('click', async () => {
    state.settings.hapticsEnabled = !state.settings.hapticsEnabled;
    await saveSettings(state.settings);
    renderOverlayParts();
  });

  document.getElementById('tog-coords')?.addEventListener('click', async () => {
    state.settings.showCoordinates = !state.settings.showCoordinates;
    await saveSettings(state.settings);
    applyBoardClasses();
    renderOverlayParts();
  });

  document.getElementById('btn-check-update')?.addEventListener('click', async () => {
    state.updateStatus = 'Checking…';
    renderOverlayParts();
    const res = await checkAndApplyOtaUpdate(state.settings);
    state.updateStatus = res.message;
    showToast(res.message);
    renderOverlayParts();
  });

  document.getElementById('btn-reset-srs')?.addEventListener('click', async () => {
    const rep = activeRep();
    if (!rep) return;
    await resetRepertoireCards(rep.id);
    for (const key of Object.keys(state.cards)) {
      if (state.cards[key].repertoireId === rep.id) delete state.cards[key];
    }
    state.modal = 'none';
    showToast('SRS progress reset');
    startPracticeSession('due');
  });
}

/* ---------- Bootstrap ---------- */

async function boot(): Promise<void> {
  void Chess;

  if (Capacitor.isNativePlatform()) {
    StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
    StatusBar.setBackgroundColor({ color: '#161512' }).catch(() => {});
  }

  await initOtaUpdater();

  const data = await loadAllData();
  state.repertoires = data.repertoires;
  state.cards = data.cards;
  state.settings = data.settings;
  state.activeRepertoireId = data.activeRepertoireId;
  state.solvedEndgames = data.solvedEndgames;
  state.solvedMotifs = data.solvedMotifs;
  state.motifProgress = data.motifProgress;

  renderShell();
  startPracticeSession('due');

  if (state.settings.autoCheckUpdates) {
    checkAndApplyOtaUpdate(state.settings)
      .then((res) => {
        state.updateStatus = res.message;
        if (res.status === 'updated') {
          showToast(`Updated to ${res.version}`);
        }
      })
      .catch(() => {});
  }
}

void boot();
