import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch } from './launch.js';

it('сохраняет локальные ключи сцены в проекте и открывает их повторно', async () => {
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-comp-e2e-'));
 const store=new Store(createProject());
 const setup=store.dispatch({author:'user',commands:[{type:'add_shot',id:'s',name:'Сцена',start:{s:2},end:{s:8},camera:false},{type:'add_layer',shot:'s',layer:{id:'title',type:'text3d',name:'Титр'}},{type:'set_keys',target:'shots/s/layers/title/params/scale',keys:[{id:'k',time:{s:3},v:1,ease:'linear'}]}]});
 expect(setup.ok).toBe(true); await saveProject(dir,store.doc,0);
 let {app,page}=await launch(dir);
 try {
  expect(await page.evaluate("window.__innerlight.dispatch([{type:'extract_composition',shot:'s',id:'comp1',kind:'3d'}], 'сцена')")).toBe(true);
  expect(await page.evaluate("window.__innerlight.dispatch([{type:'move_key',target:'compositions/comp1/layers/title/params/scale',key:'k',time:{s:2}}], 'ключ')")).toBe(true);
  await page.evaluate('window.__innerlight.flush()'); await app.close();
  ({app,page}=await launch(dir));
  expect(await page.evaluate("window.__innerlight.doc.shots[0].comp")).toBe('comp1');
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers[0].params.scale.keys[0].time.s")).toBe(2);
 } finally {await app.close(); await rm(dir,{recursive:true,force:true});}
},120000);
