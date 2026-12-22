import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { playClips } from '../src/core/varispeed.js';
import { Store } from '../src/core/store.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { migrate } from '../src/core/migrate.js';
import { saveProject, loadProject } from '../src/node/project-file.js';
import { paramRef, previewDoc } from '../src/app/renderer/params.js';
import { findKeys, moveKeysCommands, shiftBy } from '../src/app/renderer/keys-edit.js';

it('выносит сцену во внутреннюю композицию, сохраняет кадр и отменяется', async () => {
 const legacy = createProject({duration: 12});
 delete (legacy as unknown as {compositions?: unknown}).compositions;
 const st = new Store(migrate(legacy));
 const run = (...commands: unknown[]) => { const r = st.dispatch({author:'user', commands}); expect(r.ok, r.ok ? '' : r.error.message).toBe(true); };
 run({type:'add_shot',id:'s',name:'Сцена',start:{s:2},end:{s:8},camera:false},
 {type:'add_layer',shot:'s',layer:{id:'title',type:'text3d',name:'Титр'}},
 {type:'set_keys',target:'shots/s/layers/title/params/scale',keys:[{time:{s:2},v:1,ease:'linear'},{time:{s:6},v:3,ease:'linear'}]});
 const sample = () => [3,4,5].map(t => frameShot(evaluate(st.doc,t),'s')!.layers[0]!.params.scale);
 const before = sample();
 run({type:'extract_composition',shot:'s',id:'c1',kind:'3d'});
 expect(st.doc.shots[0]!.comp).toBe('c1');
 expect(st.doc.shots[0]!.layers).toEqual([]);
 expect(st.doc.compositions[0]!.layers[0]!.params.scale!.keys.map(k=>k.time)).toEqual([{s:0},{s:4}]);
 expect(sample()).toEqual(before);
 const target = 'compositions/c1/layers/title/params/scale';
 const originalKey = st.doc.compositions[0]!.layers[0]!.params.scale!.keys[1]!;
 expect(paramRef(st.doc, target)?.shot.start).toEqual({s:0});
 expect(findKeys(st.doc,[{path:target,id:originalKey.id}])[0]!.t).toBe(4);
 const preview = previewDoc(st.doc,target,7);
 expect(preview.compositions[0]!.layers[0]!.params.scale!.value).toBe(7);
 expect(st.doc.compositions[0]!.layers[0]!.params.scale!.value).not.toBe(7);
 run(...moveKeysCommands(st.doc,[{path:target,id:originalKey.id}],shiftBy(1)));
 expect(st.doc.compositions[0]!.layers[0]!.params.scale!.keys[1]!.time).toEqual({s:5});
 expect(sample()[1]).not.toBe(before[1]);
 expect(st.undo().ok).toBe(true);
 expect(sample()).toEqual(before);
 run({type:'delete_key',target,key:originalKey.id});
 expect(st.doc.compositions[0]!.layers[0]!.params.scale!.keys).toHaveLength(1);
 expect(st.undo().ok).toBe(true);
 expect(st.doc.compositions[0]!.layers[0]!.params.scale!.keys).toHaveLength(2);
 const dir = await mkdtemp(path.join(os.tmpdir(),'inner-comp-'));
 try { await saveProject(dir,st.doc,0); const loaded = await loadProject(dir); expect(loaded.doc.compositions).toEqual(st.doc.compositions); expect(frameShot(evaluate(loaded.doc,4),'s')!.layers[0]!.params.scale).toBe(before[1]); } finally { await rm(dir,{recursive:true,force:true}); }
 expect(st.undo().ok).toBe(true);
 expect(st.doc.shots[0]!.comp).toBeNull();
 expect(sample()).toEqual(before);
});

