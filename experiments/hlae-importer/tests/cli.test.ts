/**
 * CLI — та же точка входа, что у человека: `node --experimental-strip-types src/cli.ts …` (= `npm run cli -- …`).
 * Отдельный процесс, настоящие файлы синтетических записей.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, inject, it } from 'vitest';
import { projectSource, sourceToThree } from '../src/core/coords.ts';
import { dist } from '../src/core/math.ts';
import type { ImportPlan } from '../src/core/types.ts';
import { takeCamera } from '../src/synth/make.ts';
import { MARKERS } from '../src/synth/scene.ts';

const root = path.resolve(import.meta.dirname, '..');

function cli(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', path.join(root, 'src', 'cli.ts'), ...args], { cwd: root });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code: code ?? -1, out, err }));
  });
}

let acc: string, tmp: string;
beforeAll(async () => {
  acc = inject('acc');
  tmp = await mkdtemp(path.join(os.tmpdir(), 'hlae-cli-'));
});

describe('CLI', () => {
  it('help — код 0; без папки — подсказка и код 2', async () => {
    const h = await cli('help');
    expect(h.code).toBe(0);
    expect(h.out).toContain('npm run cli -- scan');
    const n = await cli('scan');
    expect(n.code).toBe(2);
  });

  it('scan: таблица проходов, дерево слоёв, камера; JSON-план и HTML на диске', async () => {
    const json = path.join(tmp, 'plan.json'), html = path.join(tmp, 'preview.html');
    const r = await cli('scan', path.join(acc, 'Мой клип 300fps'), '--json', json, '--html', html, '--project-fps', '60');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('дубль A');
    expect(r.out).toMatch(/300(\.\d+)? ?fps/i);
    const plan = JSON.parse(await readFile(json, 'utf8')) as ImportPlan;
    expect(plan.schema).toBe('innerlight.hlae-import-plan/1');
    expect(plan.takes).toHaveLength(1);
    expect(plan.takes[0]!.precomp.layers.length).toBeGreaterThan(5);
    expect(await readFile(html, 'utf8')).toContain('<html');
    // временные файлы атомарной записи не остались
    expect((await readdir(tmp)).filter((f) => f.includes('.tmp'))).toEqual([]);
  });

  it('scan --assign переназначает неизвестный проход', async () => {
    const base = await cli('scan', path.join(acc, 'Мой клип 300fps'), '--json');
    const before = (JSON.parse(base.out) as ImportPlan).takes[0]!.passes.find((p) => p.name.includes('zzz_custom'))!;
    expect(before.role).toBe('unknown');
    const r = await cli('scan', path.join(acc, 'Мой клип 300fps'), '--json', '--assign', `${before.name}=particles`);
    expect(r.code, r.err).toBe(0);
    const t = (JSON.parse(r.out) as ImportPlan).takes[0]!;
    const after = t.passes.find((p) => p.id === before.id)!;
    expect(after.role).toBe('particles');
    expect(after.roleSource).toBe('manual');
    expect(t.precomp.layers.find((l) => l.source === after.source)).toMatchObject({ role: 'particles', visible: true, blend: 'screen' });
  });

  it('scan несуществующей папки — ошибка, код 1', async () => {
    const r = await cli('scan', path.join(tmp, 'нет-такой'));
    expect(r.code).toBe(1);
  });

  it('sample --frame: кадр камеры и проходов в одном времени take', async () => {
    const r = await cli('sample', path.join(acc, 'rec_500fps'), '--take', 'take0000', '--frame', '42');
    expect(r.code, r.err).toBe(0);
    const s = JSON.parse(r.out);
    expect(s.displayFrame).toBe(42);
    expect(s.camera.frame).toBe(42);
    for (const p of Object.values(s.passes) as { index: number }[]) expect(p.index).toBe(42);
  });

  it('разные частоты: --phase, --stream-offset, --stream-fps; кадр k — показанный кадр видео', async () => {
    const dir = path.join(acc, 'rec_mixed');
    const def = await cli('scan', dir);
    expect(def.out).toContain('sync.phase.unknown');
    expect(def.out).toMatch(/Синхронизация: по показанному кадру «normal» 60 fps; .*камера ×5.*фаза: начало \(не подтверждена/);
    const s = JSON.parse((await cli('sample', dir, '--frame', '9', '--phase', 'center')).out);
    expect(s).toMatchObject({ displayFrame: 9, phase: 'center', phaseSource: 'user', camera: { frame: 47 } });
    expect(s.passes['pass-depth']).toMatchObject({ index: 46, held: true, heldFrom: 47 });
    const off = JSON.parse((await cli('sample', dir, '--frame', '3', '--phase', 'center', '--stream-offset', 'depth=1f')).out);
    expect(off.passes['pass-depth'].index).toBe(16);
    const plan = JSON.parse((await cli('scan', dir, '--json', '--stream-fps', 'depth=60')).out) as ImportPlan;
    expect(plan.takes[0]!.issues.map((i) => i.code)).toContain('pass.duration.mismatch');
    const bad = await cli('scan', dir, '--stream-offset', 'depth=abc');
    expect(bad.code).toBe(1);
    // Depth Pick на кадре 9: кадр глубины 47 пропущен — отказ (код 1)
    const k = 9, cam = takeCamera({ frames: 150 }, 5 * k + 2);
    const q = projectSource(cam, MARKERS[0]!, { w: 320, h: 180 })!;
    const a = await cli('anchor', dir, '--phase', 'center', '--depth', '--frame', String(k), '--px', String(Math.floor(q.x) + 0.5), '--py', String(Math.floor(q.y) + 0.5));
    expect(a.code).toBe(1);
    expect(a.out).toContain('depth.frame.missing');
  });

  it('anchor --depth: Null в точке метки на стене', async () => {
    const k = 30, cam = takeCamera({ frames: 100 }, k);
    const q = projectSource(cam, MARKERS[0]!, { w: 320, h: 180 })!;
    const r = await cli('anchor', path.join(acc, 'rec_500fps'), '--take', 'take0000', '--depth', '--frame', String(k), '--px', String(Math.floor(q.x) + 0.5), '--py', String(Math.floor(q.y) + 0.5), '--verify', '10,60');
    expect(r.code, r.err + r.out).toBe(0);
    const a = JSON.parse(r.out.slice(0, r.out.lastIndexOf('}') + 1));
    expect(a.method).toBe('depth-pick');
    expect(dist(a.source, MARKERS[0]!)).toBeLessThan(8); // пиксель 320×180 на стене ≈ несколько единиц
    expect(dist(a.position, sourceToThree(MARKERS[0]!))).toBeLessThan(0.2);
  });

  it('anchor --pick ×3: триангуляция без глубины', async () => {
    const vp = { w: 320, h: 180 };
    const picks = [0, 40, 70].map((k) => { const q = projectSource(takeCamera({ frames: 100 }, k), MARKERS[1]!, vp)!; return ['--pick', `${k}:${q.x}:${q.y}`]; }).flat();
    const r = await cli('anchor', path.join(acc, 'rec_500fps'), '--take', 'take0000', ...picks);
    expect(r.code, r.err + r.out).toBe(0);
    const a = JSON.parse(r.out.slice(0, r.out.lastIndexOf('}') + 1));
    expect(a.method).toBe('triangulation');
    expect(dist(a.source, MARKERS[1]!)).toBeLessThan(0.5);
  });

  it('proxy: без --run только команды; в папку записи писать нельзя', async () => {
    const dry = await cli('proxy', path.join(acc, 'rec_500fps'), '--take', 'take0000', '--out', path.join(tmp, 'cache'));
    expect(dry.code, dry.err).toBe(0);
    expect(dry.out).toContain('--run');
    const bad = await cli('proxy', path.join(acc, 'rec_500fps'), '--take', 'take0000', '--out', path.join(acc, 'rec_500fps', 'take0000', 'cache'));
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('исходники не меняем');
  });
});
