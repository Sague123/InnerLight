/** Кадры последовательности для окна (TGA → RGBA, PNG как есть), защита пути и «Собрать файлы» для папки кадров. */
import { mkdtemp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeTga, frameFile, readSequenceFrame } from '../../src/node/hlae/seqframe.js';
import { collectFiles } from '../../src/node/media.js';
import { tga } from './synth/writers.js';

const px = (w: number, h: number) => Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 37 + (i >> 2)) & 255);

describe('TGA', () => {
  it('без сжатия, 32 и 24 бита, сверху вниз — RGBA как было', () => {
    const rgba = px(5, 3);
    expect(Array.from(decodeTga(tga(5, 3, rgba, true)).data)).toEqual(Array.from(rgba));
    const opaque = Uint8Array.from(rgba, (v, i) => (i % 4 === 3 ? 255 : v));
    expect(Array.from(decodeTga(tga(5, 3, rgba, false)).data)).toEqual(Array.from(opaque));
  });

  it('RLE (тип 10), начало снизу', () => {
    // 2×2, 24 бита, низ-лево: строка 0 файла — нижняя. Пакет-повтор из 3 красных + сырой пакет из 1 синего.
    const head = new Uint8Array(18); head[2] = 10; head[12] = 2; head[14] = 2; head[16] = 24; head[17] = 0;
    const body = [0x82, 0, 0, 255, 0x00, 255, 0, 0];
    const d = decodeTga(Uint8Array.from([...head, ...body])).data;
    // сверху: строка 1 файла (красный, синий), снизу: строка 0 (красный, красный)
    expect(Array.from(d)).toEqual([255, 0, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
  });

  it('обрезанный файл — ошибка, а не мусор', () => {
    const b = tga(4, 4, px(4, 4), true);
    expect(() => decodeTga(b.subarray(0, b.length - 5))).toThrow(/обрезан/);
  });
});

describe('кадр папки', () => {
  it('только имя файла внутри папки', () => {
    expect(frameFile('/rec/depth', '00001.tga')).toBe(path.join('/rec/depth', '00001.tga'));
    for (const bad of ['../x.tga', 'a/b.tga', 'a\\b.tga', '..', '']) expect(() => frameFile('/rec/depth', bad)).toThrow();
  });

  it('снизу вверх — те же строки в обратном порядке (без второго прохода с переворотом)', () => {
    const rgba = px(5, 3), file = tga(5, 3, rgba, true), row = 5 * 4;
    const down = decodeTga(file).data, up = decodeTga(file, true).data;
    for (let y = 0; y < 3; y++) expect(Array.from(up.subarray(y * row, (y + 1) * row))).toEqual(Array.from(down.subarray((2 - y) * row, (3 - y) * row)));
  });

  it('PNG и TGA — байты как есть (декодирует окно), EXR — не картинка', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-seq-'));
    await writeFile(path.join(dir, '00000.tga'), tga(2, 2, px(2, 2), true));
    await writeFile(path.join(dir, '00000.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(path.join(dir, '00000.exr'), Buffer.from([0x76, 0x2f, 0x31, 0x01]));
    const f = await readSequenceFrame(dir, '00000.tga');
    expect(f.kind).toBe('tga');
    expect(Array.from(decodeTga(f.bytes).data)).toEqual(Array.from(px(2, 2)));
    expect(await readSequenceFrame(dir, '00000.png')).toMatchObject({ kind: 'encoded' });
    await expect(readSequenceFrame(dir, '00000.exr')).rejects.toThrow(/не показываются/);
  });
});

describe('«Собрать файлы»: папка кадров копируется целиком, исходник не меняется', () => {
  it('копия в media/, имя не затирает существующее', async () => {
    const src = await mkdtemp(path.join(os.tmpdir(), 'innerlight-rec-'));
    const seq = path.join(src, 'depth');
    await mkdir(seq);
    for (let i = 0; i < 3; i++) await writeFile(path.join(seq, `0000${i}.tga`), tga(2, 2, px(2, 2), true));
    const proj = await mkdtemp(path.join(os.tmpdir(), 'innerlight-proj-'));
    await mkdir(path.join(proj, 'media', 'depth'), { recursive: true }); // уже есть такое имя
    const map = await collectFiles(proj, [seq]);
    expect(map[seq]).toBe('media/depth (2)');
    expect((await readdir(path.join(proj, 'media', 'depth (2)'))).sort()).toEqual(['00000.tga', '00001.tga', '00002.tga']);
    expect(await readFile(path.join(seq, '00001.tga'))).toEqual(await readFile(path.join(proj, 'media', 'depth (2)', '00001.tga')));
    expect((await readdir(path.join(proj, 'media'))).filter((n) => n.startsWith('.'))).toEqual([]); // временной папки не осталось
  });
});
