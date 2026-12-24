import { Icon as ControlIcon } from './Icons.js';
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { AppModel } from '../model.js';
import { useModel } from './App.js';

/** Панель Claude: пометки, переписка, запросы доступа, предложения, откат правок. */
export function ClaudePanel({ model, draft, setDraft }: { model: AppModel; draft: string; setDraft: Dispatch<SetStateAction<string>> }) {
  useModel(model);
  const c = model.claude;
  const [setup, setSetup] = useState(false);
  const [previewStatus, setPreviewStatus] = useState('');
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!c.status) void c.refresh(); }, [c]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [c.messages.length]);
  const store = model.store!;
  const sel = model.selection;
  const selPath = model.activeComposition ? null : sel?.kind === 'layer' ? `shots/${sel.shot}/layers/${sel.id}` : sel?.kind === 'shot' ? `shots/${sel.id}` : null;
  const touched = store.touchedBy('claude');
  const send = () => { const t = draft.trim(); if (!t) return; setDraft(''); void c.send(t); };
  const previewSuggestion = async (id: string, label: string) => {
    const current = model.store;
    if (!current) return;
    const proposal = current.previewSuggestion(id);
    if (!proposal.ok) { setPreviewStatus(proposal.error.message); return; }
    setPreviewStatus('Строю локальный просмотр…');
    const frame = await model.agentPreview().request(model.time, 480, proposal.doc);
    if (model.store !== current || current.seq !== proposal.seq || !current.suggestions.some((s) => s.id === id)) { setPreviewStatus('Проект изменился: повторите просмотр.'); return; }
    if (frame.status === 'ready') { model.agentProposalFrame = { frame: frame.frame, label }; model.changed(); setPreviewStatus('Вариант показан. Проект не изменён.'); }
    else setPreviewStatus(frame.status === 'error' ? frame.message : 'Просмотр отменён.');
  };
  return (
    <div className="claude">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>Claude</h3>
        <span className="row">
          {c.status && <span className={`small ${c.status.found ? 'quiet' : 'err'}`} title={c.status.path}>{c.status.found ? c.status.version?.replace(' (Claude Code)', '') : 'не найден'}</span>}
          <button className="ghost small" aria-label="Настройки Claude" onClick={() => setSetup(!setup)}><ControlIcon name="settings" /></button>
          <button className="ghost small" disabled={c.running} title="Новый разговор: Claude забудет прошлые сообщения" onClick={() => c.newChat()}>Новый</button>
        </span>
      </div>
      {(setup || (c.status && !c.status.found)) && <ClaudeSetup model={model} />}

      <details className="agent-access">
        <summary>Доступ к проекту · {c.marks.length ? `разрешено: ${c.marks.length}` : 'спросит перед правкой'}</summary>
        <div className="label">Можно менять</div>
        <div className="chips">
          {c.marks.map((p) => <span key={p} className="chip" title={p}>{c.label(p)}<button aria-label={`Снять пометку ${c.label(p)}`} onClick={() => c.toggleMark(p)}><ControlIcon name="close" /></button></span>)}
          {!c.marks.length && <span className="quiet small">Ничего не помечено — Claude будет спрашивать доступ.</span>}
        </div>
        {selPath && !c.isMarked(selPath) && <button className="small" style={{ marginTop: 6 }} onClick={() => c.toggleMark(selPath)}>+ Пометить выделенное: {c.label(selPath)}</button>}
      </details>

      {c.pending.map((r) => (
        <div key={r.id} className="request" role="alert">
          <div className="small"><strong>Claude просит доступ</strong> к «{c.label(r.path)}»</div>
          <div className="small quiet">{r.reason}</div>
          <div className="row" style={{ marginTop: 6 }}>
            <button className="primary small" onClick={() => c.answer(r.id, true)}>Разрешить</button>
            <button className="small" onClick={() => c.answer(r.id, false)}>Отклонить</button>
            <button className="ghost small" onClick={() => { const s = r.path.split('/'); if (s[2] === 'layers' && s[3]) model.select({ kind: 'layer', shot: s[1]!, id: s[3] }); else if (s[1]) model.select({ kind: 'shot', id: s[1] }); }}>Показать</button>
          </div>
        </div>
      ))}

      <div className="chat" ref={log} aria-label="Переписка с Claude">
        {!c.messages.length && <p className="quiet small">Выберите заготовку выше или опишите задачу своими словами. Агент запросит доступ перед изменением проекта.</p>}
        {c.messages.map((m) => <div key={m.id} className={`msg ${m.role} ${m.error ? 'error' : ''}`}>{m.role === 'tool' ? '· ' : ''}{m.text}</div>)}
        {c.running && <div className="msg tool">· думает…</div>}
      </div>

      {store.suggestions.length > 0 && (
        <div className="section">
          <div className="label">Предложения Claude</div>
          {store.suggestions.map((s) => (
            <div key={s.id} className="request agent-suggestion">
              <div className="small">{s.text}</div>
              <div className="row" style={{ marginTop: 6 }}>
                {s.commands?.length ? <><button className="small" onClick={() => void previewSuggestion(s.id, s.text)}>Показать</button><button className="primary small" onClick={() => { const r = store.applySuggestion(s.id); if (!r.ok) model.toast(r.error.message, 'error'); }}>Применить</button></> : null}
                <button className="small" onClick={() => { store.dismissSuggestion(s.id); model.agentProposalFrame = null; model.changed(); }}>Отклонить</button>
              </div>
            </div>
          ))}
          {previewStatus && <p className="quiet small" role="status">{previewStatus}</p>}
        </div>
      )}

      <div className="compose">
        <textarea aria-label="Задача для Claude" placeholder="Что сделать? (Ctrl/Cmd+Enter — отправить)" rows={3} value={draft} disabled={c.running}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); }} />
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <button className="ghost small" disabled={!touched.size || c.running} title="Убрать все правки Claude; твои правки после него остаются" onClick={() => { const r = store.revertAllBy('claude'); if (!r.ok) model.toast(r.error.message, 'error'); else model.toast(`Откатил правки Claude${r.kept.length ? `; оставил места, которые ты менял после: ${r.kept.length}` : ''}`); }}><ControlIcon name="undo" /> Откатить всё от Claude</button>
          {c.running ? <button onClick={() => c.stop()}>Стоп</button> : <button className="primary" disabled={!draft.trim()} onClick={send}>Отправить</button>}
        </div>
      </div>
    </div>
  );
}