it('переносит только ключи слоя, сохраняя ссылки на метку и долю', () => {
 const s = new Store(createProject({duration:12,bpm:120}));
 const run = (...commands: unknown[]) => { const r=s.dispatch({author:'user',commands}); expect(r.ok,r.ok?'':r.error.message).toBe(true); };
 run({type:'add_marker',marker:{id:'m',time:{s:2},name:'метка'}},
 {type:'add_shot',id:'s',name:'2D',start:{s:0},end:{s:8},camera:false},
 {type:'add_layer',shot:'s',layer:{id:'a',type:'text3d',name:'A'}},
 {type:'add_layer',shot:'s',layer:{id:'b',type:'text3d',name:'B'}},
 {type:'extract_composition',shot:'s',id:'c',kind:'2d'},
 {type:'set_local_layer_range',comp:'c',layer:'a',start:1,end:3},
 {type:'set_keys',target:'compositions/c/layers/a/params/scale',keys:[{id:'ka',time:{marker:'m',offset:0},v:1},{id:'kb',time:{beat:5},v:2}]},
 {type:'set_keys',target:'compositions/c/layers/b/params/scale',keys:[{id:'other',time:{s:2},v:1}]});
 const marker=structuredClone(s.doc.markers), other=structuredClone(s.doc.compositions[0]!.layers[1]);
 run({type:'move_local_layer',comp:'c',layer:'a',delta:1});
 expect(s.doc.compositions[0]!.layers[0]!.params.scale!.keys.map(k=>k.time)).toEqual([{marker:'m',offset:1},{beat:7}]);
 expect(s.doc.markers).toEqual(marker); expect(s.doc.compositions[0]!.layers[1]).toEqual(other);
 expect(s.undo().ok).toBe(true);
 expect(s.doc.compositions[0]!.layers[0]!.params.scale!.keys.map(k=>k.time)).toEqual([{marker:'m',offset:0},{beat:5}]);
});

it('не дублирует объект с ключом, привязанным к общей метке', () => {
 const s = new Store(createProject({duration:12}));
 const run = (...commands: unknown[]) => { const r=s.dispatch({author:'user',commands}); expect(r.ok,r.ok?'':r.error.message).toBe(true); };
 run({type:'add_marker',marker:{id:'m',time:{s:2},name:'метка'}},
 {type:'add_shot',id:'s',name:'3D',start:{s:0},end:{s:8},camera:false},
 {type:'add_layer',shot:'s',layer:{id:'a',type:'text3d',name:'A'}},
 {type:'extract_composition',shot:'s',id:'c',kind:'3d'},
 {type:'set_keys',target:'compositions/c/layers/a/params/scale',keys:[{id:'ka',time:{marker:'m',offset:0},v:1}]});
 const before=structuredClone(s.doc);
 expect(s.dispatch({author:'user',commands:[{type:'duplicate_local_layer',comp:'c',layer:'a'}]}).ok).toBe(false);
 expect(s.doc).toEqual(before);
});

it('добавляет медиа только в локальную композицию и сохраняет исходное время при переносе и подрезке', async () => {
 const s=new Store(createProject({duration:20,fps:30}));
 const run=(...commands:unknown[])=>{const r=s.dispatch({author:'user',commands});expect(r.ok,r.ok?'':r.error.message).toBe(true);};
 run({type:'add_media',media:{id:'v',name:'Видео',file:'video.mp4',kind:'video',w:640,h:360,dur:2,fps:30,alpha:false,audio:false}},
 {type:'add_shot',id:'s',name:'2D',start:{s:2},end:{s:10},camera:false},
 {type:'extract_composition',shot:'s',id:'c',kind:'2d'},
 {type:'add_local_media',comp:'c',media:'v',start:1});
 const layer=s.doc.compositions[0]!.layers[0]!;
 expect(layer.localRange).toEqual({start:1,end:3}); expect(layer.localOrigin).toBe(1);
 expect(s.doc.shots).toHaveLength(1); expect(s.doc.shots[0]!.layers).toHaveLength(0);
 const frame=(t:number)=>frameShot(evaluate(s.doc,2+t),'s')!.layers.find(l=>l.id===layer.id);
 expect(frame(0.5)).toBeUndefined(); expect(frame(1.5)?.time).toBeCloseTo(0.5);
 run({type:'move_local_layer',comp:'c',layer:layer.id,delta:1}); expect(frame(2.5)?.time).toBeCloseTo(0.5);
 run({type:'set_local_layer_range',comp:'c',layer:layer.id,start:2.25,end:4}); expect(frame(2.5)?.time).toBeCloseTo(0.5);
 expect(s.undo().ok).toBe(true); expect(s.doc.compositions[0]!.layers[0]!.localRange).toEqual({start:2,end:4});
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-media-comp-'));
 try { await saveProject(dir,s.doc,0); const loaded=await loadProject(dir); expect(loaded.doc.compositions).toEqual(s.doc.compositions); } finally { await rm(dir,{recursive:true,force:true}); }
});

