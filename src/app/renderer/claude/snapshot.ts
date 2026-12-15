/** Кадры и замеры для Claude: отдельный рендер вне вьюпорта (как экспорт, но маленький). */
import * as THREE from 'three';
import { evaluate, visibleShots } from '../../../core/evaluate.js';
import type { ProjectDoc } from '../../../core/schema.js';
import { FrameRenderer } from '../render/frame-renderer.js';

let r: FrameRenderer | null = null;
let canvas: HTMLCanvasElement | null = null;

function renderer(w: number, h: number): FrameRenderer {
  if (!r) { canvas = document.createElement('canvas'); r = new FrameRenderer(canvas); }
  r.setSize(w, h, 1);
  return r;
}

const size = (doc: ProjectDoc, width: number) => {
  const w = Math.max(160, Math.min(1280, Math.round(width / 2) * 2));
  return [w, Math.round((w * doc.comp.h) / doc.comp.w / 2) * 2] as const;
};

/** PNG кадра в момент t (base64 без префикса). */
export function frameBase64(doc: ProjectDoc, t: number, width = 768): string {
  const [w, h] = size(doc, width);
  const fr = renderer(w, h);
  fr.render(evaluate(doc, Math.max(0, Math.min(doc.comp.duration, t))), doc);
  return canvas!.toDataURL('image/png').split(',')[1]!;
}

/** Раскадровка: сетка кадров с подписями времени. */
export function stripBase64(doc: ProjectDoc, from: number, to: number, count: number): { png: string; times: number[] } {
  const n = Math.max(2, Math.min(16, Math.round(count)));
  const cols = n <= 4 ? n : n <= 9 ? 3 : 4, rows = Math.ceil(n / cols);
  const [w, h] = size(doc, 320);
  const sheet = document.createElement('canvas');
  sheet.width = cols * w; sheet.height = rows * h;
  const g = sheet.getContext('2d')!;
  g.fillStyle = '#000'; g.fillRect(0, 0, sheet.width, sheet.height);
  const fr = renderer(w, h);
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = Math.round((from + ((to - from) * i) / (n - 1)) * 1000) / 1000;
    times.push(t);
    fr.render(evaluate(doc, Math.max(0, Math.min(doc.comp.duration, t))), doc);
    const x = (i % cols) * w, y = Math.floor(i / cols) * h;
    g.drawImage(canvas!, x, y, w, h);
    g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(x, y, 64, 18);
    g.fillStyle = '#fff'; g.font = '12px monospace'; g.fillText(`${t.toFixed(2)} с`, x + 4, y + 13);
  }
  return { png: sheet.toDataURL('image/png').split(',')[1]!, times };
}

/** Рамка слоя на экране (0…1, y сверху вниз) в кадре t. */
export function measureLayer(doc: ProjectDoc, t: number, shot: string, layer: string) {
  const [w, h] = size(doc, 640);
  const fr = renderer(w, h);
  const frame = evaluate(doc, t);
  fr.render(frame, doc, { focus: shot });
  if (!visibleShots(frame).some((s) => s.id === shot)) return { error: `в момент ${t} с шот ${shot} не виден (видны: ${visibleShots(frame).map((s) => s.id).join(', ') || '—'})` };
  const obj = fr.objectOf(shot, layer);
  if (!obj || !obj.visible) return { error: 'слой не нарисован в этом кадре (выключен, скрыт или ещё не поддерживается рендером)' };
  const box = new THREE.Box3().setFromObject(obj);
  if (box.isEmpty()) return { error: 'у слоя нет видимой геометрии (например, свет)' };
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0, behind = false;
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    const p = new THREE.Vector3(x, y, z).project(fr.camera);
    if (p.z > 1) behind = true;
    const u = (p.x + 1) / 2, v = (1 - p.y) / 2;
    x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v);
  }
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const pose = fr.lastPose;
  return {
    box: { left: r3(x0), top: r3(y0), right: r3(x1), bottom: r3(y1), width: r3(x1 - x0), height: r3(y1 - y0) },
    insideSafe90: x0 >= 0.05 && y0 >= 0.05 && x1 <= 0.95 && y1 <= 0.95,
    behindCamera: behind,
    camera: pose ? { position: pose.position.map(r3), target: pose.target.map(r3), fov: r3(pose.fov) } : null,
  };
}
