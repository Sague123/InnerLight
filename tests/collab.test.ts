import { describe, expect, it } from 'vitest';
import { CAM3, FX1, FX_RATE, fixtureStore, L, POS, SCALE, TXT3 } from './helpers.js';

const CAM4 = 'shots/s4/layers/cam4';
const PUSH4 = { type: 'add_behavior', target: `${CAM4}/params/push`, behavior: { type: 'trigger', params: { source: 'times', times: [6], amount: 0.6 } } };

describe('задача и пометки', () => {
  it('без задачи Claude ничего не меняет', () => {
    const s = fixtureStore();
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: POS, value: [1, 1, 1] }] });
    expect(!r.ok && r.error.code).toBe('no_task');
  });

  it('Claude меняет только помеченное; всё остальное закрыто', () => {
    const s = fixtureStore();
    expect(s.startTask({ prompt: 'резче текст', marks: [TXT3] }).ok).toBe(true);
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: POS, value: [0, 0, -2.3] }] }).ok).toBe(true);
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: FX_RATE, value: 9 }] });
    expect(!r.ok && r.error.code).toBe('not_granted');
    const cam = s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: `${CAM3}/params/handheldAmp`, value: 1 }] });
    expect(!cam.ok && cam.error.code).toBe('not_granted');
  });

  it('пометка параметра даёт доступ только к нему', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'только позиция', marks: [POS] });
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_key', target: POS, key: { time: { beat: 8 }, v: [0, 0, 1] } }] }).ok).toBe(true);
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: SCALE, value: 2 }] });
    expect(!r.ok && r.error.code).toBe('not_granted');
  });

  it('транзакция с одной запрещённой командой не применяется целиком', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: [TXT3] });
    const before = structuredClone(s.doc);
    const r = s.dispatch({ author: 'claude', commands: [
      { type: 'set_param', target: POS, value: [1, 1, 1] },
      { type: 'set_transition', shot: 's3', transition: null },
    ] });
    expect(!r.ok && r.error).toMatchObject({ code: 'not_granted', index: 1 });
    expect(s.doc).toEqual(before);
  });

  it('то, что Claude создал в задаче, он может и дальше править; добавить слой можно в помеченном шоте', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'добавь пыль', marks: ['shots/s5'] });
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'add_layer', shot: 's5', layer: { id: 'dust', type: 'emitter', name: 'Пыль' } }] }).ok).toBe(true);
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: 'shots/s5/layers/dust/params/opacity', value: 0.8 }] }).ok).toBe(true);
    expect(s.doc.meta.created['shots/s5/layers/dust']).toBe('claude');
  });

  it('заметки Claude может оставлять всегда в рамках задачи', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: [] });
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'add_note', note: { t: { s: 5 }, text: 'тут пусто' } }] }).ok).toBe(true);
  });

  it('человек правит что угодно и в любой момент', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: [TXT3] });
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_transition', shot: 's1', transition: { type: 'cut', dur: 0.1 } }] }).ok).toBe(true);
  });

  it('пока человек крутит помеченный слой, Claude его не трогает', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: [TXT3] });
    s.setEditing(['txt3']);
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: POS, value: [1, 1, 1] }] });
    expect(!r.ok && r.error.code).toBe('locked');
    s.setEditing([]);
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: POS, value: [1, 1, 1] }] }).ok).toBe(true);
  });

  it('пометить несуществующее нельзя; вторую задачу поверх первой — тоже', () => {
    const s = fixtureStore();
    expect(s.startTask({ prompt: 'x', marks: ['shots/zzz'] }).ok).toBe(false);
    expect(s.startTask({ prompt: 'x', marks: ['shots/s1'] }).ok).toBe(true);
    const r = s.startTask({ prompt: 'y', marks: [] });
    expect(!r.ok && r.error.code).toBe('conflict');
  });
});