it('кладёт медиа и звук в 3D-композицию одной записью; звук видео едет за слоем', () => {
  const s = new Store(createProject({ duration: 12, fps: 30 }));
  const run = (...commands: unknown[]) => { const r = s.dispatch({ author: 'user', commands }); expect(r.ok, r.ok ? '' : r.error.message).toBe(true); };
  run({ type: 'add_media', media: { id: 'v', name: 'Видео', file: 'v.mp4', kind: 'video', w: 640, h: 360, dur: 2, fps: 30, alpha: false, audio: true } },
    { type: 'add_composition', id: 'c', name: 'Сцена', kind: '3d', duration: 6 }, { type: 'add_composition', id: 'flat', name: 'Плоская', kind: '2d', duration: 6 },
    { type: 'add_local_layer', comp: 'c', layer: { id: 'txt', type: 'text3d', name: 'Текст' } },
    { type: 'set_keys', target: 'compositions/c/layers/txt/params/scale', keys: [{ time: { s: 0 }, v: 1 }, { time: { s: 2 }, v: 2 }] },
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 2 }, end: { s: 8 }, comp: 'c' });
  const comp = () => s.doc.compositions[0]!, before = structuredClone(s.doc);
  run({ type: 'add_local_media', comp: 'c', media: 'v', start: 1, space: 'scene', sound: true });
  const layer = comp().layers.at(-1)!, sound = comp().audio![0]!;
  expect(comp().layers.slice(0, -1)).toEqual(before.compositions[0]!.layers);
  expect([layer.params.space!.value, layer.localRange, layer.localOrigin]).toEqual(['scene', { start: 1, end: 3 }, 1]);
  expect(sound).toMatchObject({ file: 'v.mp4', offset: 1, dur: 2, link: layer.id });
  expect(playClips(s.doc).map((c) => [c.file, c.offset, c.dur])).toEqual([['v.mp4', 3, 2]]);
  run({ type: 'move_local_layer', comp: 'c', layer: layer.id, delta: 0.5 });
  expect(comp().audio![0]!.offset).toBe(1.5);
  expect(s.undo().ok && s.undo().ok).toBe(true);
  expect(s.doc).toEqual(before); // один Undo на бросок: и слой, и звук, и сам список звуков

  run({ type: 'add_local_audio', comp: 'c', clip: { name: 'Удар', file: 'hit.wav', offset: 0.5, dur: 1 } });
  run({ type: 'set_local_audio', comp: 'c', clip: comp().audio![0]!.id, offset: 2 });
  expect(playClips(s.doc).map((c) => [c.file, c.offset])).toEqual([['hit.wav', 4]]);
  const ok = structuredClone(s.doc);
  for (const bad of [
    { type: 'add_local_audio', comp: 'c', clip: { name: 'x', file: 'x.wav', offset: 6 } },
    { type: 'add_local_audio', comp: 'c', clip: { name: 'x', file: 'x.wav', offset: 0, link: 'нет' } },
    { type: 'add_local_media', comp: 'flat', media: 'v', start: 0, space: 'scene' },
    { type: 'add_local_media', comp: 'c', media: 'v', start: 6 },
  ]) expect(s.dispatch({ author: 'user', commands: [bad] }).ok).toBe(false);
  expect(s.doc).toEqual(ok);
});
