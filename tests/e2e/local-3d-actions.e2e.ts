import { mkdir,mkdtemp,rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect,it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch,out } from './launch.js';

it('локальные имя, видимость, solo и безопасный дубль с Undo',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-actions-'));
 const st=new Store(createProject({duration:12,w:320,h:180}));
 const setup=st.dispatch({author:'user',commands:[{type:'add_shot',id:'s',name:'Сцена',start:{s:2},end:{s:8},camera:true},{type:'add_layer',shot:'s',layer:{id:'text',type:'text3d',name:'Титр',params:{size:0.4}}},{type:'add_layer',shot:'s',layer:{id:'light',type:'light',name:'Свет'}},{type:'set_keys',target:'shots/s/layers/text/params/scale',keys:[{id:'oldkey',time:{s:3},v:1,ease:'linear'}]},{type:'extract_composition',shot:'s',id:'c',kind:'3d'}]});
 expect(setup.ok,setup.ok?'':setup.error.message).toBe(true);await saveProject(dir,st.doc,0);
 const {app,page}=await launch(dir);
 try {
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
  const before=await page.evaluate('window.__frame(3,160)');
  await page.getByRole('button',{name:'Открыть композицию Сцена'}).click();
  await page.locator('.dv-tab',{hasText:'Слои'}).click();
  await page.getByRole('button',{name:'Переименовать Титр'}).click();
  const rename=page.getByLabel('Новое имя Титр');await rename.fill('Заголовок');await rename.press('Enter');
  expect(await page.locator('.timeline.scene .n-layer',{hasText:'Заголовок'}).count()).toBe(1);
  await page.getByRole('button',{name:'Видимость Заголовок'}).click();
  expect(await page.evaluate('window.__frame(3,160)')).not.toBe(before);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate('window.__frame(3,160)')).toBe(before);
  await page.locator('[data-panel=layers] [data-layer]',{hasText:'Заголовок'}).click();
  await page.getByRole('button',{name:'Solo Заголовок'}).click();
  expect(await page.getByRole('button',{name:'Solo Заголовок'}).getAttribute('aria-pressed')).toBe('true');
  expect(await page.evaluate('window.__frame(3,160)')).toBe(before);
  await page.getByRole('tab',{name:'Главная'}).click();
  expect(await page.evaluate('window.__innerlight.solo.size')).toBe(0);
  await page.getByRole('tab',{name:'Сцена',exact:true}).last().click();
  expect(await page.getByRole('button',{name:'Solo Заголовок'}).getAttribute('aria-pressed')).toBe('true');
  await page.getByRole('button',{name:'Solo Заголовок'}).click();
  await page.getByRole('button',{name:'Дублировать Заголовок'}).click();
  const ids=await page.evaluate("window.__innerlight.doc.compositions[0].layers.filter(l=>l.type==='text3d').map(l=>({id:l.id,key:l.params.scale.keys[0].id}))") as {id:string;key:string}[];
  expect(ids).toHaveLength(2);expect(ids[0]!.id).not.toBe(ids[1]!.id);expect(ids[0]!.key).not.toBe(ids[1]!.key);
  await mkdir(path.join(out,'local-3d-actions'),{recursive:true}); await page.screenshot({path:path.join(out,'local-3d-actions','scene.png')});
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.filter(l=>l.type==='text3d').length")).toBe(1);
 } finally {await app.close();await rm(dir,{recursive:true,force:true});}
},120000);
