import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { KEYING_SPECS } from '../src/core/keying/params.js';
import { lastReads } from '../src/core/keying/liveness.js';
import { planKeyer } from '../src/core/keying/plan.js';
import { checkValue, getSpec, listSpecs } from '../src/core/registry.js';
import { hasSecondInput, secondInputNotesAt, secondInputOf, secondInputStatusAt } from '../src/core/second-input.js';
import { Store } from '../src/core/store.js';
import { loadProject, saveProject } from '../src/node/project-file.js';

const CTX = { srcLinear: true, premulIn: true, premulOut: true, scale: 1 };
const TM = 'shots/s/layers/a/stack/tm', DM = 'shots/s/layers/b/stack/dm';

/** Слои: a (картинка) с Track Matte по m, m (матте, «только источник»), b с Difference Matte по ref. */
function project() {
  const s = new Store(createProject({ duration: 4 }));
  expect(s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: 4 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'Картинка', type: 'text3d' } },
    { type: 'add_layer', shot: 's', layer: { id: 'm', name: 'Матте', type: 'text3d', params: { guide: true } } },
    { type: 'add_layer', shot: 's', layer: { id: 'b', name: 'Кадр с объектом', type: 'text3d' } },
    { type: 'add_layer', shot: 's', layer: { id: 'ref', name: 'Чистый фон', type: 'text3d', params: { guide: true } } },
    { type: 'add_layer', shot: 's', layer: { id: 'cam', name: 'Окружение', type: 'environment' } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'tm', type: 'trackMatte', params: { reference: 'm', mode: 'luma', invert: true } } },
    { type: 'add_stack', target: 'shots/s/layers/b', item: { id: 'dm', type: 'differenceMatte', params: { reference: 'ref' } } },
  ] as never }).ok).toBe(true);
  return s;
}

describe('Track Matte и Difference Matte в общем реестре (25A)', () => {
  it('оба эффекта — типы реестра со вторым входом; ссылка — выбор слоя; параметры проходят проверку', () => {
    for (const [type, role] of [['trackMatte', 'matte'], ['differenceMatte', 'matte']] as const) {
      const spec = getSpec('effect', type)!;
      expect(spec.fx, type).toMatchObject({ category: 'Keying & Matte', targets: ['layer'], pipeline: 'keying-multipass', alpha: 'premultiplied', mix: false, secondInput: { param: 'reference', role } });
      expect(spec.params.reference, type).toMatchObject({ type: 'text', ref: 'layer', tier: 'main', animatable: false });
      for (const [k, p] of Object.entries(spec.params)) expect(checkValue(p, p.default), `${type}.${k}`).toBeNull();
      expect(Object.keys(spec.params)).toEqual(Object.keys(KEYING_SPECS[type].params));
      expect(hasSecondInput(type)).toBe(true);
      expect(secondInputOf(type)).toEqual({ param: 'reference', role });
    }
    expect(Object.keys(getSpec('effect', 'trackMatte')!.params)).toEqual(['reference', 'mode', 'invert', 'output']);
    expect(getSpec('effect', 'trackMatte')!.params.mode!.options).toEqual(['alpha', 'luma']);
    expect(getSpec('effect', 'differenceMatte')!.params.threshold!.label).toBe('Допуск');
    expect(listSpecs('effect').filter((x) => x.fx?.secondInput).map((x) => x.type).sort()).toEqual(['differenceMatte', 'displacementMap', 'hlaeOcclusion', 'hlaePair', 'trackMatte']);
  });
  it('старые keying-эффекты не изменились: те же типы, параметры и ссылки не появились', () => {
    for (const t of ['chromaKey', 'colorKey', 'lumaKey', 'despill', 'matteRefine']) { expect(getSpec('effect', t)!.fx?.secondInput, t).toBeUndefined(); expect(getSpec('effect', t)!.params.reference, t).toBeUndefined(); }
    expect(Object.keys(getSpec('effect', 'chromaKey')!.params)[0]).toBe('keyColor');
  });
  it('пипетка предусмотрена у Chroma Key, Color Key и Despill (цвет слоя до эффекта)', () => {
    for (const t of ['chromaKey', 'colorKey', 'despill']) expect(getSpec('effect', t)!.params.keyColor!.pick, t).toBe('viewport');
    expect(getSpec('effect', 'lumaKey')!.params.keyColor).toBeUndefined();
  });
});

