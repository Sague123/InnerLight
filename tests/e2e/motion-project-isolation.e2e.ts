import {mkdtemp,rm} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {it,expect} from 'vitest';import {createProject} from '../../src/core/defaults.js';import {Store} from '../../src/core/store.js';import {saveProject} from '../../src/node/project-file.js';import {launch} from './launch.js';
it('точный кадр не переносится между проектами с одинаковыми seq и плейхедом',async()=>{
 const a=await mkdtemp(path.join(os.tmpdir(),'motion-project-a-'));const b=await mkdtemp(path.join(os.tmpdir(),'motion-project-b-'));
 const make=(color:string)=>{const s=new Store(createProject({duration:1,fps:2,w:320,h:180}));expect(s.dispatch({author:'user',commands:[{type:'add_shot',id:'s',name:'scene',start:{s:0},end:{s:1}},{type:'add_layer',shot:'s',layer:{id:'t',name:'title',type:'text3d',params:{text:'FRAME',size:0.5,color}}},{type:'add_stack',target:'shots/s/layers/t',item:{type:'motionBlur',params:{samples:3}}}]}).ok).toBe(true);return s.doc;};
 const da=make('#FF0000'), db=make('#0000FF');await saveProject(a,da,0);await saveProject(b,db,0);const {app,page}=await launch(a);
 try {
  await page.evaluate(`window.__innerlight.seek(0); window.__innerlight.setPreviewQuality('full')`);
  await page.evaluate(`window.__innerlight.renderExact()`);
  expect(await page.evaluate(`!!window.__innerlight.exactFor(0)`)).toBe(true);
  const r=await page.evaluate(async ({doc,dir})=>{const m=(window as any).__innerlight;await m.open({doc,seq:0,dir,name:'B',warnings:[]});return {same:!!m.exactFor(0),seq:m.store.seq,time:m.time};},{doc:db,dir:b});
  expect(r.seq).toBe(0);expect(r.time).toBe(0);expect(r.same).toBe(false);
  // Задерживаем создание bitmap: кадр проекта B успел рассчитаться, но проект уже сменился на A.
  await page.evaluate(`(()=>{const original=window.createImageBitmap.bind(window);window.createImageBitmap=async (...args)=>{await new Promise(resolve=>window.__releaseMotionBitmap=resolve);return original(...args)};void window.__innerlight.renderExact();})()`);
  await expect.poll(()=>page.evaluate(`typeof window.__releaseMotionBitmap === 'function'`),{timeout:30000}).toBe(true);
  await page.evaluate(async ({doc,dir})=>{await (window as any).__innerlight.open({doc,seq:0,dir,name:'A again',warnings:[]});},{doc:da,dir:a});
  await page.evaluate(`window.__releaseMotionBitmap()`);
  await expect.poll(()=>page.evaluate(`!window.__innerlight.exactBusy`),{timeout:30000}).toBe(true);
  expect(await page.evaluate(`!!window.__innerlight.exactFor(0)`)).toBe(false);
 }finally{await app.close();await rm(a,{recursive:true,force:true});await rm(b,{recursive:true,force:true});}
},90000);