describe('запрос доступа', () => {
  it('запрос → уведомление → разрешение открывает доступ', () => {
    const s = fixtureStore();
    const pushes: string[] = [];
    s.subscribe((e) => { if (e.type === 'request') pushes.push(e.request.path); });
    s.startTask({ prompt: 'резче переход', marks: [TXT3] });
    const q = s.requestAccess({ path: CAM4, reason: 'нужен толчок камеры на долю 4.2' });
    if (!q.ok) throw new Error(q.error.message);
    expect(q.request.status).toBe('pending');
    expect(pushes).toEqual([CAM4]);
    const before = s.dispatch({ author: 'claude', commands: [PUSH4] });
    expect(!before.ok && before.error.code).toBe('not_granted');
    s.answerRequest(q.request.id, true);
    expect(s.dispatch({ author: 'claude', commands: [PUSH4] }).ok).toBe(true);
  });

  it('отказ оставляет доступ закрытым; уже помеченное разрешается без уведомления', () => {
    const s = fixtureStore();
    let pushes = 0;
    s.subscribe((e) => { if (e.type === 'request') pushes++; });
    s.startTask({ prompt: 'x', marks: [TXT3] });
    const inside = s.requestAccess({ path: POS, reason: 'x' });
    expect(inside.ok && inside.request.status).toBe('allowed');
    const q = s.requestAccess({ path: FX1, reason: 'искры на удар' });
    if (!q.ok) throw new Error();
    s.answerRequest(q.request.id, false);
    expect(pushes).toBe(1);
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: FX_RATE, value: 9 }] });
    expect(!r.ok && r.error.code).toBe('not_granted');
  });

  it('неотвеченные запросы закрываются в конце задачи и возвращаются списком', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: [] });
    s.requestAccess({ path: FX1, reason: 'искры' });
    const end = s.endTask();
    expect(end.ok && end.expired.map((r) => r.path)).toEqual([FX1]);
  });
});

describe('конец задачи и предложения Claude', () => {
  it('пометки снимаются, а слои из открытых предложений остаются помеченными', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: [TXT3, FX1] });
    const e = s.endTask({ suggestions: [{ text: 'Добавить искрам вспышку на долю 4.2', paths: [FX1] }] });
    expect(e.ok).toBe(true);
    expect(s.task).toBeNull();
    expect(s.retainedMarks).toEqual([FX1]);
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: POS, value: [1, 1, 1] }] });
    expect(!r.ok && r.error.code).toBe('no_task');
  });

  it('«Применить» на предложении вносит его правки сразу и снимает пометку', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: [FX1] });
    s.endTask({ suggestions: [{ text: 'Гуще искры', paths: [FX1], commands: [{ type: 'set_param', target: FX_RATE, value: 300 }] }] });
    const id = s.suggestions[0]!.id;
    expect(s.applySuggestion(id).ok).toBe(true);
    expect(L(s.doc, 'fx1').stack[0]!.params.rate!.value).toBe(300);
    expect(s.retainedMarks).toEqual([]);
  });

  it('правки предложения не выходят за его пути', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: [] });
    s.endTask({ suggestions: [{ text: 'хитрое', paths: [FX1], commands: [{ type: 'set_param', target: POS, value: [9, 9, 9] }] }] });
    const r = s.applySuggestion(s.suggestions[0]!.id);
    expect(!r.ok && r.error.code).toBe('not_granted');
  });

  it('«Отклонить» убирает предложение и пометку', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: [] });
    s.endTask({ suggestions: [{ text: 'идея', paths: [FX1] }, { text: 'другая', paths: [TXT3] }] });
    s.dismissSuggestion(s.suggestions[0]!.id);
    expect(s.retainedMarks).toEqual([TXT3]);
  });
});

