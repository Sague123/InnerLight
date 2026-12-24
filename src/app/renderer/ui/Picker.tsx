import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useHostDocument } from './DockWindows.js';
import { listSpecs, type NodeKind } from '../../../core/registry.js';
import { tileMatches } from './Library.js';
import { allWindows, winOf } from '../host-windows.js';

export interface PickItem { value: string; label: string; group: string; note?: string; words?: string; /** Значок и короткая подпись: такие группы рисуются плиткой. */ glyph?: string; short?: string }

/** Категории эффектов берём из единого реестра типов. */
export const FX_CATEGORY: Record<string, string> = Object.fromEntries(listSpecs('effect').map((s) => [s.type, s.fx!.category]));
const GROUPS: Record<string, Record<string, string>> = {
  effect: FX_CATEGORY,
  module: { spawnRate: 'Рождение', spawnBurst: 'Рождение', shape: 'Рождение', init: 'Рождение', gravity: 'Силы', curl: 'Силы', attract: 'Силы', drag: 'Силы', overLife: 'Вид', render: 'Вид' },
  animator: { reveal: 'Текст', textStagger: 'Текст', textRange: 'Текст', textPulse: 'Текст', textWiggle: 'Текст', textStep: 'Текст' },
  layer: { camera: 'Основа', light: 'Основа', environment: 'Основа', text3d: 'Объекты', text2d: 'Объекты', model: 'Объекты', emitter: 'Объекты', media: 'Объекты', solid: 'Объекты', shape: 'Объекты', lightArcs: 'Объекты', adjustment: 'Обработка' },
};
export const FX_WORDS: Record<string, string> = {
  glow: 'glow свечение ореол', bloom: 'bloom блум сияние', flash: 'flash вспышка белый', blur: 'blur размытие расфокус', zoomBlur: 'zoom radial радиальное движение',
  chromatic: 'chromatic aberration rgb хроматическая', displace: 'displace distortion искажение волны', goo: 'goo liquid жидкость капли', grade: 'grade color цветокор цвет контраст',
  grain: 'grain noise зерно шум плёнка', vignette: 'vignette виньетка края', letterbox: 'letterbox cinema кашетирование полосы кино',
  glitch: 'glitch глитч сбой цифровой datamosh', echo: 'echo trails шлейф эхо копии призрак', mirror: 'mirror kaleidoscope зеркало калейдоскоп симметрия', pixelate: 'pixelate pixel пиксели 8bit мозаика',
  hlaePair: 'hlae cs2 пара чёрный белый black white частицы hud альфа сведение',
  hlaeOcclusion: 'hlae cs2 окклюзия глубина depth z за стеной прятать закрывать occlusion',
  trackMatte: 'track matte матте по слою маска слоя альфа яркость luma alpha matte вырезать по слою',
  differenceMatte: 'difference matte разностное матте чистый фон эталон убрать фон reference clean plate',
  displacementMap: 'displacement map карта смещения слой-карта искажение по картинке displace',
  turbulentDisplace: 'turbulent displace noise distortion турбулентность шум искажение марево heat haze', waveWarp: 'wave warp волна колыхание искажение флаг', ripple: 'ripple shockwave круги волна ударная рябь', bulgePinch: 'bulge pinch линза вздутие сжатие лупа', twirl: 'twirl swirl воронка закрутка вихрь',
  spawnRate: 'rate emit поток спавн', spawnBurst: 'burst вспышки удар', shape: 'shape фигура прямоугольник скруглённый эллипс круг многоугольник звезда линия форма объём текст', init: 'init скорость размер цвет жизнь', gravity: 'gravity гравитация падение',
  curl: 'curl noise турбулентность вихрь шум', attract: 'attract притяжение точка', drag: 'drag сопротивление торможение', overLife: 'life fade затухание размер цвет', render: 'render отрисовка вид точки штрихи',
  reveal: 'reveal появление буквы',
  solid: 'solid плашка заливка цвет фон прямоугольник',
  lightArcs: 'light arcs streaks neon неон свет полоса дуга кольцо луч импульс',
  camera: 'camera камера', light: 'light свет', environment: 'hdri environment окружение фон', text2d: 'text текст 2d надпись титр типографика шрифт', textStagger: 'stagger буквы слова строки появление уход', textRange: 'range диапазон', textPulse: 'pulse удар бит волна', textWiggle: 'wiggle дрожание', textStep: 'step по одному слово', text3d: 'text текст надпись', model: 'model модель gltf glb', media: 'media медиа фото видео gif картинка изображение', emitter: 'particles частицы эмиттер', adjustment: 'adjustment корректирующий',
};

