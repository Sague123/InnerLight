import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('два локальных блока двигаются с Undo и сохраняют влияние на кадр',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-layer-block-'));
 execFileSync('/usr/bin/ffmpeg',['-loglevel','error','-y','-f','lavfi','-i','color=red:s=160x90','-frames:v','1','-threads','1',path.join(dir,'red.png')]);
 execFileSync('/usr/bin/ffmpeg',['-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=160x90:rate=10:duration=4','-c:v','libx264','-pix_fmt','yuv420p','-threads','1',path.join(dir,'blue.mp4')]);
 const s=new Store(createProject({duration:12,w:320,h:180}));
 const setup=s.dispatch({author:'user',commands:[
  {type:'add_media',media:{id:'red',name:'red',file:path.join(dir,'red.png'),kind:'image',w:160,h:90,dur:null,fps:null,alpha:false,audio:false}},
  {type:'add_media',media:{id:'blue',name:'blue',file:path.join(dir,'blue.mp4'),kind:'video',w:160,h:90,dur:4,fps:10,alpha:false,audio:false}},
  {type:'add_shot',id:'shot',name:'2D сцена',start:{s:2},end:{s:8},camera:false},
  ...['red','blue'].map((color)=>({type:'add_layer',shot:'shot',layer:{id:color+'layer',type:'media',name:color,source:`media:${color}`,params:{space:'frame',fit:'fill'}}})),
  {type:'set_keys',target:'shots/shot/layers/bluelayer/params/opacity',keys:[{id:'k',time:{s:2.5},v:0.8,ease:'linear'}]},
  {type:'extract_composition',shot:'shot',id:'comp',kind:'2d'},
  {type:'set_local_layer_range',comp:'comp',layer:'bluelayer',start:0,end:2},
  {type:'set_local_layer_range',comp:'comp',layer:'redlayer',start:0,end:4},
 ]});
 expect(setup.ok,setup.ok?'':setup.error.message).toBe(true); await saveProject(dir,s.doc,0);
 let {app,page}=await launch(dir);
 try {
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
  const before=await page.evaluate('window.__frame(2.5,160)');
  await page.getByRole('button',{name:'Открыть композицию 2D сцена'}).click();
  expect(await page.locator('.local-layer-block').count()).toBe(2);
  await page.getByRole('button',{name:/^Развернуть слой .*blue/}).click();
  const diamond = (await page.locator('.timeline.scene .kf').first().boundingBox())!;
  await page.mouse.move(diamond.x+diamond.width/2,diamond.y+diamond.height/2); await page.mouse.down(); await page.mouse.move(diamond.x+diamond.width/2+45,diamond.y+diamond.height/2,{steps:5}); await page.mouse.up();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id==='bluelayer').params.opacity.keys[0].time.s")).toBeGreaterThan(0.5);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id==='bluelayer').params.opacity.keys[0].time.s")).toBe(0.5);
  await mkdir(path.join(out,'local-layer-blocks'),{recursive:true});
  await page.screenshot({path:path.join(out,'local-layer-blocks','timeline.png')});
  const b=(await page.getByRole('button',{name:'Интервал слоя blue'}).boundingBox())!;
  const zoom=await page.evaluate('window.__innerlight.zoom') as number;
  await page.mouse.move(b.x+b.width/2,b.y+b.height/2); await page.mouse.down(); await page.mouse.move(b.x+b.width/2+zoom,b.y+b.height/2,{steps:8}); await page.mouse.up();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id==='bluelayer').localRange.start")).toBeCloseTo(1,1);
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id==='bluelayer').params.opacity.keys[0].time.s")).toBeCloseTo(1.5,1);
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id==='redlayer').localRange.start")).toBe(0);
  const after=await page.evaluate('window.__frame(2.5,160)'); expect(after).not.toBe(before);
  expect(await page.evaluate('window.__frame(3.5,160)')).toBe(before);
  const edge=(await page.getByLabel('Начало слоя blue').boundingBox())!;
  await page.mouse.move(edge.x+edge.width/2,edge.y+edge.height/2); await page.mouse.down(); await page.mouse.move(edge.x+edge.width/2+zoom/2,edge.y+edge.height/2,{steps:5}); await page.mouse.up();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id==='bluelayer').params.opacity.keys[0].time.s")).toBeCloseTo(1.5,1);
  expect(await page.evaluate('window.__frame(3.5,160)')).toBe(before);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  await page.getByRole('button',{name:'Повторить',exact:true}).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id==='bluelayer').localRange.start")).toBeCloseTo(1.5,1);
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  await page.getByRole('button',{name:'Отменить',exact:true}).click();
  expect(await page.evaluate('window.__frame(2.5,160)')).toBe(before);
  await page.getByRole('button',{name:'Повторить',exact:true}).click();
  await page.evaluate('window.__innerlight.flush()'); await app.close();
  ({app,page}=await launch(dir));
  expect(await page.evaluate("window.__innerlight.doc.compositions[0].layers.find(l=>l.id==='bluelayer').localRange.start")).toBeCloseTo(1,1);
  expect(await page.evaluate('window.__frame(2.5,160)')).toBe(after);
  expect(await page.evaluate('window.__innerlight.doc.shots[0].start.s')).toBe(2);
 } finally {await app.close(); await rm(dir,{recursive:true,force:true});}
},120000);
