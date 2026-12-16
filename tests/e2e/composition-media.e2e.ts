import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('переносит медиа в локальную 2D-композицию, редактирует и сохраняет', async () => {
 const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-2d-media-'));
 const video = path.join(dir,'video.mp4'), image = path.join(dir,'image.png');
 for (const args of [['-f','lavfi','-i','testsrc2=size=640x360:rate=10:duration=2','-c:v','libx264','-threads','1',video], ['-f','lavfi','-i','color=red:s=640x360','-frames:v','1','-threads','1',image]]) execFileSync('/usr/bin/ffmpeg',['-loglevel','error','-y',...args]);
 const s = new Store(createProject({duration:20}));
 const setup=s.dispatch({author:'user',commands:[
 {type:'add_media',media:{id:'v',name:'video.mp4',file:video,kind:'video',w:640,h:360,dur:2,fps:10,alpha:false,audio:false}},
 {type:'add_media',media:{id:'i',name:'image.png',file:image,kind:'image',w:640,h:360,dur:null,fps:null,alpha:false,audio:false}},
 {type:'add_shot',id:'s',name:'2D Композиция',start:{s:2},end:{s:10},camera:false},
 {type:'add_layer',shot:'s',layer:{id:'original',type:'media',name:'Исходный слой',source:'media:i'}},
 {type:'extract_composition',shot:'s',id:'c',kind:'2d'}]});
 expect(setup.ok,setup.ok?'':setup.error.message).toBe(true); await saveProject(dir,s.doc,0);
 let {app,page}=await launch(dir);
 try {
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
  await page.getByRole('button',{name:'Открыть композицию 2D Композиция'}).click();
  for (const text of ['Длительность, с','Частота кадров, FPS','Ширина, px','Высота, px']) expect(await page.getByText(text,{exact:true}).isVisible()).toBe(true);
  expect(await page.evaluate('window.__innerlight.time')).toBe(0);
  await page.getByRole('button',{name:'Кадр вперёд'}).click();
  const fps = await page.evaluate("window.__innerlight.doc.compositions.find((c)=>c.id==='c').fps") as number;
  expect(await page.evaluate('window.__innerlight.time') as number).toBeCloseTo(1 / fps, 4);
  await page.keyboard.press('Home');
  expect(await page.getByText('Импорт файлов…',{exact:true}).isVisible()).toBe(true);
  expect(await page.getByRole('button',{name:'Добавить video.mp4 в прекомп'}).isVisible()).toBe(true);
  await mkdir(path.join(out,'composition-media'),{recursive:true}); await page.screenshot({path:path.join(out,'composition-media','2d-settings.png')});
  await page.getByRole('button',{name:'Добавить image.png в прекомп'}).click();
  expect(await page.evaluate('window.__innerlight.doc.compositions[0].layers.length')).toBe(2);
  expect(await page.evaluate('window.__innerlight.doc.shots.length')).toBe(1);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate('window.__innerlight.doc.compositions[0].layers.length')).toBe(1);
  const parentBefore=await page.evaluate('JSON.stringify(window.__innerlight.doc.shots)');
  const section=page.locator('section[aria-label="Медиа проекта"]');
  if (!await section.isVisible()) { await page.getByRole('button',{name:'Панели',exact:true}).click(); await page.getByRole('menuitemcheckbox',{name:'Медиа проекта'}).click(); }
  const source=section.locator('[draggable=true]',{hasText:'video.mp4'}); const a=(await source.boundingBox())!;
  const target=(await page.locator('.timeline.scene .scroller').boundingBox())!;
  const beforeFrame=await page.evaluate('window.__frame(3.5,160)');
  await page.mouse.move(a.x+15,a.y+15); await page.mouse.down(); await page.mouse.move(target.x+100,target.y+40,{steps:20}); await page.mouse.up();
  await expect.poll(()=>page.evaluate("window.__innerlight.doc.compositions[0].layers.length")).toBe(2);
  const layer=page.getByRole('button',{name:'Интервал слоя video.mp4'}); expect(await layer.isVisible()).toBe(true);
  const added=await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.name==='video.mp4')") as {localRange: {start: number; end: number}};
  expect(added.localRange.end-added.localRange.start).toBeCloseTo(2,4);
  expect(await page.evaluate('window.__frame(3.5,160)')).not.toBe(beforeFrame);
  await page.locator('.timeline.scene .n-layer',{hasText:'video.mp4'}).click();
  expect(await page.getByLabel('Позиция X',{exact:true}).isVisible()).toBe(true);
  expect(await page.getByLabel('Позиция Y',{exact:true}).isVisible()).toBe(true);
  expect(await page.getByLabel('Позиция Z',{exact:true}).count()).toBe(0);
  await mkdir(path.join(out,'composition-media'),{recursive:true}); await page.screenshot({path:path.join(out,'composition-media','2d-visual.png')});
  const b=(await layer.boundingBox())!; await page.mouse.move(b.x+b.width/2,b.y+b.height/2); await page.mouse.down(); await page.mouse.move(b.x+b.width/2+40,b.y+b.height/2,{steps:10}); await page.mouse.up();
  await expect.poll(()=>page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.name==='video.mp4').localRange.start")).toBeGreaterThan(added.localRange.start);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.name==='video.mp4').localRange.start")).toBe(added.localRange.start);
  const edge=page.getByLabel('Конец слоя video.mp4'); const eb=(await edge.boundingBox())!;
  await page.mouse.move(eb.x+eb.width/2,eb.y+eb.height/2); await page.mouse.down(); await page.mouse.move(eb.x+eb.width/2-20,eb.y+eb.height/2,{steps:10}); await page.mouse.up();
  await expect.poll(()=>page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.name==='video.mp4').localRange.end")).toBeLessThan(added.localRange.end);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.name==='video.mp4').localRange.end")).toBe(added.localRange.end);
  await page.evaluate('window.__innerlight.flush()'); await app.close(); ({app,page}=await launch(dir));
  expect(await page.evaluate('window.__innerlight.doc.shots.length')).toBe(1);
  expect(await page.evaluate('JSON.stringify(window.__innerlight.doc.shots)')).toBe(parentBefore);
  expect(await page.evaluate('window.__innerlight.doc.compositions[0].layers.length')).toBe(2);
  await page.getByRole('button',{name:'Открыть композицию 2D Композиция'}).click(); expect(await page.getByRole('button',{name:'Интервал слоя video.mp4'}).isVisible()).toBe(true);
 } finally { await app.close(); await rm(dir,{recursive:true,force:true}); }
},180000);