export function itemsOf(kinds: readonly NodeKind[], filter: (type: string) => boolean = () => true, note: (type: string) => string | undefined = () => undefined): PickItem[] {
  return kinds.flatMap((k) => listSpecs(k).filter((s) => filter(s.type)).map((s) => ({ value: s.type, label: s.label, group: GROUPS[k]?.[s.type] ?? 'Другое', words: `${s.type} ${FX_WORDS[s.type] ?? ''}`, ...(note(s.type) ? { note: note(s.type)! } : {}) })));
}

/**
 * Кнопка «+ …» с выпадающим списком: поиск сверху, разбивка по категориям, стрелки и Enter.
 * Заменяет длинные select'ы эффектов, модулей и слоёв.
 */
export function Picker({ label, text, items, onPick, className, align, footer, height = 360 }: {
  label: string; text: string; items: PickItem[]; onPick: (value: string) => void;
  /** Классы кнопки (например, `primary small`). */
  className?: string;
  /** `right` — панель правым краем у кнопки (кнопка у правого края панели). */
  align?: 'right';
  /** Наибольшая высота списка, px (длинные списки — выше стандартных 360). */
  height?: number;
  /** Строка внизу панели (например, «Превью и пресеты…»); получает функцию закрытия. */
  footer?: (close: () => void) => React.ReactNode;
}) {
  const hostDoc = useHostDocument(); // панель может быть в окне на другом мониторе — всплывающее там же
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight?: number }>({ left: 0, top: 0 });
  const box = useRef<HTMLDivElement>(null), pop = useRef<HTMLDivElement>(null);
  /** Список — поверх всего окна (панели с прокруткой его бы обрезали): под кнопкой, а если внизу тесно — над ней. */
  const toggle = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const { innerWidth, innerHeight } = winOf(e.currentTarget as HTMLElement); // окно, где кнопка (может быть окном панели)
    const left = Math.max(8, Math.min(align === 'right' ? r.right - 250 : r.left, innerWidth - 258));
    // высота — не больше свободного места: иначе нижняя строка списка («Превью и пресеты…») уезжает за край окна
    const below = innerHeight - r.bottom - 12, above = r.top - 12;
    setPos(below >= height || below >= above ? { left, top: r.bottom + 4, maxHeight: Math.min(height, below) } : { left, bottom: innerHeight - r.top + 4, maxHeight: Math.min(height, above) });
    setOpen(!open); setHi(0);
  };
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { const t = e.target as Node; if (!box.current?.contains(t) && !pop.current?.contains(t)) setOpen(false); };
    allWindows.addEventListener('mousedown', close);
    return () => allWindows.removeEventListener('mousedown', close);
  }, [open]);
  const shown = items.filter((i) => !q || tileMatches({ name: i.label, mark: i.value, words: i.words ?? '' }, q));
  const groups = [...new Set(shown.map((i) => i.group))];
  const ordered = groups.flatMap((g) => shown.filter((i) => i.group === g));
  const pick = (v: string) => { setOpen(false); setQ(''); onPick(v); };
  return (
    <div className="picker" ref={box}>
      <button className={className} aria-label={label} aria-haspopup="listbox" aria-expanded={open} onClick={toggle}>{text}</button>
      {open && createPortal(
        <div className="picker-pop" role="dialog" aria-label={label} style={pos} ref={pop}>
          <input type="search" autoFocus aria-label={`${label}: поиск`} placeholder="Поиск…" value={q} onChange={(e) => { setQ(e.target.value); setHi(0); }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') setOpen(false);
              if (e.key === 'ArrowDown') { e.preventDefault(); setHi(Math.min(ordered.length - 1, hi + 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setHi(Math.max(0, hi - 1)); }
              if (e.key === 'Enter' && ordered[hi]) pick(ordered[hi]!.value);
            }} />
          <div className="picker-list" role="listbox" aria-label={label}>
            {!ordered.length && <div className="quiet small" style={{ padding: 8 }}>Ничего не нашлось</div>}
            {groups.map((g) => {
              const of = shown.filter((i) => i.group === g), tiles = of.every((i) => i.glyph);
              return (
                <div key={g}>
                  {groups.length > 1 && <div className="label">{g}</div>}
                  <div className={tiles ? 'pick-tiles' : undefined}>
                    {of.map((i) => {
                      const n = ordered.indexOf(i);
                      return (
                        <button key={i.value} data-value={i.value} role="option" aria-selected={n === hi} className={n === hi ? 'hi' : ''} onMouseEnter={() => setHi(n)} onClick={() => pick(i.value)}
                          {...(tiles ? { 'aria-label': i.label, title: i.label } : {})}>
                          {tiles ? <><b aria-hidden="true">{i.glyph}</b><span>{i.short ?? i.label}</span></> : <>{i.label}{i.note && <span className="quiet small"> · {i.note}</span>}</>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          {footer && <div className="picker-foot">{footer(() => setOpen(false))}</div>}
        </div>,
        hostDoc.body,
      )}
    </div>
  );
}
