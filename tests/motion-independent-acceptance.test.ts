import { describe,it,expect } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import { evaluate,frameShot } from '../src/core/evaluate.js';
import { launchMotionPreset } from '../src/core/motion/launch.js';
import { PRESET_IDS } from '../src/core/motion/presets.js';
function setup(id:string,speed:number){
 const s=new Store(createProject({duration:12,fps:30}));
 const r=s.dispatch({author:'user',commands:[{type:'add_media',media:{id:'m',name:'clip',file:'/tmp/clip.mp4',kind:'video',w:320,h:180,dur:10,fps:30,alpha:false,audio:false}},{type:'add_shot',id:'s',name:'shot',start:{s:1},end:{s:8},camera:false},{type:'add_layer',shot:'s',layer:{id:'l',name:'clip',type:'media',source:'media:m'}},{type:'set_param',target:'shots/s/params/speed',value:speed},{type:'add_marker',marker:{id:'k',name:'kick',time:{s:4}}}]});expect(r.ok).toBe(true);
 const x=launchMotionPreset(s.doc,id,'shots/s/layers/l',[{marker:'k'}]);if(!x.ok)throw Error(x.error);expect(s.dispatch({author:'user',commands:x.commands}).ok).toBe(true);return s;
}
describe('независимая проверка всех музыкальных пресетов',()=>{
 for(const id of PRESET_IDS)it(`${id}: один момент на треке при разных скоростях и переносе метки`,()=>{
  const stores=[100,400,-100,0].map(v=>setup(id,v));
  const value=(s:Store,t:number)=>frameShot(evaluate(s.doc,t),'s')!.layers[0]!.stack.map(x=>x.params);
  for(const t of [3.95,4,4.05,4.2,4.5])for(const s of stores.slice(1))expect(value(s,t)).toEqual(value(stores[0]!,t));
  for(const s of stores){expect(s.dispatch({author:'user',commands:[{type:'set_marker',marker:'k',time:{s:5}}]}).ok).toBe(true);}
  for(const t of [5,5.05,5.2])for(const s of stores.slice(1))expect(value(s,t)).toEqual(value(stores[0]!,t));
  expect(value(stores[0]!,5.05)).not.toEqual(value(setup(id,100),5.05));
 });
});
