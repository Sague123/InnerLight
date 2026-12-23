import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('независимые группы и фокус сохраняют ключи двух клипов', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-groups-'));
  const store = new Store(createProject({duration: 12}));
  const result = store.dispatch({author:'user', commands: [
    ...['a','b'].flatMap((id, i) => [
      {type:'add_shot', id, name: `Клип ${id}`, start:{s:i*5}, end:{s:i*5+4}, camera:false},
      {type:'add_stack', target:`shots/${id}`, item:{type:'bloom', id:`fx${id}`}},
      {type:'set_keys', target:`shots/${id}/post/fx${id}/params/intensity`, keys:[{time:{s:1},v:0.3,ease:'linear'},{time:{s:2},v:1,ease:'linear'}]},
      {type:'set_keys', target:`shots/${id}/params/speed`, keys:[{time:{s:0},v:-100,ease:'linear'},{time:{s:2},v:500,ease:'linear'}]},
    ]),
  ] as never });
  expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
  await saveProject(dir, store.doc, 0);
  const {app,page} = await launch(dir);
  try {
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920,1080));
    await page.getByRole('button',{name:'Развернуть кривые Клип a'}).click();
    const fold=(shot:string,group:string)=>page.locator(`.names [data-row="shots/${shot}#${group}"] .tr-fold`);
    const time=fold('a','time'), fx=fold('a','effects');
    const keys = await page.evaluate('JSON.stringify(window.__innerlight.doc.shots.map(s => ({speed:s.params.speed.keys, post:s.post})))');
    await time.click();
    expect(await time.getAttribute('aria-expanded')).toBe('false');
    expect(await fx.getAttribute('aria-expanded')).toBe('true');
    await mkdir(path.join(out,'clip-groups'),{recursive:true});
    await page.screenshot({path:path.join(out,'clip-groups','effects-open.png')});
    await fx.click();
    expect(await fx.getAttribute('aria-expanded')).toBe('false');
    await page.screenshot({path:path.join(out,'clip-groups','effects-closed.png')});
    await time.click(); await fx.click();
    expect(await time.getAttribute('aria-expanded')).toBe('true');
    await time.click();
    // фокус Velocity: график скорости выбранного клипа; строки и раскрытие не теряются
    await page.getByRole('button',{name:'Фокус Velocity'}).click();
    expect(await page.locator('.graph-dock .gk').count()).toBe(2);
    await page.locator('.timeline .clip',{hasText:'Клип b'}).click({position:{x:50,y:12}});
    expect(await page.getByRole('button',{name:'Фокус Velocity'}).getAttribute('aria-pressed')).toBe('true');
    await expect.poll(()=>page.locator('.graph-dock [data-curve]').evaluateAll(els=>els.map(e=>(e as HTMLElement).dataset.curve))).toEqual(['shots/b/params/speed']);
    await page.keyboard.press('Escape');
    expect(await page.locator('.graph-dock').count()).toBe(0); // до фокуса график был закрыт
    // выбран второй клип — у первого всё раскрыто так же, а второй раскрывается сам по себе
    expect(await time.getAttribute('aria-expanded')).toBe('false');
    expect(await fx.getAttribute('aria-expanded')).toBe('true');
    await page.getByRole('button',{name:'Развернуть кривые Клип b'}).click();
    const timeB=fold('b','time'), fxB=fold('b','effects');
    expect(await timeB.getAttribute('aria-expanded')).toBe('true');
    await fxB.click();
    expect(await fxB.getAttribute('aria-expanded')).toBe('false');
    expect(await fx.getAttribute('aria-expanded')).toBe('true');
    await fxB.click();
    expect(await fxB.getAttribute('aria-expanded')).toBe('true');
    expect(await page.evaluate('JSON.stringify(window.__innerlight.doc.shots.map(s => ({speed:s.params.speed.keys, post:s.post})))')).toBe(keys);
  } finally { await app.close(); await rm(dir,{recursive:true,force:true}); }
},120000);
