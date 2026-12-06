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
  buildPracticeQueue,
  cardKey,
  createNewCard,
  getRepertoireStats,
  reviewCard,
} from './srs/scheduler';
import {
  deleteRepertoireById,
  loadAllData,
  resetRepertoireCards,
  saveActiveRepertoireId,
  saveCard,
  saveRepertoire,
  saveSettings,
  saveSolvedEndgames,
} from './store/db';
import {
  ENDGAME_DRILLS,
  type EndgameCategory,
  type EndgameDrill,
  type EndgameGoal,
} from './chess/endgames';
import { evaluateEndgame, findBestEndgameMove } from './chess/endgameAi';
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

  // Build state
  currentNodeId: string;
  showNoteEditor: boolean;

  // Practice state
  practiceFilter: PracticeFilter;
  practiceQueue: string[];
  practiceIndex: number;
  sessionTotal: number;
  sessionDone: number;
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

  // Overlays
  modal: 'none' | 'repertoires' | 'newRep' | 'importPgn' | 'settings' | 'endgames' | 'customFen';
  pendingPromo: PendingPromotion | null;
  toastText: string | null;
  updateStatus: string;
}

const state: AppState = {
  repertoires: [],
  cards: {},
  settings: { ...DEFAULT_SETTINGS },
  activeRepertoireId: null,
  mode: 'practice',

  currentNodeId: 'root',
  showNoteEditor: false,

  practiceFilter: 'due',
  practiceQueue: [],
  practiceIndex: 0,
  sessionTotal: 0,
  sessionDone: 0,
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
  return activeRep()?.color ?? 'white';
}

/* ---------- Practice Engine ---------- */

function startPracticeSession(filter: PracticeFilter = state.practiceFilter): void {
  state.practiceFilter = filter;
  state.currentMistakes = 0;
  state.showingHint = false;
  state.locked = false;

  const rep = activeRep();
  if (!rep) {
    state.practiceQueue = [];
    state.practiceIndex = 0;
    state.sessionTotal = 0;
    state.sessionDone = 0;
    renderAll();
    return;
  }

  const queue = buildPracticeQueue(
    rep,
    state.cards,
    filter,
    filter === 'branch' ? state.currentNodeId : undefined
  );
  state.practiceQueue = queue;
  state.practiceIndex = 0;
  state.sessionTotal = queue.length;
  state.sessionDone = 0;

  renderAll();
  loadCurrentPracticeCard(true);
}

function currentPracticeNodeId(): string | null {
  return state.practiceQueue[state.practiceIndex] ?? null;
}

function loadCurrentPracticeCard(animateOpponent: boolean): void {
  const rep = activeRep();
  const nodeId = currentPracticeNodeId();
  state.currentMistakes = 0;
  state.showingHint = false;
  state.locked = false;

  if (!rep || !nodeId || !rep.nodes[nodeId]) {
    syncBoard();
    renderPanel();
    return;
  }

  const node = rep.nodes[nodeId];
  const parent = node.parentId ? rep.nodes[node.parentId] : null;

  // Animate opponent's last move leading into this position for natural game feel
  if (animateOpponent && parent && node.uci) {
    const { from, to } = parseUci(node.uci);
    state.locked = true;
    cg?.set({
      fen: parent.fen,
      orientation: boardOrientation(),
      lastMove: undefined,
      check: isInCheck(parent.fen),
      movable: { color: undefined, dests: new Map() },
      drawable: { autoShapes: [] },
    });

    window.setTimeout(() => {
      if (state.mode !== 'practice' || currentPracticeNodeId() !== nodeId) return;
      state.locked = false;
      playSound(node.san.includes('x') ? 'capture' : 'move', state.settings.soundEnabled);
      cg?.set({
        fen: node.fen,
        lastMove: [from, to],
        check: isInCheck(node.fen),
        turnColor: fenTurn(node.fen),
        movable: {
          color: rep.color,
          free: false,
          dests: getLegalDests(node.fen),
        },
        drawable: { autoShapes: [] },
      });
      renderPanel();
    }, 240);
  } else {
    syncBoard();
    renderPanel();
  }
}

