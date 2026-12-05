# Repertoire

Minimal, Lichess-styled Android chess repertoire builder & spaced repetition trainer.

## Install on Android (Samsung S24 Ultra)
1. Open the **Releases** tab on GitHub and download `Repertoire.apk`.
2. Tap to install and start practicing immediately (comes with starter *Italian Game* and *Caro-Kann* repertoires).

## Features
- **Lichess look & feel:** Official `chessground` board, `cburnett` pieces, dark theme, 4 Lichess board palettes, move sounds & haptics.
- **Spaced Repetition (SM-2):** Drills due positions in natural opening order, animates the opponent's last move, chains continuations, and shows hint arrows on misses.
- **Manual Build & PGN Import:** Play moves directly on the board to build branching lines, draw arrows, add optional short notes, or import/export multi-variation PGNs (including Lichess Studies).
- **Offline-first & Auto-updatable:** All repertoires and SRS progress stay in local IndexedDB. Every push to `main` builds a new `Repertoire.apk` and `bundle.zip` in GitHub Releases (optional read-only GitHub token in Settings enables silent in-app OTA updates).

## Local Development
```bash
npm install
npm run dev          # Web dev server
npm test             # Unit tests
npm run android:apk  # Build debug APK locally
```