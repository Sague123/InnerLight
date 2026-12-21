import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('Glow после Luma Key: UI, снимки и PNG-экспорт', async () => {
  const dir=await mkdtemp(path.join(os.tmpdir(),'inner-black-project-'));
  const mediaDir=await mkdtemp(path.join(os.tmpdir(),'inner-black-source-'));
  const exportedDir=await mkdtemp(path.join(os.tmpdir(),'inner-black-export-'));
  const video=path.join(mediaDir,'light-on-black.mp4');
  execFileSync(createRequire(import.meta.url)('ffmpeg-static') as string,['-loglevel','error','-y','-f','lavfi','-i','color=black:s=320x180:r=2:d=1,drawbox=x=110:y=40:w=100:h=100:color=white:t=fill','-c:v','libx264','-pix_fmt','yuv420p','-threads','1',video]);
  const st=new Store(createProject({duration:1,fps:2,w:320,h:180}));
  const setup=st.dispatch({author:'user',commands:[{type:'add_shot',id:'s',name:'Сцена',start:{s:0},end:{s:1},camera:false},{type:'add_layer',shot:'s',layer:{id:'bg',name:'Синий фон',type:'environment',params:{background:true,color:'#1b42e8'}}}]});
  expect(setup.ok).toBe(true);await saveProject(dir,st.doc,0);await mkdir(out,{recursive:true});
  const {app,page}=await launch(dir);const errors:string[]=[];page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  try {
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
    // Тот же пункт импорта и IPC, что у пользователя: подменяем только системный выбор файла.
    await app.evaluate(({dialog},f)=>{dialog.showOpenDialog=(async()=>({canceled:false,filePaths:[f]})) as never;},video);
    const browser=page.locator('section.browser'); await browser.waitFor(); await page.waitForTimeout(500);
    const b=(await browser.locator('.br-body').boundingBox())!;
    await page.mouse.click(b.x+b.width/2,b.y+b.height-6,{button:'right'});
    await page.getByRole('menuitem',{name:'Импорт…',exact:true}).click();
    await expect.poll(()=>page.evaluate('window.__innerlight.doc.media.length'),{timeout:20000}).toBe(1);
    const mediaId=await page.evaluate('window.__innerlight.doc.media[0].id') as string;
    // Слой привязан к реально импортированному ресурсу, команды те же, что у редактора.
    expect(await page.evaluate(`window.__innerlight.dispatch([{type:'add_layer',shot:'s',layer:{id:'l',name:'Свет на чёрном',type:'media',source:'media:' + ${JSON.stringify(mediaId)},params:{fit:'fill'}}}])`)).toBe(true);
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'l'});m.seek(0);m.setPreviewQuality('full');m.renderNow()})(window.__innerlight)`);
    // Явно запрашиваем видеокадр через обычный seek: прокси может открыться асинхронно.
    await page.evaluate('window.__innerlight.seek(0.5); window.__innerlight.renderNow()');await page.waitForTimeout(700);
    await page.evaluate('window.__innerlight.seek(0); window.__innerlight.renderNow()');
    const pixels=()=>page.locator('[data-testid=viewport]').evaluate((src:HTMLCanvasElement)=>{const c=document.createElement('canvas');c.width=320;c.height=180;const g=c.getContext('2d')!;g.drawImage(src,0,0,320,180);const pixel=(x:number,y:number)=>Array.from(g.getImageData(x,y,1,1).data);return {background:pixel(25,25),subject:pixel(140,75)};});
    // Импортированный видеокадр приходит асинхронно: не снимать пустой вьюпорт за «до».
    await expect.poll(async()=>{const p=await pixels();return p.background[0]!<30 && p.background[1]!<30 && p.background[2]!<30 && p.subject[0]!>180;},{timeout:20000}).toBe(true);
    await page.screenshot({path:path.join(out,'glow-stack-before.png')});
    await page.getByRole('button',{name:'Добавить эффект: Свет на чёрном'}).click();
    await page.getByRole('button',{name:'Превью и пресеты…'}).click();
    const dialog=page.getByRole('dialog',{name:'Эффекты'});
    await dialog.getByRole('searchbox').fill('Remove Black');
    await dialog.locator('[data-fx=lumaKey]').getByRole('button',{name:'Remove Black',exact:true}).click();
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.some(x=>x.type==='lumaKey')`)).toBe(true);
    await page.evaluate('window.__innerlight.renderNow()');
    await expect.poll(async()=>{const p=await pixels();return p.background[2]!>p.background[0]!+30 && p.subject[0]!>180;},{timeout:20000}).toBe(true);
    await page.screenshot({path:path.join(out,'glow-stack-after.png')});
    const beforeGlow = await page.locator('[data-testid=viewport]').screenshot();
    await page.getByRole('button',{name:'Добавить эффект: Свет на чёрном'}).click();
    await page.getByRole('button',{name:'Превью и пресеты…'}).click();
    const glowDialog=page.getByRole('dialog',{name:'Эффекты'});
    await glowDialog.getByRole('searchbox').fill('White Hot');
    await glowDialog.locator('[data-fx=deepGlow]').getByRole('button',{name:'White Hot',exact:true}).click();
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.map(x=>x.type)`)).toEqual(['lumaKey','deepGlow']);
    await page.evaluate('window.__innerlight.renderNow()');await page.waitForTimeout(1000);
    const afterGlow = await page.locator('[data-testid=viewport]').screenshot();
    expect(afterGlow.equals(beforeGlow)).toBe(false);
    await page.screenshot({path:path.join(out,'glow-stack-glow.png')});
    // Считаем только созданные после установки перехватчика текстуры/буферы. Это не измерение VRAM драйвера.
    await page.evaluate(`(() => { const p=WebGL2RenderingContext.prototype; const made=new Set(); const oldC=p.createTexture,oldD=p.deleteTexture; p.createTexture=function(){const x=oldC.call(this); if(x)made.add(x); return x}; p.deleteTexture=function(x){made.delete(x); return oldD.call(this,x)}; window.__keyingTextures=made; })()`);
    const scrub=async()=>{for(let i=0;i<8;i++){await page.evaluate(`window.__innerlight.seek(${i%2 ? 0.5 : 0}); window.__innerlight.renderNow()`);await page.waitForTimeout(80);}};
    await scrub();const warm=await page.evaluate('window.__keyingTextures.size') as number;
    await scrub();const end=await page.evaluate('window.__keyingTextures.size') as number;
    console.log(`texture objects after warmup/repeated scrub: ${warm}/${end}`); expect(end).toBeLessThanOrEqual(warm+2);
    await page.evaluate(`window.__innerlight.setMode('montage');window.__innerlight.seek(0);window.__innerlight.renderNow()`);await page.waitForTimeout(1000);
    const preview=await page.locator('[data-testid=viewport]').evaluate((c:HTMLCanvasElement)=>c.toDataURL('image/png'));
    await page.screenshot({path:path.join(out,'glow-stack-preview.png')});
    await page.getByRole('button',{name:'Экспорт',exact:true}).click();
    await page.getByRole('combobox',{name:'Формат',exact:true}).selectOption('png');await page.getByRole('combobox',{name:'Размер',exact:true}).selectOption('1');await page.getByRole('combobox',{name:'Motion blur',exact:true}).selectOption('1');await page.waitForTimeout(250);
    await page.evaluate(p=>(window as any).__exportStart(p),exportedDir);
    const error=await page.locator('.palette.export .err').allTextContents();expect(error).toEqual([]);
    const png=(await readFile(path.join(exportedDir,'frame_00001.png'))).toString('base64');
    const stats=await page.evaluate(async ({preview,png})=>{
      const load=(src:string)=>new Promise<HTMLImageElement>((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=reject;i.src=src;});
      const [a,b]=await Promise.all([load(preview),load('data:image/png;base64,'+png)]);const c=document.createElement('canvas');c.width=320;c.height=180;const g=c.getContext('2d')!;
      g.drawImage(a,0,0,320,180);const p=g.getImageData(0,0,320,180).data;g.clearRect(0,0,320,180);g.drawImage(b,0,0,320,180);const q=g.getImageData(0,0,320,180).data;
      let sum=0,max=0;for(let i=0;i<p.length;i+=4)for(let k=0;k<3;k++){const d=Math.abs(p[i+k]!-q[i+k]!);sum+=d;max=Math.max(max,d)}
      const pixel=(x:number,y:number)=>Array.from(q.slice((y*320+x)*4,(y*320+x)*4+4));return {mean:sum/(320*180*3),max,background:pixel(25,25),subject:pixel(160,90)};
    },{preview,png});
    console.log('preview/export Remove Black',JSON.stringify(stats));
    await writeFile(path.join(out,'glow-stack-measurements.json'),JSON.stringify({textures:{warm,end},stats},null,2));
    expect(stats.background[2]!).toBeGreaterThan(stats.background[0]!+30); expect(stats.subject[0]!).toBeGreaterThan(180);expect(stats.mean).toBeLessThan(3);
    expect(errors.filter(e=>/WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally {await app.close();await rm(dir,{recursive:true,force:true});await rm(mediaDir,{recursive:true,force:true});await rm(exportedDir,{recursive:true,force:true});}
},180000);
