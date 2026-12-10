import { SOUND_CLIPS, soundClipGain, type SoundEvent } from "./sound-clips";

export interface LocalSoundFile {
  readonly name: string;
  readonly type: string;
  readonly bytes: ArrayBuffer;
}

export interface SoundTuning {
  readonly volume: number;
  readonly file: LocalSoundFile | null;
}

const ENABLED_KEY = "dafung.soundTuning";
const DB_NAME = "dafung-sound-tuning";
const CLIPS = "clips";

export function defaultSoundTuning(event: SoundEvent): SoundTuning {
  return { volume: Math.round(soundClipGain(SOUND_CLIPS[event]) * 100), file: null };
}

function openSoundDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(CLIPS, { keyPath: "event" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error("另一页面占用了音效设置"));
    };
  });
}

function validFile(file: unknown): file is LocalSoundFile {
  return (
    typeof file === "object" &&
    file !== null &&
    "name" in file &&
    typeof file.name === "string" &&
    file.name.length > 0 &&
    "type" in file &&
    typeof file.type === "string" &&
    "bytes" in file &&
    file.bytes instanceof ArrayBuffer &&
    file.bytes.byteLength > 0
  );
}

function validTuning(value: unknown): value is SoundTuning {
  return (
    typeof value === "object" &&
    value !== null &&
    "volume" in value &&
    typeof value.volume === "number" &&
    Number.isInteger(value.volume) &&
    value.volume >= 0 &&
    value.volume <= 100 &&
    "file" in value &&
    (value.file === null || validFile(value.file))
  );
}

/** 只保存本机替换。播放查内存，文件与该音效的音量一起提交。 */
export class SoundTuningStore {
  private entries = new Map<SoundEvent, SoundTuning>();
  private restoring?: Promise<void>;

  get = (event: SoundEvent): SoundTuning | null => this.entries.get(event) ?? null;

  restore(): Promise<void> {
    if (this.restoring !== undefined) return this.restoring;
    this.restoring = this.readSaved();
    void this.restoring.catch(() => {
      this.restoring = undefined;
    });
    return this.restoring;
  }

  private async readSaved(): Promise<void> {
    const configured = localStorage.getItem(ENABLED_KEY);
    if (configured === null) return;
    if (configured !== "1") throw new Error("本机音效设置无效");
    const db = await openSoundDatabase();
    try {
      const rows = await new Promise<unknown[]>((resolve, reject) => {
        const request = db.transaction(CLIPS).objectStore(CLIPS).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const entries = new Map<SoundEvent, SoundTuning>();
      for (const row of rows) {
        if (
          !validTuning(row) ||
          !("event" in row) ||
          typeof row.event !== "string" ||
          !Object.hasOwn(SOUND_CLIPS, row.event)
        ) {
          throw new Error("本机音效设置无效");
        }
        entries.set(row.event as SoundEvent, { volume: row.volume, file: row.file });
      }
      this.entries = entries;
    } finally {
      db.close();
    }
  }

  async save(event: SoundEvent, tuning: SoundTuning | null): Promise<void> {
    if (tuning !== null && !validTuning(tuning)) throw new Error("音效设置无效");
    await this.restore();
    // 先记入口，再提交文件。首次写入中断时，下次仍会检查数据库。
    localStorage.setItem(ENABLED_KEY, "1");
    const db = await openSoundDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(CLIPS, "readwrite");
        const clips = tx.objectStore(CLIPS);
        if (tuning === null) clips.delete(event);
        else clips.put({ event, ...tuning });
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error("音效设置保存中止"));
      });
      if (tuning === null) this.entries.delete(event);
      else this.entries.set(event, tuning);
    } finally {
      db.close();
    }
  }
}
