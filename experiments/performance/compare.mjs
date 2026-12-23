#!/usr/bin/env node
/**
 * Сравнить несколько прогонов: node experiments/performance/compare.mjs results/a results/b [...] [--out файл.md]
 * Первый прогон — база, у остальных рядом со значением изменение в процентах. Без зависимостей.
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const at = argv.indexOf('--out');
const out = at >= 0 ? argv.splice(at, 2)[1] : null;
if (argv.length < 2) {
  process.stderr.write('использование: compare.mjs <прогон> <прогон> [...] [--out файл.md]; прогон — папка с report.json или сам файл\n');
  process.exit(2);
}
const runs = argv.map((p) => JSON.parse(readFileSync(statSync(p).isDirectory() ? path.join(p, 'report.json') : p, 'utf8')));
for (const r of runs) if (r.previewVsExport) r.previewVsExportMax = Math.max(...r.previewVsExport.map((x) => x.diff));
const software = (r) => !!r.machine?.software || r.gl === 'swiftshader';
const names = runs.map((r) => `${r.label}${software(r) ? ' (SwiftShader!)' : ''}`);

const lines = ['# Сравнение прогонов', ''];
const warn = [];
const same = (what, pick) => {
  const xs = runs.map((r) => JSON.stringify(pick(r) ?? null));
  if (new Set(xs).size > 1) warn.push(`различается ${what}: ${xs.map((x, i) => `${runs[i].label} = ${x}`).join('; ')}`);
};
same('сценарий (отпечаток)', (r) => r.scenario.fingerprint);
same('профиль', (r) => r.profile);
same('настройки профиля', (r) => r.settings);
same('размер кадра превью', (r) => r.canvas);
same('макет окна', (r) => r.window);
same('подкадры motion blur', (r) => r.mb);
same('видеокарта', (r) => r.machine?.renderer);
same('процессор', (r) => r.machine?.cpu);
same('частота экрана', (r) => r.machine?.displayHz);
for (const r of runs) {
  if (software(r)) warn.push(`${r.label}: программная отрисовка — FPS, задержки, пререндер и экспорт не говорят о Mac/Windows`);
  if (r.machine?.onBattery) warn.push(`${r.label}: замер от батареи`);
  if (r.machine?.translated) warn.push(`${r.label}: эмуляция (Rosetta)`);
  if (r.failures?.length) warn.push(`${r.label}: часть замеров не выполнена (${r.failures.length}): ${r.failures.slice(0, 3).join('; ')}`);
  if (r.core?.ofTarget === false) warn.push(`${r.label}: раздел «Процессор» посчитан не из измеряемой сборки`);
  if (!r.finishedAt) warn.push(`${r.label}: прогон не дошёл до конца`);
}
if (warn.length) lines.push('## Внимание', '', ...warn.map((w) => `- ${w}`), '');

const get = (o, key) => key.split('.').reduce((x, k) => x?.[k], o);
const cell = (v, base, i) => {
  if (v === undefined || v === null) return '—';
  if (i === 0 || typeof v !== 'number' || typeof base !== 'number' || base === 0) return String(v);
  const d = Math.round(((v - base) / Math.abs(base)) * 100);
  return d === 0 ? String(v) : `${v} (${d > 0 ? '+' : ''}${d}%)`;
};
const table = (title, rows) => {
  const body = rows.map(([name, pick]) => [name, runs.map(pick)]).filter(([, xs]) => xs.some((x) => x !== undefined && x !== null));
  if (!body.length) return;
  lines.push(`## ${title}`, '', `| Метрика | ${names.join(' | ')} |`, `|---|${names.map(() => '---').join('|')}|`,
    ...body.map(([name, xs]) => `| ${name} | ${xs.map((x, i) => cell(x, xs[0], i)).join(' | ')} |`), '');
};

const segments = runs[0].scenario.segments;
// замер, во время которого пропадал WebGL-контекст, в сравнение не идёт
const perSegment = (title, key) => table(title, segments.map((s) => [s.title, (r) => (get(r.segments[s.id], key.split('.')[0])?.invalid ? undefined : get(r.segments[s.id], key))]));
perSegment('Воспроизведение: показано кадров/с (больше — лучше)', 'play.presentedFps');
perSegment('Воспроизведение: верных кадров/с (больше — лучше)', 'play.exactFps');
perSegment('Воспроизведение: интервал между кадрами p95, мс', 'play.interval.p95');
perSegment('Seek p50, мс', 'seek.p50');
perSegment('Seek p95, мс', 'seek.p95');
perSegment('Покадрово p95, мс', 'step.p95');
perSegment('Пререндер, мс на кадр', 'prerender.msPerFrame');
perSegment('Экспорт, кадров/с (больше — лучше)', 'export.fps');
perSegment('Пик памяти при воспроизведении, МБ', 'play.peakAppMB');
table('Кадры записи', [['чтений на показанный кадр (проход подряд)', (r) => r.sequenceReads?.perShownFrame]]);

const rows = (title, list) => table(title, list.map(([name, key]) => [name, (r) => get(r, key)]));
rows('Открытие, мс', [['холодное: до окна', 'open.cold.launchMs'], ['холодное: первый верный кадр', 'open.cold.frameMs'], ['тёплое: до окна', 'open.warm.launchMs'], ['тёплое: первый верный кадр', 'open.warm.frameMs']]);
rows('Память после воспроизведения, МБ', [['всё дерево процессов', 'memoryAfterPlay.treeMB'], ['окно', 'memoryAfterPlay.rendererMB'], ['GPU-процесс', 'memoryAfterPlay.gpuMB'], ['JS heap', 'memoryAfterPlay.jsHeapMB'], ['текстуры, пик', 'memoryAfterPlay.texturePeakMB']]);
rows('Пререндер всего клипа', [['кадров в памяти', 'prerenderWhole.cached'], ['кадров нужно', 'prerenderWhole.wanted'], ['МБ', 'prerenderWhole.cacheMB']]);
rows('Долгий прогон', [['кадров/с, первая треть', 'soak.fpsFirstThird'], ['кадров/с, последняя треть', 'soak.fpsLastThird'], ['пик RSS, МБ', 'soak.peakTreeMB'], ['рост, МБ/мин', 'soak.growthMBPerMin.tree'], ['потерь WebGL-контекста', 'soak.contextLost']]);
rows('Открытие проектов в одном окне: рост на одно открытие', [['всё, МБ', 'cycles.growthPerOpen.treeMB'], ['текстуры, МБ', 'cycles.growthPerOpen.textureMB'], ['текстур, шт.', 'cycles.growthPerOpen.textureCount']]);
rows('Потеря WebGL-контекста', [['пререндер: чёрных кадров', 'contextLoss.prerender.black'], ['экспорт: сообщил об успехе', 'contextLoss.export.reportedOk'], ['экспорт: повторённых кадров', 'contextLoss.export.frozen']]);
rows('Целостность после замеров', [['превью против экспорта, худший кадр', 'previewVsExportMax'], ['тот же документ', 'integrity.sameDocument'], ['разница кадров (0…255)', 'integrity.frameDiff']]);
rows('Процессор, мс', [['частицы: шаг p95', 'core.emitters.sim.p95'], ['частицы: шаг max', 'core.emitters.sim.max'], ['разбор TGA p50', 'core.tgaDecode.p50']]);

const md = `${lines.join('\n')}\n`;
if (out) writeFileSync(out, md); else process.stdout.write(md);
