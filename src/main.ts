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
  parseBackup,
  resetRepertoireCards,
  restoreBackupToDb,
  saveActiveRepertoireId,
  saveCard,
  saveRepertoire,
  saveSettings,
  serializeBackup,
} from './store/db';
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

  // Full-Line Practice state
  practiceFilter: PracticeFilter;
  practiceLines: PracticeLine[];
  practiceLineIndex: number;
  practiceStepIndex: number;
  sessionLinesDone: number;
  currentMistakes: number;
  showingHint: boolean;
  locked: boolean;

  // Overlays
  modal: 'none' | 'repertoires' | 'newRep' | 'importPgn' | 'settings';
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
  practiceLines: [],
  practiceLineIndex: 0,
  practiceStepIndex: 0,
  sessionLinesDone: 0,
  currentMistakes: 0,
  showingHint: false,
  locked: false,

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

  const pillSide: Side = rep ? rep.color : 'white';
  const pillName = rep ? rep.name : 'No Repertoire';
  const pillBadge = stats
    ? `<span class="due-pill ${stats.due === 0 ? 'zero' : ''}">${stats.due}</span>`
    : '';

  el.innerHTML = `
    <button class="rep-trigger" id="btn-open-selector" aria-label="Switch repertoire">
      <span class="side-dot ${pillSide}"></span>
      <span class="rep-name">${esc(pillName)}</span>
      ${pillBadge}
      <span class="ico">${ICONS.chevronDown}</span>
    </button>

    <div class="mode-switch">
      <button class="world-btn rep ${state.mode === 'practice' ? 'active' : ''}" id="btn-mode-practice" title="Practice">
        Practice
      </button>
      <button class="world-btn rep ${state.mode === 'build' ? 'active' : ''}" id="btn-mode-build" title="Build">
        Build
      </button>
    </div>

    <button class="icon-btn" id="btn-settings" aria-label="Settings">
      <span class="ico">${ICONS.settings}</span>
    </button>
  `;

  document.getElementById('btn-open-selector')?.addEventListener('click', () => {
    state.modal = 'repertoires';
    renderOverlayParts();
  });

  document.getElementById('btn-mode-practice')?.addEventListener('click', () => {
    if (state.mode === 'practice') return;
    state.mode = 'practice';
    startPracticeSession(state.practiceFilter);
  });

  document.getElementById('btn-mode-build')?.addEventListener('click', () => {
    if (state.mode === 'build') return;
    state.mode = 'build';
    renderAll();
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

/* ---------- Overlays ---------- */

function renderOverlayParts(): void {
  const container = document.getElementById("overlays");
  if (!container) return;

  let html = "";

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

            <div class="field">
              <label>Backup &amp; Restore (Repertoires + SRS)</label>
              <div class="row">
                <button class="btn" style="flex:1" id="btn-export-backup">Export File</button>
                <button class="btn" style="flex:1" id="btn-copy-backup">Copy JSON</button>
              </div>
              <div class="row" style="margin-top:6px">
                <button class="btn" style="flex:1" id="btn-import-backup-file">Restore File</button>
                <button class="btn" style="flex:1" id="btn-paste-backup">Paste JSON</button>
                <input type="file" id="input-backup-file" accept=".json,application/json" style="display:none" />
              </div>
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
    if (state.mode === 'build') {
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

  const applyRestoredBackup = async (rawJson: string) => {
    try {
      const backup = parseBackup(rawJson);
      await restoreBackupToDb(backup);
      state.repertoires = backup.repertoires.sort((a, b) => b.updatedAt - a.updatedAt);
      state.cards = backup.cards;
      state.settings = backup.settings;
      state.activeRepertoireId = backup.activeRepertoireId;
      state.currentNodeId = 'root';
      state.modal = 'none';
      applyBoardClasses();
      showToast(
        `Restored ${backup.repertoires.length} repertoire${backup.repertoires.length === 1 ? '' : 's'} & ${Object.keys(backup.cards).length} SRS cards`
      );
      if (state.mode === 'practice') startPracticeSession('due');
      else renderAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid backup file');
    }
  };

  document.getElementById('btn-export-backup')?.addEventListener('click', async () => {
    const json = serializeBackup({
      repertoires: state.repertoires,
      cards: state.cards,
      settings: state.settings,
      activeRepertoireId: state.activeRepertoireId,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    try {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `repertoire-backup-${stamp}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Backup downloaded');
    } catch {
      try {
        await navigator.clipboard.writeText(json);
        showToast('Backup copied to clipboard');
      } catch {
        showToast('Could not export backup');
      }
    }
  });

  document.getElementById('btn-copy-backup')?.addEventListener('click', async () => {
    const json = serializeBackup({
      repertoires: state.repertoires,
      cards: state.cards,
      settings: state.settings,
      activeRepertoireId: state.activeRepertoireId,
    });
    try {
      await navigator.clipboard.writeText(json);
      showToast('Backup JSON copied');
    } catch {
      showToast('Clipboard unavailable — use Export File');
    }
  });

  document.getElementById('btn-import-backup-file')?.addEventListener('click', () => {
    (document.getElementById('input-backup-file') as HTMLInputElement | null)?.click();
  });

  document.getElementById('input-backup-file')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const text = await file.text();
    await applyRestoredBackup(text);
  });

  document.getElementById('btn-paste-backup')?.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        showToast('Clipboard is empty');
        return;
      }
      await applyRestoredBackup(text);
    } catch {
      const pasted = window.prompt('Paste your Repertoire backup JSON:');
      if (pasted && pasted.trim()) {
        await applyRestoredBackup(pasted);
      }
    }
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
