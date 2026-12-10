import { describe, expect, it } from 'vitest';
import {
  addMoveToRepertoire,
  createEmptyRepertoire,
  deleteBranch,
  getTrainableNodeIds,
  promoteVariation,
} from '../chess/tree';
import {
  createRepertoireFromPgn,
  exportRepertoireToPgn,
  importPgnIntoRepertoire,
} from '../chess/pgn';
import {
  buildPracticeQueue,
  createNewCard,
  getRepertoireStats,
  reviewCard,
} from '../srs/scheduler';
import { parseBackup, serializeBackup } from '../store/db';
import { DEFAULT_SETTINGS } from '../types';

describe('Repertoire Tree', () => {
  it('adds moves, branches, promotes, and deletes cleanly', () => {
    const rep = createEmptyRepertoire('Test', 'white');
    const e4 = addMoveToRepertoire(rep, rep.rootId, 'e4')!;
    expect(e4.san).toBe('e4');
    expect(e4.uci).toBe('e2e4');

    // Duplicate move returns same node
    const e4Again = addMoveToRepertoire(rep, rep.rootId, { from: 'e2', to: 'e4' })!;
    expect(e4Again.id).toBe(e4.id);

    // Add two opponent replies
    const e5 = addMoveToRepertoire(rep, e4.id, 'e5')!;
    const c5 = addMoveToRepertoire(rep, e4.id, 'c5')!;
    expect(rep.nodes[e4.id].childrenIds).toEqual([e5.id, c5.id]);

    // Promote Sicilian to main line
    promoteVariation(rep, c5.id);
    expect(rep.nodes[e4.id].childrenIds).toEqual([c5.id, e5.id]);

    // Delete e5 branch
    deleteBranch(rep, e5.id);
    expect(rep.nodes[e5.id]).toBeUndefined();
    expect(rep.nodes[e4.id].childrenIds).toEqual([c5.id]);
  });

  it('finds only user-turn positions with saved replies as trainable', () => {
    const { repertoire } = createRepertoireFromPgn(
      'Caro-Kann',
      'black',
      '1. e4 c6 2. d4 d5 3. e5 Bf5'
    );
    const trainable = getTrainableNodeIds(repertoire);
    // Black moves after 1.e4, 2.d4, 3.e5 -> 3 trainable positions
    expect(trainable.length).toBe(3);
  });
});

describe('PGN Parser & Exporter', () => {
  it('parses nested variations, comments, and Lichess [%cal] arrows', () => {
    const pgn = `
[Event "Italian"]
1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 (3... Nf6 4. Ng5 { [%cal Gg5f7] Attack f7 } 4... d5) 4. c3 Nf6 *
`;
    const { repertoire, addedMoves } = createRepertoireFromPgn('Italian', 'white', pgn);
    expect(addedMoves).toBe(11);

    // Verify both Bc5 and Nf6 exist after 3.Bc4
    const allNodes = Object.values(repertoire.nodes);
    const bc4 = allNodes.find((n) => n.san === 'Bc4')!;
    expect(bc4.childrenIds.length).toBe(2);

    const ng5 = allNodes.find((n) => n.san === 'Ng5')!;
    expect(ng5.note).toBe('Attack f7');
    expect(ng5.shapes).toEqual([{ orig: 'g5', dest: 'f7', brush: 'green' }]);

    // Round-trip export & re-import
    const exported = exportRepertoireToPgn(repertoire);
    expect(exported).toContain('[%cal Gg5f7]');
    expect(exported).toContain('(3... Nf6');

    const copy = createEmptyRepertoire('Copy', 'white');
    const res = importPgnIntoRepertoire(copy, exported);
    expect(res.addedMoves).toBe(11);
  });
});

describe('SRS Scheduler', () => {
  it('advances intervals on first-try success and resets on miss', () => {
    const t0 = 1_700_000_000_000;
    let card = createNewCard('r1', 'n1');

    card = reviewCard(card, true, t0);
    expect(card.reps).toBe(1);
    expect(card.intervalDays).toBe(1);

    card = reviewCard(card, true, t0 + 86400_000);
    expect(card.reps).toBe(2);
    expect(card.intervalDays).toBe(4);

    card = reviewCard(card, false, t0 + 5 * 86400_000);
    expect(card.reps).toBe(0);
    expect(card.lapses).toBe(1);
    expect(card.intervalDays).toBe(0);
  });

  it('orders practice queue from shallowest ply first', () => {
    const { repertoire } = createRepertoireFromPgn(
      'White',
      'white',
      '1. e4 e5 2. Nf3 Nc6 3. Bc4'
    );
    const queue = buildPracticeQueue(repertoire, {}, 'due');
    expect(queue.length).toBe(3);
    const plies = queue.map((id) => repertoire.nodes[id].ply);
    expect(plies).toEqual([0, 2, 4]);

    const stats = getRepertoireStats(repertoire, {});
    expect(stats.total).toBe(3);
    expect(stats.due).toBe(3);
  });
});

describe('Backup & Restore', () => {
  it('round-trips repertoires, SRS cards, and settings via JSON', () => {
    const { repertoire } = createRepertoireFromPgn(
      'Sicilian',
      'black',
      '1. e4 c5 2. Nf3 d6 3. d4 cxd4'
    );
    const card = reviewCard(createNewCard(repertoire.id, repertoire.rootId), true, 1_700_000_000_000);
    const json = serializeBackup({
      repertoires: [repertoire],
      cards: { [card.key]: card },
      settings: { ...DEFAULT_SETTINGS, boardTheme: 'green' },
      activeRepertoireId: repertoire.id,
    });

    const parsed = parseBackup(json);
    expect(parsed.repertoires.length).toBe(1);
    expect(parsed.repertoires[0].name).toBe('Sicilian');
    expect(parsed.cards[card.key].reps).toBe(1);
    expect(parsed.settings.boardTheme).toBe('green');
    expect(parsed.activeRepertoireId).toBe(repertoire.id);

    expect(() => parseBackup('not json')).toThrow();
    expect(() => parseBackup('{}')).toThrow();
  });
});