describe('планы: второй вход ref', () => {
  it('Track Matte — один проход «вход × матте», ref внешний, режимы и инверсия в uniform', () => {
    const plan = planKeyer('trackMatte', { mode: 'luma', invert: true }, CTX);
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ shader: 'trackMatte', inputs: { tex: 'src', ref: 'ref' }, output: 'out' });
    expect(plan[0]!.uniforms).toMatchObject({ uMode: 1, uInvert: 1, uOut: 0 });
    expect(planKeyer('trackMatte', {}, CTX)[0]!.uniforms).toMatchObject({ uMode: 0, uInvert: 0, uOut: 0 });
    expect(planKeyer('trackMatte', { output: 'alphaMatte' }, CTX)[0]!.uniforms.uOut).toBe(1);
    expect(planKeyer('trackMatte', { output: 'original' }, CTX)[0]!.uniforms.uOut).toBe(2);
    expect(planKeyer('trackMatte', { mode: 'нет такого' }, CTX)[0]!.uniforms.uMode).toBe(0);                 // неверный режим → умолчание, не пропуск
  });
  it('Difference Matte читает эталон ref (внешний вход), считает в линейном свете по умолчанию; тайные подмены ref=src только у несвязанных проходов', () => {
    const plan = planKeyer('differenceMatte', { threshold: 0.1, softness: 0.05 }, CTX);
    expect(plan.map((p) => p.shader)).toEqual(['matteDiff', 'resolve']);
    expect(plan[0]!.inputs).toMatchObject({ tex: 'src', ref: 'ref' });
    expect(plan[0]!.uniforms).toMatchObject({ uThr: 0.1, uSoft: 0.05, uWorkLinear: 1, uSrcLinear: 1, uPremulIn: 1, uPremulOut: 1 });
    expect(KEYING_SPECS.differenceMatte.params.space!.default).toBe('linear');
    expect(plan[1]!.inputs.ref).toBe('ref');
    expect(planKeyer('differenceMatte', { output: 'alphaMatte' }, CTX)[1]!.uniforms.uMode).toBe(1);        // matte preview
  });
  it('каждый вход существует до последнего чтения; ref нигде не создаётся планом (внешний)', () => {
    for (const type of ['trackMatte', 'differenceMatte'] as const) {
      const plan = planKeyer(type, {}, CTX), made = new Set(['src', 'ref']);
      plan.forEach((p, i) => { for (const id of Object.values(p.inputs)) expect(made.has(id), `${type}: ${id} в проходе ${i}`).toBe(true); made.add(p.output); });
      expect(plan.some((p) => p.output === 'ref')).toBe(false);
      expect([...lastReads(plan).keys()]).toContain('ref');
    }
  });
});

