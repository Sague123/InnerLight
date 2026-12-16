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
   await page.getByRole('button',{name:'Развернуть кривые Клип'}).click();
   expect(await page.locator('.clip-extra-curve').count()).toBe(0);
   const command = (s: string) => page.evaluate(`window.__innerlight.dispatch([${s}], 'тест')`);
   await command("{type:'set_keys',target:'shots/s/post/fx/params/intensity',keys:[{id:'k1',time:{s:2},v:0.5,ease:'linear'}]}");
   expect(await page.locator('.clip-extra-curve').count()).toBe(1);
   await mkdir(path.join(out,'key-rows'),{recursive:true});
   await page.screenshot({path:path.join(out,'key-rows','one-keyed.png')});
   await command("{type:'set_keys',target:'shots/s/post/fx/params/threshold',keys:[{id:'k2',time:{s:3},v:0.5,ease:'linear'}]}");
   expect(await page.locator('.clip-extra-curve').count()).toBe(2);
   await page.getByRole('button',{name:'Свернуть график Сила'}).click();
   const key=page.getByRole('button',{name:'Ключ Клип · Сила'}); const box=(await key.boundingBox())!;
   await page.screenshot({path:path.join(out,'key-rows','compact.png')});
   await page.mouse.move(box.x+box.width/2,box.y+box.height/2); await page.mouse.down(); await page.mouse.move(box.x+box.width/2+45,box.y+box.height/2,{steps:8}); await page.mouse.up();
   const after=await page.evaluate("window.__innerlight.doc.shots[0].post[0].params.intensity.keys[0].time.s");
   expect(after).toBeGreaterThan(2);
   await page.getByRole('button',{name:'Развернуть график Сила'}).click();
   expect(await page.getByRole('button',{name:'Ключ Клип · Сила'}).getAttribute('title')).toContain(Number(after).toFixed(3));
   await page.getByRole('button',{name:'Отменить',exact:true}).click();
   expect(await page.evaluate("window.__innerlight.doc.shots[0].post[0].params.intensity.keys[0].time.s")).toBe(2);
   await command("{type:'set_keys',target:'shots/s/post/fx/params/intensity',keys:[]}");
   expect(await page.locator('.clip-extra-curve').count()).toBe(1);
   await command("{type:'set_keys',target:'shots/s/post/fx/params/threshold',keys:[]}");
   expect(await page.locator('.clip-extra-curve').count()).toBe(0);
 } finally {await app.close(); await rm(dir,{recursive:true,force:true});}
},120000);
