/**
 * HTML-превью мастера «Импорт → HLAE Take»: как это будет выглядеть в InnerLight (цвета приложения).
 * Страница строится из настоящего плана: таблица проходов с выбором роли, предупреждения, дерево слоёв, камера сверху.
 * «Подтвердить» собирает назначения ролей в команду CLI и JSON — то, что аддон отдаст ядру.
 */
import type { CameraSummary } from '../core/summary.ts';
import { PASS_ROLES, ROLE_LABELS, type ImportPlan, type TakePlan } from '../core/types.ts';
import { syncText } from './text.ts';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fps = (f: number | null) => (f == null ? '—' : Number.isInteger(f) ? String(f) : f.toFixed(3));

function cameraSvg(s: CameraSummary): string {
  const W = 360, H = 220, P = 18;
  const xs = s.path.map((p) => p[0]), zs = s.path.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const span = Math.max(x1 - x0, z1 - z0, 0.5);
  const k = Math.min((W - 2 * P) / span, (H - 2 * P) / span);
  const X = (x: number) => P + (x - x0) * k + ((W - 2 * P) - (x1 - x0) * k) / 2;
  const Z = (z: number) => P + (z - z0) * k + ((H - 2 * P) - (z1 - z0) * k) / 2;
  const pts = s.path.map(([x, z]) => `${X(x).toFixed(1)},${Z(z).toFixed(1)}`).join(' ');
  const cone = (i: number, cls: string) => {
    const [x, z] = s.path[i]!, [lx, lz] = s.look[i]!;
    const half = (((s.hfov.min + s.hfov.max) / 2) * Math.PI) / 360, L = 34;
    const rot = (a: number): [number, number] => [lx * Math.cos(a) - lz * Math.sin(a), lx * Math.sin(a) + lz * Math.cos(a)];
    const [a, b] = [rot(-half), rot(half)];
    return `<polygon class="${cls}" points="${X(x)},${Z(z)} ${X(x) + a[0] * L},${Z(z) + a[1] * L} ${X(x) + b[0] * L},${Z(z) + b[1] * L}"/>`;
  };
  return `<svg viewBox="0 0 ${W} ${H}" class="cam"><rect width="${W}" height="${H}" rx="8" class="bgr"/>
    <polyline points="${pts}" class="path"/>${cone(0, 'cone0')}${cone(s.path.length - 1, 'cone1')}
    <text x="${P}" y="${H - 6}" class="lbl">сверху: X →, Z ↓ · путь ${s.length.toFixed(2)} м</text></svg>`;
}

