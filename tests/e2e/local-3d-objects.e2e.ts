import { mkdir,mkdtemp,rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect,it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch,out } from './launch.js';

it('добавляет и удаляет 3D объект с Undo внутри сцены',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-3d-objects-'));
 const store=new Store(createProject({duration:12}));
 const setup=store.dispatch({author:'user',commands:[{type:'add_shot',id:'s',name:'Ангар',start:{s:2},end:{s:8},camera:true},{type:'extract_composition',shot:'s',id:'c',kind:'3d'}]});
 expect(setup.ok,setup.ok?'':setup.error.message).toBe(true);await saveProject(dir,store.doc,0);
 const {app,page}=await launch(dir);
 try {
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
  await page.getByRole('button',{name:'Открыть композицию Ангар'}).click();
  await page.locator('.dv-tab',{hasText:'Слои'}).click();
  await page.getByRole('button',{name:'Добавить объект'}).click();
  await page.getByRole('dialog',{name:'Добавить объект'}).getByRole('option',{name:/3D.текст/i}).click();
  const row=page.locator('.timeline.scene .n-layer',{hasText:/текст/i});
  expect(await row.count()).toBe(1); await row.click();
  const input=page.getByLabel('Позиция X',{exact:true}); await input.fill('1'); await input.press('Enter');
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.type==='text3d').params.position.value[0]")).toBe(1);
  await page.getByRole('button',{name:'Вьюпортов: 2'}).click();
  await mkdir(path.join(out,'local-3d-objects'),{recursive:true}); await page.screenshot({path:path.join(out,'local-3d-objects','scene.png')});
  await page.evaluate('window.__innerlight.select(null)');
  const camera=(await page.getByTestId('viewport-1').boundingBox())!;
  await page.mouse.click(camera.x+camera.width*0.67,camera.y+camera.height*0.49);
  expect(await page.evaluate("window.__innerlight.selection?.kind")).toBe('layer');
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id===window.__innerlight.selection.id)?.type")).toBe('text3d');
  const name=await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.type==='text3d').name") as string;
  await page.getByRole('button',{name:`Удалить объект ${name}`}).click();
  expect(await row.count()).toBe(0);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await row.count()).toBe(1);
  for (const n of [4,1]) {await page.getByRole('button',{name:`Вьюпортов: ${n}`}).click();expect(await page.locator(`.panes-${n}`).count()).toBe(1);}
  await page.getByRole('button',{name:'Воспроизвести',exact:true}).click();
  await expect.poll(()=>page.evaluate('window.__innerlight.time'),{timeout:10000}).toBeGreaterThan(0.1);
  await page.getByRole('button',{name:'Пауза',exact:true}).click();
  await page.getByRole('tab',{name:'Главная'}).click();
  expect(await page.locator('.timeline .clip',{hasText:'Ангар'}).count()).toBe(1);
  expect(await page.evaluate('window.__innerlight.doc.shots[0].layers.length')).toBe(0);
 } finally {await app.close();await rm(dir,{recursive:true,force:true});}
},180000);