describe('документ: статусы, Undo, права MCP, сохранение (Track / Difference Matte)', () => {
  it('статусы ссылок на слой-матте и эталон', () => {
    const s = project();
    expect(secondInputStatusAt(s.doc, TM)).toBe('ok');
    expect(secondInputStatusAt(s.doc, DM)).toBe('ok');
  });
  it('удаление слоя-матте: missing, Undo возвращает; ссылка в документе остаётся', () => {
    const s = project();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'remove_layer', shot: 's', layer: 'm' }] as never }).ok).toBe(true);
    expect(secondInputStatusAt(s.doc, TM)).toBe('missing');
    expect(s.doc.shots[0]!.layers.find((l) => l.id === 'a')!.stack[0]!.params.reference!.value).toBe('m');
    s.undo();
    expect(secondInputStatusAt(s.doc, TM)).toBe('ok');
  });
  it('цикл матте ↔ матте, выключенный слой, сам на себя, слой без картинки', () => {
    const s = project();
    const set = (target: string, v: string) => s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${target}/params/reference`, value: v }] as never }).ok;
    expect(set(TM, 'a')).toBe(true); expect(secondInputStatusAt(s.doc, TM)).toBe('self');
    expect(set(TM, 'cam')).toBe(true); expect(secondInputStatusAt(s.doc, TM)).toBe('inactive');
    expect(set(TM, 'm')).toBe(true);
    // матте m само вырезается по a → цикл a → m → a
    expect(s.dispatch({ author: 'user', commands: [{ type: 'add_stack', target: 'shots/s/layers/m', item: { id: 'tm2', type: 'trackMatte', params: { reference: 'a' } } }] as never }).ok).toBe(true);
    expect(secondInputStatusAt(s.doc, TM)).toBe('cycle');
    expect(secondInputStatusAt(s.doc, 'shots/s/layers/m/stack/tm2')).toBe('cycle');
    s.undo();
    expect(secondInputStatusAt(s.doc, TM)).toBe('ok');
  });
  it('несколько уровней вложенности внутри сцены: a ← m1 ← m2 допустимо, замыкание m2 → a — цикл', () => {
    const s = project();
    expect(s.dispatch({ author: 'user', commands: [
      { type: 'add_layer', shot: 's', layer: { id: 'm2', name: 'Матте 2', type: 'text3d', params: { guide: true } } },
      { type: 'add_stack', target: 'shots/s/layers/m', item: { id: 'tm2', type: 'trackMatte', params: { reference: 'm2' } } },
    ] as never }).ok).toBe(true);
    expect(secondInputStatusAt(s.doc, TM)).toBe('ok');
    expect(secondInputStatusAt(s.doc, 'shots/s/layers/m/stack/tm2')).toBe('ok');
    expect(s.dispatch({ author: 'user', commands: [{ type: 'add_stack', target: 'shots/s/layers/m2', item: { id: 'tm3', type: 'differenceMatte', params: { reference: 'a' } } }] as never }).ok).toBe(true);
    expect(secondInputStatusAt(s.doc, TM)).toBe('cycle');
    expect(secondInputStatusAt(s.doc, 'shots/s/layers/m2/stack/tm3')).toBe('cycle');
  });
  it('смена режима и инверсия — обычные команды (одна запись Undo), в Frame доходят как значения', () => {
    const s = project();
    const seq = s.seq;
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${TM}/params/mode`, value: 'alpha' }, { type: 'set_param', target: `${TM}/params/invert`, value: false }] as never }).ok).toBe(true);
    expect(s.seq).toBe(seq + 1);
    const fx = frameShot(evaluate(s.doc, 1), 's')!.layers.find((l) => l.id === 'a')!.stack[0]!;
    expect(fx.params).toMatchObject({ reference: 'm', mode: 'alpha', invert: false });
    s.undo();
    expect(frameShot(evaluate(s.doc, 1), 's')!.layers.find((l) => l.id === 'a')!.stack[0]!.params).toMatchObject({ mode: 'luma', invert: true });
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${TM}/params/mode`, value: 'blue' }] as never }).ok).toBe(false);   // не из списка
  });
  it('MCP: слой-матте и эталон требуют доступа к слою-источнику', () => {
    for (const [fx, ref, owner] of [[TM, 'm', 'a'], [DM, 'ref', 'b']] as const) {
      const s = project();
      expect(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${fx}/params/reference`, value: '' }] as never }).ok).toBe(true);
      expect(s.startTask({ prompt: 'матте', marks: [fx] }).ok).toBe(true);
      const set = () => s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: `${fx}/params/reference`, value: ref }] as never });
      expect(set().ok, `${fx}: без пометки источника`).toBe(false);
      const s2 = project();
      expect(s2.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${fx}/params/reference`, value: '' }] as never }).ok).toBe(true);
      expect(s2.startTask({ prompt: 'матте', marks: [fx, `shots/s/layers/${ref}`] }).ok).toBe(true);
      expect(s2.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: `${fx}/params/reference`, value: ref }] as never }).ok).toBe(true);
      expect(secondInputStatusAt(s2.doc, fx)).toBe('ok');
      void owner;
    }
  });
  it('проект сохраняется и открывается без потерь', async () => {
    const s = project();
    const dir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-matte-')), 'проект');
    await saveProject(dir, s.doc, s.seq);
    try {
      const loaded = await loadProject(dir);
      expect(secondInputStatusAt(loaded.doc, TM)).toBe('ok');
      expect(secondInputStatusAt(loaded.doc, DM)).toBe('ok');
      expect(JSON.stringify(loaded.doc.shots)).toBe(JSON.stringify(s.doc.shots));
    } finally { await fs.rm(path.dirname(dir), { recursive: true, force: true }); }
  });
});

const notesText = (doc: Parameters<typeof secondInputNotesAt>[0], at: string) => secondInputNotesAt(doc, at).map((n) => `${n.level}: ${n.text}`).join(' | ');

describe('Difference Matte: предупреждения о неверном эталоне (ничего не подменяется)', () => {
  const media = (id: string, w: number, h: number, alpha = false) => ({ type: 'add_media', media: { id, name: id, file: `${id}.mp4`, kind: 'video', w, h, dur: 2, fps: 20, alpha, audio: false } });
  function withMedia(refMedia: string, ownerMedia = 'm1') {
    const s = new Store(createProject({ duration: 2, w: 640, h: 360 }));
    expect(s.dispatch({ author: 'user', commands: [
      media('m1', 640, 360), media('m2', 640, 360), media('m3', 320, 240), media('m4', 640, 360, true),
      { type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: 2 }, camera: false },
      { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'a', type: 'media', source: `media:${ownerMedia}`, params: { fit: 'fill' } } },
      { type: 'add_layer', shot: 's', layer: { id: 'r', name: 'r', type: 'media', source: `media:${refMedia}`, params: { fit: 'fill' } } },
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'dm', type: 'differenceMatte', params: { reference: 'r' } } },
    ] as never }).ok).toBe(true);
    return s;
  }
  it('нормальный эталон — без предупреждений', () => expect(secondInputNotesAt(withMedia('m2').doc, 'shots/s/layers/a/stack/dm')).toEqual([]));
  it('тот же файл, другой формат, прозрачный эталон — каждый свой текст', () => {
    const at = 'shots/s/layers/a/stack/dm';
    expect(notesText(withMedia('m1').doc, at)).toMatch(/тот же файл/);
    expect(notesText(withMedia('m3').doc, at)).toMatch(/другого формата \(320×240 против 640×360\)/);
    expect(notesText(withMedia('m4').doc, at)).toMatch(/прозрачность/);
  });
  it('другое вписывание; нет эталона или Track Matte — предупреждений нет (там статус)', () => {
    const s = withMedia('m2');
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: 'shots/s/layers/r/params/fit', value: 'none' }] as never }).ok).toBe(true);
    expect(notesText(s.doc, 'shots/s/layers/a/stack/dm')).toMatch(/вписывания/);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: 'shots/s/layers/a/stack/dm/params/reference', value: '' }] as never }).ok).toBe(true);
    expect(secondInputNotesAt(s.doc, 'shots/s/layers/a/stack/dm')).toEqual([]);
    expect(secondInputNotesAt(project().doc, TM)).toEqual([]);
  });
});

describe('слой-источник и Motion Blur / Echo: предупреждения и примечания', () => {
  const base = () => {
    const s = project();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'dm2', type: 'displacementMap', params: { reference: 'm' } } }] as never }).ok).toBe(true);
    return s;
  };
  const AT = 'shots/s/layers/a/stack/dm2';
  const add = (s: Store, target: string, item: Record<string, unknown>) => expect(s.dispatch({ author: 'user', commands: [{ type: 'add_stack', target, item }] as never }).ok).toBe(true);
  it('без Motion Blur / Echo — тишина; это правило общее для Displacement Map, Track Matte и Difference Matte', () => {
    const s = base();
    expect(secondInputNotesAt(s.doc, AT)).toEqual([]);
    expect(secondInputNotesAt(s.doc, TM)).toEqual([]);
  });
  it('у слоя-источника включён Motion Blur или Echo — предупреждение «не применяются»; выключенный — нет', () => {
    for (const type of ['motionBlur', 'echo']) {
      const s = base();
      add(s, 'shots/s/layers/m', { id: 'x', type, params: {} });
      for (const at of [AT, TM]) expect(secondInputNotesAt(s.doc, at).filter((n) => n.level === 'warn').map((n) => n.text).join(' ')).toMatch(/слоя-источника включены Motion Blur или Echo/);
      expect(s.dispatch({ author: 'user', commands: [{ type: 'set_stack', target: 'shots/s/layers/m', item: 'x', enabled: false }] as never }).ok).toBe(true);
      expect(secondInputNotesAt(s.doc, AT)).toEqual([]);
    }
  });
  it('Echo у владельца — примечание про текущий момент; Motion Blur — до или после эффекта', () => {
    const s = base();
    add(s, 'shots/s/layers/a', { id: 'e1', type: 'echo', params: {} });
    expect(notesText(s.doc, AT)).toMatch(/info: У слоя есть Echo: слой-источник читается в текущий момент/);
    add(s, 'shots/s/layers/a', { id: 'mb1', type: 'motionBlur', params: {} });
    expect(notesText(s.doc, AT)).toMatch(/до Motion Blur: слой-источник читается в момент каждой выборки/);
    const s2 = new Store(createProject({ duration: 4 }));
    expect(s2.dispatch({ author: 'user', commands: [
      { type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: 4 }, camera: false },
      { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'a', type: 'text3d' } }, { type: 'add_layer', shot: 's', layer: { id: 'm', name: 'm', type: 'text3d', params: { guide: true } } },
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'mb1', type: 'motionBlur', params: {} } },
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'dm2', type: 'displacementMap', params: { reference: 'm' } } },
    ] as never }).ok).toBe(true);
    expect(notesText(s2.doc, AT)).toMatch(/после Motion Blur: слой-источник читается в текущий момент/);
  });
});
