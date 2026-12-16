import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('2D: локальные настройки и воспроизведение не двигают родителя; 3D виды сохраняются', async () => {
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-2d-'));
 const image=path.join(dir,'demo.png');
 execFileSync('/usr/bin/ffmpeg',['-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=640x360:rate=1','-frames:v','1','-threads','1',image]);
 const store=new Store(createProject({duration:20,fps:60}));
 const setup=store.dispatch({author:'user',commands:[
  {type:'add_media',media:{id:'img',name:'Изображение',file:image,kind:'image',w:640,h:360,dur:null,fps:null,alpha:false,audio:false}},
  {type:'add_shot',id:'s2',name:'2D Композиция',start:{s:2},end:{s:7},camera:false},
  {type:'add_layer',shot:'s2',layer:{id:'pic',type:'media',name:'Локальное изображение',source:'media:img',params:{space:'frame',fit:'fill'}}},
  {type:'set_keys',target:'shots/s2/layers/pic/params/opacity',keys:[{id:'k',time:{s:3},v:0.5,ease:'linear'}]},
  {type:'extract_composition',shot:'s2',id:'c2',kind:'2d'},
  {type:'add_shot',id:'s3',name:'3D Сцена',start:{s:9},end:{s:14},camera:true},
  {type:'extract_composition',shot:'s3',id:'c3',kind:'3d'},
 ]});
 expect(setup.ok,setup.ok?'':setup.error.message).toBe(true); await saveProject(dir,store.doc,0);
 const {app,page}=await launch(dir);
 try {
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
  await page.evaluate('window.__innerlight.seek(3)');
  await page.getByRole('button',{name:'Открыть композицию 2D Композиция'}).click();
  expect(await page.getByRole('tab',{name:'2D Композиция'}).getAttribute('aria-selected')).toBe('true');
  expect(await page.locator('.timeline.scene .n-layer').getByText('Локальное изображение').count()).toBe(1);
  expect(await page.locator('.timeline.scene').getByText('3D Сцена').count()).toBe(0);
  const fps=page.getByLabel('FPS композиции',{exact:true}); await fps.fill('12'); await fps.press('Enter');
  const duration=page.getByLabel('Длительность композиции',{exact:true}); await duration.fill('2'); await duration.press('Enter');
  expect(await page.evaluate("window.__innerlight.doc.compositions.find(c=>c.id==='c2').fps")).toBe(12);
  expect(await page.evaluate('window.__innerlight.doc.comp.fps')).toBe(60);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions.find(c=>c.id==='c2').duration")).toBe(5);
  await page.getByRole('button',{name:'Повторить',exact:true}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions.find(c=>c.id==='c2').duration")).toBe(2);
  await page.getByRole('button',{name:'Кадр вперёд'}).click();
  expect(await page.evaluate('window.__innerlight.time')).toBeCloseTo(1/12,5);
  await page.locator('.timeline.scene .n-layer',{hasText:'Локальное изображение'}).click();
  expect(await page.getByLabel('Позиция X',{exact:true}).count()).toBe(1);
  expect(await page.getByLabel('Позиция Y',{exact:true}).count()).toBe(1);
  expect(await page.getByLabel('Позиция Z',{exact:true}).count()).toBe(0);
  const x = page.getByLabel('Позиция X',{exact:true}); await x.fill('3'); await x.press('Enter');
  expect(await page.evaluate("window.__innerlight.doc.compositions.find(c=>c.id==='c2').layers[0].params.position.value")).toEqual([3,0,0]);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions.find(c=>c.id==='c2').layers[0].params.position.value")).toEqual([0,0,0]);
  await mkdir(path.join(out,'composition-2d'),{recursive:true});
  await page.screenshot({path:path.join(out,'composition-2d','2d.png')});
  await page.getByRole('button',{name:'Воспроизвести',exact:true}).click();
  await expect.poll(() => page.evaluate('window.__innerlight.time'),{timeout:10000}).toBeGreaterThan(0.2);
  await expect.poll(() => page.evaluate('window.__innerlight.playing'),{timeout:12000}).toBe(false);
  expect(await page.evaluate('window.__innerlight.time')).toBeCloseTo(2,3);
  await page.getByRole('tab',{name:'Главная'}).click();
  expect(await page.evaluate('window.__innerlight.time')).toBe(3);
  await page.getByRole('button',{name:'Открыть композицию 3D Сцена'}).click();
  for (const n of [2,4,1]) { await page.getByRole('button',{name:`Вьюпортов: ${n}`}).click(); expect(await page.locator(`.panes-${n}`).count()).toBe(1); }
  await page.getByRole('button',{name:'Воспроизвести',exact:true}).click();
  await expect.poll(() => page.evaluate('window.__innerlight.time'),{timeout:10000}).toBeGreaterThan(0.1);
  await page.getByRole('button',{name:'Пауза',exact:true}).click();
  await page.getByRole('tab',{name:'Главная'}).click();
  expect(await page.evaluate('window.__innerlight.time')).toBe(3);
 } finally {await app.close();await rm(dir,{recursive:true,force:true});}
},180000);