function ClaudeSetup({ model }: { model: AppModel }) {
  const c = model.claude;
  const [s, setS] = useState<{ path: string | null; model: string | null } | null>(null);
  useEffect(() => { void window.innerlight.claudeSettings().then(setS); }, []);
  if (!s) return null;
  const save = async (patch: Partial<typeof s>) => { setS(await window.innerlight.claudeSettings(patch)); await c.refresh(true); };
  return (
    <div className="request">
      {c.status && !c.status.found && <p className="small err" style={{ marginTop: 0 }}>{c.status.error}</p>}
      <div className="kv small">
        <span className="quiet">Путь к claude</span>
        <input type="text" aria-label="Путь к Claude Code" placeholder="найти автоматически" defaultValue={s.path ?? ''} onBlur={(e) => void save({ path: e.target.value.trim() || null })} />
        <span className="quiet">Модель</span>
        <select aria-label="Модель Claude" value={s.model ?? ''} onChange={(e) => void save({ model: e.target.value || null })}>
          <option value="">по умолчанию Claude Code</option>
          <option value="opus">opus</option>
          <option value="sonnet">sonnet</option>
          <option value="haiku">haiku</option>
        </select>
      </div>
      <p className="quiet small">Claude работает через установленный Claude Code с твоим входом (подписка). Встроенные инструменты Claude Code выключены — он видит и меняет только проект InnerLight.</p>
      <button className="small" onClick={() => void c.refresh(true)}>Проверить снова</button>
    </div>
  );
}
