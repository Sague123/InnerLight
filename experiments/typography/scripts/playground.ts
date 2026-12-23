/** Песочница на своей машине: node experiments/typography/scripts/run.mjs playground [--port 5177] → открыть адрес в браузере. */
import http from 'node:http';
import { BUNDLED, readFont } from '../src/node/bundled-fonts.js';
import { bundlePage } from '../src/node/bundle.js';

const i = process.argv.indexOf('--port'), port = i > 0 ? Number(process.argv[i + 1]) : 5177;
const js = await bundlePage('playground.ts'), files = new Map<string, Uint8Array>(await Promise.all(BUNDLED.map(async (f) => [`/fonts/${f}`, await readFont(f)] as const)));
const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Типографика — песочница</title><meta name="viewport" content="width=device-width">
<style>
:root{color-scheme:dark}body{margin:0;background:#16181d;color:#e6e7ea;font:14px/1.45 system-ui,sans-serif;display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:20px;padding:20px;box-sizing:border-box;min-height:100vh}
canvas{width:100%;height:auto;aspect-ratio:16/9;display:block;background:#000}aside{display:grid;gap:12px;align-content:start}label{display:grid;gap:4px;color:#a9adb8}
select,textarea,input[type=text],input[type=number],button{font:inherit;color:#e6e7ea;background:#22252c;border:1px solid #363a44;border-radius:6px;padding:7px 9px;box-sizing:border-box;width:100%}
textarea{height:74px;resize:vertical}:focus-visible{outline:2px solid #ffb020;outline-offset:1px}.row{display:flex;gap:8px;align-items:center;margin-top:10px}.row button{width:auto}.two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#scrub{flex:1;accent-color:#ffb020}#time{min-width:130px;color:#a9adb8;font-variant-numeric:tabular-nums}.check{display:flex;gap:8px;align-items:center}#note{min-height:1.4em}.bad{color:#ff8a8a}p{margin:0;color:#a9adb8}
@media(max-width:820px){body{grid-template-columns:1fr}}
</style>
<main><canvas id="view"></canvas><div class="row"><button id="play">Играть / пауза</button><button id="sound">Звук</button><input id="scrub" type="range" min="0" max="1" step="0.0001" value="0" aria-label="Время"><span id="time"></span></div><p id="note" role="status"></p></main>
<aside><label>Пресет<select id="preset"></select></label><p id="hint"></p><label>Текст (*слово* — акцент)<textarea id="text"></textarea></label>
<label>Метки, доли от 0 до 8<input id="marks" type="text" value="1, 2, 3, 5"></label><label class="check"><input id="exit" type="checkbox">Уход в конце</label>
<label>Шрифт<select id="font"></select></label><label>Свой TTF или OTF<input id="file" type="file" accept=".ttf,.otf,.ttc"></label>
<div class="two"><label>Кегль, px<input id="size" type="number" min="1"></label><label>Насыщенность<input id="weight" type="number" min="1" max="1000"></label><label>Трекинг<input id="tracking" type="number" step="0.01"></label><label>Интерлиньяж<input id="leading" type="number" step="0.05"></label></div>
<div class="row"><button id="undo">Отменить</button><button id="redo">Вернуть</button></div></aside>
<script>window.FONTS=${JSON.stringify([...files.keys()])}</script><script src="/page.js"></script></html>`;
http.createServer((q, r) => {
  const file = files.get(q.url ?? '');
  if (file) r.writeHead(200, { 'content-type': 'font/ttf' }).end(file);
  else if (q.url === '/page.js') r.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(js);
  else if (q.url === '/') r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  else r.writeHead(q.url === '/favicon.ico' ? 204 : 404).end();
}).listen(port, '127.0.0.1', () => console.log(`Песочница: http://127.0.0.1:${port}  (Ctrl+C — остановить)`));
