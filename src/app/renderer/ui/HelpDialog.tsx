import { useState } from 'react';
import { allActions } from '../actions.js';
import type { AppModel } from '../model.js';
import { tileMatches } from './Library.js';

type Os = 'mac' | 'win';

/** Сочетание из настроек (Mod+Shift+Z) — в принятом на системе виде: ⌘⇧Z на Mac, Ctrl+Shift+Z на Windows. */
export function prettyCombo(combo: string, os: Os): string {
  const map: Record<string, [string, string]> = {
    Mod: ['⌘', 'Ctrl'], Alt: ['⌥', 'Alt'], Shift: ['⇧', 'Shift'], Ctrl: ['⌃', 'Ctrl'],
    ArrowLeft: ['←', '←'], ArrowRight: ['→', '→'], ArrowUp: ['↑', '↑'], ArrowDown: ['↓', '↓'],
    Space: ['Пробел', 'Пробел'], Escape: ['Esc', 'Esc'], Enter: ['↩', 'Enter'], Delete: ['⌦', 'Delete'], Backspace: ['⌫', 'Backspace'],
    ЛКМ: ['клик', 'ЛКМ'], ПКМ: ['ПКМ (два пальца / ⌃+клик)', 'ПКМ'], СКМ: ['средняя кнопка', 'СКМ'],
  };
  const parts = combo.split('+').map((p) => map[p]?.[os === 'mac' ? 0 : 1] ?? p);
  return os === 'mac' ? parts.join(parts.some((p) => p.length > 1 && !/^[⌘⌥⇧⌃]$/.test(p)) ? ' ' : '') : parts.join('+');
}

/** Приёмы мышью и трекпадом — то, чего нет в списке действий. */
const GESTURES: { group: string; items: [string[], string][] }[] = [
  { group: 'Общее', items: [
    [['Mod+Z'], 'отменить'], [['Shift+Mod+Z'], 'повторить'], [['F1'], 'эта справка'],
  ] },
  { group: 'Вьюпорт: навигация', items: [
    [['ПКМ'], 'держать — осмотреться (как в Unreal)'],
    [['ПКМ+W', 'ПКМ+A', 'ПКМ+S', 'ПКМ+D'], 'лететь вперёд, влево, назад, вправо'],
    [['ПКМ+Q', 'ПКМ+E'], 'вниз / вверх'],
    [['ПКМ+Shift'], 'лететь быстрее'],
    [['колесо (во время полёта)'], 'скорость полёта'],
    [['Alt+ЛКМ'], 'орбита вокруг точки'],
    [['СКМ', 'Alt+Shift+ЛКМ'], 'сдвинуть вид'],
    [['Alt+ПКМ', 'колесо'], 'ближе / дальше'],
    [['двойной клик'], 'подлететь к объекту (мимо — вся сцена); в виде из камеры — править текст'],
    [['куб осей'], 'клик по оси — смотреть вдоль неё'],
  ] },
  { group: 'Вьюпорт: объекты', items: [
    [['ЛКМ'], 'выбрать объект; тянуть стрелки гизмо — двигать'],
    [['значок'], 'свет, камера, частицы — выбираются по значку'],
    [['P', 'клик по ключу пути'], 'правка пути: ключ и его ручки тянутся гизмо, Alt — разорвать ручки'],
    [['Пилот', 'K'], 'лететь камерой шота; K — ключ позиции и цели'],
  ] },
  { group: 'Выделение', items: [
    [['Shift + клик'], 'диапазон: от первого выбранного до этого (слои в списке, клипы на таймлайне)'],
    [['Ctrl/Cmd + клик'], 'добавить к выделению или убрать; слои, клипы, метки и дорожки можно выделять вместе'],
    [['Mod+A', 'Mod+Shift+I'], 'выделить всё там, где работаешь (слои шота, клипы монтажа, ключи слоя) / инвертировать; Esc — снять'],
    [['⏻ · S · ⧉ · ✕ у выделенного слоя'], 'действуют на все выделенные слои сразу — одной записью истории; Delete удаляет всё выделенное'],
  ] },
  { group: 'Таймлайн', items: [
    [['щипок', 'Mod+колесо'], 'масштаб у курсора'],
    [['два пальца', 'колесо'], 'прокрутка'],
    [['тянуть шот за середину'], 'сдвинуть (через соседа — поменяться местами), вверх-вниз — на другую видеодорожку; Alt — ключи и звук видео остаются'],
    [['тянуть край шота с видео'], 'подрезать: кадры видео и его звук остаются на месте, меняется только видимая часть'],
    [['+ Видеодорожка'], 'новая дорожка сверху: её шоты ложатся поверх нижних, фон у них прозрачный'],
    [['H / S / L у видеодорожки', '▾'], 'скрыть (и в экспорте) / solo (только просмотр) / замок (не менять ни тебе, ни Claude); ▾ — свернуть'],
    [['тянуть край шота'], 'длина; Shift — без снапа к долям'],
    [['Alt + тянуть край шота'], 'растянуть скоростью: весь шот (и видео, и его звук) укладывается в новую длину; процент — на клипе'],
    [['инспектор шота или видео · «Время»'], 'скорость в % (0 — стоп-кадр, минус — назад) или ремап; пресеты: стоп-кадр, реверс, бумеранг, слоумо на дроп'],
    [['клик по дорожке ударов'], 'добавить удар; тянуть — сдвинуть; Alt+клик или ПКМ — удалить'],
    [['двойной клик по слову'], 'править слово; тянуть — сдвинуть; край — длина; Alt+клик — удалить'],
    [['I', 'O'], 'вход / выход отрезка в плейхед: плеер крутит отрезок, экспорт может взять только его; Alt+X — убрать'],
    [['тянуть ручку отрезка на линейке'], 'сдвинуть вход или выход; Shift — без снапа'],
    [['тянуть конец клипа', 'поле «Длина»'], 'длина клипа; короче последнего шота нельзя'],
    [['тянуть аудиоклип'], 'сдвинуть по времени и на другую дорожку; Shift — без снапа'],
    [['тянуть край аудиоклипа'], 'обрезать начало или конец звука'],
    [['кружки сверху аудиоклипа'], 'плавное появление и затухание'],
    [['S при выделенном аудиоклипе'], 'разрезать клип в плейхеде'],
    [['M / S у аудиодорожки'], 'без звука (и в экспорте) / solo (только прослушивание)'],
    [['бросить файл на таймлайн'], 'звук встаёт туда и на дорожку под курсором; фото, GIF, видео — шотом на видеодорожку (занята — на свободную выше или новую)'],
    [['бросить фото или видео во вьюпорт'], 'плоскостью в 3D в шот под плейхедом'],
    [['+ Медиа', 'Mod+Shift+M'], 'фото (PNG, JPG, WebP, HEIC), GIF, видео — ссылкой или копией (настройки проекта); фото — 1 с, видео и GIF — на свою длину, звук видео — связанной дорожкой'],
    [['Файл → Собрать файлы в проект'], 'скопировать все внешние файлы в media/ — проект можно переносить; пропавшие — «Найти файл…»'],
  ] },
  { group: 'Ключи («Сцена»)', items: [
    [['двойной клик по строке параметра'], 'новый ключ со значением кривой'],
    [['клик', 'Shift+клик', 'рамка'], 'выделить, добавить к выделению, выделить рамкой'],
    [['тянуть ключ'], 'сдвинуть выделенные (в graph editor — и по значению)'],
    [['Alt+тянуть крайний'], 'растянуть / сжать группу во времени'],
    [['ручка в graph editor'], 'форма кривой; Alt — разорвать с парной'],
    [['◆ ● ■'], 'форма ключа: линейный, с кривой, ступенька'],
  ] },
];

