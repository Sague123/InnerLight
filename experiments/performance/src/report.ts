/** summary.md из report.json: только измеренное, без выводов. Выводы — в REPORT.md. */

const v = (x: unknown, unit = '') => (x === undefined || x === null ? '—' : `${x}${unit}`);
const table = (head: string[], rows: unknown[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map((c) => v(c)).join(' | ')} |`)].join('\n');

export function markdown(r: any): string {
  const m = r.machine, out: string[] = [`# Замер «${r.label}» (профиль ${r.profile})`, ''];
  if (m?.software || r.gl === 'swiftshader') {
    out.push('> **ПРОГРАММНАЯ ОТРИСОВКА — аппаратного GPU нет.** FPS, задержки кадра, время пререндера и экспорта здесь **не являются производительностью Mac или Windows**. Годятся только: замеры процессора (раздел «Процессор»), объёмы памяти текстур и кешей (по запросам выделения), количество чтений с диска, проверка, что стенд и сценарий работают.', '');
  }
  if (m) {
    out.push(table(['Что', 'Значение'], [
      ['Система', `${m.osRelease}, ${m.platform}/${m.arch}${m.translated ? ' (ЭМУЛЯЦИЯ Rosetta!)' : ''}`],
      ['Процессор', `${m.cpu}, ${m.cores} ядер, ${m.ramGB} ГБ`],
      ['Отрисовка', m.renderer], ['webgl2 / gpu_compositing', `${m.features.webgl2 ?? m.features.webgl} / ${m.features.gpu_compositing}`],
      ['Electron / Chromium', `${m.electron} / ${m.chrome}`], ['Приложение', `${m.appVersion}${r.target.commit ? ` (${r.target.commit}${r.target.dirty ? ', с незакоммиченными правками' : ''})` : ''}${r.target.exe ? `, установленное (app.asar ${v(r.target.asar)})` : ', из checkout'}`],
      ['Частота экрана', v(m.displayHz, ' Гц')], ['От батареи', m.onBattery === null ? 'неизвестно' : m.onBattery ? 'ДА — повторить от сети' : 'нет'],
      ['Кадр превью', r.canvas ? `${r.canvas.w}×${r.canvas.h}` : '—'], ['Отпечаток сценария', `${r.scenario.fingerprint} (v${r.scenario.version}), клип ${r.scenario.duration} с`],
    ]), '');
  }
  if (r.failures?.length) out.push('## Не получилось', '', ...r.failures.map((f: string) => `- ${f}`), '');
  const segs = r.scenario.segments as { id: string; title: string }[];
  // ⚠ — во время замера пропадал WebGL-контекст: числам строки верить нельзя
  const name = (title: string, x: any) => (x?.invalid ? `⚠ недействительно: ${title}` : title);
  const rows = (key: string, pick: (x: any) => unknown[]) => segs.filter((s) => r.segments[s.id]?.[key]).map((s) => [name(s.title, r.segments[s.id][key]), ...pick(r.segments[s.id][key])]);
  const section = (title: string, head: string[], body: unknown[][], note = '') => { if (body.length) out.push(`## ${title}`, '', ...(note ? [note, ''] : []), table(head, body), ''); };

  const playHead = ['Отрезок', 'показано кадров/с', 'из них верных/с', 'пропущено %', 'неверная картинка %', 'интервал p50 мс', 'p95 мс', 'самая долгая мс', 'CPU кадра p50/p95 мс', 'Play мс'];
  const playRow = (x: any) => [x.presentedFps, x.exactFps, x.droppedPct, x.stalePct, x.interval.p50, x.interval.p95, x.longestMs, `${x.cpu.p50} / ${x.cpu.p95}`, x.playCallMs];
  section('Воспроизведение (превью «Полное»)', playHead, [...rows('play', playRow), ...(r.playWholeAuto ? [[`Весь клип, «Авто» (масштаб в конце ${r.playWholeAuto.previewScale})`, ...playRow(r.playWholeAuto)]] : [])],
    'Кадр «показан», если цикл превью его нарисовал; «верный» — видео и кадры записи в нём того самого момента. Это частота отрисовки в приложении, а не замер самого экрана.');
  section('Нагрузка при воспроизведении', ['Отрезок', 'загрузка в текстуры МБ/с', 'чтений кадров записи', 'чтений одновременно (пик)', 'МБ прочитано', 'чтение p. мс', 'пик памяти МБ: всё', 'окно', 'main', 'декодеров', 'кэш видео МБ', 'кэш записи МБ'],
    rows('play', (x) => [x.textureUploadMBps, x.seqReads, x.seqMaxInFlight, x.seqReadMB, x.seqReadAvgMs, x.peakAppMB, x.peakRendererMB, x.peakMainMB, x.decoders, x.videoCacheMB, x.seqCacheMB]));
  if (r.sequenceReads) { const x = r.sequenceReads; out.push(`Проход по ${x.shown} кадрам записи подряд (установившийся режим): **${x.reads} чтений с диска, ${x.perShownFrame} на показанный кадр**, ${x.readMB} МБ. От скорости машины не зависит.`, ''); }
  section('Задержка кадра: seek и покадрово', ['Отрезок', 'seek p50 мс', 'seek p95 мс', 'seek max', 'не дождались', 'шаг p50 мс', 'шаг p95 мс'],
    segs.filter((s) => r.segments[s.id]?.seek).map((s) => { const a = r.segments[s.id].seek, b = r.segments[s.id].step; return [name(s.title, a), a.p50, a.p95, a.max, a.timeouts, b?.p50, b?.p95]; }));
  section('Пререндер', ['Отрезок', 'время мс', 'кадров / нужно', 'мс на кадр', 'память кадров МБ', 'пик RSS МБ', 'после него показано/с', 'пропущено %'],
    segs.filter((s) => r.segments[s.id]?.prerender).map((s) => { const x = r.segments[s.id].prerender, pl = r.segments[s.id].playPrerendered; return [name(s.title, x), x.ms, `${x.cached} / ${x.wanted}${x.stoppedByBudget ? ' (бюджет!)' : ''}${x.timedOut ? ' (таймаут)' : ''}`, x.msPerFrame, x.cacheMB, x.peakTreeMB, pl?.presentedFps, pl?.droppedPct]; }));
  if (r.prerenderWhole) { const x = r.prerenderWhole; out.push(`${x.invalid ? '⚠ недействительно. ' : ''}Весь клип: в память влезло **${x.cached} из ${x.wanted}** кадров (${x.cacheMB} МБ)${x.stoppedByBudget ? ' — остановлен бюджетом памяти' : x.timedOut ? ' — остановлен по таймауту стенда' : ''}.`, ''); }
  section('Экспорт MP4', ['Отрезок', 'всего мс', 'старт мс', 'кадров/с', 'кадр p50 мс', 'p95 мс', 'readPixels мс', 'пик RSS МБ', 'FFmpeg МБ', 'кадры и звук'],
    rows('export', (x) => [x.ms, x.startupMs, x.fps, x.perFrame.p50, x.perFrame.p95, x.readPixelsMsPerRead, x.peakTreeMB, x.peakFfmpegMB, `${x.frames}/${x.expected}${x.framesOk && x.hasAudio ? ' ✓' : ' ✗'}`]));

  const mems = [['после открытия', r.memoryIdle], ['после воспроизведения', r.memoryAfterPlay]].filter(([, x]) => x);
  section('Память', ['Когда', 'всё дерево МБ', 'окно МБ', 'GPU-процесс МБ', 'main МБ', 'JS heap МБ', 'текстуры МБ (пик)', 'буферы МБ (пик)'],
    mems.map(([n, x]: any) => [n, x.treeMB, x.rendererMB, x.gpuMB, x.mainMB, x.jsHeapMB, `${x.textureMB} (${x.texturePeakMB})`, `${x.renderbufferMB} (${x.renderbufferPeakMB})`]),
    'RSS процессов складывается вместе с общими страницами (завышение). Текстуры и буферы — сколько приложение запросило у WebGL, а не занятая видеопамять.');
  if (r.soak) {
    const g = r.soak.growthMBPerMin;
    out.push('## Долгий прогон', '', ...(r.soak.invalid ? ['⚠ **Недействительно**: по ходу прогона пропадал WebGL-контекст.', ''] : []), `${r.soak.minutes} мин, кругов ${r.soak.loops}, прыжков ${r.soak.seeks}. Кадров/с: первая треть ${r.soak.fpsFirstThird}, последняя ${r.soak.fpsLastThird}. Пик RSS ${r.soak.peakTreeMB} МБ. Потерь WebGL-контекста: ${r.soak.contextLost}${r.soak.lostLog?.length ? ` (${r.soak.lostLog.join('; ')})` : ''}.`,
      `Рост, МБ/мин (без первой пятой): всего ${g.tree}, окно ${g.renderer}, GPU-процесс ${g.gpu}, текстуры ${g.textures}, JS heap ${g.jsHeap}. Короткий прогон (< 5 мин) не доказывает ни роста, ни замедления: в окна замера попадают разные отрезки клипа.`, '');
  }
  if (r.cycles) {
    const g = r.cycles.growthPerOpen;
    out.push('## Открытие другого проекта в том же окне', '', table(['№', 'мс', 'всё МБ', 'окно МБ', 'JS heap МБ', 'текстуры МБ', 'текстур'], r.cycles.runs.map((x: any) => [x.i + 1, x.ms, x.treeMB, x.rendererMB, x.jsHeapMB, x.textureMB, x.textureCount])), '',
      `Рост на одно открытие: всё ${g.treeMB} МБ, окно ${g.rendererMB} МБ, текстуры ${g.textureMB} МБ (${g.textureCount} шт.), JS heap ${g.jsHeapMB} МБ.`, '');
  }
  if (r.open) {
    out.push('## Открытие проекта', '', table(['Как', 'до окна мс', 'медиа готовы мс', 'первый верный кадр мс', 'ошибки'], [
      ...['cold', 'warm'].filter((k) => r.open[k]).map((k) => [k === 'cold' ? 'холодное (без cache/)' : 'тёплое', r.open[k].launchMs, r.open[k].mediaMs, r.open[k].frameMs, r.open[k].errors.length]),
      ...(r.reopen ?? []).map((x: any) => [`перезапуск ${x.i + 1}: документ ${x.sameDocument === false ? 'ДРУГОЙ' : 'тот же'}, разница кадров ${v(x.frameDiff)}`, x.launchMs, x.mediaMs, x.frameMs, x.errors.length]),
    ]), '');
  }
  if (r.integrity) out.push(`После всех замеров: документ ${r.integrity.sameDocument ? 'тот же' : '**изменился**'}, наибольшая средняя разница контрольных кадров ${r.integrity.frameDiff} из 255.`, '');
  if (r.previewVsExport) out.push(`Превью против экспорта (средняя разница кадра, 0…255; до ~4 — это разные фильтры уменьшения кадра): ${r.previewVsExport.map((x: any) => `t=${x.t} с — **${x.diff}**`).join(', ')}.`, '');
  if (r.contextLoss) {
    const x = r.contextLoss.prerender, e = r.contextLoss.export;
    out.push('## Потеря WebGL-контекста (принудительная)', '',
      `- Пререндер без контекста: в памяти ${x.cached} из ${x.wanted} кадров, из них чёрных после восстановления **${x.black}**; сообщений человеку: ${x.messages.length ? x.messages.join('; ') : 'нет'}. После очистки кеша превью ${x.afterClearingCache > 2 ? 'снова рисует' : '**не рисует**'}.`,
      `- Экспорт с потерей контекста на кадре ~${e.lostAtFrame} из ${e.total}${e.contextFound ? '' : ' (контекст окна экспорта не найден — проверка не состоялась)'}: ${e.reportedOk ? `**сообщил об успехе**, кадров ${e.frames}, из них повторов предыдущего **${e.frozen}**` : `остановился с ошибкой: ${e.error}`}.`, '');
  }
  if (r.core) {
    out.push('## Процессор (без окна и видеокарты)', '',
      ...(r.core.ofTarget === false ? [`> Посчитано из исходников стенда (${v(r.core.source)}), а **не** из измеряемой сборки: сравнивать сборки по этому разделу нельзя.`, ''] : []), table(['Отрезок', 'evaluate p50 мс', 'p95 мс', 'max мс'], segs.filter((s) => r.core.segments[s.id]).map((s) => { const x = r.core.segments[s.id].evaluate; return [s.title, x.p50, x.p95, x.max]; })), '',
      `Эмиттеры отрезка «Частицы»: шаг симуляции p50 ${r.core.emitters.sim.p50} мс, p95 ${r.core.emitters.sim.p95} мс, max ${r.core.emitters.sim.max} мс, живых до ${r.core.emitters.liveMax}.`,
      `Кадр TGA ${r.core.tgaMB} МБ: разбор p50 ${r.core.tgaDecode.p50} мс, переворот строк p50 ${r.core.tgaFlip.p50} мс.`,
      ...(r.core.varispeed as any[]).map((x) => `Звук «как пластинка» (${x.clip}): ${x.seconds} с звука считаются ${x.ms} мс в главном потоке.`), '');
  }
  if (r.errors?.length) out.push('## Ошибки окна', '', ...r.errors.slice(0, 20).map((e: string) => `- ${e}`), '');
  return `${out.join('\n')}\n`;
}
