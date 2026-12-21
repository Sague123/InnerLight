import {mkdtemp,rm,writeFile} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';import {it,expect} from 'vitest';
import {createProject} from '../../src/core/defaults.js';import {Store} from '../../src/core/store.js';import {saveProject} from '../../src/node/project-file.js';import {launch} from './launch.js';
it('старые glow, bloom и flash на одинаковом входном кадре',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-legacy-fx-'));const s=new Store(createProject({duration:1,fps:2,w:320,h:180}));
 const setup=s.dispatch({author:'user',commands:[{type:'add_shot',id:'s',name:'s',start:{s:0},end:{s:1}},{type:'add_layer',shot:'s',layer:{id:'t',name:'Титр',type:'text3d',params:{text:'LIGHT',size:0.7,color:'#FFBF80'}}}]});expect(setup.ok).toBe(true);await saveProject(dir,s.doc,0);
 const {app,page}=await launch(dir);try{const values:Record<string,string>={};for(const [type,params] of [['glow',{intensity:1,radius:0.3}],['bloom',{intensity:1,threshold:0.4}],['flash',{amount:0.4}]] as const){
 expect(await page.evaluate(`window.__innerlight.addEffects('shots/s/layers/t',[{type:${JSON.stringify(type)},params:${JSON.stringify(params)}}])`)).toBe(true);
 const image=await page.evaluate(`window.__frame(0.5,320)`) as string;values[type]=createHash('sha256').update(Buffer.from(image,'base64')).digest('hex');await page.evaluate('window.__innerlight.undo()');
 }expect(Object.keys(values)).toHaveLength(3);if(process.env.LEGACY_CAPTURE)await writeFile(process.env.LEGACY_CAPTURE,JSON.stringify(values,null,2));}finally{await app.close();await rm(dir,{recursive:true,force:true});}
},120000);
