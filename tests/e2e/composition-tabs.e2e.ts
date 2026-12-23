import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('открывает 3D-сцену, локальные ключи и возвращает состояние главной',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-tabs-'));
 const st=new Store(createProject({duration:20}));
 const setup=st.dispatch({author:'user',commands:[
  {type:'add_shot',id:'parent',name:'Родительский клип',start:{s:0},end:{s:2},camera:false},
  {type:'add_shot',id:'scene',name:'3D Ангар',start:{s:4},end:{s:10},camera:true},
  {type:'add_layer',shot:'scene',layer:{id:'title',type:'text3d',name:'Локальный титр'}},
  {type:'set_keys',target:'shots/scene/layers/title/params/scale',keys:[{id:'key1',time:{s:5},v:1,ease:'linear'},{id:'key2',time:{s:8},v:2,ease:'linear'}]},
  {type:'extract_composition',shot:'scene',id:'comp1',kind:'3d'},
 ]});
 expect(setup.ok,setup.ok?'':setup.error.message).toBe(true); await saveProject(dir,st.doc,0);
 let {app,page}=await launch(dir);
 try {
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
  await page.evaluate('window.__innerlight.zoom=180; window.__innerlight.seek(5)');
  await page.locator('.timeline .scroller').evaluate(el=>{el.scrollLeft=100});
  const scroll=await page.locator('.timeline .scroller').evaluate(el=>el.scrollLeft);
  await mkdir(path.join(out,'composition-tabs'),{recursive:true});
  await page.screenshot({path:path.join(out,'composition-tabs','main.png')});
  await page.getByRole('button',{name:'Открыть композицию 3D Ангар'}).click();
  expect(await page.getByRole('tab',{name:'3D Ангар'}).getAttribute('aria-selected')).toBe('true');
  expect(await page.locator('.timeline.scene').count()).toBe(1);
  expect(await page.locator('.timeline.scene').getByText('Локальный титр').count()).toBe(1);
  expect(await page.locator('.timeline.scene').getByText('Родительский клип').count()).toBe(0);
  await page.locator('.timeline.scene .n-layer',{hasText:'Локальный титр'}).click();
  expect(await page.locator('.timeline.scene .n-param').count()).toBe(0); // щелчок только выделяет, раскрывает стрелка
  await page.getByRole('button',{name:'Развернуть слой Локальный титр'}).click();
  expect(await page.locator('.timeline.scene .n-param').count()).toBeGreaterThan(0);
  expect(await page.locator('.timeline.scene .kf').count()).toBeGreaterThan(0);
  const key = (await page.locator('.timeline.scene .kf').first().boundingBox())!;
  await page.mouse.move(key.x + key.width / 2, key.y + key.height / 2);
  await page.mouse.down();
  await page.mouse.move(key.x + key.width / 2 + 90, key.y + key.height / 2, { steps: 8 });
  await page.mouse.up();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id==='title').params.scale.keys[0].time.s")).toBeGreaterThan(1);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id==='title').params.scale.keys[0].time.s")).toBe(1);
  await page.getByRole('button',{name:'Вьюпортов: 2'}).click();
  expect(await page.locator('.panes-2').count()).toBe(1);
  await page.getByRole('button',{name:'Вьюпортов: 4'}).click();
  expect(await page.locator('.panes-4').count()).toBe(1);
  await page.getByRole('button',{name:'Вьюпортов: 1'}).click();
  expect(await page.locator('.panes-1').count()).toBe(1);
  await page.getByRole('button',{name:'Вьюпортов: 2'}).click();
  await page.screenshot({path:path.join(out,'composition-tabs','scene.png')});
  await page.locator('.timeline.scene [aria-label="Линейка времени"]').click({position:{x:180,y:10}});
  expect(await page.evaluate('window.__innerlight.time')).toBe(2);
  await page.evaluate('window.__innerlight.zoom=120; window.__innerlight.changed()');
  await page.getByRole('tab',{name:'Главная'}).click();
  expect(await page.evaluate('window.__innerlight.time')).toBe(5);
  expect(await page.evaluate('window.__innerlight.zoom')).toBe(180);
  expect(await page.locator('.timeline .scroller').evaluate(el=>el.scrollLeft)).toBe(scroll);
  expect(await page.locator('.timeline .clip',{hasText:'Родительский клип'}).count()).toBe(1);
  await page.getByRole('tab',{name:'3D Ангар'}).click();
  expect(await page.evaluate('window.__innerlight.time')).toBe(2);
  expect(await page.evaluate('window.__innerlight.zoom')).toBe(120);
  await page.evaluate('window.__innerlight.flush()');
  await app.close();
  ({app,page}=await launch(dir));
  await page.getByRole('button',{name:'Открыть композицию 3D Ангар'}).click();
  expect(await page.locator('.timeline.scene').getByText('Локальный титр').count()).toBe(1);
 } finally { await app.close(); await rm(dir,{recursive:true,force:true}); }
},180000);
