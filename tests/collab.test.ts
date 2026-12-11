import { describe, expect, it } from 'vitest';
import { fixtureStore } from './helpers.js';

const POS = 'shots/s3/layers/txt3/props/position';
const FX_RATE = 'shots/s4/layers/fx1/props/rate';

describe('совместная работа: авторство, замки, рамки, предложения', () => {
  it('правка человека закрепляет свойство: Claude не может его изменить напрямую', () => {
    const s = fixtureStore();
    s.dispatch({ author: 'user', commands: [{ type: 'set_prop', target: POS, value: [0, 0.4, -2.1] }] });
    expect(s.doc.meta.owner[POS]).toBe('user');
    const before = structuredClone(s.doc);
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'set_prop', target: POS, value: [0, 0, -2.3] }] });
    expect(!r.ok && r.error.code).toBe('owner_conflict');
    expect(s.doc).toEqual(before);
  });

  it('слой, созданный человеком: Claude может менять его неправленые свойства, но не удалять сам слой', () => {
    const s = fixtureStore();
    const r1 = s.dispatch({ author: 'claude', commands: [{ type: 'remove_layer', shot: 's3', layer: 'txt3' }] });
    expect(!r1.ok && r1.error.code).toBe('owner_conflict');
    const r2 = s.dispatch({ author: 'claude', commands: [{ type: 'set_prop', target: FX_RATE, value: 200 }] });
    expect(r2.ok).toBe(true);
  });

  it('удалить слой Claude не может и тогда, когда человек правил что-то внутри его слоя', () => {
    const s = fixtureStore();
    s.dispatch({ author: 'claude', commands: [{ type: 'add_layer', shot: 's5', layer: { id: 'glow', type: 'particles', name: 'Пыль' } }] });
    s.dispatch({ author: 'user', commands: [{ type: 'set_prop', target: 'shots/s5/layers/glow/props/rate', value: 50 }] });
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'remove_layer', shot: 's5', layer: 'glow' }] });
    expect(!r.ok && r.error.code).toBe('owner_conflict');
  });

  it('Claude свободно меняет то, что создал сам', () => {
    const s = fixtureStore();
    const r = s.dispatch({ author: 'claude', commands: [
      { type: 'add_layer', shot: 's5', layer: { id: 'glow', type: 'particles', name: 'Пыль' } },
      { type: 'set_prop', target: 'shots/s5/layers/glow/props/rate', value: 80 },
    ] });
    expect(r.ok).toBe(true);
    expect(s.doc.meta.created['shots/s5/layers/glow']).toBe('claude');
    const r2 = s.dispatch({ author: 'claude', commands: [{ type: 'set_prop', target: 'shots/s5/layers/glow/props/rate', value: 120 }] });
    expect(r2.ok).toBe(true);
  });

  it('рамки задачи: команда за пределами scope отклоняется', () => {
    const s = fixtureStore();
    const r = s.dispatch({ author: 'claude', scope: { shots: ['s4'] }, commands: [{ type: 'set_transition', shot: 's1', transition: null }] });
    expect(!r.ok && r.error.code).toBe('out_of_scope');
    const ok = s.dispatch({ author: 'claude', scope: { shots: ['s4'] }, commands: [
      { type: 'add_push', shot: 's4', push: { beat: 13, strength: 0.6 } },
      { type: 'add_note', note: { t: 6, text: 'добавил толчок' } },
    ] });
    expect(ok.ok).toBe(true);
    const g = s.dispatch({ author: 'claude', scope: { shots: ['s4'] }, commands: [{ type: 'set_audio', bpm: 130 }] });
    expect(!g.ok && g.error.code).toBe('out_of_scope');
  });

  it('мягкая блокировка: слой, который человек сейчас редактирует, Claude не трогает', () => {
    const s = fixtureStore();
    s.dispatch({ author: 'claude', commands: [{ type: 'add_layer', shot: 's5', layer: { id: 'glow', type: 'particles', name: 'Пыль' } }] });
    s.setEditing(['glow']);
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'set_prop', target: 'shots/s5/layers/glow/props/rate', value: 1 }] });
    expect(!r.ok && r.error.code).toBe('locked');
    s.setEditing([]);
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_prop', target: 'shots/s5/layers/glow/props/rate', value: 1 }] }).ok).toBe(true);
  });

  it('предложение не меняет документ; preview показывает «после»; accept по умолчанию пропускает конфликты', () => {
    const s = fixtureStore();
    s.dispatch({ author: 'user', commands: [{ type: 'set_prop', target: POS, value: [0, 0.4, -2.1] }] });
    const before = structuredClone(s.doc);
    const p = s.propose({ author: 'claude', reason: 'резче переход s3 → s4', scope: { shots: ['s3', 's4'] }, commands: [
      { type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.18 } },
      { type: 'add_push', shot: 's4', push: { beat: 13, strength: 0.6 } },
      { type: 'set_prop', target: POS, value: [0, 0.4, -2.3] },
    ] });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.conflicts).toEqual([2]);
    expect(s.doc).toEqual(before);
    const pv = s.preview(p.proposalId);
    expect(pv.ok && pv.doc.shots[2]!.transition?.dur).toBe(0.18);
    expect(pv.ok && pv.doc.shots[2]!.layers[0]!.props.position!.value).toEqual([0, 0.4, -2.3]);

    const a = s.accept(p.proposalId);
    expect(a.ok).toBe(true);
    expect(s.doc.shots[2]!.transition?.dur).toBe(0.18);
    expect(s.doc.shots[2]!.layers[0]!.props.position!.value).toEqual([0, 0.4, -2.1]); // закреплённое не тронуто
    expect(s.proposals).toHaveLength(0);
  });

  it('человек может явно разрешить конфликтную правку — свойство остаётся за ним', () => {
    const s = fixtureStore();
    s.dispatch({ author: 'user', commands: [{ type: 'set_prop', target: POS, value: [0, 0.4, -2.1] }] });
    const p = s.propose({ author: 'claude', commands: [{ type: 'set_prop', target: POS, value: [0, 0.4, -2.3] }] });
    if (!p.ok) throw new Error(p.error.message);
    const a = s.accept(p.proposalId, { allowLocked: [0] });
    expect(a.ok).toBe(true);
    expect(s.doc.shots[2]!.layers[0]!.props.position!.value).toEqual([0, 0.4, -2.3]);
    expect(s.doc.meta.owner[POS]).toBe('user');
  });

  it('принять по одной: выбираются только нужные команды', () => {
    const s = fixtureStore();
    const p = s.propose({ author: 'claude', commands: [
      { type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.18 } },
      { type: 'set_post', shot: 's4', key: 'flash', value: 0.8 },
    ] });
    if (!p.ok) throw new Error(p.error.message);
    expect(s.accept(p.proposalId, { indices: [1] }).ok).toBe(true);
    expect(s.doc.shots[2]!.transition).toBeNull();
    expect(s.doc.shots[3]!.post.flash).toBe(0.8);
  });

  it('reject убирает предложение без следов в документе', () => {
    const s = fixtureStore();
    const before = structuredClone(s.doc);
    const p = s.propose({ author: 'claude', commands: [{ type: 'set_post', shot: 's4', key: 'flash', value: 0.8 }] });
    if (!p.ok) throw new Error(p.error.message);
    expect(s.reject(p.proposalId).ok).toBe(true);
    expect(s.doc).toEqual(before);
    expect(s.proposals).toHaveLength(0);
  });

  it('«откатить только правки Claude» — правки человека остаются', () => {
    const s = fixtureStore();
    s.dispatch({ author: 'claude', commands: [{ type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.2 } }] });
    s.dispatch({ author: 'user', commands: [{ type: 'set_prop', target: POS, value: [1, 2, 3] }] });
    s.dispatch({ author: 'claude', commands: [{ type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.1 } }] });
    s.dispatch({ author: 'claude', commands: [{ type: 'add_push', shot: 's4', push: { beat: 13, strength: 0.5 } }] });
    const r = s.revertAllBy('claude');
    expect(r.ok).toBe(true);
    expect(s.doc.shots[2]!.transition).toBeNull();
    expect(s.doc.shots[3]!.camera.pushes).toHaveLength(0);
    expect(s.doc.shots[2]!.layers[0]!.props.position!.value).toEqual([1, 2, 3]);
  });

  it('откат не с вершины запрещён, если после него те же данные менял человек', () => {
    const s = fixtureStore();
    const r1 = s.dispatch({ author: 'claude', commands: [{ type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.2 } }] });
    s.dispatch({ author: 'user', commands: [{ type: 'set_transition', shot: 's3', transition: { type: 'cut', dur: 0.1 } }] });
    if (!r1.ok) throw new Error();
    const r = s.revert(r1.txId);
    expect(!r.ok && r.error.code).toBe('conflict');
  });
});
