# Procedural Chess Motif Engine — Best-Practice Playbook

This document defines the architectural standards and hard invariants for generating chess tactical motif puzzles in **Repertoire**. The goal is **maximum creative variety** (infinite, non-repeating, human-realistic positions) combined with **zero unsound or trivial puzzles**.

---

## 1. Core Philosophy: Recipes, Not Stored Boards
- **Never store and reuse static puzzle boards.** Store only *motif recipes* (geometric relationships + tactical goal) and synthesize fresh positions procedurally.
- **Abstract Blocked-Square Slots (`pickAbstractBlocker`):** Whenever a motif needs a blocked escape square (e.g. back-rank shelter, smothered/Arabian/Boden net), fill it with any valid blocker piece type (`p`, `n`, `b`, `r`) that does not illegally attack key tactical squares.
- **Retrograde Generation ("Walk Backwards"):** Place the final checkmate or tactical net first, then walk attacking pieces backwards along clear rays or knight jumps (`retrogradeOrigins`) to randomize origin squares across the entire board.
- **Full Board Symmetry:** Apply random horizontal mirroring (`mirrorH`) and color flipping (`flipColor`) so every motif is trained from both sides and both wings.

---

## 2. True Difficulty Scaling (`L1` / `L2` / `L3`)
Difficulty must scale **calculation depth (forcing prelude moves)**, not just board clutter:
- **`L1` (Direct Pattern):** Spot the motif immediately after the opponent's blunder (1 user move for mate-in-1, 2 user moves for fork/skewer + capture).
- **`L2` (+1 Forcing Prelude):** Prepend **1 forcing prelude move** before the motif triggers (e.g. a **Decoy Sacrifice** or **King-Drive Check** → forced reply → motif → final capture/mate).
- **`L3` (+2 Forcing Preludes):** Prepend **2 forcing prelude moves** (or deep 3–4 user-move mating combinations) so the motif is hidden 2–3 moves deep behind checks, decoys, or clearances.

### Universal Retrograde Prelude Engine
To preserve maximum creativity across all motifs without hardcoding rigid level scripts, preludes are synthesized retrogradely from the core motif:
1. **Decoy / Attraction Sacrifice:** Walk the enemy King backwards 1 square, place a sacrificing piece (`R`, `B`, or `Q`) on a retrograde ray that checks the King on the motif square; capturing the sacrifice restores the exact core motif while leaving the player temporarily down material until the final move.
2. **King-Drive Check:** Walk the enemy King backwards 1 square and introduce a checking piece (`R`, `B`, `Q`, or `N`) that drives the King straight onto the motif square with tempo.

---

## 3. The Four Hard Puzzle Invariants (Stockfish 19 NNUE Verified)
Every generated puzzle must pass all four invariants before being shown to the player:

1. **Equal Material & Balanced Pre-Blunder Position:**
   - Standard piece caps enforced (`max 1 Q, 2 R, 2 B, 2 N, 8 P` per side — no 3-rook boards).
   - Material difference before the blunder is equal (`|matDiff| <= 110 cp`).
   - Neither king is in check in `preBlunderFen` (calm, legal position).
   - Stockfish 19 evaluates `preBlunderFen` as **balanced** (`|eval| <= 1.3`, no forced mate for either side).

2. **Genuine Animated Opponent Blunder:**
   - Synthesized by walking a **non-king opponent piece** (`R`, `Q`, `B`, `N`, `P`) backwards 1 legal half-move (prioritizing pieces that abandoned a defense, unblocked a ray, or walked into the tactic; king moves only as a last resort).
   - Verified not to be Stockfish's best move.
   - Animates smoothly on the board before unlocking the user's pieces.

3. **Engine-Evaluated Advantageous In-Between Moves:**
   - After the blunder, Stockfish 19 confirms the position is decisively winning (`Mate` or `>= +2.8`).
   - After **every intermediate user move** in the sequence, Stockfish 19 confirms the player still maintains a decisive advantage (`Mate` or `>= +2.5`).
   - For mating motifs, **every** legal opponent reply is checked to ensure no escape exists.

4. **Material Advantage Realized Only on the Last Move:**
   - During all intermediate moves (after opponent replies), no material advantage is pocketed early (`netGain <= 100 cp`; sacrifices with `netGain < 0` are ideal).
   - On the **very last move** of the sequence, the player either delivers **checkmate** or physically captures the decisive material (`netGain >= +100 cp` and final-move gain `>= +200 cp`).

5. **No Unintended 1-Move Free-Piece Shortcuts (`hasFreePieceCaptureShortcut`):**
   - Reject any generated position where a legal capture on Move 1 (other than the motif's planned first move) grabs a hanging enemy piece (`N`/`B`/`R`/`Q`) or wins `>= +170 cp` (e.g. Rook takes Queen) in 1 move and bypasses the multi-move motif.

---

## 4. Latency & UX Principles
- **0ms Background Prefetch:** While the player solves the current puzzle, Stockfish 19 builds and verifies the next puzzle in the background so tapping **Next Example** is instantaneous.
- **Lichess-Clean Presentation:** Show the balanced pre-blunder eval (`0.0 → ?`) without spoiling the exact mate depth, animate the blunder (`after Re4?`), and reveal the full swing (`0.0 → +8.6` or `0.0 → M3`) upon completion.
- **Accept Alternate Winning Lines:** If the player finds a different move that Stockfish 19 confirms is equally winning, play out Stockfish's best defense until the player physically converts the material advantage or delivers checkmate.
