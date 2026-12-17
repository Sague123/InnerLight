import { describe, expect, it } from 'vitest';
import { AXIS_COLORS, CURVE_COLORS, curveColor, dragTarget, fitRange, fitSpan, GRAB_RADIUS, graphPaths, inSpan, KEY_TYPES, niceTicks, parseTime, pickPoint, tickLabel, zoomRange } from '../src/app/renderer/graph-math.js';
import { snapTime, ZOOM_MAX, ZOOM_MIN } from '../src/app/renderer/timeline-math.js';

describe('graph editor: какие кривые показывать', () => {
  it('идёт за выделением: кривые параметров выделенных ключей, без повторов, в порядке выделения', () => {
    const sel = [{ path: 'scale' }, { path: 'text' }, { path: 'scale' }];
    expect(graphPaths(sel, [], 'velocity')).toEqual(['scale', 'text']);
  });
  it('выделение снято — последние показанные кривые остаются; без них — graphPath', () => {
    expect(graphPaths([], ['scale', 'text'], 'text')).toEqual(['scale', 'text']);
    expect(graphPaths([], ['scale', 'text'], 'other')).toEqual(['other']); // параметр выбран из меню — запомненное устарело
    expect(graphPaths([], [], 'x')).toEqual(['x']);
    expect(graphPaths([], [], null)).toEqual([]);
  });
  it('цвета: у одного вектора — оси, у одного числа — светлая, у нескольких параметров — по кругу палитры', () => {
    expect(curveColor(1, 1, 3)).toBe(AXIS_COLORS[1]);
    expect(curveColor(0, 1, 1)).toBe('#E6E7EA');
    expect(curveColor(CURVE_COLORS.length + 2, 2, 1)).toBe(CURVE_COLORS[2]);
  });
});

describe('graph editor: границы шота', () => {
  it('ключи на границе видны, за границей — нет (скрыты подрезкой, а не удалены)', () => {
    const span = [1, 7] as const;
    expect(inSpan(1, span)).toBe(true);
    expect(inSpan(7, span)).toBe(true);
    expect(inSpan(0.99, span)).toBe(false);
    expect(inSpan(7.01, span)).toBe(false);
    // край расширили — тот же ключ снова виден
    expect(inSpan(7.01, [1, 8])).toBe(true);
  });
  it('«Показать весь шот» кладёт оба края в окно и не выходит за пределы масштаба', () => {
    const w = 900, span = [1, 7] as const, f = fitSpan(span, w);
    expect(f.zoom).toBeGreaterThanOrEqual(ZOOM_MIN);
    expect(f.zoom).toBeLessThanOrEqual(ZOOM_MAX);
    expect(span[0] * f.zoom - f.scrollLeft).toBeGreaterThan(0);
    expect(span[1] * f.zoom - f.scrollLeft).toBeLessThan(w);
    expect(fitSpan([0, 0.001], w).zoom).toBe(ZOOM_MAX); // вырожденный шот не ломает расчёт
  });
});

describe('graph editor: шкала значений не обрезает', () => {
  it('скорость 320 % и −80 % помещаются целиком, с полями', () => {
    const [lo, hi] = fitRange([1, 3.2, 0.9, -0.8, 1.2]);
    expect(lo).toBeLessThan(-0.8);
    expect(hi).toBeGreaterThan(3.2);
  });
  it('плоская кривая получает ненулевую высоту; мусор игнорируется', () => {
    const [lo, hi] = fitRange([2, 2, NaN]);
    expect(hi - lo).toBeGreaterThan(0.9);
    expect(fitRange([])).toEqual([0, 1]);
  });
  it('круглые деления, ноль подписан без «−0»', () => {
    const t = niceTicks(-1.0, 3.5, 5);
    expect(t).toContain(0);
    expect(t.every((v, i) => i === 0 || v > t[i - 1]!)).toBe(true);
    expect(t.every((v) => v >= -1.0 - 1e-9 && v <= 3.5 + 1e-9)).toBe(true);
    expect(Object.is(t.find((v) => v === 0), -0)).toBe(false);
    expect(tickLabel(0.5, 0.5)).toBe('0.5');
    expect(tickLabel(3, 1)).toBe('3');
  });
  it('масштаб колесом вокруг значения под курсором оставляет это значение на месте', () => {
    const [lo, hi] = zoomRange([0, 4], 1, 2);
    expect(lo).toBeCloseTo(0.5);
    expect(hi).toBeCloseTo(2.5);
    // доля положения значения в окне не изменилась
    expect((1 - lo) / (hi - lo)).toBeCloseTo((1 - 0) / (4 - 0));
  });
});