describe('откат по слою и параметру', () => {
  /** Claude за одну правку меняет текст и камеру. */
  function scene() {
    const s = fixtureStore();
    s.startTask({ prompt: 'резче', marks: [TXT3, CAM3] });
    const r = s.dispatch({ author: 'claude', commands: [
      { type: 'set_param', target: POS, value: [0, 0, -2.3] },
      { type: 'set_param', target: SCALE, value: 1.4 },
      { type: 'set_param', target: `${CAM3}/params/handheldAmp`, value: 0.3 },
    ] });
    if (!r.ok) throw new Error(r.error.message);
    s.endTask();
    return { s, txId: r.txId };
  }

  it('откат одного параметра из общей правки — остальное в ней остаётся', () => {
    const { s, txId } = scene();
    expect(s.revertPart(txId, POS).ok).toBe(true);
    const l = L(s.doc, 'txt3');
    expect(l.params.position!.value).toEqual([0, 0, 0]);
    expect(l.params.scale!.value).toBe(1.4);
    expect(L(s.doc, 'cam3').params.handheldAmp!.value).toBe(0.3);
  });

  it('откат слоя целиком — камера из той же правки остаётся', () => {
    const { s, txId } = scene();
    expect(s.revertPart(txId, TXT3).ok).toBe(true);
    const l = L(s.doc, 'txt3');
    expect(l.params.position!.value).toEqual([0, 0, 0]);
    expect(l.params.scale!.value).toBe(1);
    expect(L(s.doc, 'cam3').params.handheldAmp!.value).toBe(0.3);
  });

  it('частичный откат — обычная запись: Ctrl+Z его отменяет', () => {
    const { s, txId } = scene();
    const after = structuredClone(s.doc);
    s.revertPart(txId, POS);
    s.undo();
    expect(s.doc).toEqual(after);
  });

  it('если параметр меняли позже — конфликт со списком; с cascade — возврат к состоянию до правки', () => {
    const { s, txId } = scene();
    const u = s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: POS, value: [5, 5, 5] }] });
    const r = s.revertPart(txId, POS);
    expect(!r.ok && r.error.code).toBe('conflict');
    expect(!r.ok && r.error.blocking).toEqual([u.ok && u.txId]);
    expect(s.revertPart(txId, POS, { cascade: true }).ok).toBe(true);
    expect(L(s.doc, 'txt3').params.position!.value).toEqual([0, 0, 0]);
  });

  it('лента версий параметра и возврат к любой из них', () => {
    const { s, txId } = scene();
    s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: POS, value: [5, 5, 5] }] });
    const v = s.versions(`${POS}/value`);
    expect(v.map((x) => x.value)).toEqual([[5, 5, 5], [0, 0, -2.3], [0, 0, 0]]);
    expect(v.map((x) => x.author)).toEqual(['user', 'claude', null]);
    expect(s.restoreVersion(POS, txId).ok).toBe(true);
    expect(L(s.doc, 'txt3').params.position!.value).toEqual([0, 0, -2.3]);
    expect(L(s.doc, 'txt3').params.scale!.value).toBe(1.4);
  });

  it('история с фильтром показывает только записи про этот слой', () => {
    const { s, txId } = scene();
    s.dispatch({ author: 'user', commands: [{ type: 'set_transition', shot: 's1', transition: null }] });
    expect(s.historyFor(POS).map((r) => r.id)).toEqual([txId]);
  });

  it('откат ключа не задевает ключ, добавленный позже в тот же параметр', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: [POS] });
    const c = s.dispatch({ author: 'claude', commands: [{ type: 'set_key', target: POS, key: { id: 'kc', time: { s: 4 }, v: [0, 0, 1] } }] });
    s.endTask();
    s.dispatch({ author: 'user', commands: [{ type: 'set_key', target: POS, key: { id: 'ku', time: { s: 3.8 }, v: [0, 0, 2] } }] });
    if (!c.ok) throw new Error();
    expect(s.revertPart(c.txId, `${POS}/keys/kc`).ok).toBe(true);
    expect(L(s.doc, 'txt3').params.position!.keys.map((k) => k.id)).toEqual(['ku']);
  });

  it('«Откатить только правки Claude»: его изменения уходят, твои остаются — даже поверх его', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: ['shots/s3', 'shots/s4'] });
    s.dispatch({ author: 'claude', commands: [{ type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.2 } }] });
    s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: SCALE, value: 2 }] });
    s.dispatch({ author: 'claude', commands: [PUSH4] });
    s.endTask();
    s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: SCALE, value: 3 }] });
    s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: POS, value: [1, 2, 3] }] });
    const r = s.revertAllBy('claude');
    expect(r.ok).toBe(true);
    expect(s.doc.shots[2]!.transition).toBeNull();
    expect(L(s.doc, 'cam4').params.push!.behaviors).toHaveLength(0);
    expect(L(s.doc, 'txt3').params.scale!.value).toBe(3);
    expect(L(s.doc, 'txt3').params.position!.value).toEqual([1, 2, 3]);
    expect(r.ok && r.kept).toContain(SCALE);
  });
});

describe('откат правок Claude в одном слое', () => {
  it('убирает правки Claude только в этом слое; правка человека после Claude остаётся', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'оживи', marks: [TXT3, CAM3] });
    expect(s.dispatch({ author: 'claude', commands: [
      { type: 'set_param', target: SCALE, value: 2 },
      { type: 'set_param', target: POS, value: [1, 1, 0] },
      { type: 'set_param', target: `${CAM3}/params/fov`, value: 50 },
    ] }).ok).toBe(true);
    s.endTask();
    expect(s.touchedBy('claude')).toEqual(new Set(['shots/s3/layers/txt3', 'shots/s3/layers/cam3']));
    s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: POS, value: [5, 5, 5] }] });
    const r = s.revertAuthorOn('claude', TXT3);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.kept).toEqual([POS]);
    expect(L(s.doc, 'txt3').params.scale?.value).toBe(1);
    expect(L(s.doc, 'txt3').params.position?.value).toEqual([5, 5, 5]);
    expect(L(s.doc, 'cam3').params.fov?.value).toBe(50); // другой слой не тронут
    s.undo();
    expect(L(s.doc, 'txt3').params.scale?.value).toBe(2);
  });
});
