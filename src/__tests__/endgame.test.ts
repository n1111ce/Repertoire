import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { ENDGAME_DRILLS } from '../chess/endgames';
import { findBestEndgameMove } from '../chess/endgameAi';

describe('Endgame Drills & AI', () => {
  it('validates every built-in endgame drill FEN is legal and active', () => {
    expect(ENDGAME_DRILLS.length).toBeGreaterThanOrEqual(10);
    for (const drill of ENDGAME_DRILLS) {
      const chess = new Chess(drill.fen);
      expect(chess.isGameOver(), `${drill.id} should not be over`).toBe(false);
      expect(chess.moves().length, `${drill.id} should have legal moves`).toBeGreaterThan(0);
    }
  });

  it('finds checkmate in 1 with Rook and Queen', () => {
    // White to move: Ra8#
    const rookMate = findBestEndgameMove('4k3/8/4K3/8/8/8/8/R7 w - - 0 1', 4);
    expect(rookMate).not.toBeNull();
    const c1 = new Chess('4k3/8/4K3/8/8/8/8/R7 w - - 0 1');
    c1.move(rookMate!);
    expect(c1.isCheckmate()).toBe(true);

    // White to move: Qg7#
    const queenMate = findBestEndgameMove('6k1/8/6K1/8/8/8/6Q1/8 w - - 0 1', 4);
    expect(queenMate).not.toBeNull();
    const c2 = new Chess('6k1/8/6K1/8/8/8/6Q1/8 w - - 0 1');
    c2.move(queenMate!);
    expect(c2.isCheckmate()).toBe(true);
  });

  it('finds a legal reply for the defender in Lucena and Philidor', () => {
    const lucena = ENDGAME_DRILLS.find((d) => d.id === 'rook-lucena')!;
    const move = findBestEndgameMove(lucena.fen, 4);
    expect(move).not.toBeNull();

    const philidor = ENDGAME_DRILLS.find((d) => d.id === 'rook-philidor')!;
    const defMove = findBestEndgameMove(philidor.fen, 4);
    expect(defMove).not.toBeNull();
  });
});