/** Справка: управление мышью и трекпадом, все горячие клавиши. Клавиши — под систему, можно посмотреть вторую. */
export function HelpDialog({ model }: { model: AppModel }) {
  const [os, setOs] = useState<Os>(window.innerlight.platform === 'darwin' ? 'mac' : 'win');
  const [q, setQ] = useState('');
  const close = () => { model.helpOpen = false; model.changed(); };
  const match = (keys: string[], text: string) => !q || tileMatches({ name: text, mark: keys.join(' '), words: keys.map((k) => prettyCombo(k, os)).join(' ') }, q);
  const groups = new Map<string, { keys: string[]; label: string }[]>();
  for (const a of allActions()) {
    if (!a.keys.length) continue;
    const g = groups.get(a.group) ?? [];
    g.push({ keys: a.keys, label: a.label });
    groups.set(a.group, g);
  }
  const Keys = ({ keys }: { keys: string[] }) => <span className="keys">{keys.map((k, i) => <kbd key={i}>{prettyCombo(k, os)}</kbd>)}</span>;
  return (
    <div className="palette-back" onMouseDown={close}>
      <div className="palette help" role="dialog" aria-label="Справка" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') close(); }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Справка: управление</h3>
          <span className="chips" role="group" aria-label="Система" style={{ margin: 0 }}>
            <button className={os === 'mac' ? 'on' : ''} aria-pressed={os === 'mac'} onClick={() => setOs('mac')}>macOS</button>
            <button className={os === 'win' ? 'on' : ''} aria-pressed={os === 'win'} onClick={() => setOs('win')}>Windows</button>
          </span>
        </div>
        <input type="search" autoFocus className="search" aria-label="Поиск по справке" placeholder="Поиск: ключ, полёт, масштаб, копировать…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="help-body">
          <p className="quiet small">{os === 'mac'
            ? 'На трекпаде: правая кнопка — клик двумя пальцами или ⌃+клик; средней кнопки нет — сдвиг вида ⌥⇧+клик.'
            : 'Mod в подсказках программы — это Ctrl. Средняя кнопка мыши — сдвиг вида.'}</p>
          {GESTURES.map((g) => {
            const items = g.items.filter(([k, t]) => match(k, t));
            if (!items.length) return null;
            return (
              <section key={g.group}>
                <h4>{g.group}</h4>
                {items.map(([k, t], i) => <div key={i} className="help-row"><Keys keys={k} /><span>{t}</span></div>)}
              </section>
            );
          })}
          {[...groups].map(([g, items]) => {
            const shown = items.filter((it) => match(it.keys, it.label));
            if (!shown.length) return null;
            return (
              <section key={g}>
                <h4>Клавиши · {g}</h4>
                {shown.map((it, i) => <div key={i} className="help-row"><Keys keys={it.keys} /><span>{it.label}</span></div>)}
              </section>
            );
          })}
          <p className="quiet small">Любое действие можно найти по названию в палитре: <kbd>{prettyCombo('Mod+K', os)}</kbd>.</p>
        </div>
      </div>
    </div>
  );
}
