import {
  addMoveToRepertoire,
  createEmptyRepertoire,
} from './tree';
import {
  START_FEN,
  type MoveNode,
  type Repertoire,
  type SavedShape,
  type Side,
} from '../types';

type Token =
  | { type: 'LParen' }
  | { type: 'RParen' }
  | { type: 'Comment'; text: string }
  | { type: 'Word'; text: string };

const BRUSH_MAP: Record<string, SavedShape['brush']> = {
  G: 'green',
  R: 'red',
  B: 'blue',
  Y: 'yellow',
};

const REVERSE_BRUSH_MAP: Record<SavedShape['brush'], string> = {
  green: 'G',
  red: 'R',
  blue: 'B',
  yellow: 'Y',
};

function tokenizePgnBody(body: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = body.length;

  while (i < len) {
    const ch = body[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Line comment starting with ;
    if (ch === ';') {
      while (i < len && body[i] !== '\n') i++;
      continue;
    }

    // Brace comment {...}
    if (ch === '{') {
      let end = i + 1;
      while (end < len && body[end] !== '}') end++;
      tokens.push({ type: 'Comment', text: body.slice(i + 1, end).trim() });
      i = end + 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'LParen' });
      i++;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'RParen' });
      i++;
      continue;
    }

    // Word (move number, SAN, NAG, result)
    let end = i;
    while (end < len && !/[\s(){};]/.test(body[end])) end++;
    tokens.push({ type: 'Word', text: body.slice(i, end) });
    i = end;
  }

  return tokens;
}

function parseCommentAndShapes(raw: string): { note: string; shapes: SavedShape[] } {
  const shapes: SavedShape[] = [];

  const cleaned = raw
    .replace(/\[%cal\s+([^\]]+)\]/g, (_m, list: string) => {
      for (const item of list.split(',')) {
        const t = item.trim();
        if (t.length === 5) {
          const brush = BRUSH_MAP[t[0].toUpperCase()] ?? 'green';
          shapes.push({ orig: t.slice(1, 3), dest: t.slice(3, 5), brush });
        }
      }
      return '';
    })
    .replace(/\[%csl\s+([^\]]+)\]/g, (_m, list: string) => {
      for (const item of list.split(',')) {
        const t = item.trim();
        if (t.length === 3) {
          const brush = BRUSH_MAP[t[0].toUpperCase()] ?? 'green';
          shapes.push({ orig: t.slice(1, 3), brush });
        }
      }
      return '';
    })
    .replace(/\[%[a-zA-Z]+\s+[^\]]*\]/g, '')
    .trim();

  return { note: cleaned, shapes };
}

function stripSanAnnotations(word: string): string {
  // Remove leading move numbers like "1." or "12..."
  let s = word.replace(/^\d+\.+/, '');
  // Strip trailing ?! annotations
  s = s.replace(/[!?]+$/, '');
  return s;
}

function isIgnoredWord(word: string): boolean {
  if (!word) return true;
  if (/^\d+\.*$/.test(word)) return true;
  if (/^\$\d+$/.test(word)) return true;
  if (word === '*' || word === '1-0' || word === '0-1' || word === '1/2-1/2') return true;
  return false;
}

/**
 * Splits a multi-game PGN text into individual games, extracting headers & move bodies.
 */
function splitPgnGames(pgnText: string): Array<{ headers: Record<string, string>; body: string }> {
  const normalized = pgnText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const games: Array<{ headers: Record<string, string>; body: string }> = [];
  let headers: Record<string, string> = {};
  let bodyLines: string[] = [];
  let inBody = false;

  const flush = () => {
    const body = bodyLines.join('\n').trim();
    if (body || Object.keys(headers).length > 0) {
      games.push({ headers, body });
    }
    headers = {};
    bodyLines = [];
    inBody = false;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const headerMatch = /^\[([A-Za-z0-9_]+)\s+"(.*)"\]$/.exec(trimmed);
    if (headerMatch) {
      if (inBody && bodyLines.some((l) => l.trim().length > 0)) {
        flush();
      }
      headers[headerMatch[1]] = headerMatch[2];
    } else {
      if (trimmed.length > 0) inBody = true;
      bodyLines.push(line);
    }
  }
  flush();

  return games;
}

/**
 * Merges one or more PGN games (including nested variations and Lichess comments/arrows)
 * into an existing repertoire. Returns count of new moves added.
 */
