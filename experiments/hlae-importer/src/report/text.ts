/** Текстовый отчёт для CLI: таблица проходов, дерево слоёв прекомпа, камера, предупреждения. */
import type { Issue } from '../core/issues.ts';
import type { CameraSummary } from '../core/summary.ts';
import { ROLE_LABELS, type ImportPlan, type LayerPlan, type TakePlan } from '../core/types.ts';

const pad = (s: string, w: number) => s + ' '.repeat(Math.max(0, w - [...s].length));
const cut = (s: string, w: number) => ([...s].length > w ? [...s].slice(0, w - 1).join('') + '…' : s);

export function table(head: string[], rows: string[][], max = 48): string {
  const w = head.map((h, i) => Math.min(max, Math.max([...h].length, ...rows.map((r) => [...(r[i] ?? '')].length))));
  const line = (r: string[]) => r.map((c, i) => pad(cut(c, w[i]!), w[i]!)).join('  ').trimEnd();
  return [line(head), w.map((x) => '─'.repeat(x)).join('  '), ...rows.map(line)].join('\n');
}

const fmtFps = (f: number | null) => (f == null ? '—' : Number.isInteger(f) ? String(f) : f.toFixed(3));
const sec = (s: number | null) => (s == null ? '—' : `${s.toFixed(3)} с`);

export function passTable(t: TakePlan): string {
  const rows = t.passes.map((p) => {
    const s = t.sources.find((x) => x.id === p.source)!;
    const warn = t.issues.filter((i) => i.where === s.rel && i.level !== 'info').length;
    const dur = s.fps && s.frameCount ? s.frameCount / s.fps : s.duration;
    return [
      p.name, `${ROLE_LABELS[p.role]}${p.roleSource === 'manual' ? ' ✎' : p.confidence < 0.65 ? ' ?' : ''}`,
      s.kind === 'sequence' ? `кадры .${s.format}` : `видео .${s.format}`, s.codec ?? '—', s.w ? `${s.w}×${s.h}${s.alpha ? '+α' : ''}` : '—',
      `${fmtFps(s.fps)}${s.fpsSource && s.fpsSource !== 'container' ? '*' : ''}`, s.frameCount != null ? String(s.frameCount) : '—', sec(dur ?? null),
      s.missing.length ? String(s.missing.length) : '', warn ? `⚠ ${warn}` : '',
    ];
  });
  if (t.camera) rows.push([t.camera.source.split('/').pop()!, 'Камера', `.cam v${t.camera.version}`, t.camera.fovMode, '', fmtFps(t.camera.fps), String(t.camera.frameCount), sec(t.camera.frameCount / t.camera.fps), t.camera.missing.length ? String(t.camera.missing.length) : '', '']);
  for (const id of t.audio) { const a = t.sources.find((s) => s.id === id)!; rows.push([a.rel, 'Звук', `.${a.format}`, a.audio ? `${a.audio.sampleRate} Гц` : '—', '', '', '', sec(a.duration), '', a.issues.length ? `⚠ ${a.issues.length}` : '']); }
  return table(['Проход', 'Роль', 'Тип', 'Кодек', 'Размер', 'FPS', 'Кадры', 'Длит.', 'Пропуски', 'Замечания'], rows);
}

const icon: Record<LayerPlan['kind'], string> = { camera: '🎥', media: '▣', solid: '■', 'insert-slot': '▸', 'fx-combine': '✦', audio: '♪', 'null-group': '◇' };

export function layerTree(t: TakePlan): string {
  const pc = t.precomp;
  const head = `${pc.name} — 3D-прекомпозиция ${pc.w}×${pc.h}, ${pc.fps} fps; источник ${fmtFps(pc.sourceFps)} fps, ${t.clock.frameCount} кадров, ${pc.duration.toFixed(3)} с`;
  const lines = pc.layers.map((l, i) => {
    const last = i === pc.layers.length - 1;
    const flags = [l.visible ? '' : 'скрыт', l.data ? 'данные' : '', l.blend !== 'normal' ? l.blend : '', l.fx ? `нужен FX ${l.fx}` : ''].filter(Boolean).join(', ');
    const sub = l.inputs.length ? `\n${last ? '   ' : '│  '}   из: ${l.inputs.join(' + ')}` : '';
    return `${last ? '└─' : '├─'} ${icon[l.kind]} ${l.name}${flags ? `  [${flags}]` : ''}${l.note ? `  — ${l.note}` : ''}${sub}`;
  });
  const tail = [`Сведение (снизу вверх): ${pc.formula}`];
  if (pc.fullFrameSpeed) tail.push(`Каждый кадр композиции — новый снятый кадр при скорости ≤ ${(pc.fullFrameSpeed * 100).toFixed(1)} % (${pc.fps}/${fmtFps(pc.sourceFps)})`);
  if (pc.requiresFx.length) tail.push(`Нужны эффекты из ветки FX: ${pc.requiresFx.join(', ')}`);
  tail.push(syncText(t));
  return [head, ...lines, '', ...tail].join('\n');
}

