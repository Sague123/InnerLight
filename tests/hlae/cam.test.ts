/** Разбор .cam: версии, заголовок, метки времени, пропуски, FOV. */
import { describe, expect, it } from 'vitest';
import { CamTrack, parseCam } from '../../src/core/hlae/cam.js';
import { engine4x3ToHfov, hfovToVfov, toSceneCamera } from '../../src/core/hlae/coords.js';
import { camFile } from './synth/writers.js';
import { cameraAt } from './synth/scene.js';

const rows = (n: number, fps: number, t0 = 812.4375) => Array.from({ length: n }, (_, k) => ({ time: t0 + k / fps, cam: cameraAt(k / Math.max(1, n - 1)) }));
const codes = (c: { issues: { code: string }[] }) => c.issues.map((i) => i.code);

describe('.cam: заголовок и версии', () => {
  it('версия 2, как пишет HLAE: колонки, частота, поза кадра без интерполяции', () => {
    const c = parseCam(camFile(rows(100, 500)));
    expect(c.version).toBe(2);
    expect(c.issues.filter((i) => i.level !== 'info')).toEqual([]);
    expect(c.timing!.fps).toBeCloseTo(500, 6);
    expect(c.timing!.nominalFps).toBe(500);
    expect(c.timing!.frameCount).toBe(100);
    expect(c.timing!.t0).toBeCloseTo(812.4375, 9);
    const tr = new CamTrack(c, 16 / 9);
    const s = tr.at(37)!;
    const want = cameraAt(37 / 99);
    expect(s.camera.position[0]).toBeCloseTo(want.position[0], 5);
    expect(s.camera.pitch).toBeCloseTo(want.pitch, 5);
    expect(s.camera.yaw).toBeCloseTo(want.yaw, 5);
    expect(s.camera.roll).toBeCloseTo(want.roll, 5);
    expect(s.camera.hfov).toBeCloseTo(want.hfov, 5);
    expect(s.held).toBe(false);
    expect(tr.at(100)).toBeNull();
    expect(tr.at(-1)).toBeNull();
    expect(tr.at(1.5)).toBeNull();
  });

  it('300 fps: метки с 6 знаками (шаг 0.003333/0.003334) — частота по наклону, а не по медиане', () => {
    const c = parseCam(camFile(rows(600, 300)));
    expect(Math.abs(c.timing!.fps - 300)).toBeLessThan(1e-3);
    expect(c.timing!.missing).toEqual([]);
    expect(c.timing!.maxJitter).toBeLessThan(0.01);
    // нестандартная частота не округляется: 239.76 остаётся 239.76
    const d = parseCam(camFile(rows(200, 239.76)));
    expect(d.timing!.fps).toBeCloseTo(239.76, 2);
    expect(d.timing!.nominalFps).toBeNull();
  });

  it('CRLF, BOM, лишние колонки и другой порядок channels', () => {
    const c = parseCam('\uFEFF' + camFile(rows(10, 500), { crlf: true }));
    expect(c.timing!.frameCount).toBe(10);
    const text = ['advancedfx Cam', 'version 2', 'channels fov time zRotation yRotation xRotation zPosition yPosition xPosition extra', 'DATA', '90 10.0 30 20 10 3 2 1 7', '90 10.002 31 20 10 3 2 1 7'].join('\n');
    const d = parseCam(text);
    expect(codes(d)).toContain('cam.channels.extra');
    expect([d.x[0], d.y[0], d.z[0], d.roll[0], d.pitch[0], d.yaw[0], d.fov[0]]).toEqual([1, 2, 3, 10, 20, 30, 90]);
  });

  it('неверные файлы: не .cam, версия 3, нет DATA, битые строки, нет колонок', () => {
    expect(codes(parseCam('hello'))).toContain('cam.magic');
    expect(codes(parseCam(camFile(rows(3, 500), { version: 3 })))).toContain('cam.version');
    expect(codes(parseCam('advancedfx Cam\nversion 2\n'))).toContain('cam.data');
    expect(codes(parseCam('advancedfx Cam\nversion 2\nchannels time xPosition\nDATA\n1 2\n'))).toContain('cam.channels');
    const broken = camFile(rows(5, 500)).replace(/\n([\d.]+) ([\d.-]+) /, '\n$1 NaN ');
    const b = parseCam(broken);
    expect(codes(b)).toContain('cam.row');
    expect(b.time.length).toBe(4);
    expect(codes(parseCam('advancedfx Cam\nversion 2\nDATA\n'))).toContain('cam.empty');
  });
});