export function importPgnIntoRepertoire(rep: Repertoire, pgnText: string): {
  addedMoves: number;
  gamesParsed: number;
} {
  const games = splitPgnGames(pgnText);
  let addedMoves = 0;
  let gamesParsed = 0;

  for (const game of games) {
    if (!game.body) continue;
    gamesParsed++;

    const tokens = tokenizePgnBody(game.body);
    let currentId = rep.rootId;
    let prevId = rep.rootId;
    const stack: Array<{ currentId: string; prevId: string }> = [];

    for (const tok of tokens) {
      if (tok.type === 'LParen') {
        stack.push({ currentId, prevId });
        // Variations branch from the position BEFORE the last played move
        currentId = prevId;
      } else if (tok.type === 'RParen') {
        const saved = stack.pop();
        if (saved) {
          currentId = saved.currentId;
          prevId = saved.prevId;
        }
      } else if (tok.type === 'Comment') {
        const { note, shapes } = parseCommentAndShapes(tok.text);
        const node = rep.nodes[currentId];
        if (node) {
          if (note) node.note = note;
          if (shapes.length > 0) node.shapes = shapes;
        }
      } else if (tok.type === 'Word') {
        if (isIgnoredWord(tok.text)) continue;
        const san = stripSanAnnotations(tok.text);
        if (!san || isIgnoredWord(san)) continue;

        const beforeCount = Object.keys(rep.nodes).length;
        const next = addMoveToRepertoire(rep, currentId, san);
        if (next) {
          if (Object.keys(rep.nodes).length > beforeCount) {
            addedMoves++;
          }
          prevId = currentId;
          currentId = next.id;
        }
      }
    }
  }

  rep.updatedAt = Date.now();
  return { addedMoves, gamesParsed };
}

/** Creates a brand-new repertoire from PGN text. */
export function createRepertoireFromPgn(
  name: string,
  color: Side,
  pgnText: string
): { repertoire: Repertoire; addedMoves: number } {
  const games = splitPgnGames(pgnText);
  const firstFen = games[0]?.headers.FEN || START_FEN;
  const fallbackName =
    name.trim() ||
    games[0]?.headers.Event ||
    games[0]?.headers.Opening ||
    (color === 'white' ? 'Imported White' : 'Imported Black');

  const rep = createEmptyRepertoire(fallbackName, color, firstFen);
  const { addedMoves } = importPgnIntoRepertoire(rep, pgnText);
  return { repertoire: rep, addedMoves };
}

function serializeComment(node: MoveNode): string {
  const parts: string[] = [];
  if (node.shapes && node.shapes.length > 0) {
    const arrows = node.shapes
      .filter((s) => s.dest)
      .map((s) => `${REVERSE_BRUSH_MAP[s.brush]}${s.orig}${s.dest}`);
    const circles = node.shapes
      .filter((s) => !s.dest)
      .map((s) => `${REVERSE_BRUSH_MAP[s.brush]}${s.orig}`);
    if (arrows.length > 0) parts.push(`[%cal ${arrows.join(',')}]`);
    if (circles.length > 0) parts.push(`[%csl ${circles.join(',')}]`);
  }
  if (node.note && node.note.trim()) {
    parts.push(node.note.trim());
  }
  return parts.length > 0 ? `{ ${parts.join(' ')} }` : '';
}

function serializeSubtree(rep: Repertoire, nodeId: string, forceMoveNum: boolean): string {
  const node = rep.nodes[nodeId];
  if (!node || node.childrenIds.length === 0) return '';

  const [mainId, ...altIds] = node.childrenIds;
  const mainNode = rep.nodes[mainId];
  if (!mainNode) return '';

  const tokens: string[] = [];

  const pushMove = (m: MoveNode, forceNum: boolean) => {
    const moveNum = Math.ceil(m.ply / 2);
    const isWhite = m.ply % 2 === 1;
    if (isWhite) {
      tokens.push(`${moveNum}. ${m.san}`);
    } else if (forceNum) {
      tokens.push(`${moveNum}... ${m.san}`);
    } else {
      tokens.push(m.san);
    }
    const comment = serializeComment(m);
    if (comment) tokens.push(comment);
  };

  pushMove(mainNode, forceMoveNum);

  // Serialize alternative variations right after the main move
  for (const altId of altIds) {
    const altNode = rep.nodes[altId];
    if (!altNode) continue;
    const altParts: string[] = [];
    const moveNum = Math.ceil(altNode.ply / 2);
    const isWhite = altNode.ply % 2 === 1;
    altParts.push(isWhite ? `${moveNum}. ${altNode.san}` : `${moveNum}... ${altNode.san}`);
    const c = serializeComment(altNode);
    if (c) altParts.push(c);
    const rest = serializeSubtree(rep, altNode.id, false);
    if (rest) altParts.push(rest);
    tokens.push(`(${altParts.join(' ')})`);
  }

  // Continue along the main line
  const forceNext = altIds.length > 0;
  const rest = serializeSubtree(rep, mainNode.id, forceNext);
  if (rest) tokens.push(rest);

  return tokens.join(' ');
}

/** Exports a repertoire back to a clean multi-variation PGN string. */
export function exportRepertoireToPgn(rep: Repertoire): string {
  const root = rep.nodes[rep.rootId];
  const headers = [
    `[Event "${rep.name.replace(/"/g, "'")}"]`,
    `[Site "Repertoire App"]`,
    `[White "${rep.color === 'white' ? 'You' : 'Opponent'}"]`,
    `[Black "${rep.color === 'black' ? 'You' : 'Opponent'}"]`,
    `[Result "*"]`,
  ];
  if (root && root.fen !== START_FEN) {
    headers.push(`[SetUp "1"]`);
    headers.push(`[FEN "${root.fen}"]`);
  }

  const body = serializeSubtree(rep, rep.rootId, true);
  return `${headers.join('\n')}\n\n${body ? `${body} *` : '*'}\n`;
}
