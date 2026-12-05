import { Chess, type Square } from 'chess.js';
import type { Key } from 'chessground/types';
import {
  START_FEN,
  type MoveNode,
  type Repertoire,
  type Side,
} from '../types';

export function uid(): string {
  return (
    Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  );
}

export function createEmptyRepertoire(
  name: string,
  color: Side,
  startFen: string = START_FEN
): Repertoire {
  const now = Date.now();
  const rootId = 'root';
  return {
    id: uid(),
    name: name.trim() || (color === 'white' ? 'White Repertoire' : 'Black Repertoire'),
    color,
    rootId,
    nodes: {
      [rootId]: {
        id: rootId,
        parentId: null,
        san: '',
        uci: '',
        fen: startFen,
        ply: 0,
        childrenIds: [],
      },
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function fenTurn(fen: string): Side {
  const parts = fen.split(' ');
  return parts[1] === 'b' ? 'black' : 'white';
}

export function uciFromMove(from: string, to: string, promotion?: string): string {
  return `${from}${to}${promotion ? promotion.toLowerCase() : ''}`;
}

export function parseUci(uci: string): { from: Key; to: Key; promotion?: 'q' | 'r' | 'b' | 'n' } {
  const from = uci.slice(0, 2) as Key;
  const to = uci.slice(2, 4) as Key;
  const promo = uci.length > 4 ? (uci[4].toLowerCase() as 'q' | 'r' | 'b' | 'n') : undefined;
  return { from, to, promotion: promo };
}

export function isPromotionMove(fen: string, from: string, to: string): boolean {
  const chess = new Chess(fen);
  const piece = chess.get(from as Square);
  if (!piece || piece.type !== 'p') return false;
  const rank = to[1];
  return (piece.color === 'w' && rank === '8') || (piece.color === 'b' && rank === '1');
}

export function getLegalDests(fen: string): Map<Key, Key[]> {
  const dests = new Map<Key, Key[]>();
  const chess = new Chess(fen);
  const moves = chess.moves({ verbose: true });
  for (const m of moves) {
    const from = m.from as Key;
    const to = m.to as Key;
    const list = dests.get(from);
    if (list) {
      if (!list.includes(to)) list.push(to);
    } else {
      dests.set(from, [to]);
    }
  }
  return dests;
}

export function isInCheck(fen: string): boolean {
  const chess = new Chess(fen);
  return chess.inCheck();
}

/**
 * Adds a move (by UCI or SAN) under parentId. If an identical move already exists,
 * returns the existing child node without duplicating.
 */
export function addMoveToRepertoire(
  rep: Repertoire,
  parentId: string,
  moveInput: { from: string; to: string; promotion?: string } | string
): MoveNode | null {
  const parent = rep.nodes[parentId];
  if (!parent) return null;

  const chess = new Chess(parent.fen);
  let played;
  try {
    played = chess.move(moveInput);
  } catch {
    return null;
  }
  if (!played) return null;

  const uci = uciFromMove(played.from, played.to, played.promotion);

  // Check if this exact move already exists among children
  for (const childId of parent.childrenIds) {
    const existing = rep.nodes[childId];
    if (existing && existing.uci === uci) {
      return existing;
    }
  }

  const node: MoveNode = {
    id: uid(),
    parentId,
    san: played.san,
    uci,
    fen: chess.fen(),
    ply: parent.ply + 1,
    childrenIds: [],
  };

  rep.nodes[node.id] = node;
  parent.childrenIds.push(node.id);
  rep.updatedAt = Date.now();
  return node;
}

/** Returns ordered path of MoveNodes from root down to nodeId (inclusive). */
export function getPathToNode(rep: Repertoire, nodeId: string): MoveNode[] {
  const path: MoveNode[] = [];
  let cur: MoveNode | undefined = rep.nodes[nodeId];
  while (cur) {
    path.push(cur);
    cur = cur.parentId ? rep.nodes[cur.parentId] : undefined;
  }
  return path.reverse();
}

/** Deletes a node and its entire subtree. Cannot delete root. Returns parentId. */
export function deleteBranch(rep: Repertoire, nodeId: string): string {
  if (nodeId === rep.rootId) return rep.rootId;
  const node = rep.nodes[nodeId];
  if (!node || !node.parentId) return rep.rootId;

  const parent = rep.nodes[node.parentId];
  if (parent) {
    parent.childrenIds = parent.childrenIds.filter((id) => id !== nodeId);
  }

  const stack = [nodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    const n = rep.nodes[id];
    if (!n) continue;
    for (const cid of n.childrenIds) stack.push(cid);
    delete rep.nodes[id];
  }

  rep.updatedAt = Date.now();
  return node.parentId;
}

/** Promotes a child variation to index 0 (main line) of its parent. */
export function promoteVariation(rep: Repertoire, nodeId: string): void {
  const node = rep.nodes[nodeId];
  if (!node || !node.parentId) return;
  const parent = rep.nodes[node.parentId];
  if (!parent) return;
  const idx = parent.childrenIds.indexOf(nodeId);
  if (idx > 0) {
    parent.childrenIds.splice(idx, 1);
    parent.childrenIds.unshift(nodeId);
    rep.updatedAt = Date.now();
  }
}

/**
 * Returns all nodeIds in the repertoire (or subtree rooted at startNodeId)
 * where it is the user's turn to move AND there is at least one saved repertoire reply.
 */
export function getTrainableNodeIds(
  rep: Repertoire,
  startNodeId: string = rep.rootId
): string[] {
  const result: string[] = [];
  const start = rep.nodes[startNodeId];
  if (!start) return result;

  const stack: string[] = [startNodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    const node = rep.nodes[id];
    if (!node) continue;
    if (node.childrenIds.length > 0 && fenTurn(node.fen) === rep.color) {
      result.push(id);
    }
    // Push in reverse so DFS visits main line first
    for (let i = node.childrenIds.length - 1; i >= 0; i--) {
      stack.push(node.childrenIds[i]);
    }
  }
  return result;
}

/** Format move label like "1. e4" or "1... c6" */
export function formatMoveLabel(node: MoveNode): string {
  if (node.ply === 0 || !node.san) return 'Start';
  const moveNum = Math.ceil(node.ply / 2);
  const isWhite = node.ply % 2 === 1;
  return isWhite ? `${moveNum}. ${node.san}` : `${moveNum}... ${node.san}`;
}