async function handlePracticeMove(from: Key, to: Key, promotion?: 'q' | 'r' | 'b' | 'n'): Promise<void> {
  const rep = activeRep();
  const nodeId = currentPracticeNodeId();
  if (!rep || !nodeId || state.locked) return;

  const node = rep.nodes[nodeId];
  if (!node) return;

  const playedUci = uciFromMove(from, to, promotion);
  const matchingChild = node.childrenIds
    .map((id) => rep.nodes[id])
    .find((child) => child && child.uci === playedUci);

  const key = cardKey(rep.id, nodeId);
  const existingCard = state.cards[key] ?? createNewCard(rep.id, nodeId);

  if (matchingChild) {
    // Correct move!
    state.locked = true;
    const firstTry = state.currentMistakes === 0 && !state.showingHint;
    const updatedCard = reviewCard(existingCard, firstTry);
    state.cards[key] = updatedCard;
    await saveCard(updatedCard);

    const soundKind = matchingChild.san.includes('+')
      ? 'check'
      : matchingChild.san.includes('x')
        ? 'capture'
        : 'move';
    playSound(soundKind, state.settings.soundEnabled);
    triggerHaptic('success', state.settings.hapticsEnabled);
    flashFeedback('correct', matchingChild.san);

    // Show user's played move + any saved shapes
    cg?.set({
      fen: matchingChild.fen,
      lastMove: [from, to],
      check: isInCheck(matchingChild.fen),
      movable: { color: undefined, dests: new Map() },
      drawable: {
        autoShapes: toCgShapes(matchingChild.shapes),
      },
    });

    state.sessionDone++;
    renderTopbar();
    renderPanel();

    // Check if the next position in this exact line is also in our remaining queue -> chain it!
    window.setTimeout(() => {
      if (state.mode !== 'practice') return;
      state.practiceIndex++;

      const nextOpponentNodes = matchingChild.childrenIds;
      const remaining = state.practiceQueue.slice(state.practiceIndex);
      const chainedIdx = remaining.findIndex((id) => nextOpponentNodes.includes(id));

      if (chainedIdx > 0) {
        // Pull the continuation to the front so the line flows naturally
        const absIdx = state.practiceIndex + chainedIdx;
        const [chainedId] = state.practiceQueue.splice(absIdx, 1);
        state.practiceQueue.splice(state.practiceIndex, 0, chainedId);
      }

      loadCurrentPracticeCard(true);
    }, 460);
  } else {
    // Wrong move
    state.currentMistakes++;
    playSound('wrong', state.settings.soundEnabled);
    triggerHaptic('error', state.settings.hapticsEnabled);
    flashFeedback('wrong', 'Try again');

    // Record lapse on first mistake and requeue later in this session
    if (state.currentMistakes === 1) {
      const updatedCard = reviewCard(existingCard, false);
      state.cards[key] = updatedCard;
      await saveCard(updatedCard);
      // Re-insert 3 cards ahead so the user immediately reinforces it
      const insertAt = Math.min(state.practiceQueue.length, state.practiceIndex + 3);
      state.practiceQueue.splice(insertAt, 0, nodeId);
      state.sessionTotal++;
    }

    // Snap piece back; auto-show hint arrow after 2 misses
    const hintShapes: DrawShape[] =
      state.currentMistakes >= 2 ? buildHintArrows(rep, nodeId) : [];
    if (state.currentMistakes >= 2) state.showingHint = true;

    const lastMove = node.uci
      ? ([parseUci(node.uci).from, parseUci(node.uci).to] as [Key, Key])
      : undefined;

    cg?.set({
      fen: node.fen,
      lastMove,
      check: isInCheck(node.fen),
      turnColor: rep.color,
      movable: {
        color: rep.color,
        free: false,
        dests: getLegalDests(node.fen),
      },
      drawable: { autoShapes: hintShapes },
    });
    renderPanel();
  }
}

