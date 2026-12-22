import { useEffect, useState } from 'react';
import { layoutByBeats, layoutByTaps, parseLyrics, plain } from '../../../core/lyrics.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { barBeatLabel, formatTime } from '../timeline-math.js';
import { allWindows } from '../host-windows.js';

/** Текст из слов проекта: строки — по номеру строки (или по паузам), чтобы его можно было поправить и разложить заново. */
function wordsToText(model: AppModel): string {
  const doc = model.doc!, tc = timeContext(doc);
  const ws = [...doc.words].sort((a, b) => resolveTime(tc, a.t) - resolveTime(tc, b.t));
  const lines: string[][] = [];
  let prevLine: number | undefined, prevEnd = -Infinity;
  for (const w of ws) {
    const s = resolveTime(tc, w.t);
    const newLine = w.line !== undefined ? w.line !== prevLine : s - prevEnd > 1;
    if (!lines.length || newLine) lines.push([]);
    lines[lines.length - 1]!.push(w.text);
    prevLine = w.line; prevEnd = s + w.d;
  }
  return lines.map((l) => l.join(' ')).join('\n');
}

/**
 * Текст песни: вставить, разложить по долям от плейхеда или тапом под музыку.
 * Слова живут в проекте (дорожка «Слова» на таймлайне); слой текста может брать из них строку.
 */
export function LyricsDialog({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const [src, setSrc] = useState(() => wordsToText(model));
  const [step, setStep] = useState(1);
  const [gap, setGap] = useState(1);
  const [tap, setTap] = useState<{ taps: number[]; start: number } | null>(null);
  const words = parseLyrics(src);
  const start = model.time;
  const close = () => { if (model.playing) model.pause(); model.lyricsOpen = false; model.changed(); };
  const apply = (ws: unknown[], why: string) => { if (model.dispatch([{ type: 'set_words', words: ws }], why)) close(); };
  const sameCount = words.length === doc.words.length && doc.words.length > 0;
  const finishTap = (taps: number[]) => {
    setTap(null);
    if (model.playing) model.pause();
    if (!taps.length) return;
    apply(layoutByTaps(words, taps), 'текст тапом');
    if (taps.length < words.length) model.toast(`Разложено ${taps.length} из ${words.length} слов — остальные можно дотапать заново или разложить по долям`);
  };
  // тап: любая клавиша, кроме Esc и пробела, — начало следующего слова
  useEffect(() => {
    if (!tap) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation();
      if (e.repeat) return;
      if (e.key === 'Escape') return finishTap(tap.taps);
      if (e.key === ' ') return;
      const taps = [...tap.taps, Math.round(model.time * 1000) / 1000];
      if (taps.length >= words.length) finishTap(taps); else setTap({ ...tap, taps });
    };
    allWindows.addEventListener('keydown', onKey, true);
    return () => allWindows.removeEventListener('keydown', onKey, true);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  if (tap) {
    const i = tap.taps.length, line = words[i]?.line;
    return (
      <div className="palette-back">
        <div className="palette lyrics tapping" role="dialog" aria-label="Тап текста">
          <p className="quiet small" style={{ margin: 0 }}>Жми любую клавишу на начале каждого слова · Esc — закончить · слово {i + 1} из {words.length}</p>
          <div className="tap-line">{words.filter((w) => w.line === line).map((w, k) => {
            const n = words.indexOf(w);
            return <span key={k} className={n === i ? 'next' : n < i ? 'done' : ''}>{plain(w.text)} </span>;
          })}</div>
          <div className="row"><button onClick={() => finishTap(tap.taps)}>Готово</button><button className="ghost" onClick={() => { setTap(null); model.pause(); }}>Отмена</button></div>
        </div>
      </div>
    );
  }
  return (
    <div className="palette-back" onMouseDown={close}>
      <div className="palette lyrics" role="dialog" aria-label="Текст песни" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') close(); }}>
        <h3 style={{ margin: '0 0 6px' }}>Текст песни</h3>
        <p className="quiet small" style={{ marginTop: 0 }}>Каждая строка — строка клипа. *Слово* в звёздочках — акцент. {words.length ? `${words.length} слов, ${new Set(words.map((w) => w.line)).size} строк.` : ''}</p>
        <textarea aria-label="Текст песни" autoFocus rows={10} value={src} onChange={(e) => setSrc(e.target.value)} placeholder={'Вставь текст сюда.\nСтрока — с новой строки.'} />
        <div className="section">
          <div className="label">По долям — от плейхеда ({formatTime(start)}, {barBeatLabel(doc.grid, start)})</div>
          <div className="row">
            <span className="quiet small">Слово на</span>
            <select aria-label="Шаг слова" value={step} onChange={(e) => setStep(Number(e.target.value))}>
              <option value={0.5}>½ доли</option><option value={1}>1 долю</option><option value={2}>2 доли</option><option value={doc.grid.beatsPerBar}>такт</option>
            </select>
            <span className="quiet small">пауза между строками</span>
            <select aria-label="Пауза между строками" value={gap} onChange={(e) => setGap(Number(e.target.value))}>
              <option value={0}>нет</option><option value={1}>1 доля</option><option value={2}>2 доли</option><option value={doc.grid.beatsPerBar}>такт</option>
            </select>
            <button className="primary" disabled={!words.length} onClick={() => apply(layoutByBeats(words, doc.grid, start, step, gap), 'текст по долям')}>Разложить</button>
          </div>
        </div>
        <div className="section">
          <div className="label">Тапом под музыку</div>
          <div className="row">
            <button disabled={!words.length || !doc.audio.length} title={doc.audio.length ? 'Трек заиграет с плейхеда — жми любую клавишу на начале каждого слова' : 'Сначала добавь трек'}
              onClick={() => { setTap({ taps: [], start }); model.play(); }}>Начать тап с плейхеда</button>
            <span className="quiet small">потом слова можно двигать на дорожке «Слова»</span>
          </div>
        </div>
        <div className="row section" style={{ justifyContent: 'space-between' }}>
          <button className="ghost" disabled={!sameCount} title={sameCount ? 'Время слов не меняется — только написание и акценты' : 'Число слов изменилось — нужно разложить заново'}
            onClick={() => {
              const tc = timeContext(doc), ws = [...doc.words].sort((a, b) => resolveTime(tc, a.t) - resolveTime(tc, b.t));
              apply(ws.map((w, i) => ({ id: w.id, t: w.t, d: w.d, text: words[i]!.text, accent: words[i]!.accent, line: words[i]!.line })), 'правка текста');
            }}>Только поправить слова</button>
          <span className="row">
            {doc.words.length > 0 && <button className="ghost" onClick={() => apply([], 'текст удалён')}>Убрать все слова</button>}
            <button onClick={close}>Закрыть</button>
          </span>
        </div>
      </div>
    </div>
  );
}
