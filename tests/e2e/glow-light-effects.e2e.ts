import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out } from './launch.js';

it('световые эффекты на тексте меняют кадр и отменяются',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-light-fx-'));await saveProject(dir,demoStore().doc,0);await mkdir(out,{recursive:true});
 const {app,page}=await launch(dir);const errors:string[]=[];page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 try {
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
  await page.evaluate(`(m=>{m.setMode('scene');m.select({kind:'layer',shot:'a',id:'title'});m.seek(2);m.renderNow()})(window.__innerlight)`);
  const frame=()=>page.evaluate(`window.__frame(2,320)`) as Promise<string>;
  const base=await frame();
  for(const [type,params] of [
    ['lightSweep',{position:0.5,width:300,intensity:3}],
    ['flashPro',{intensity:2,color:'#FF2010'}],
    ['lightStreaks',{threshold:0,intensity:5,length:700}],
  ] as const){
   const accepted=await page.evaluate(`window.__innerlight.addEffects('shots/a/layers/title',[{type:${JSON.stringify(type)},params:${JSON.stringify(params)}}])`);
   expect(accepted).toBe(true);
   const result=await frame();expect(result,type).not.toBe(base);
   await page.evaluate('window.__innerlight.renderNow()');await page.waitForTimeout(250);await page.screenshot({path:path.join(out,`glow-${type}.png`)});
   await page.evaluate('window.__innerlight.undo()');expect(await frame(),type).toBe(base);
  }
  expect(errors.filter(e=>/WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
 }finally{await app.close();await rm(dir,{recursive:true,force:true});}
},120000);
