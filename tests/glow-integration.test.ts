import { describe, expect, it } from 'vitest';
import { getSpec } from '../src/core/registry.js';
import { listBuiltInFxPresets, fxPresetCommands } from '../src/core/effect-presets.js';
import { planFor } from '../src/core/glow/plan.js';
import { lastReads } from '../src/core/keying/liveness.js';
import { Store } from '../src/core/store.js';
import { createProject } from '../src/core/defaults.js';

describe('25B в общем FX-контракте',()=>{
 it('новые и старые эффекты имеют разные ID; 11 пресетов',()=>{
  for(const type of ['glow','bloom','flash'])expect(getSpec('effect',type)?.fx?.pipeline).toBe('legacy-hybrid');
  for(const type of ['deepGlow','lightStreaks','lightSweep','flashPro'])expect(getSpec('effect',type)?.fx?.pipeline).toBe('glow-multipass');
  expect(getSpec('effect','deepGlow')!.params.intensity).toMatchObject({min:0,max:10,work:[0,3],hint:expect.any(String)});
  expect(listBuiltInFxPresets().filter(p=>['deepGlow','lightStreaks','lightSweep','flashPro'].includes(p.items[0]!.type))).toHaveLength(11);
 });
 it('встроенный пресет применяется и отменяется одной транзакцией',()=>{
  const s=new Store(createProject({duration:2}));expect(s.dispatch({author:'user',commands:[{type:'add_shot',id:'s',name:'s',start:{s:0},end:{s:2},camera:false},{type:'add_layer',shot:'s',layer:{id:'l',name:'l',type:'text3d'}}]}).ok).toBe(true);
  expect(s.dispatch({author:'user',commands:fxPresetCommands('deepGlow-white-hot','shots/s/layers/l')!}).ok).toBe(true);
  expect(s.doc.shots[0]!.layers[0]!.stack.map(x=>x.type)).toEqual(['deepGlow']);expect(s.undo().ok).toBe(true);expect(s.doc.shots[0]!.layers[0]!.stack).toHaveLength(0);
 });
 for(const type of ['deepGlow','lightStreaks','lightSweep','flashPro'] as const)it(`${type}: входы живут до последнего чтения`,()=>{
  const passes=planFor(type,{}, {width:321,height:181,quality:'final'}).passes,last=lastReads(passes),live=new Set(['src']);
  passes.forEach((p,i)=>{expect(live.has(p.output)).toBe(false);for(const v of Object.values(p.inputs))expect(live.has(v)).toBe(true);live.add(p.output);for(const v of new Set(Object.values(p.inputs)))if(last.get(v)===i)live.delete(v);});expect(live.has('out')).toBe(true);
 });
});
