import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { ENDGAME_COURSES, ENDGAME_DRILLS } from '../chess/endgames';
import { findBestEndgameMove } from '../chess/endgameAi';
import { MOTIF_COURSES, MOTIF_DRILLS } from '../chess/motifs';
import { MOTIF_RECIPES, generateMotifById, hasFreePieceCaptureShortcut, verifyMaterialRealizedAtEnd } from '../chess/motifGenerator';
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

describe('Tactical Motifs & Procedural Generator', () => {
  it('verifies every static motif fallback is legal and mates when flagged', () => {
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

  it('generates valid, diverse, balanced puzzles across L1, L2, and L3 for all 17 recipes', () => {
    expect(MOTIF_RECIPES.length).toBe(17);

    for (const recipe of MOTIF_RECIPES) {
      const uniqueFens = new Set<string>();
      for (const diff of [1, 2, 3] as const) {
        for (let i = 0; i < 6; i++) {
          const m = recipe.generate(diff);
          uniqueFens.add(m.fen);

          const chess = new Chess(m.fen);
          expect(chess.isGameOver(), `${recipe.id} L${diff}#${i} should not be over`).toBe(false);
          expect(chess.turn(), `${recipe.id} L${diff}#${i} turn matches side`).toBe(
            m.side === 'white' ? 'w' : 'b'
          );

          for (let stepIdx = 0; stepIdx < m.moves.length; stepIdx++) {
            const san = m.moves[stepIdx];
            // Universal Mate-in-2 soundness guard: if 1 ply remains after opponent's reply,
            // EVERY legal opponent move must allow Mate in 1 (no unverified fallbacks!)
            if (recipe.isMate && stepIdx % 2 === 1 && stepIdx === m.moves.length - 2) {
              for (const opp of chess.moves({ verbose: true })) {
                chess.move(opp);
                const matesIn1 = chess.moves().some((s) => s.endsWith('#'));
                expect(
                  matesIn1,
                  `${recipe.id} L${diff}#${i}: opponent reply ${opp.san} escapes mate!`
                ).toBe(true);
                chess.undo();
              }
            }
            const played = chess.move(san);
            expect(played, `${recipe.id} L${diff}#${i}: move ${san} must be legal`).not.toBeNull();
          }
          if (recipe.isMate) {
            expect(chess.isCheckmate(), `${recipe.id} L${diff}#${i} must end in checkmate`).toBe(true);
          }
        }
      }
      expect(uniqueFens.size, `${recipe.id} should generate diverse positions`).toBeGreaterThanOrEqual(2);
    }

    // Verify Back-Rank Mate scales from Mate in 1 (L1) -> Mate in 2 (L2) -> Mate in 3 (L3)
    const backRank = MOTIF_RECIPES.find((r) => r.id === 'motif-back-rank')!;
    expect(backRank.generate(1).moves.length).toBe(1);
    expect(backRank.generate(2).moves.length).toBe(3);
    const l3Fens = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const m = backRank.generate(3);
      expect(m.moves.length).toBe(5);
      l3Fens.add(m.fen);
    }
    expect(l3Fens.size, 'Back-Rank L3 must generate diverse boards, not fallback').toBeGreaterThanOrEqual(4);

    // Strictly verify Back-Rank L2: NO opponent piece can capture the checking rook & material is balanced!
    const VAL: Record<string, number> = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
    for (let i = 0; i < 15; i++) {
      const m = backRank.generate(2);
      const c = new Chess(m.fen);
      let wMat = 0, bMat = 0;
      for (const row of c.board()) {
        for (const cell of row) {
          if (!cell) continue;
          if (cell.color === 'w') wMat += VAL[cell.type];
          else bMat += VAL[cell.type];
        }
      }
      expect(Math.abs(wMat - bMat), `Back-Rank L2 #${i} should be material balanced`).toBeLessThanOrEqual(200);

      // Play move 1 -> EVERY legal opponent reply must allow Mate in 1!
      c.move(m.moves[0]);
      const oppReplies = c.moves({ verbose: true });
      expect(oppReplies.length).toBeGreaterThan(0);
      for (const reply of oppReplies) {
        c.move(reply);
        const canMateIn1 = c.moves().some((san) => san.endsWith('#'));
        expect(canMateIn1, `Back-Rank L2 #${i}: reply ${reply.san} must still lose to mate in 1`).toBe(true);
        c.undo();
      }
    }
  });

  it('synthesizes a legal, calm, non-king-biased pre-blunder move for every motif recipe', () => {
    let nonKingCount = 0;
    for (const recipe of MOTIF_RECIPES) {
      const m = generateMotifById(recipe.id, 1);
      expect(m.preBlunderFen, `${recipe.id} should have preBlunderFen`).toBeTruthy();
      expect(m.blunderMove, `${recipe.id} should have blunderMove`).toBeTruthy();
      const pre = new Chess(m.preBlunderFen!);
      // Neither side's king may be in check before the blunder!
      expect(pre.inCheck(), `${recipe.id}: opponent king must not be in check in preBlunderFen`).toBe(false);
      const userColor = m.side === 'white' ? 'w' : 'b';
      const oppColor = m.side === 'white' ? 'b' : 'w';
      let userKingSq: string | null = null;
      for (const row of pre.board()) {
        for (const cell of row) {
          if (cell && cell.type === 'k' && cell.color === userColor) userKingSq = cell.square;
        }
      }
      expect(userKingSq).not.toBeNull();
      expect(
        pre.isAttacked(userKingSq as Parameters<typeof pre.isAttacked>[0], oppColor),
        `${recipe.id}: user king must NOT be in check on opponent's turn in preBlunderFen`
      ).toBe(false);

      const moved = pre.move({ from: m.blunderMove!.from, to: m.blunderMove!.to });
      expect(moved, `${recipe.id}: blunderMove must be legal in preBlunderFen`).not.toBeNull();
      expect(pre.fen().split(' ')[0]).toBe(m.fen.split(' ')[0]);
      expect(
        verifyMaterialRealizedAtEnd(m.fen, m.side, m.moves, Boolean(m.isMate)),
        `${recipe.id}: material advantage (or mate) must only be realized on the last move`
      ).toBe(true);
      expect(
        hasFreePieceCaptureShortcut(m.fen, m.moves[0]),
        `${recipe.id}: must not have an unintended 1-move free-piece capture shortcut`
      ).toBe(false);
      // Neither side may have two bishops on the same square color!
      let wL = 0, wD = 0, bL = 0, bD = 0;
      const bGrid = new Chess(m.fen).board();
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const cell = bGrid[r][f];
          if (!cell || cell.type !== 'b') continue;
          const isLight = (f + (7 - r)) % 2 === 1;
          if (cell.color === 'w') { if (isLight) wL++; else wD++; }
          else { if (isLight) bL++; else bD++; }
        }
      }
      expect(wL <= 1 && wD <= 1 && bL <= 1 && bD <= 1, `${recipe.id}: must not have same-color bishops`).toBe(true);
      if (moved && moved.piece !== 'k') nonKingCount++;
    }
    expect(nonKingCount, 'Most pre-blunder moves should be non-king piece blunders').toBeGreaterThanOrEqual(12);

    // Verify Universal Retrograde Prelude Engine scales tactical motifs cleanly across L1 -> L2 -> L3
    const rf1 = generateMotifById('motif-royal-fork', 1);
    const rf2 = generateMotifById('motif-royal-fork', 2);
    const rf3 = generateMotifById('motif-royal-fork', 3);
    expect(Math.ceil(rf1.moves.length / 2)).toBe(2);
    expect(Math.ceil(rf2.moves.length / 2)).toBeGreaterThanOrEqual(3);
    expect(Math.ceil(rf3.moves.length / 2)).toBeGreaterThanOrEqual(3);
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
