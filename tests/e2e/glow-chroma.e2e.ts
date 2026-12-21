import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it, expect } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('Chroma Key → Deep Glow через интерфейс и сохранение', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-keying-'));
  const file = path.join(dir, 'green.mp4');
  execFileSync(createRequire(import.meta.url)('ffmpeg-static') as string, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x00b140:s=320x180:r=10:d=2,drawbox=x=110:y=40:w=100:h=100:color=red:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', file]);
  const st = new Store(createProject({duration: 2, fps: 10, w: 320, h: 180}));
  const r = st.dispatch({author:'user',commands:[
    {type:'add_media',media:{id:'m',name:'green.mp4',file,kind:'video',w:320,h:180,dur:2,fps:10,alpha:false,audio:false}},
    {type:'add_shot',id:'s',name:'Зелёный фон',start:{s:0},end:{s:2},camera:false},
    {type:'add_layer',shot:'s',layer:{id:'bg',name:'Контрастный фон',type:'environment',params:{background:true,color:'#1b42e8'}}},
    {type:'add_layer',shot:'s',layer:{id:'l',name:'Зелёное видео',type:'media',source:'media:m',params:{fit:'fill'}}},
  ]});
  expect(r.ok).toBe(true); await saveProject(dir,st.doc,0); await mkdir(out,{recursive:true});
  const {app,page}=await launch(dir); const errors:string[]=[];
  page.on('console', m=>{if(m.type()==='error') errors.push(m.text());});
  try {
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
    await page.evaluate(`(m=>{m.setMode('scene');m.select({kind:'layer',shot:'s',id:'l'});m.seek(0.5);m.renderNow()})(window.__innerlight)`);
    await page.waitForTimeout(1800);
    const canvas=page.getByTestId('viewport'); const before=await canvas.screenshot();
    await page.screenshot({path:path.join(out,'glow-chroma-before.png')});
    await page.getByRole('button',{name:'Добавить эффект: Зелёное видео'}).click();
    await page.getByRole('button',{name:'Превью и пресеты…'}).click();
    const dialog=page.getByRole('dialog',{name:'Эффекты'});
    await dialog.getByRole('group',{name:'Категории эффектов'}).getByRole('button',{name:'Keying & Matte'}).click();
    await dialog.locator('[data-fx=chromaKey]').getByRole('button',{name:'Green Screen'}).click();
    await page.waitForTimeout(1000);
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.some(f=>f.type==='chromaKey')`)).toBe(true);
    await page.evaluate(`window.__innerlight.renderNow()`); await page.waitForTimeout(500);
    const after=await canvas.screenshot();
    await page.screenshot({path:path.join(out,'glow-chroma-key.png')});
    expect(after.equals(before)).toBe(false);
    await page.getByRole('button',{name:'Добавить эффект: Зелёное видео'}).click();
    await page.getByRole('button',{name:'Превью и пресеты…'}).click();
    const glowDialog=page.getByRole('dialog',{name:'Эффекты'});
    await glowDialog.getByRole('searchbox').fill('White Hot');
    await glowDialog.locator('[data-fx=deepGlow]').getByRole('button',{name:'White Hot',exact:true}).click();
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.map(x=>x.type)`)).toEqual(['chromaKey','deepGlow']);
    const glowCard=page.locator('[data-item=deepGlow]').last();
    const intensity=glowCard.getByRole('spinbutton',{name:'Интенсивность',exact:true});
    await intensity.fill('5'); await intensity.press('Enter');
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.find(f=>f.type==='deepGlow').params.intensity.value`)).toBe(5);
    await page.evaluate('window.__innerlight.undo()');
    const slider=glowCard.getByRole('slider',{name:'Регулировать: Интенсивность'});await slider.scrollIntoViewIfNeeded();
    const box=(await slider.boundingBox())!;const seq=await page.evaluate('window.__innerlight.store.seq') as number;
    await page.mouse.move(box.x+box.width*0.2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width*0.8,box.y+box.height/2,{steps:5});await page.mouse.up();
    expect(await page.evaluate('window.__innerlight.store.seq')).toBe(seq+1);
    await page.evaluate('window.__innerlight.undo()');
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.find(f=>f.type==='deepGlow').params.intensity.value`)).toBe(1.1);
    await page.evaluate(`window.__innerlight.renderNow()`); await page.waitForTimeout(500);
    expect((await canvas.screenshot()).equals(after)).toBe(false);
    await page.screenshot({path:path.join(out,'glow-chroma-stack.png')});
    const id = await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.find(f=>f.type==='chromaKey').id`) as string;
    const target = 'shots/s/layers/l';
    const changed = await page.evaluate(`window.__innerlight.dispatch([{type:'set_param',target:${JSON.stringify(target + '/stack/')}+${JSON.stringify(id)}+'/params/output',value:'alphaMatte'}])`);
    expect(changed).toBe(true);
    await page.evaluate(`window.__innerlight.renderNow()`); await page.waitForTimeout(500);
    const matte = await canvas.screenshot(); expect(matte.equals(after)).toBe(false);
    await page.screenshot({path:path.join(out,'glow-chroma-matte.png')});
    await page.evaluate(`window.__innerlight.undo()`);
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.find(f=>f.type==='chromaKey').params.output.value`)).toBe('composite');
    const keyed=await page.evaluate(`window.__innerlight.dispatch([{type:'set_keys',target:${JSON.stringify(target + '/stack/')}+${JSON.stringify(id)}+'/params/tolerance',keys:[{time:{s:0.5},v:0.35}]}])`);
    expect(keyed).toBe(true);
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.find(f=>f.type==='chromaKey').params.tolerance.keys.length`)).toBe(1);
    const sw=page.getByRole('switch',{name:'Включён: Chroma Key'}); await sw.click();
    expect(await sw.getAttribute('aria-checked')).toBe('false'); await page.evaluate(`window.__innerlight.undo()`);
    expect(await sw.getAttribute('aria-checked')).toBe('true');
    await page.evaluate(`window.__innerlight.flush()`);
    const second=await launch(dir);
    try {expect(await second.page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.some(f=>f.type==='chromaKey' && f.enabled && f.params.tolerance.keys.length===1)`)).toBe(true);}
    finally {await second.app.close();}
    expect(errors.filter(e=>/WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally {await app.close();await rm(dir,{recursive:true,force:true});}
},120000);
