import {mkdtemp,rm} from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path'; import {expect,it} from 'vitest'; import {Store} from '../../src/core/store.js'; import {createProject} from '../../src/core/defaults.js'; import {saveProject} from '../../src/node/project-file.js'; import {launch} from './launch.js';
it('непустая дорожка требует подтверждения и Undo возвращает клип',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'inner-track-confirm-'));const s=new Store(createProject({duration:6}));const setup=s.dispatch({author:'user',commands:[{type:'add_video_track',track:{id:'v2',name:'V2'}},{type:'add_shot',id:'s',name:'Клип',start:{s:0},end:{s:4},track:'v2',camera:false}]});expect(setup.ok).toBe(true);await saveProject(dir,s.doc,0);
 const {app,page}=await launch(dir); try {
  const head=page.locator('.v-head').filter({has:page.getByLabel('Имя дорожки V2')});await head.click({button:'right'});
  page.once('dialog',d=>void d.dismiss());await page.getByRole('menuitem',{name:'Удалить видеодорожку'}).click();expect(await page.evaluate('window.__innerlight.doc.shots.length')).toBe(1);
  await head.click({button:'right'});page.once('dialog',d=>void d.accept());await page.getByRole('menuitem',{name:'Удалить видеодорожку'}).click();
  expect(await page.evaluate('window.__innerlight.doc.shots.length')).toBe(0);await page.getByRole('button',{name:'Отменить',exact:true}).click();expect(await page.evaluate('window.__innerlight.doc.shots[0].id')).toBe('s');expect(await page.evaluate('window.__innerlight.doc.videoTracks.length')).toBe(2);
 } finally {await app.close();await rm(dir,{recursive:true,force:true});}
},120000);
