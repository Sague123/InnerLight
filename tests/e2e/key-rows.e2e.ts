import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('показывает только параметры с ключами и перемещает свёрнутый ключ', async () => {
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-keys-'));
 const st=new Store(createProject({duration:12}));
 const r=st.dispatch({author:'user',commands:[{type:'add_shot',id:'s',name:'Клип',start:{s:0},end:{s:8},camera:false},{type:'add_stack',target:'shots/s',item:{type:'bloom',id:'fx'}}]});
 expect(r.ok).toBe(true); await saveProject(dir,st.doc,0);
 const {app,page}=await launch(dir);
 try {
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
   const toolbar = page.locator('.timeline .toolbar');
   for (const name of ['+ Аудио', '+ Медиа', '+ Шот', 'Разрезать · S', 'Текст песни…']) expect(await toolbar.getByRole('button',{name,exact:true}).count()).toBe(0);
   await page.getByRole('button',{name:'Лезвие'}).click();
   expect(await page.getByRole('button',{name:'Лезвие'}).getAttribute('aria-pressed')).toBe('true');
   await page.locator('section.browser .br-body').click({button:'right',position:{x:20,y:200}});
   expect(await page.getByRole('menuitem',{name:'Импорт аудио…',exact:true}).isVisible()).toBe(true);
   await page.keyboard.press('Escape');
   await page.locator('.dv-tab',{hasText:'Библиотека'}).click();
   await page.getByRole('button', {name:'Шоты', exact:true}).click();
   expect(await page.locator('.tile').filter({hasText:'Шот · 1 такт'}).count()).toBe(1);
   await page.getByRole('button',{name:'Выбор'}).click();
   await page.getByRole('button',{name:'Развернуть кривые Клип'}).click();
   expect(await page.locator('.names .n-param').count()).toBe(0);
   const command = (s: string) => page.evaluate(`window.__innerlight.dispatch([${s}], 'тест')`);
   await command("{type:'set_keys',target:'shots/s/post/fx/params/intensity',keys:[{id:'k1',time:{s:2},v:0.5,ease:'linear'}]}");
   expect(await page.locator('.names .n-param').count()).toBe(1);
   await mkdir(path.join(out,'key-rows'),{recursive:true});
   await page.screenshot({path:path.join(out,'key-rows','one-keyed.png')});
   await command("{type:'set_keys',target:'shots/s/post/fx/params/threshold',keys:[{id:'k2',time:{s:3},v:0.5,ease:'linear'}]}");
   expect(await page.locator('.names .n-param').count()).toBe(2);
   const key=page.getByRole('button',{name:/^Ключ Клип · .*Сила$/}); const box=(await key.boundingBox())!;
   await page.screenshot({path:path.join(out,'key-rows','compact.png')});
   await page.mouse.move(box.x+box.width/2,box.y+box.height/2); await page.mouse.down(); await page.mouse.move(box.x+box.width/2+45,box.y+box.height/2,{steps:8}); await page.mouse.up();
   const after=await page.evaluate("window.__innerlight.doc.shots[0].post[0].params.intensity.keys[0].time.s");
   expect(after).toBeGreaterThan(2);
   // ромб стоит ровно на новом времени, и на графике ключ там же
   const x0=(await page.locator('.timeline .scroller .content').first().boundingBox())!.x, zoom=await page.evaluate('window.__innerlight.zoom') as number;
   const centre=async()=>{const b=(await key.boundingBox())!;return b.x+b.width/2;};
   expect(await centre()).toBeCloseTo(x0+Number(after)*zoom,0);
   await page.keyboard.press('g');
   const onGraph=(await page.locator('.graph-dock .gk').boundingBox())!;
   expect(onGraph.x+onGraph.width/2).toBeCloseTo(await centre(),0);
   await page.keyboard.press('g');
   await page.getByRole('button',{name:'Отменить',exact:true}).click();
   expect(await page.evaluate("window.__innerlight.doc.shots[0].post[0].params.intensity.keys[0].time.s")).toBe(2);
   await command("{type:'set_keys',target:'shots/s/post/fx/params/intensity',keys:[]}");
   expect(await page.locator('.names .n-param').count()).toBe(1);
   await command("{type:'set_keys',target:'shots/s/post/fx/params/threshold',keys:[]}");
   expect(await page.locator('.names .n-param').count()).toBe(0);
 } finally {await app.close(); await rm(dir,{recursive:true,force:true});}
},120000);