const PHASE: Record<string, string> = { start: 'начало', center: 'середина', end: 'конец' };

/** Как потоки привязаны к показанному кадру. */
export function syncText(t: TakePlan): string {
  const y = t.precomp.sync;
  if (!y.display) return 'Синхронизация: ведущего прохода нет — все потоки берут кадр по времени take';
  const name = t.passes.find((p) => p.id === y.display)?.name ?? y.display;
  const head = `Синхронизация: по показанному кадру «${name}» ${fmtFps(y.displayFps)} fps`;
  if (!y.finer.length) return `${head}; остальные потоки той же частоты или реже — кадр по времени`;
  const fin = y.finer.map((f) => `${f.id === 'camera' ? 'камера' : t.passes.find((p) => p.id === f.id)?.name ?? f.id} ×${+f.perDisplayFrame.toFixed(3)}`).join(', ');
  return `${head}; на его кадр — один кадр потоков ${fin}, фаза: ${PHASE[y.phase]}${y.phaseSource === 'default' ? ' (не подтверждена ⚠)' : ' (задана)'}`;
}

export function cameraText(t: TakePlan, s: CameraSummary | null): string {
  const c = t.camera;
  if (!c) return 'Камера: нет (.cam не найден или с ошибками) — прекомп будет без 3D-камеры';
  const v = (x: number[]) => `(${x.map((n) => n.toFixed(2)).join(', ')})`;
  const out = [
    `Камера: ${c.source}  v${c.version}, FOV в файле — ${c.fovMode === 'horizontal' ? 'горизонтальный' : 'FOV движка 4:3'}, ${fmtFps(c.fps)} fps${c.nominalFps ? ` (≈${c.nominalFps})` : ''}, игровое время старта ${c.gameTime0.toFixed(3)} с`,
    `  Соотношение сторон ${c.aspect.toFixed(4)} — ${c.aspectSource}; 1 юнит = ${c.world.metersPerUnit} м, начало координат Source ${v(c.world.origin)}`,
  ];
  if (c.first) out.push(`  Кадр 0 в сцене: позиция ${v(c.first.position)} м, цель ${v(c.first.layer.target)}, крен ${c.first.layer.roll.toFixed(2)}°, FOV верт. ${c.first.fov.toFixed(2)}°`);
  if (s) {
    out.push(`  Путь ${s.length.toFixed(2)} м за ${s.frames} кадров; FOV гор. ${s.hfov.min.toFixed(2)}…${s.hfov.max.toFixed(2)}° → верт. ${s.fov.min.toFixed(2)}…${s.fov.max.toFixed(2)}°`);
    out.push(`  Наибольший шаг за кадр ${s.maxStep.meters.toFixed(3)} м (кадр ${s.maxStep.frame})`);
    out.push(topDown(s));
  }
  return out.join('\n');
}

/** Путь камеры сверху символами (X вправо, −Z вверх = «вперёд» сцены). */
export function topDown(s: CameraSummary, w = 56, h = 14): string {
  const xs = s.path.map((p) => p[0]), zs = s.path.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const sx = (w - 1) / Math.max(x1 - x0, 1e-6), sz = (h - 1) / Math.max(z1 - z0, 1e-6), k = Math.min(sx, sz);
  const grid = Array.from({ length: h }, () => Array(w).fill(' '));
  s.path.forEach(([x, z], i) => {
    const c = Math.round((x - x0) * k), r = Math.round((z - z0) * k);
    if (grid[r]?.[c] !== undefined) grid[r]![c] = i === 0 ? 'S' : i === s.path.length - 1 ? 'E' : '·';
  });
  return ['  Сверху (S — начало, E — конец):', ...grid.map((r) => `  │${r.join('')}`)].join('\n');
}

export function issuesText(xs: readonly Issue[], verbose = false): string {
  const shown = xs.filter((i) => verbose || i.level !== 'info');
  if (!shown.length) return 'Предупреждений нет';
  const mark = { error: '✖', warning: '⚠', info: 'ℹ' } as const;
  return shown.map((i) => `${mark[i.level]} [${i.code}] ${i.message}${i.where ? `  (${i.where})` : ''}`).join('\n');
}

export function planText(plan: ImportPlan, cams: Record<string, CameraSummary | null> = {}, verbose = false): string {
  const out: string[] = [`Импорт → HLAE Take: ${plan.root}`, `Найдено take: ${plan.takes.length}`];
  if (plan.issues.length) out.push(issuesText(plan.issues, verbose));
  for (const t of plan.takes) {
    out.push('', `══ Take «${t.name}» (${t.layout}) ══`, passTable(t), '', layerTree(t), '', cameraText(t, cams[t.id] ?? null), '', 'Предупреждения:', issuesText(t.issues, verbose));
    if (t.proxies.length) out.push('', `Прокси рекомендованы: ${t.proxies.map((p) => `${p.source.split('/').slice(1).join('/')} (${p.reason})`).join('; ')}`);
  }
  return out.join('\n');
}
