import { mkdir,mkdtemp,rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect,it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch,out } from './launch.js';

it('локальная сцена: текст, свет и камера, выбор, удаление, Undo и переоткрытие',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-3d-objects-'));
 const store=new Store(createProject({duration:12}));
 const setup=store.dispatch({author:'user',commands:[{type:'add_shot',id:'s',name:'Ангар',start:{s:2},end:{s:8},camera:true},{type:'extract_composition',shot:'s',id:'c',kind:'3d'}]});
 expect(setup.ok,setup.ok?'':setup.error.message).toBe(true);await saveProject(dir,store.doc,0);
 let {app,page}=await launch(dir);
 try {
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
  await page.getByRole('button',{name:'Открыть композицию Ангар'}).click();
  await page.locator('.dv-tab',{hasText:'Слои'}).click();
  for (const label of [/3D.текст/i,/^Свет$/i,/^Камера$/i]) {
   await page.getByRole('button',{name:'Добавить объект'}).click();
   await page.getByRole('dialog',{name:'Добавить объект'}).getByRole('option',{name:label}).click();
  }
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.map(l=>l.type)")).toEqual(['camera','text3d','light','camera']);
  await page.locator('[data-panel=layers] [data-layer]',{hasText:'Свет'}).click();
  await page.getByRole('button',{name:'Выше Свет'}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.map(l=>l.type)")).toEqual(['camera','light','text3d','camera']);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.map(l=>l.type)")).toEqual(['camera','text3d','light','camera']);
  const light=page.locator('.timeline.scene .n-layer',{hasText:'Свет'});
  await light.click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id===window.__innerlight.selection.id).type")).toBe('light');
  expect(await page.locator('[data-panel=inspector] h3').textContent()).toBe('Свет');
  await page.locator('[data-panel=layers]').getByRole('button',{name:'3D-текст',exact:true}).click();
  expect(await page.locator('[data-panel=inspector] h3').textContent()).toBe('3D-текст');
  await page.locator('.timeline.scene .n-layer',{hasText:'Камера'}).last().click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id===window.__innerlight.selection.id).type")).toBe('camera');
  await page.getByRole('button',{name:'Вьюпортов: 2'}).click();
  await mkdir(path.join(out,'local-3d-acceptance'),{recursive:true}); await page.screenshot({path:path.join(out,'local-3d-acceptance','scene.png')});
  await page.locator('[data-panel=layers] [data-layer]',{hasText:'Свет'}).click();
  await page.getByRole('button',{name:'Удалить объект Свет'}).click();
  expect(await light.count()).toBe(0);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await light.count()).toBe(1);
  await page.evaluate('window.__innerlight.flush()'); await app.close();
  ({app,page}=await launch(dir));
  await page.getByRole('button',{name:'Открыть композицию Ангар'}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.map(l=>l.type)")).toEqual(['camera','text3d','light','camera']);
  expect(await page.locator('.timeline.scene .n-layer',{hasText:'Свет'}).count()).toBe(1);
  await page.getByRole('tab',{name:'Главная'}).click();
  expect(await page.locator('.timeline .clip',{hasText:'Ангар'}).count()).toBe(1);
 } finally {await app.close();await rm(dir,{recursive:true,force:true});}
},180000);
