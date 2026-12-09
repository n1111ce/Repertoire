import { createRepertoireFromPgn } from '../chess/pgn';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type Repertoire,
  type SrsCard,
} from '../types';

import type { MotifProgress } from '../srs/motifSrs';

const DB_NAME = 'repertoire_db';
const DB_VERSION = 1;
const STORE_REPS = 'repertoires';
const STORE_CARDS = 'srs_cards';
const STORE_META = 'meta';

export interface AppDataSnapshot {
  repertoires: Repertoire[];
  cards: Record<string, SrsCard>;
  settings: AppSettings;
  activeRepertoireId: string | null;
  solvedEndgames: string[];
  solvedMotifs: string[];
  motifProgress: Record<string, MotifProgress>;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_REPS)) {
        db.createObjectStore(STORE_REPS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_CARDS)) {
        db.createObjectStore(STORE_CARDS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function createStarterRepertoires(): Repertoire[] {
  const italian = createRepertoireFromPgn(
    'Italian Game',
    'white',
    `[Event "Italian Game (1400+ Core)"]
1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 (3... Nf6 4. Ng5 { [%cal Gg5f7] Attack f7 } 4... d5 5. exd5 Na5 (5... Nxd5 6. Nxf7 { Fried Liver } 6... Kxf7 7. Qf3+) 6. Bb5+ c6 7. dxc6 bxc6 8. Be2) 4. c3 Nf6 5. d3 d6 6. O-O O-O 7. Re1 *`
  ).repertoire;

  const caroKann = createRepertoireFromPgn(
    'Caro-Kann Defense',
    'black',
    `[Event "Caro-Kann (1400+ Core)"]
1. e4 c6 2. d4 d5 3. e5 (3. Nc3 dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 6. h4 h6 7. Nf3 Nd7) (3. exd5 cxd5 4. Bd3 Nc6 5. c3 Nf6 6. Bf4 Bg4) 3... Bf5 { [%cal Gf5c2] Get the light-squared bishop out before e6 } 4. Nf3 e6 5. Be2 c5 6. c3 Nc6 *`
  ).repertoire;

  return [italian, caroKann];
}

export async function loadAllData(): Promise<AppDataSnapshot> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_REPS, STORE_CARDS, STORE_META], 'readonly');
    const [reps, cardList, settingsRow, activeRow, initializedRow, solvedRow, motifsRow, motifProgRow] = await Promise.all([
      txPromise<Repertoire[]>(tx.objectStore(STORE_REPS).getAll()),
      txPromise<SrsCard[]>(tx.objectStore(STORE_CARDS).getAll()),
      txPromise<{ key: string; value: AppSettings } | undefined>(
        tx.objectStore(STORE_META).get('settings')
      ),
      txPromise<{ key: string; value: string | null } | undefined>(
        tx.objectStore(STORE_META).get('activeRepertoireId')
      ),
      txPromise<{ key: string; value: boolean } | undefined>(
        tx.objectStore(STORE_META).get('initialized')
      ),
      txPromise<{ key: string; value: string[] } | undefined>(
        tx.objectStore(STORE_META).get('solvedEndgames')
      ),
      txPromise<{ key: string; value: string[] } | undefined>(
        tx.objectStore(STORE_META).get('solvedMotifs')
      ),
      txPromise<{ key: string; value: Record<string, MotifProgress> } | undefined>(
        tx.objectStore(STORE_META).get('motifProgress')
      ),
    ]);
    db.close();

    let repertoires = reps.sort((a, b) => b.updatedAt - a.updatedAt);

    // Seed starter repertoires only on very first launch
    if (!initializedRow?.value && repertoires.length === 0) {
      repertoires = createStarterRepertoires();
      for (const r of repertoires) {
        await saveRepertoire(r);
      }
      await saveMeta('initialized', true);
    }

    const cards: Record<string, SrsCard> = {};
    for (const c of cardList) cards[c.key] = c;

    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      ...(settingsRow?.value ?? {}),
    };

    const activeRepertoireId =
      activeRow?.value && repertoires.some((r) => r.id === activeRow.value)
        ? activeRow.value
        : (repertoires[0]?.id ?? null);

    const solvedEndgames = Array.isArray(solvedRow?.value) ? solvedRow.value : [];
    const solvedMotifs = Array.isArray(motifsRow?.value) ? motifsRow.value : [];
    const motifProgress =
      motifProgRow?.value && typeof motifProgRow.value === 'object' ? motifProgRow.value : {};

    return {
      repertoires,
      cards,
      settings,
      activeRepertoireId,
      solvedEndgames,
      solvedMotifs,
      motifProgress,
    };
  } catch {
    // Fallback if IndexedDB is unavailable
    const starters = createStarterRepertoires();
    return {
      repertoires: starters,
      cards: {},
      settings: { ...DEFAULT_SETTINGS },
      activeRepertoireId: starters[0]?.id ?? null,
      solvedEndgames: [],
      solvedMotifs: [],
      motifProgress: {},
    };
  }
}

export async function saveRepertoire(rep: Repertoire): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_REPS, 'readwrite');
  await txPromise(tx.objectStore(STORE_REPS).put(rep));
  db.close();
}

export async function deleteRepertoireById(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_REPS, STORE_CARDS], 'readwrite');
  await txPromise(tx.objectStore(STORE_REPS).delete(id));
  const allCards = await txPromise<SrsCard[]>(tx.objectStore(STORE_CARDS).getAll());
  for (const c of allCards) {
    if (c.repertoireId === id) {
      tx.objectStore(STORE_CARDS).delete(c.key);
    }
  }
  db.close();
}

export async function saveCard(card: SrsCard): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_CARDS, 'readwrite');
  await txPromise(tx.objectStore(STORE_CARDS).put(card));
  db.close();
}

export async function resetRepertoireCards(repertoireId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_CARDS, 'readwrite');
  const allCards = await txPromise<SrsCard[]>(tx.objectStore(STORE_CARDS).getAll());
  for (const c of allCards) {
    if (c.repertoireId === repertoireId) {
      tx.objectStore(STORE_CARDS).delete(c.key);
    }
  }
  db.close();
}

export async function saveMeta(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_META, 'readwrite');
  await txPromise(tx.objectStore(STORE_META).put({ key, value }));
  db.close();
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await saveMeta('settings', settings);
}

export async function saveActiveRepertoireId(id: string | null): Promise<void> {
  await saveMeta('activeRepertoireId', id);
}

export async function saveSolvedEndgames(ids: string[]): Promise<void> {
  await saveMeta('solvedEndgames', ids);
}

export async function saveSolvedMotifs(ids: string[]): Promise<void> {
  await saveMeta('solvedMotifs', ids);
}

export async function saveMotifProgress(
  progress: Record<string, MotifProgress>
): Promise<void> {
  await saveMeta('motifProgress', progress);
}