function buildHintArrows(rep: Repertoire, nodeId: string): DrawShape[] {
  const node = rep.nodes[nodeId];
  if (!node) return [];
  return node.childrenIds
    .map((id) => rep.nodes[id])
    .filter((n): n is NonNullable<typeof n> => Boolean(n && n.uci))
    .map((n, idx) => {
      const { from, to } = parseUci(n.uci);
      return { orig: from, dest: to, brush: idx === 0 ? 'green' : 'blue' };
    });
}

function showPracticeHint(): void {
  const rep = activeRep();
  const nodeId = currentPracticeNodeId();
  if (!rep || !nodeId) return;
  state.showingHint = true;
  cg?.set({
    drawable: { autoShapes: buildHintArrows(rep, nodeId) },
  });
  triggerHaptic('light', state.settings.hapticsEnabled);
}

/* ---------- Build Engine ---------- */

async function handleBuildMove(from: Key, to: Key, promotion?: 'q' | 'r' | 'b' | 'n'): Promise<void> {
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

  // If it's the opponent's turn in the starting FEN, let AI move first
  if (fenTurn(state.endgameFen) !== drill.side) {
    triggerEndgameAiReply();
  }
}

function nextEndgameDrill(): void {
  const idx = ENDGAME_DRILLS.findIndex((d) => d.id === state.endgameDrill.id);
  const next = ENDGAME_DRILLS[(idx + 1) % ENDGAME_DRILLS.length];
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

  // For 'draw' drills: surviving targetMoves without being in a completely lost position counts as solved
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
  state.endgameThinking = true;
  state.locked = true;
  renderPanel();

  window.setTimeout(() => {
    if (
      state.mode !== 'endgame' ||
      state.endgameDrill.id !== drillId ||
      state.endgameStatus !== 'playing'
    ) {
      return;
    }

    const aiMove = findBestEndgameMove(state.endgameFen, 4);
    state.endgameThinking = false;
    state.locked = false;

    if (!aiMove) {
      renderAll();
      return;
    }

    const chess = new Chess(state.endgameFen);
    chess.move(aiMove);
    state.endgameFen = chess.fen();
    state.endgameLastMove = [aiMove.from as Key, aiMove.to as Key];
    state.endgameHintShapes = [];

    const soundKind = aiMove.san.includes('+')
      ? 'check'
      : aiMove.san.includes('x')
        ? 'capture'
        : 'move';
    playSound(soundKind, state.settings.soundEnabled);

    evaluateEndgameOutcome(chess);
    renderAll();
  }, 220);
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
  const best = findBestEndgameMove(state.endgameFen, 4);
  if (!best) return;
  state.endgameHintShapes = [
    { orig: best.from as Key, dest: best.to as Key, brush: 'green' },
  ];
  triggerHaptic('light', state.settings.hapticsEnabled);
  syncBoard();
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
      drawable: {
        enabled: true,
        shapes: [],
        autoShapes: state.endgameHintShapes,
      },
    });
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
      drawable: { autoShapes: [], shapes: [] },
    });
    return;
  }

  if (state.mode === 'build') {
    const node = rep.nodes[state.currentNodeId] ?? rep.nodes[rep.rootId];
    const turn = fenTurn(node.fen);
    const lastMove = node.uci
      ? ([parseUci(node.uci).from, parseUci(node.uci).to] as [Key, Key])
      : undefined;

    // Show faint arrows for saved child moves so you immediately see your repertoire tree on the board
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
      drawable: {
        enabled: true,
        shapes: toCgShapes(node.shapes),
        autoShapes: childArrows,
      },
    });
  } else {
    const nodeId = currentPracticeNodeId();
    const node = nodeId ? rep.nodes[nodeId] : rep.nodes[rep.rootId];
    const hasCard = Boolean(nodeId && rep.nodes[nodeId]);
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
        color: hasCard ? rep.color : undefined,
        free: false,
        dests: hasCard ? getLegalDests(node.fen) : new Map(),
      },
      drawable: {
        enabled: true,
        shapes: [],
        autoShapes: state.showingHint && nodeId ? buildHintArrows(rep, nodeId) : [],
      },
    });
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
  const isEndgame = state.mode === 'endgame';
  const drill = state.endgameDrill;
  const drillSolved = state.solvedEndgames.includes(drill.id);

  el.innerHTML = `
    <button class="rep-trigger" id="btn-open-reps" aria-label="${isEndgame ? 'Switch endgame drill' : 'Switch repertoire'}">
      <span class="side-dot ${isEndgame ? drill.side : rep ? rep.color : 'white'}"></span>
      <span class="rep-name">${isEndgame ? esc(drill.name) : rep ? esc(rep.name) : 'No Repertoire'}</span>
      ${
        isEndgame
          ? drillSolved
            ? `<span class="solved-check"><span class="ico">${ICONS.check}</span></span>`
            : ''
          : stats
            ? `<span class="due-pill ${stats.due === 0 ? 'zero' : ''}">${stats.due}</span>`
            : ''
      }
      <span class="ico">${ICONS.chevronDown}</span>
    </button>

    <div class="mode-switch">
      <button class="mode-btn practice ${state.mode === 'practice' ? 'active' : ''}" id="btn-mode-practice" title="Practice">
        <span class="ico">${ICONS.target}</span>
      </button>
      <button class="mode-btn build ${state.mode === 'build' ? 'active' : ''}" id="btn-mode-build" title="Build">
        <span class="ico">${ICONS.book}</span>
      </button>
      <button class="mode-btn endgame ${state.mode === 'endgame' ? 'active' : ''}" id="btn-mode-endgame" title="Endgames">
        <span class="ico">${ICONS.crown}</span>
      </button>
    </div>

    <button class="icon-btn" id="btn-settings" aria-label="Settings">
      <span class="ico">${ICONS.settings}</span>
    </button>
  `;

  document.getElementById('btn-open-reps')?.addEventListener('click', () => {
    state.modal = state.mode === 'endgame' ? 'endgames' : 'repertoires';
    renderOverlayParts();
  });

  document.getElementById('btn-mode-practice')?.addEventListener('click', () => {
    if (state.mode === 'practice') return;
    state.mode = 'practice';
    startPracticeSession('due');
  });

  document.getElementById('btn-mode-build')?.addEventListener('click', () => {
    if (state.mode === 'build') return;
    const activeNode = currentPracticeNodeId();
    state.mode = 'build';
    if (activeNode && rep?.nodes[activeNode]) {
      state.currentNodeId = activeNode;
    }
    renderAll();
  });

  document.getElementById('btn-mode-endgame')?.addEventListener('click', () => {
    if (state.mode === 'endgame') return;
    state.mode = 'endgame';
    startEndgameDrill(state.endgameDrill);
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

  if (state.mode === 'endgame') {
    const drill = state.endgameDrill;
    const solvedCount = state.solvedEndgames.filter((id) =>
      ENDGAME_DRILLS.some((d) => d.id === id)
    ).length;
    const pct = Math.round((solvedCount / ENDGAME_DRILLS.length) * 100);
    if (progressFill) progressFill.style.width = `${pct}%`;

    const goalText =
      drill.goal === 'mate'
        ? 'Checkmate'
        : drill.goal === 'draw'
          ? 'Hold Draw'
          : 'Win';

    let centerHtml = '';
    if (state.endgameStatus === 'won') {
      centerHtml = `
        <div class="done-state">
          <div class="done-icon"><span class="ico">${ICONS.check}</span></div>
          <div class="done-title">${esc(state.endgameMessage)}</div>
          <div class="row">
            <button class="btn" id="btn-eg-retry">Replay</button>
            <button class="btn btn-primary" id="btn-eg-next">Next Drill</button>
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
          <span class="stat-chip">${solvedCount}/${ENDGAME_DRILLS.length}</span>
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
      <button class="icon-btn" id="btn-eg-list" title="All Endgames">
        <span class="ico">${ICONS.menu}</span>
      </button>
    `;

    document.getElementById('btn-eg-hint')?.addEventListener('click', showEndgameHint);
    document.getElementById('btn-eg-undo')?.addEventListener('click', undoEndgameMove);
    document.getElementById('btn-eg-undo-fail')?.addEventListener('click', undoEndgameMove);
    document.getElementById('btn-eg-restart')?.addEventListener('click', () => startEndgameDrill(drill));
    document.getElementById('btn-eg-retry')?.addEventListener('click', () => startEndgameDrill(drill));
    document.getElementById('btn-eg-next')?.addEventListener('click', nextEndgameDrill);
    document.getElementById('btn-eg-list')?.addEventListener('click', () => {
      state.modal = 'endgames';
      renderOverlayParts();
    });
    return;
  }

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

  if (state.mode === 'practice') {
    const pct =
      state.sessionTotal > 0
        ? Math.min(100, Math.round((state.sessionDone / state.sessionTotal) * 100))
        : 100;
    if (progressFill) progressFill.style.width = `${pct}%`;

    const nodeId = currentPracticeNodeId();
    const stats = getRepertoireStats(rep, state.cards);
    const remaining = Math.max(0, state.practiceQueue.length - state.practiceIndex);

    let centerHtml = '';
    if (nodeId && rep.nodes[nodeId]) {
      const path = getPathToNode(rep, nodeId).slice(1);
      const lineText = path.length > 0 ? formatMoveLine(path) : 'Starting position';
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
          <div class="done-title">${state.sessionDone > 0 ? 'Session complete' : 'All caught up'}</div>
          <button class="btn btn-primary" id="btn-practice-all">Drill All (${stats.total})</button>
        </div>
      `;
    }

    panel.innerHTML = `
      <div class="practice-panel">
        <div class="practice-meta">
          <div class="stat-chips">
            <span class="stat-chip accent">${remaining} left</span>
            <span class="stat-chip">${stats.learned}/${stats.total}</span>
          </div>
          <div class="filter-pills">
            <button class="filter-pill ${state.practiceFilter === 'due' ? 'active' : ''}" data-filter="due">Due</button>
            <button class="filter-pill ${state.practiceFilter === 'all' ? 'active' : ''}" data-filter="all">All</button>
          </div>
        </div>
        <div class="practice-center">${centerHtml}</div>
      </div>
    `;

    lowerStrip.innerHTML = nodeId
      ? `<span class="turn-hint"><span class="side-dot ${rep.color}"></span>Your move</span>`
      : '';

    actionBar.innerHTML = `
      <button class="icon-btn" id="btn-hint" title="Hint" ${!nodeId ? 'disabled' : ''}>
        <span class="ico">${ICONS.hint}</span>
      </button>
      <button class="icon-btn" id="btn-replay" title="Replay move" ${!nodeId ? 'disabled' : ''}>
        <span class="ico">${ICONS.refresh}</span>
      </button>
      <button class="icon-btn" id="btn-edit-pos" title="Inspect in Build">
        <span class="ico">${ICONS.book}</span>
      </button>
    `;

    panel.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.filter as PracticeFilter;
        startPracticeSession(f);
      });
    });

    document.getElementById('btn-hint')?.addEventListener('click', showPracticeHint);
    document.getElementById('btn-replay')?.addEventListener('click', () => loadCurrentPracticeCard(true));
    document.getElementById('btn-edit-pos')?.addEventListener('click', () => {
      state.mode = 'build';
      if (nodeId && rep.nodes[nodeId]) state.currentNodeId = nodeId;
      renderAll();
    });
    document.getElementById('btn-goto-build')?.addEventListener('click', () => {
      state.mode = 'build';
      state.currentNodeId = rep.rootId;
      renderAll();
    });
    document.getElementById('btn-practice-all')?.addEventListener('click', () => {
      startPracticeSession('all');
    });
  } else {
    // Build mode
    if (progressFill) progressFill.style.width = '0%';
    const node = rep.nodes[state.currentNodeId] ?? rep.nodes[rep.rootId];
    const path = getPathToNode(rep, node.id);

    // Extend down main line from current node so the full line stays visible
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

    // Show sibling variations or next-move branches in lower strip right below the board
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
          : `<button class="icon-btn" id="btn-drill-branch" title="Drill from here" ${node.childrenIds.length === 0 ? 'disabled' : ''}><span class="ico">${ICONS.target}</span></button>`
      }
      <button class="icon-btn danger" id="btn-del-branch" title="Delete branch" ${node.id === rep.rootId ? 'disabled' : ''}>
        <span class="ico">${ICONS.trash}</span>
      </button>
    `;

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

function renderOverlayParts(): void {
  const container = document.getElementById('overlays');
  if (!container) return;

  let html = '';

  // Promotion Picker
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

  // Repertoires Sheet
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

  // New Repertoire Sheet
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
              <input class="input" id="new-rep-name" placeholder="e.g. Vienna Gambit, Sicilian Najdorf" />
            </div>
            <div class="field">
              <label>Play as</label>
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

  // Import PGN Sheet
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

  // Settings Sheet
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

  // Endgames Sheet
  if (state.modal === 'endgames') {
    const categories: EndgameCategory[] = ['Checkmates', 'Pawn Endgames', 'Rook Endgames'];
    const sections = categories
      .map((cat) => {
        const items = ENDGAME_DRILLS.filter((d) => d.category === cat);
        const rows = items
          .map((d) => {
            const solved = state.solvedEndgames.includes(d.id);
            const active = state.endgameDrill.id === d.id;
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
        return `<div class="cat-label">${cat}</div>${rows}`;
      })
      .join('');

    html += `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="sheet">
          <div class="sheet-header">
            <span class="sheet-title">Endgames</span>
            <button class="icon-btn" id="btn-close-modal"><span class="ico">${ICONS.close}</span></button>
          </div>
          <div class="sheet-body">
            ${sections}
            <button class="btn" style="margin-top:6px;" id="btn-open-custom-fen">
              <span class="ico">${ICONS.plus}</span> Custom FEN
            </button>
          </div>
        </div>
      </div>
    `;
  }

  // Custom FEN Sheet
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

  document.getElementById('inp-ota-token')?.addEventListener('change', async (e) => {
    state.settings.otaToken = (e.target as HTMLInputElement).value.trim();
    await saveSettings(state.settings);
    showToast('Token saved');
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

  // Endgames Sheet
  document.querySelectorAll<HTMLElement>('[data-select-eg]').forEach((row) => {
    row.addEventListener('click', () => {
      const drill = ENDGAME_DRILLS.find((d) => d.id === row.dataset.selectEg);
      if (!drill) return;
      state.mode = 'endgame';
      state.modal = 'none';
      startEndgameDrill(drill);
    });
  });

  document.getElementById('btn-open-custom-fen')?.addEventListener('click', () => {
    state.modal = 'customFen';
    renderOverlayParts();
    document.getElementById('custom-fen-input')?.focus();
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
    state.mode = 'endgame';
    state.modal = 'none';
    startEndgameDrill({
      id: `custom-${Date.now()}`,
      name: 'Custom Endgame',
      category: 'Pawn Endgames',
      fen,
      side: customSide,
      goal: customGoal,
      tip: customGoal === 'draw' ? 'Hold the draw against accurate defense.' : 'Convert the position to checkmate.',
      targetMoves: customGoal === 'draw' ? 12 : undefined,
    });
  });
}

/* ---------- Bootstrap ---------- */

async function boot(): Promise<void> {
  // Ensure chess.js is tree-shaken cleanly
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

  renderShell();
  startPracticeSession('due');

  // Silent background OTA update check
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
