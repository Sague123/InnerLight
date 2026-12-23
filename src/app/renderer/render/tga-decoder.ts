/** Декодирование кадров TGA в отдельных потоках окна: общий маленький пул, поток заводится по первой нужде. */
export interface Decoded { w: number; h: number; data: Uint8Array }

interface Slot { worker: Worker; jobs: Map<number, { resolve: (d: Decoded) => void; reject: (e: Error) => void }> }
const slots: Slot[] = [];
let nextId = 0;
const size = () => Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));

function start(): Slot {
  const slot: Slot = { worker: new Worker(new URL('./tga.worker.ts', import.meta.url), { type: 'module' }), jobs: new Map() };
  slot.worker.onmessage = (e: MessageEvent<{ id: number; error?: string } & Decoded>) => {
    const job = slot.jobs.get(e.data.id);
    slot.jobs.delete(e.data.id);
    if (e.data.error !== undefined) job?.reject(new Error(e.data.error));
    else job?.resolve({ w: e.data.w, h: e.data.h, data: e.data.data });
  };
  // поток умер (например, не хватило памяти) — его задачи с ошибкой, следующему кадру заведётся новый
  slot.worker.onerror = (e) => {
    for (const job of slot.jobs.values()) job.reject(new Error(e.message || 'поток декодирования кадров остановился'));
    slot.worker.terminate();
    slots.splice(slots.indexOf(slot), 1);
  };
  slots.push(slot);
  return slot;
}

export function decodeTgaOffThread(bytes: Uint8Array): Promise<Decoded> {
  let slot = slots.find((s) => !s.jobs.size) ?? (slots.length < size() ? start() : undefined);
  slot ??= slots.reduce((a, b) => (b.jobs.size < a.jobs.size ? b : a));
  const id = ++nextId;
  // передаётся весь буфер: если это кусок чужого буфера — сначала копия
  const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
  return new Promise((resolve, reject) => {
    slot.jobs.set(id, { resolve, reject });
    slot.worker.postMessage({ id, bytes: own }, [own.buffer as ArrayBuffer]);
  });
}