function takeSection(t: TakePlan, cam: CameraSummary | null, i: number): string {
  const opts = (sel: string) => PASS_ROLES.map((r) => `<option value="${r}"${r === sel ? ' selected' : ''}>${esc(ROLE_LABELS[r])}</option>`).join('');
  const rows = t.passes.map((p) => {
    const s = t.sources.find((x) => x.id === p.source)!;
    const iss = t.issues.filter((x) => x.where === s.rel && x.level !== 'info');
    const dur = s.fps && s.frameCount ? `${(s.frameCount / s.fps).toFixed(3)} с` : '—';
    return `<tr class="${p.role === 'unknown' ? 'unk' : ''}">
      <td><b>${esc(p.name)}</b><div class="sub">${esc(s.rel)}</div></td>
      <td><select data-take="${esc(t.name)}" data-pass="${esc(s.pass)}" data-auto="${p.role}">${opts(p.role)}</select>
        <div class="sub" title="${esc(p.reason)}">${p.roleSource === 'manual' ? 'вручную' : `авто · ${Math.round(p.confidence * 100)} %`}</div></td>
      <td>${s.kind === 'sequence' ? `кадры .${esc(s.format)}` : `видео .${esc(s.format)}`}<div class="sub">${esc(s.codec ?? '')}</div></td>
      <td>${s.w ? `${s.w}×${s.h}${s.alpha ? ' +α' : ''}` : '—'}</td>
      <td class="num">${fps(s.fps)}${s.fpsSource && s.fpsSource !== 'container' ? '<sup title="FPS взят у записи">*</sup>' : ''}</td>
      <td class="num">${s.frameCount ?? '—'}</td><td class="num">${dur}</td>
      <td>${iss.map((x) => `<div class="w ${x.level}">${esc(x.message)}</div>`).join('') || '<span class="ok">✓</span>'}</td></tr>`;
  }).join('');
  const camRow = t.camera ? `<tr><td><b>${esc(t.camera.source.split('/').pop())}</b><div class="sub">.cam v${t.camera.version}</div></td><td>Камера</td><td>${t.camera.fovMode === 'horizontal' ? 'FOV гор.' : 'FOV 4:3'}</td><td>${t.camera.aspect.toFixed(3)}</td><td class="num">${fps(t.camera.fps)}</td><td class="num">${t.camera.frameCount}</td><td class="num">${(t.camera.frameCount / t.camera.fps).toFixed(3)} с</td><td>${t.camera.missing.length ? `<div class="w warning">пропущено ${t.camera.missing.length} кадров</div>` : '<span class="ok">✓</span>'}</td></tr>` : '';
  const tree = t.precomp.layers.map((l) => `<li class="${l.visible ? '' : 'hid'} ${l.kind}"><span class="k">${esc({ camera: 'камера', media: 'медиа', solid: 'заливка', 'insert-slot': 'слот', 'fx-combine': 'FX', audio: 'звук', 'null-group': 'null' }[l.kind])}</span> ${esc(l.name)}${l.blend !== 'normal' ? ` <em>${l.blend}</em>` : ''}${l.data ? ' <em>данные</em>' : ''}${l.fx ? ` <em>${esc(l.fx)}</em>` : ''}${l.note ? `<div class="sub">${esc(l.note)}</div>` : ''}</li>`).join('');
  const issues = t.issues.filter((x) => x.level !== 'info' && !t.sources.some((s) => s.rel === x.where));
  const infos = t.issues.filter((x) => x.level === 'info');
  const c = t.camera?.first;
  return `<section class="take" id="take-${i}">
    <h2>Take «${esc(t.name)}» <span class="pill">${esc(t.layout)}</span> <span class="pill">${t.clock.fps ? `${fps(t.clock.fps)} fps` : 'FPS ?'}</span> <span class="pill">${t.clock.frameCount} кадров · ${t.clock.duration.toFixed(3)} с</span></h2>
    <table class="passes"><thead><tr><th>Проход</th><th>Роль</th><th>Тип</th><th>Размер</th><th>FPS</th><th>Кадры</th><th>Длит.</th><th>Предупреждения</th></tr></thead><tbody>${rows}${camRow}</tbody></table>
    ${issues.length ? `<div class="box">${issues.map((x) => `<div class="w ${x.level}">${esc(x.message)}</div>`).join('')}</div>` : ''}
    <div class="cols">
      <div><h3>Слои прекомпозиции «${esc(t.precomp.name)}»</h3><div class="sub">${t.precomp.w}×${t.precomp.h}, ${t.precomp.fps} fps проекта · источник ${fps(t.precomp.sourceFps)} fps${t.precomp.fullFrameSpeed ? ` · каждый снятый кадр — при скорости ≤ ${(t.precomp.fullFrameSpeed * 100).toFixed(1)} %` : ''}</div><div class="sub">${esc(syncText(t))}</div>
        <ol class="tree">${tree}</ol><div class="formula">${esc(t.precomp.formula)}</div></div>
      <div><h3>Камера</h3>${cam ? cameraSvg(cam) : '<div class="sub">нет камеры</div>'}
        ${c ? `<dl><dt>Кадр 0</dt><dd>${c.position.map((v) => v.toFixed(2)).join(', ')} м</dd><dt>FOV</dt><dd>${cam ? `${cam.hfov.min.toFixed(1)}° гор. → ${c.fov.toFixed(2)}° верт.` : c.fov.toFixed(2)}</dd><dt>Крен</dt><dd>${c.layer.roll.toFixed(2)}°</dd><dt>Ключи</dt><dd>по кадру записи, «стоп» между ними</dd></dl>` : ''}
      </div>
    </div>
    ${infos.length ? `<details><summary>Подробности (${infos.length})</summary>${infos.map((x) => `<div class="w info">${esc(x.message)}${x.where ? ` <span class="sub">${esc(x.where)}</span>` : ''}</div>`).join('')}</details>` : ''}
  </section>`;
}

