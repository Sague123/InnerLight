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
