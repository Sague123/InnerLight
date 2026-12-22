import { useState } from 'react';
import { PASS_ROLES, ROLE_LABELS, type ImportOptions, type PassRole, type StreamOverride, type TakePlan } from '../../../core/hlae/types.js';
import type { Issue } from '../../../core/hlae/issues.js';
import type { AppModel } from '../model.js';

/**
 * «Импорт → HLAE Take»: отчёт о найденной записи и настройки до импорта. Ничего не угадывается молча: что не записано в файлах
 * (фаза, кодировка глубины, ручной FPS), показано предупреждением и выбирается человеком. Исходные файлы только читаются.
 */
export function HlaeImportDialog({ model }: { model: AppModel }) {
  const h = model.hlae!;
  const take = h.plan.takes[h.take];
  const [showInfo, setShowInfo] = useState(false);
  const issues = [...h.plan.issues, ...(take?.issues ?? [])];
  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  const info = issues.filter((i) => i.level === 'info');
  const set = (patch: Partial<ImportOptions>) => void model.rescanHlae(patch);
  const stream = (key: string, o: StreamOverride | null) => {
    const streams = { ...(h.opts.streams ?? {}) };
    if (o) streams[key] = o; else delete streams[key];
    set({ streams });
  };
  const display = take?.precomp.sync.display ? take.passes.find((p) => p.id === take.precomp.sync.display) : undefined;
  return (
    <div className="palette-back" onMouseDown={() => !h.busy && model.closeHlae()}>
      <div className="palette export hlae" role="dialog" aria-label="Импорт HLAE Take" onMouseDown={(e) => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 4px' }}>Импорт → HLAE Take</h3>
        <p className="quiet small mono" style={{ margin: '0 0 10px', wordBreak: 'break-all' }}>{h.plan.root}</p>
        {h.plan.takes.length > 1 && (
          <div className="kv">
            <span className="quiet">Запись</span>
            <select aria-label="Запись" value={h.take} onChange={(e) => { model.hlae = { ...h, take: Number(e.target.value) }; model.changed(); }}>
              {h.plan.takes.map((t, i) => <option key={t.id} value={i}>{t.name}</option>)}
            </select>
          </div>
        )}
        {!take ? <p className="err small">В папке нет записи HLAE: нет .cam, видео или последовательностей кадров.</p> : <TakeReport take={take} opts={h.opts} set={set} stream={stream} busy={h.busy} />}
        {take && display && (
          <div className="kv" style={{ marginTop: 10 }}>
            <span className="quiet">Фаза</span>
            <select aria-label="Фаза" value={take.precomp.sync.phase} disabled={h.busy} onChange={(e) => set({ phase: e.target.value as ImportOptions['phase'] })}>
              <option value="start">начало выдержки</option>
              <option value="center">середина выдержки</option>
              <option value="end">конец выдержки</option>
            </select>
          </div>
        )}
        {take?.precomp.sync.phaseSource === 'default' && take.precomp.sync.finer.length > 0 && (
          <p className="warn small" role="note">Фаза не записана в файлах — выбрано «начало». Если видео писали с размытием (sampler) — выберите «середину» и сверьте по точке привязки.</p>
        )}
        <Issues title="Ошибки" list={errors} kind="err" />
        <Issues title="Предупреждения" list={warnings} kind="warn" />
        {info.length > 0 && <button className="ghost small" onClick={() => setShowInfo(!showInfo)}>{showInfo ? 'Скрыть' : 'Показать'} подробности ({info.length})</button>}
        {showInfo && <Issues title="" list={info} kind="quiet" />}
        {h.error && <p className="err small" role="alert">{h.error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12, gap: 8 }}>
          <button className="ghost" onClick={() => model.closeHlae()} disabled={h.busy}>Отмена</button>
          <button className="primary" disabled={h.busy || !take || errors.length > 0} onClick={() => model.importHlaeTake()}>{h.busy ? 'Разбор…' : 'Импортировать'}</button>
        </div>
      </div>
    </div>
  );
}

function Issues({ title, list, kind }: { title: string; list: Issue[]; kind: 'err' | 'warn' | 'quiet' }) {
  if (!list.length) return null;
  return (
    <div className={`${kind} small hlae-issues`} aria-label={title || 'Подробности'}>
      {title && <b>{title}</b>}
      <ul style={{ margin: '2px 0 6px', paddingLeft: 18 }}>{list.map((i, n) => <li key={n}>{i.where ? <span className="mono">{i.where}: </span> : null}{i.message}</li>)}</ul>
    </div>
  );
}

/** «0.0033» — секунды времени take; «1f» — кадры этого потока (по его FPS). Пусто — без сдвига. */
function parseOffset(s: string): StreamOverride | null | undefined {
  const t = s.trim().replace(',', '.');
  if (!t) return null;
  const f = /^(-?\d+(?:\.\d+)?)\s*[fFкК]$/.exec(t);
  if (f) return { offsetFrames: Number(f[1]) };
  const n = Number(t);
  return Number.isFinite(n) ? { offset: n } : undefined;
}

const fmtFps = (x: number | null) => (x === null ? '—' : +x.toFixed(4) === Math.round(x) ? String(Math.round(x)) : x.toFixed(4));
const SOURCE: Record<string, string> = {
  container: 'из видео', 'camera-timestamps': 'по меткам .cam', 'video-in-take': 'как у видео', 'inherited-camera': 'как у камеры', 'inherited-video': 'как у видео', user: 'вручную', assumed: 'предположено',
};

function TakeReport({ take, opts, set, stream, busy }: {
  take: TakePlan; opts: ImportOptions; busy: boolean;
  set: (p: Partial<ImportOptions>) => void; stream: (key: string, o: StreamOverride | null) => void;
}) {
  const byId = new Map(take.sources.map((s) => [s.id, s]));
  const pc = take.precomp;
  const leadId = pc.sync.display;
  const [edit, setEdit] = useState<Record<string, string>>({});
  const offsetText = (key: string, start: number) => edit[key] ?? (opts.streams?.[key]?.offsetFrames != null ? `${opts.streams[key]!.offsetFrames}f` : start ? String(+start.toFixed(6)) : '');
  const commitOffset = (key: string, start: number) => {
    const v = edit[key];
    if (v === undefined) return;
    const o = parseOffset(v);
    setEdit(({ [key]: _, ...rest }) => rest);
    if (o === undefined) return; // не число — оставить как было
    const fps = opts.streams?.[key]?.fps;
    stream(key, o || fps ? { ...(o ?? {}), ...(fps ? { fps } : {}) } : null);
    void start;
  };
  const commitFps = (key: string, v: string) => {
    const n = Number(v.replace(',', '.'));
    const cur = { ...(opts.streams?.[key] ?? {}) };
    if (!v.trim()) delete cur.fps; else if (Number.isFinite(n) && n > 0 && n <= 1000) cur.fps = n; else return;
    stream(key, Object.keys(cur).length ? cur : null);
  };
  return (
    <>
      <p className="small" style={{ margin: '0 0 8px' }}>
        3D-композиция «{pc.name}» {pc.w}×{pc.h}, {pc.fps} к/с (FPS композиции), запись {take.clock.duration.toFixed(3)} с · ведущий проход {fmtFps(pc.sourceFps)} к/с.
        {' '}Файлы останутся на месте (ссылки), камера — трек .cam, а не ключи.
      </p>
      <table className="hlae-table small" aria-label="Проходы">
        <thead><tr><th>Ведущий</th><th>Проход</th><th>Роль</th><th>Файл</th><th>FPS</th><th>Кадров</th><th>Сдвиг</th></tr></thead>
        <tbody>
          {take.passes.map((p) => {
            const s = byId.get(p.source)!;
            return (
              <tr key={p.id}>
                <td><input type="radio" name="hlae-lead" aria-label={`Ведущий: ${p.name}`} checked={leadId === p.id} disabled={busy || !s.fps} onChange={() => set({ display: p.name })} /></td>
                <td className="mono">{p.name}</td>
                <td>
                  <select aria-label={`Роль: ${p.name}`} value={p.role} disabled={busy} onChange={(e) => set({ assign: { ...(opts.assign ?? {}), [p.name]: e.target.value as PassRole } })}>
                    {PASS_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                  </select>
                </td>
                <td className="quiet">{s.kind === 'sequence' ? `${s.format.toUpperCase()} кадры` : s.format.toUpperCase()}{s.missing.length ? ` · пропусков ${s.missing.length}` : ''}</td>
                <td>
                  <input aria-label={`FPS: ${p.name}`} defaultValue={opts.streams?.[p.name]?.fps ?? ''} placeholder={fmtFps(s.fps)} style={{ width: 70 }} disabled={busy}
                    onBlur={(e) => commitFps(p.name, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
                  <div className="quiet">{s.fpsSource ? SOURCE[s.fpsSource] ?? s.fpsSource : 'нет FPS'}</div>
                </td>
                <td>{s.frameCount ?? '—'}</td>
                <td>
                  <input aria-label={`Сдвиг: ${p.name}`} value={offsetText(p.name, p.start)} placeholder="0 с / 0f" style={{ width: 70 }} disabled={busy}
                    onChange={(e) => setEdit({ ...edit, [p.name]: e.target.value })} onBlur={() => commitOffset(p.name, p.start)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
                </td>
              </tr>
            );
          })}
          {take.camera && (
            <tr>
              <td />
              <td className="mono">камера</td>
              <td className="quiet">трек .cam v{take.camera.version}</td>
              <td className="quiet">{take.camera.missing.length ? `пропусков ${take.camera.missing.length}` : 'без пропусков'}</td>
              <td>
                <input aria-label="FPS: камера" defaultValue={opts.streams?.camera?.fps ?? ''} placeholder={fmtFps(take.camera.fps)} style={{ width: 70 }} disabled={busy}
                  onBlur={(e) => commitFps('camera', e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
                <div className="quiet">по меткам .cam</div>
              </td>
              <td>{take.camera.frameCount}</td>
              <td>
                <input aria-label="Сдвиг: камера" value={offsetText('camera', take.camera.start)} placeholder="0 с / 0f" style={{ width: 70 }} disabled={busy}
                  onChange={(e) => setEdit({ ...edit, camera: e.target.value })} onBlur={() => commitOffset('camera', take.camera!.start)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="quiet small" style={{ margin: '6px 0 0' }}>Сдвиг — секунды времени записи; «3f» — кадры этого потока по его FPS. Сведение: {pc.formula}</p>
      {pc.requiresFx.length > 0 && <p className="quiet small" style={{ margin: '4px 0 0' }}>Пары на чёрном/белом импортируются скрытыми: их сведение — отдельный шаг, импорт он не задерживает.</p>}
      {take.audio.length > 0 && <p className="quiet small" style={{ margin: '4px 0 0' }}>Звук записи: {take.audio.length} файл(а) — в композицию от начала записи.</p>}
    </>
  );
}