describe('.cam: время', () => {
  it('пропущенные строки — кадры известны, поза предыдущего кадра с пометкой held', () => {
    const r = rows(60, 300).filter((_, k) => k !== 30 && k !== 31);
    const c = parseCam(camFile(r));
    expect(c.timing!.missing).toEqual([30, 31]);
    expect(c.timing!.frameCount).toBe(60);
    expect(codes(c)).toContain('cam.frame.missing');
    const tr = new CamTrack(c, 16 / 9);
    const h = tr.at(31)!;
    expect(h.held).toBe(true);
    expect(h.camera).toEqual(tr.at(29)!.camera);
    expect(tr.at(32)!.held).toBe(false);
  });

  it('время назад — ошибка; повтор метки — предупреждение и строка отброшена', () => {
    const r = rows(10, 500);
    const back = camFile([...r.slice(0, 5), r[6]!, r[5]!, ...r.slice(7)]);
    expect(parseCam(back).issues.find((i) => i.code === 'cam.time.backwards')?.level).toBe('error');
    const dup = parseCam(camFile([...r.slice(0, 5), r[4]!, ...r.slice(5)]));
    expect(dup.issues.find((i) => i.code === 'cam.time.duplicate')?.level).toBe('warning');
    expect(dup.time.length).toBe(10);
  });

  it('метки не на сетке (нет host_framerate) — предупреждение или ошибка', () => {
    const jit = rows(50, 500).map((x, k) => ({ ...x, time: x.time + (k % 5 === 3 ? 0.3 : 0) / 500 }));
    expect(codes(parseCam(camFile(jit)))).toContain('cam.time.jitter');
    const vfr = Array.from({ length: 40 }, (_, k) => ({ time: 100 + (k < 20 ? k / 500 : 20 / 500 + (k - 20) / 333), cam: cameraAt(0) }));
    const v = parseCam(camFile(vfr));
    expect(v.issues.some((i) => i.code === 'cam.time.irregular' || i.code === 'cam.time.jitter')).toBe(true);
  });
});

describe('.cam: FOV', () => {
  it('версия 2 — FOV горизонтальный кадра; v1 + scaleFov none — неоднозначность и режим engine4x3', () => {
    expect(parseCam(camFile(rows(3, 500))).fovMode).toBe('horizontal');
    const v1 = parseCam(camFile(rows(3, 500), { version: 1, scaleFov: 'none' }));
    expect(codes(v1)).toContain('cam.fov.ambiguous');
    const v1as = parseCam(camFile(rows(3, 500), { version: 1, scaleFov: 'alienSwarm' }));
    expect(codes(v1as)).not.toContain('cam.fov.ambiguous');
    const raw = camFile([{ time: 1, cam: { ...cameraAt(0), hfov: 90 } }, { time: 1.002, cam: { ...cameraAt(0), hfov: 90 } }], { version: 1, scaleFov: 'none' });
    const e = new CamTrack(parseCam(raw, '.cam', { fovMode: 'engine4x3' }), 16 / 9);
    expect(e.at(0)!.camera.hfov).toBeCloseTo(engine4x3ToHfov(90, 16 / 9), 9);
    expect(e.at(0)!.camera.hfov).toBeCloseTo(106.2602, 3);
  });

  it('v2: 90° по горизонтали → 58.72° по вертикали при 16:9; пересчёт 4:3 повторно не применяется', () => {
    const raw = camFile([{ time: 1, cam: { ...cameraAt(0), hfov: 90 } }, { time: 1 + 1 / 300, cam: { ...cameraAt(0), hfov: 90 } }]);
    for (const fovMode of [undefined, 'horizontal', 'engine4x3'] as const) {
      const cam = parseCam(raw, '.cam', fovMode ? { fovMode } : {});
      expect(cam.version).toBe(2);
      expect(cam.fovMode).toBe('horizontal');
      expect(codes(cam).includes('cam.fov.v2-no-rescale')).toBe(fovMode === 'engine4x3');
      const c = new CamTrack(cam, 16 / 9).at(0)!.camera;
      expect(c.hfov).toBe(90);
      const sc = toSceneCamera(c, 16 / 9);
      expect(sc.fov).toBeCloseTo(58.7155, 4);
      expect(sc.layer.fov).toBeCloseTo(58.72, 2);
      expect(hfovToVfov(90, 16 / 9)).toBeCloseTo(2 * Math.atan(9 / 16) * 180 / Math.PI, 12);
    }
  });
});
