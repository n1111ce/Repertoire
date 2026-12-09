# Procedural Chess Motif Engine — Best-Practice Playbook

This document defines the unified architectural standard for generating tactical motif puzzles in **Repertoire**. The goal is **maximum creative variety** (infinite, non-repeating, human-realistic positions) combined with **zero unsound, shortcuttable, or pre-won puzzles**.

---

## 1. Core Philosophy: Recipes, Not Stored Boards
- **Never store and reuse static puzzle boards.** Store only *motif recipes* (geometric relationships + tactical goal) and synthesize fresh positions procedurally.
- **Abstract Blocked-Square Slots (`pickAbstractBlocker`):** Whenever a motif needs a blocked escape square, fill it with any valid blocker piece type (`p`, `n`, `b`, `r`) that does not illegally attack key tactical squares.
- **Retrograde Generation ("Walk Backwards"):** Place the final checkmate or tactical net first, then walk attacking pieces backwards along clear rays or knight jumps (`retrogradeOrigins`) to randomize origin squares across the entire board.
- **Full Board Symmetry:** Apply random horizontal mirroring (`mirrorH`) and color flipping (`flipColor`) so every motif is trained from both sides and both wings.

---

## 2. Unified $N$-Move Retrograde Pipeline
The same recursive algorithm powers all difficulty levels (`L1` = 1–2 user moves, `L2` = +1 forcing prelude, `L3` = +2 forcing preludes):

1. **Stage 1 — Abstract Motif Core ($P_0$):**
   Build the core motif geometry with maximum abstraction.
2. **Stage 2 — Equal-Material Board Population:**
   Add realistic middlegame pieces with standard chess caps (`max 1 Q, 2 R, 1 light B, 1 dark B, 2 N, 8 P` per side — never two same-colored bishops!) and equal material (`|matDiff| <= 110 cp`).
3. **Stage 3 — Engine Uniqueness Gate (`bestMove === motifMove`):**
   Ask Stockfish 19 NNUE for the best move in $P_0$.
   - If Stockfish's best move is **not** the motif move (excluding equivalent mate-in-1 transpositions) → **reject and restart**.
   - This single gate automatically eliminates hanging-piece shortcuts, accidental faster mates, and weak motifs without narrowing board creativity.
4. **Stage 4 — Retrograde Depth Expansion (repeat $N - 1$ times for `L2`/`L3`):**
   Step backwards **2 plies (1 full move: opponent's forced reply + your forcing prelude)** via the **Universal Retrograde Prelude Engine** (Decoy/Attraction Sacrifice or King-Drive Check) to reach $P_k$:
   - Material is still equal (or temporarily sacrificed — advantage is **not** pocketed early).
   - Stockfish 19 confirms $P_k$ is decisively winning (`Mate` or `>= +2.8`) AND **`bestMove(P_k) === preludeMove`** leading cleanly into $P_{k-1}$.
   - Material advantage (or checkmate) is **only realized on the very last move** (`verifyMaterialRealizedAtEnd`).
5. **Stage 5 — The 2-Ply Equal-Eval Baseline (Proof of a Calm Game Before the Blunder):**
   From the start of the puzzle ($P_{N-1}$), step backwards **2 plies** (1 full move):
   - **1 ply back ($P_{\text{before}}$, opponent to move):** equal material, neither king in check, non-king blunder preferred, Stockfish eval balanced (`|eval| <= 1.3`, no mate), and `blunderMove !== bestMove`.
   - **2 plies back ($P_{\text{baseline}}$, your turn before that):** equal material, neither king in check, Stockfish eval **also balanced** (`|eval| <= 1.4`, no mate).
   - Proves both that the opponent's animated move was a genuine blunder **and** that you were not already winning a move earlier.

---

## 3. Latency & UX Principles
- **Animated Blunder First:** Lock the board on $P_{\text{before}}$, smoothly animate the opponent's blunder move with sound and highlighted squares (`after <move>?`), then unlock for the user.
- **0ms Background Prefetch:** While the player solves the current puzzle, Stockfish 19 runs the full 5-stage pipeline for the next puzzle in the background so tapping **Next Example** is instant.
- **Lichess-Clean Presentation:** Show the balanced pre-blunder eval (`0.0 → ?`) while solving, and reveal the full swing (`0.0 → +8.6` or `0.0 → M3`) upon completion.