describe('graph editor: захват точек (отдельно от привязки ко времени)', () => {
  const key = (x: number, y: number) => ({ kind: 'key' as const, x, y });
  const handle = (x: number, y: number) => ({ kind: 'handle' as const, x, y });

  it('радиус захвата заметно больше значка (5 px)', () => {
    expect(GRAB_RADIUS).toBeGreaterThanOrEqual(12);
    const k = key(100, 100);
    expect(pickPoint([k], 100 + GRAB_RADIUS - 1, 100)).toBe(k);
    expect(pickPoint([k], 100 + 8, 100 + 8)).toBe(k); // по диагонали, далеко за краем значка
    expect(pickPoint([k], 100 + GRAB_RADIUS + 1, 100)).toBeNull();
  });
  it('из двух близких точек берётся ближайшая', () => {
    const a = key(100, 100), b = key(112, 100);
    expect(pickPoint([a, b], 104, 100)).toBe(a);
    expect(pickPoint([a, b], 108, 100)).toBe(b);
  });
  it('ручка у самого ключа выигрывает у ключа', () => {
    const k = key(100, 100), h = handle(106, 100);
    expect(pickPoint([k, h], 100, 100)).toBe(h); // ключ ближе, но ручку иначе было бы не вытащить
    expect(pickPoint([k, h], 80, 100)).toBeNull();
  });
  it('ручка не прыгает: положение = курсор минус смещение захвата', () => {
    const handlePos = { x: 200, y: 120 }, grabAt = { x: 207, y: 114 }; // взялись в стороне от центра
    const grab = { x: grabAt.x - handlePos.x, y: grabAt.y - handlePos.y };
    expect(dragTarget(grabAt, grab)).toEqual(handlePos); // без движения мыши ручка на месте
    expect(dragTarget({ x: grabAt.x + 30, y: grabAt.y - 10 }, grab)).toEqual({ x: 230, y: 110 });
  });
});

describe('graph editor: привязка ко времени (отдельно от захвата)', () => {
  const grid = { bpm: 120, downbeat: 0, beatsPerBar: 4 } as never;
  it('ключ встаёт на четверть доли; без снапа — как есть', () => {
    expect(snapTime(grid, 1.0, 4)).toBeCloseTo(1.0);
    expect(snapTime(grid, 1.06, 4)).toBeCloseTo(1.0); // шаг 0.125 с
    expect(snapTime(grid, 1.07, 4)).toBeCloseTo(1.125);
    expect(snapTime(grid, 1.07, 4)).not.toBeCloseTo(1.07);
  });
  it('смещение захвата ключа не влияет на привязку: учитывается только сдвиг мыши', () => {
    const zoom = 100, t0 = 1.0;
    // взялись за ключ на 9 px левее центра (зона захвата шире значка) и не сдвинули мышь: время прежнее
    const dx = 0;
    expect(snapTime(grid, t0 + dx / zoom, 4)).toBeCloseTo(t0);
    // сдвинули на 30 px = 0.3 с → ближайшая четверть доли
    expect(snapTime(grid, t0 + 30 / zoom, 4)).toBeCloseTo(1.25);
  });
});

describe('быстрая строка ключа', () => {
  it('меню типа: ровно четыре типа в заданном порядке', () => {
    expect(KEY_TYPES.map((t) => t.label)).toEqual(['Линейный', 'Плавный', 'Безье', 'Ступенька']);
    expect(KEY_TYPES.map((t) => t.ease)).toEqual(['linear', 'ease', 'bezier', 'hold']);
  });
  it('время вводится как мм:сс.хх, секунды или с запятой', () => {
    expect(parseTime('00:03.90')).toBeCloseTo(3.9);
    expect(parseTime('1:02.5')).toBeCloseTo(62.5);
    expect(parseTime('3,9')).toBeCloseTo(3.9);
    expect(parseTime('7')).toBe(7);
    expect(parseTime('abc')).toBeNull();
    expect(parseTime('')).toBeNull();
  });
});
