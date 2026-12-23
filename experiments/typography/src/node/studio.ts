/**
 * Безголовый Chromium с движком и прототипом внутри: кадры для тестов и демо. Рисует через SwiftShader — это проверка картинки,
 * а не скорости на настоящей видеокарте. Нет браузера — launchStudio() возвращает null, тесты помечаются пропущенными.
 */
import { existsSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { ProjectDoc } from '../../../../src/core/schema.js';
import { bundlePage } from './bundle.js';
import { BUNDLED, readFont } from './bundled-fonts.js';

type Sink = (index: number, bytes: Buffer) => void | Promise<void>;
export interface StudioFont { bytes: Uint8Array; origin: 'project' | 'bundled' | 'system' }

export class Studio {
  #sinks = new Map<string, Sink>();
  #files = new Map<string, Uint8Array>();
  #n = 0;
  private constructor(readonly browser: Browser, readonly server: http.Server, readonly url: string, readonly html: string, readonly js: string) {}

  static async launch(): Promise<Studio | null> {
    const exe = [process.env.TYPO_CHROMIUM, '/opt/pw-browsers/chromium', undefined].filter((x) => x === undefined || (x && existsSync(x)));
    const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'];
    let browser: Browser | null = null;
    for (const executablePath of exe) {
      try { browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), args }); break; } catch { /* следующий вариант */ }
    }
    if (!browser) return null;
    const js = await bundlePage('page.ts'), html = '<!doctype html><meta charset="utf-8"><body><script src="/page.js"></script>';
    let self: Studio | null = null;
    const server = http.createServer((q, r) => { void self!.#serve(q, r); });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    self = new Studio(browser, server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`, html, js);
    return self;
  }

  async #serve(q: http.IncomingMessage, r: http.ServerResponse) {
    const url = q.url ?? '/';
    if (q.method === 'POST') {
      const parts: Buffer[] = [];
      for await (const p of q) parts.push(p as Buffer);
      const [, , key, i] = url.split('/');
      try { await this.#sinks.get(key!)?.(Number(i ?? 0), Buffer.concat(parts)); r.writeHead(204).end(); } catch (e) { r.writeHead(500).end(String(e)); }
      return;
    }
    const file = this.#files.get(url);
    if (file) { r.writeHead(200, { 'content-type': 'font/ttf' }).end(file); return; }
    if (url === '/page.js') { r.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(this.js); return; }
    if (url === '/favicon.ico') { r.writeHead(204).end(); return; }
    if (url === '/') { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(this.html); return; }
    r.writeHead(404).end();
  }

  serveFile(bytes: Uint8Array): string { const u = `/f/${++this.#n}`; this.#files.set(u, bytes); return u; }
  /** Адрес, на который страница шлёт байты. */
  sink(fn: Sink): { path: string; done: () => void } { const k = `s${++this.#n}`; this.#sinks.set(k, fn); return { path: `/sink/${k}`, done: () => { this.#sinks.delete(k); } }; }

  /** Новая страница с загруженными шрифтами (встроенные + свои). */
  async page(fonts: StudioFont[] = []): Promise<StudioPage> {
    const page = await this.browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(this.url);
    const list = [...fonts, ...(await Promise.all(BUNDLED.map(async (f) => ({ bytes: await readFont(f), origin: 'bundled' as const }))))];
    await page.evaluate((u) => (window as unknown as { typo: import('../web/page.js').PageApi }).typo.fonts(u), list.map((f) => ({ url: this.serveFile(f.bytes), origin: f.origin })));
    return new StudioPage(this, page, errors);
  }

  async close() { await this.browser.close(); await new Promise((ok) => this.server.close(ok)); }
}

type Api = import('../web/page.js').PageApi;
export class StudioPage {
  constructor(readonly studio: Studio, readonly page: Page, readonly errors: string[]) {}
  async open(doc: ProjectDoc) { await this.page.evaluate((d) => (window as unknown as { typo: Api }).typo.open(d), doc); }
  geometry(t: number): Promise<ReturnType<Api['geometry']>> { return this.page.evaluate((x) => (window as unknown as { typo: Api }).typo.geometry(x), t); }
  renderer(): Promise<string> { return this.page.evaluate(() => (window as unknown as { typo: Api }).typo.renderer()); }
  measure(bytes: Uint8Array, weight: number, italic: boolean, text: string) {
    return this.page.evaluate((a) => (window as unknown as { typo: Api }).typo.measure(a.url, a.weight, a.italic, a.text), { url: this.studio.serveFile(bytes), weight, italic, text });
  }
  /** Тексты кадра на прозрачном фоне, RGBA сверху вниз. */
  async raster(t: number, view = 1): Promise<Buffer> {
    let got: Buffer | null = null;
    const s = this.studio.sink((_, b) => { got = b; });
    await this.page.evaluate((a) => (window as unknown as { typo: Api }).typo.raster(a.t, a.view, a.to), { t, view, to: s.path });
    s.done();
    return got!;
  }
  /** Кадры через FrameRenderer, RGBA снизу вверх. */
  async frames(times: number[], onFrame: Sink, view = 1, mb = 1): Promise<void> {
    const s = this.studio.sink(onFrame);
    try { await this.page.evaluate((a) => (window as unknown as { typo: Api }).typo.frames(a.times, a.view, a.to, a.mb), { times, view, to: s.path, mb }); } finally { s.done(); }
  }
  async frame(t: number, view = 1, mb = 1): Promise<Buffer> { let b: Buffer | null = null; await this.frames([t], (_, x) => { b = x; }, view, mb); return b!; }
  close() { return this.page.close(); }
}
