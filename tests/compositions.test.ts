import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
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