export function planHtml(plan: ImportPlan, cams: Record<string, CameraSummary | null> = {}): string {
  const errors = [...plan.issues, ...plan.takes.flatMap((t) => t.issues)].filter((i) => i.level === 'error').length;
  const data = JSON.stringify({ root: plan.root }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>Импорт HLAE Take — превью</title><style>
  :root{--bg:#16171a;--panel:#1e2024;--raised:#25272c;--line:#2f3238;--text:#e6e7ea;--text2:#c9cdd3;--quiet:#9aa0aa;--accent:#f5b448;--accent-ink:#261a08;--accent-soft:#40321d;--danger:#ff6b6b;color-scheme:dark}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:13px/1.45 Inter,'Segoe UI',system-ui,sans-serif}
  header{display:flex;gap:10px;align-items:center;padding:14px 20px;border-bottom:1px solid var(--line);background:var(--panel)}
  .steps{display:flex;gap:6px;margin-left:auto}.steps span{padding:4px 10px;border-radius:12px;background:var(--raised);color:var(--quiet)}.steps span.on{background:var(--accent-soft);color:var(--accent)}
  main{padding:16px 20px;max-width:1280px}h1{font-size:15px;margin:0}h2{font-size:14px;margin:18px 0 8px}h3{font-size:13px;margin:12px 0 4px}
  .pill{font-weight:400;font-size:11px;padding:2px 8px;border-radius:10px;background:var(--raised);color:var(--text2);margin-left:4px}
  .path-in{font-family:'JetBrains Mono',Consolas,monospace;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:5px 8px;color:var(--text2)}
  table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:8px;overflow:hidden}
  th,td{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{color:var(--quiet);font-weight:500;font-size:12px}
  td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}tr.unk td{background:#2a1f1f}
  select{background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:3px 6px}
  .sub{color:var(--quiet);font-size:11px}.ok{color:#7fd17f}.w{font-size:12px;margin:2px 0}.w.warning::before{content:'⚠ ';color:var(--accent)}.w.error::before{content:'✖ ';color:var(--danger)}.w.info::before{content:'ℹ ';color:var(--quiet)}
  .box{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin:8px 0}
  .cols{display:grid;grid-template-columns:1.3fr 1fr;gap:18px}
  ol.tree{list-style:none;margin:6px 0;padding:0;background:var(--panel);border:1px solid var(--line);border-radius:8px}
  ol.tree li{padding:5px 10px;border-bottom:1px solid var(--line)}ol.tree li:last-child{border:0}ol.tree li.hid{opacity:.55}
  ol.tree li.insert-slot{background:var(--accent-soft);color:var(--accent)}ol.tree .k{display:inline-block;min-width:54px;font-size:10px;color:var(--quiet);text-transform:uppercase}
  em{font-style:normal;font-size:11px;color:var(--accent);margin-left:4px}.formula{font-family:Consolas,monospace;font-size:11px;color:var(--text2)}
  svg.cam{width:100%;max-width:420px}.bgr{fill:var(--panel);stroke:var(--line)}.path{fill:none;stroke:var(--accent);stroke-width:2}.cone0{fill:#4c8dff55;stroke:#4c8dff}.cone1{fill:#ff6b6b44;stroke:#ff6b6b}.lbl{fill:var(--quiet);font-size:10px}
  dl{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:6px 0}dt{color:var(--quiet)}dd{margin:0}
  footer{position:sticky;bottom:0;background:var(--panel);border-top:1px solid var(--line);padding:10px 20px;display:flex;gap:10px;align-items:center}
  button{background:var(--accent);color:var(--accent-ink);border:0;border-radius:6px;padding:7px 14px;font-weight:600;cursor:pointer}button.sec{background:var(--raised);color:var(--text)}
  pre{white-space:pre-wrap;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:8px;font-size:11px;max-height:180px;overflow:auto}
  details{margin:8px 0}summary{cursor:pointer;color:var(--quiet)}
  </style></head><body>
  <header><h1>Импорт → HLAE Take</h1><span class="path-in">${esc(plan.root)}</span>
    <div class="steps"><span>1 · Папка записи</span><span class="on">2 · Проходы</span><span>3 · Подтверждение</span></div></header>
  <main>
    <div class="sub">Найдено take: ${plan.takes.length}. Оригиналы не меняются. Роли можно поправить — нераспознанные проходы подсвечены.</div>
    ${plan.issues.filter((i) => i.level !== 'info').map((x) => `<div class="w ${x.level}">${esc(x.message)}</div>`).join('')}
    ${plan.takes.map((t, i) => takeSection(t, cams[t.id] ?? null, i)).join('')}
    <h3>Что получит InnerLight</h3><pre id="out">—</pre>
  </main>
  <footer><button id="ok"${errors ? ' title="есть ошибки — take с ошибками импортируются без проблемных частей"' : ''}>Подтвердить импорт (${plan.takes.length} прекомп.)</button><button class="sec" id="reset">Сбросить роли</button><span class="sub" id="note">${errors ? `ошибок: ${errors}` : 'ошибок нет'}</span></footer>
  <script>
  const PLAN=${data};
  const sels=[...document.querySelectorAll('select[data-pass]')];
  function assigns(){return sels.filter(s=>s.value!==s.dataset.auto).map(s=>[s.dataset.take+'/'+s.dataset.pass,s.value]);}
  function show(){const a=assigns();const q=s=>/^[A-Za-z0-9_./:-]+$/.test(s)?s:JSON.stringify(s);
    document.getElementById('out').textContent='npm run cli -- scan '+q(PLAN.root)+a.map(([k,v])=>' --assign '+q(k+'='+v)).join('')+' --json plan.json\\n\\n'+JSON.stringify({assign:Object.fromEntries(a)},null,2);}
  sels.forEach(s=>s.addEventListener('change',show));
  document.getElementById('reset').onclick=()=>{sels.forEach(s=>s.value=s.dataset.auto);show();};
  document.getElementById('ok').onclick=show;show();
  </script></body></html>`;
}
