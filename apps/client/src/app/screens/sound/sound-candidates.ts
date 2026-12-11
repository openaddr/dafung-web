import type { SoundEvent } from "@app/fx/sound-clips";

interface SoundFile {
  readonly name: string;
  readonly type: string;
  readonly bytes: ArrayBuffer;
}

export interface LocalSoundCandidate extends SoundFile {
  readonly id: number;
}

const DB_NAME = "dafung-sound-tuning";
const CANDIDATES = "candidates";
const AUDIO_FILES = /\.(?:aac|flac|m4a|mp3|ogg|opus|wav)$/i;
const pendingChanges = new Map<SoundEvent, Promise<LocalSoundCandidate[]>>();

function openSoundDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = ({ oldVersion }) => {
      const candidates = request.result.createObjectStore(CANDIDATES, {
        keyPath: "id",
        autoIncrement: true,
      });
      candidates.createIndex("event", "event");
      if (oldVersion === 1) {
        const saved = request.transaction!.objectStore("clips").getAll();
        saved.onsuccess = () => {
          const previous = saved.result as { event: SoundEvent; file: SoundFile | null }[];
          for (const { event, file } of previous) {
            if (file !== null) candidates.add({ event, ...file });
          }
        };
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error("另一页面占用了本机音频"));
    };
  });
}

async function readCandidates(
  event: SoundEvent,
  edit?: (store: IDBObjectStore) => void,
): Promise<LocalSoundCandidate[]> {
  const db = await openSoundDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(CANDIDATES, edit === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore(CANDIDATES);
      tx.onabort = () => reject(tx.error ?? new Error("本机音频操作中止"));
      try {
        edit?.(store);
      } catch (error) {
        tx.abort();
        reject(error);
        return;
      }
      const entries = store.index("event").getAll(event);
      tx.oncomplete = () => resolve(entries.result as LocalSoundCandidate[]);
    });
  } finally {
    db.close();
  }
}

export function loadSoundCandidates(event: SoundEvent): Promise<LocalSoundCandidate[]> {
  return pendingChanges.get(event) ?? readCandidates(event);
}

function changeCandidates(
  event: SoundEvent,
  update: () => Promise<LocalSoundCandidate[]>,
): Promise<LocalSoundCandidate[]> {
  // 关窗再打开同一条时，等在途文件入库后再显示清单。
  const pending = pendingChanges.get(event);
  const next = pending === undefined ? update() : pending.then(update, update);
  pendingChanges.set(event, next);
  const clear = () => {
    if (pendingChanges.get(event) === next) pendingChanges.delete(event);
  };
  void next.then(clear, clear);
  return next;
}

export function addSoundCandidates(
  event: SoundEvent,
  files: readonly File[],
): Promise<LocalSoundCandidate[]> {
  return changeCandidates(event, async () => {
    for (const file of files) {
      if (file.size === 0 || (!file.type.startsWith("audio/") && !AUDIO_FILES.test(file.name))) {
        throw new Error("无法添加音频「" + file.name + "」。");
      }
    }
    const entries = await Promise.all(
      files.map(async (file) => ({
        event,
        name: file.name,
        type: file.type,
        bytes: await file.arrayBuffer(),
      })),
    );
    return readCandidates(event, (store) => {
      for (const entry of entries) store.add(entry);
    });
  });
}

export function removeSoundCandidate(
  event: SoundEvent,
  id: number,
): Promise<LocalSoundCandidate[]> {
  return changeCandidates(event, () => readCandidates(event, (store) => store.delete(id)));
}
