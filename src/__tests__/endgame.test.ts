import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { ENDGAME_COURSES, ENDGAME_DRILLS } from '../chess/endgames';
import { findBestEndgameMove } from '../chess/endgameAi';
import { MOTIF_COURSES, MOTIF_DRILLS } from '../chess/motifs';
import { createRepertoireFromPgn } from '../chess/pgn';
import { buildPracticeLines } from '../srs/scheduler';

describe('Endgame Courses & AI', () => {
  it('validates every built-in endgame drill FEN is legal and active', () => {
    expect(ENDGAME_COURSES.length).toBe(4);
    expect(ENDGAME_DRILLS.length).toBeGreaterThanOrEqual(25);
    for (const drill of ENDGAME_DRILLS) {
      const chess = new Chess(drill.fen);
      expect(chess.isGameOver(), `${drill.id} should not be over`).toBe(false);
      expect(chess.moves().length, `${drill.id} should have legal moves`).toBeGreaterThan(0);
    }
  });

  it('finds checkmate in 1 with Rook and Queen', () => {
    const rookMate = findBestEndgameMove('4k3/8/4K3/8/8/8/8/R7 w - - 0 1', 4);
    expect(rookMate).not.toBeNull();
    const c1 = new Chess('4k3/8/4K3/8/8/8/8/R7 w - - 0 1');
    c1.move(rookMate!);
    expect(c1.isCheckmate()).toBe(true);

    const queenMate = findBestEndgameMove('6k1/8/6K1/8/8/8/6Q1/8 w - - 0 1', 4);
    expect(queenMate).not.toBeNull();
    const c2 = new Chess('6k1/8/6K1/8/8/8/6Q1/8 w - - 0 1');
    c2.move(queenMate!);
    expect(c2.isCheckmate()).toBe(true);
  });

  it('finds a legal reply for the defender in Lucena and Philidor', () => {
    const lucena = ENDGAME_DRILLS.find((d) => d.id === 'rook-lucena')!;
    expect(findBestEndgameMove(lucena.fen, 4)).not.toBeNull();

    const philidor = ENDGAME_DRILLS.find((d) => d.id === 'rook-philidor')!;
    expect(findBestEndgameMove(philidor.fen, 4)).not.toBeNull();
  });
});

describe('Tactical Motifs & Patterns', () => {
  it('verifies every motif FEN and full move sequence is legal and mates when flagged', () => {
    expect(MOTIF_COURSES.length).toBe(4);
    expect(MOTIF_DRILLS.length).toBeGreaterThanOrEqual(16);

    for (const motif of MOTIF_DRILLS) {
      const chess = new Chess(motif.fen);
      expect(chess.turn(), `${motif.id} starting turn matches side`).toBe(
        motif.side === 'white' ? 'w' : 'b'
      );
      for (const san of motif.moves) {
        const res = chess.move(san);
        expect(res, `${motif.id}: move ${san} must be legal`).not.toBeNull();
      }
      if (motif.isMate) {
        expect(chess.isCheckmate(), `${motif.id} should end in checkmate`).toBe(true);
      }
    }
  });
});

describe('Full-Line Repertoire Practice', () => {
  it('builds complete root-to-leaf lines for every variation from Move 1', () => {
    const { repertoire } = createRepertoireFromPgn(
      'Italian',
      'white',
      '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 (3... Nf6 4. Ng5 d5) 4. c3 Nf6 *'
    );
    const lines = buildPracticeLines(repertoire, {}, 'due');
    expect(lines.length).toBe(2);
    // Every line starts at root (Move 1)
    for (const line of lines) {
      expect(line.nodeIds[0]).toBe(repertoire.rootId);
      expect(line.nodeIds.length).toBeGreaterThan(4);
    }
  });
});
