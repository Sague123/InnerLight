import {mkdtemp,mkdir,rm} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {it,expect} from 'vitest';
import {createProject} from '../../src/core/defaults.js';import {Store} from '../../src/core/store.js';import {saveProject} from '../../src/node/project-file.js';import {launch,out} from './launch.js';
import {GLOW_PRESETS} from '../../src/core/glow/params.js';
it('все четыре световых эффекта и пресеты через UI, Undo и открытие',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-glow-ui-'));const st=new Store(createProject({duration:1,fps:2,w:320,h:180}));
 expect(st.dispatch({author:'user',commands:[{type:'add_shot',id:'s',name:'Сцена',start:{s:0},end:{s:1}},{type:'add_layer',shot:'s',layer:{id:'t',name:'Титр',type:'text3d',params:{text:'LIGHT',size:0.7,color:'#FFBF80'}}}]}).ok).toBe(true);await saveProject(dir,st.doc,0);await mkdir(out,{recursive:true});
 let {app,page}=await launch(dir);const errors:string[]=[];page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 try{
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1440,900));
  await page.evaluate(`window.__innerlight.setMode('scene');window.__innerlight.select({kind:'layer',shot:'s',id:'t'});window.__innerlight.seek(0.5);window.__innerlight.renderNow()`);
  const types=()=>page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='t').stack.map(f=>f.type)`) as Promise<string[]>;
  const open=async(query:string)=>{await page.getByRole('button',{name:'Добавить эффект: Титр'}).click();await page.getByRole('button',{name:'Превью и пресеты…'}).click();const dlg=page.getByRole('dialog',{name:'Эффекты'});await dlg.getByRole('searchbox').fill(query);return dlg;};
  const pairs=[['deepGlow','Deep Glow','White Hot'],['lightStreaks','Light Streaks','Anamorphic'],['lightSweep','Light Sweep','Metallic Sweep'],['flashPro','Flash Pro','Red Impact']] as const;
  const images:string[]=[];
  for(const [type,label,preset] of pairs){
   let dialog=await open(label);const tile=dialog.locator(`[data-fx=${type}]`);const thumb=tile.locator('.fx-thumb img');await thumb.waitFor({timeout:30000});images.push((await thumb.getAttribute('src'))!);
   await page.screenshot({path:path.join(out,`glow25-browser-${type}.png`)});
   await tile.locator('.fx-main').click();expect((await types()).at(-1)).toBe(type);
   await page.getByRole('button',{name:'Отменить',exact:true}).click();expect((await types()).includes(type)).toBe(false);
   dialog=await open(preset);await dialog.locator(`[data-fx=${type}]`).getByRole('button',{name:preset,exact:true}).click();expect((await types()).at(-1)).toBe(type);
   const selected=GLOW_PRESETS.find(p=>p.type===type && p.name===preset)!;
   const values=await page.evaluate(`Object.fromEntries(Object.entries(window.__innerlight.doc.shots[0].layers.find(l=>l.id==='t').stack.at(-1).params).map(([k,v])=>[k,v.value]))`) as Record<string,unknown>;
   for(const [name,value] of Object.entries(selected.params))expect(values[name],`${preset}.${name}`).toEqual(value);
   await page.getByRole('button',{name:'Отменить',exact:true}).click();expect((await types()).includes(type)).toBe(false);
   await page.getByRole('button',{name:'Повторить',exact:true}).click();expect((await types()).at(-1)).toBe(type);
  }
  expect(new Set(images).size).toBeGreaterThanOrEqual(3);
  // Остальные встроенные варианты тоже проходят через браузер и общую историю.
  for(const preset of GLOW_PRESETS.filter(p=>!pairs.some(([, , name])=>name===p.name))){
   const before=await types(), dialog=await open(preset.name);
   await dialog.locator(`[data-fx=${preset.type}]`).getByRole('button',{name:preset.name,exact:true}).click();
   const values=await page.evaluate(`Object.fromEntries(Object.entries(window.__innerlight.doc.shots[0].layers.find(l=>l.id==='t').stack.at(-1).params).map(([k,v])=>[k,v.value]))`) as Record<string,unknown>;
   expect((await types()).at(-1)).toBe(preset.type);
   for(const [name,value] of Object.entries(preset.params))expect(values[name],`${preset.name}.${name}`).toEqual(value);
   await page.getByRole('button',{name:'Отменить',exact:true}).click();expect(await types()).toEqual(before);
  }
  await page.screenshot({path:path.join(out,'glow25-effects-stack.png')});
  await page.evaluate('window.__innerlight.flush()');await app.close();({app,page}=await launch(dir));
  expect(await types()).toEqual(['deepGlow','lightStreaks','lightSweep','flashPro']);
  expect(errors.filter(e=>/WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
 }finally{await app.close();await rm(dir,{recursive:true,force:true});}
},160000);
