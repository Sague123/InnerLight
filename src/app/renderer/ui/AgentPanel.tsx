import { useCallback, useEffect, useRef, useState } from 'react';
import { BeatTitlesSettings, type AgentBridge, type BeatTitlesTarget } from '../../../core/agent/bridge.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import { loadPref, savePref, type AppModel } from '../model.js';
import { useModel } from './App.js';
import { ClaudePanel } from './ClaudePanel.js';
import { Icon } from './Icons.js';
import './agent-panel.css';

type Tab = 'chat' | 'tools' | 'history';

const QUICK = [
  { title: 'Анализ материала', detail: 'Музыка: акценты и секции', icon: 'wave', prompt: 'Оцени имеющуюся музыку и разметку: предложи акценты и секции по доступным данным. Скажи, чего не хватает. Пока ничего не меняй.' },
  { title: 'Синхронизация', detail: 'События к ударам музыки', icon: 'magnet', prompt: 'На основе доступных данных предложи 2–3 варианта попадания игровых событий на музыкальные акценты. Укажи уверенность и ограничения. Ничего не применяй без моего выбора.' },
  { title: 'Черновой монтаж', detail: 'Нарезка и хронометраж', icon: 'blade', prompt: 'Предложи 2–3 варианта черновой нарезки и хронометража из материалов проекта. Пока не меняй монтаж.' },
  { title: 'Motion', detail: 'Камера, скорость, переход', icon: 'curve', prompt: 'Предложи 2–3 варианта движения камеры, скорости и переходов для выбранного эпизода. До выбора ничего не применяй.' },
  { title: 'Текст', detail: 'Титры по меткам', icon: 'text', prompt: 'Предложи варианты появления существующих титров по меткам. Не создавай новые слова и не меняй проект до подтверждения.' },
  { title: 'Эффекты', detail: 'Визуальные акценты FX', icon: 'effects', prompt: 'Предложи несколько визуальных акцентов из доступных эффектов. Объясни, где они будут и пока не применяй их.' },
  { title: 'Проверка монтажа', detail: 'Что, где и как исправить', icon: 'search', prompt: 'Проверь только то, что доступно измерить в текущем проекте. Для каждой находки укажи время, клип или слой, наблюдение, величину, уверенность обнаружения и возможное исправление. Отдельно перечисли недоступные проверки и субъективные предложения. Ничего не меняй.' },
] as const;

const DEFAULT = { kind: 'beat-titles' as const, version: 1 as const, strength: 0.5, returnSeconds: 0.4 };

/** Existing Claude stays functional; other providers are not represented as working integrations. */
export function AgentPanel({ model }: { model: AppModel }) {
  useModel(model);
  const [tab, setTab] = useState<Tab>('chat');
  const [expanded, setExpanded] = useState(false);
  const draftKey = `innerlight.agent-draft:${model.project?.dir ?? ''}`;
  const [draft, setDraft] = useState(() => sessionStorage.getItem(draftKey) ?? '');
  useEffect(() => { sessionStorage.setItem(draftKey, draft); }, [draft, draftKey]);
  const root = useRef<HTMLElement>(null);
  const narrow = useRef(false);
  useEffect(() => {
    if (!root.current) return;
    const update = () => {
      // ширина панели, а не содержимого: полоса прокрутки, появившаяся от раскрытого предпросмотра, не должна его сворачивать
      const box = root.current?.parentElement ?? root.current;
      const next = (box?.getBoundingClientRect().width ?? 0) < 300 || window.innerWidth <= 1100;
      if (next !== narrow.current) { narrow.current = next; if (next) setExpanded(false); }
    };
    const observer = new ResizeObserver(update);
    observer.observe(root.current);
    window.addEventListener('resize', update);
    update();
    return () => { observer.disconnect(); window.removeEventListener('resize', update); };
  }, []);
  const separate = !!model.dock?.has('agentPreview');
  useEffect(() => { if (model.agentProposalFrame && !separate) setExpanded(true); }, [model.agentProposalFrame, separate]);
  return <section ref={root} className="agent-panel" aria-label="AI Агент">
    <div className="agent-panel-head"><div><strong>AI Агент</strong><span className="agent-subtitle">Работа в открытом проекте</span></div>
      <label><span className="agent-sr">Провайдер</span><select aria-label="Провайдер агента" defaultValue="claude"><option value="claude">Claude Code</option><option value="codex" disabled>Codex · ещё не подключён</option></select></label>
    </div>
    <div className="agent-tabs" role="tablist" aria-label="Разделы AI Агента">
      {([['chat', 'Чат'], ['tools', 'Мои инструменты'], ['history', 'История']] as const).map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}
    </div>
    {tab === 'chat' && <div className="agent-quick agent-quick-list">
      <div className="agent-quick-title"><strong>Задачи для монтажа</strong><span>Заготовки запроса</span></div>
      <div className="agent-quick-list">{QUICK.map((q) => <button key={q.title} className="agent-quick-item" disabled={model.claude.running} title="Подставить заготовку в чат; ничего не запускается" onClick={() => setDraft((prev) => prev.trim() ? `${prev}\n\n${q.prompt}` : q.prompt)}>
        <Icon name={q.icon} /><span><strong>{q.title}</strong><small>{q.detail}</small></span><Icon name="right" />
      </button>)}</div>
      <p className="agent-quick-hint">Выбор заполнит чат. Агент не начнёт работу без отправки.</p>
    </div>}
    <div className="agent-content">{tab === 'chat' ? <ClaudePanel model={model} draft={draft} setDraft={setDraft} /> : tab === 'tools' ? <AgentTools model={model} /> : <AgentHistory model={model} />}</div>
    <div className="agent-preview-section">
      <div className="agent-preview-heading"><button className="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><Icon name={expanded ? 'down' : 'right'} /> Просмотр варианта</button>
        <button className="ghost icon" title="Открыть предпросмотр в отдельной док-панели" aria-label="Открыть предпросмотр агента отдельно" onClick={() => { model.dock?.openApart('agentPreview'); model.changed(); }}><Icon name="dock" /></button>
      </div>
      {expanded && (separate ? <p className="quiet small agent-preview-note">Предпросмотр открыт в отдельной панели.</p> : <AgentPreviewPanel model={model} />)}
    </div>
  </section>;
}

export function AgentPreviewPanel({ model }: { model: AppModel }) {
  useModel(model);
  const [interval, setIntervalValue] = useState('manual');
  const [frame, setFrame] = useState<string | null>(null);
  const [status, setStatus] = useState('Обновите кадр');
  const generation = useRef(0);
  const capture = useCallback(async () => {
    const run = ++generation.current, store = model.store, time = model.time;
    if (!store) return;
    setStatus('Обновление…');
    try {
      const result = await model.agentPreview().request(time, 480);
      if (run !== generation.current || store !== model.store) return;
      if (result.status === 'ready') { setFrame(result.frame); setStatus(`Кадр ${time.toFixed(2)} с`); }
      else if (result.status === 'error') setStatus(result.message);
    } catch (e) { if (run === generation.current) setStatus(e instanceof Error ? e.message : 'Не удалось обновить кадр'); }
  }, [model]);
  useEffect(() => { void capture(); return () => { generation.current++; }; }, [capture, model.store]);
  useEffect(() => { if (interval === 'manual') return; const timer = window.setInterval(() => void capture(), Number(interval) * 1000); return () => window.clearInterval(timer); }, [capture, interval]);
  useEffect(() => model.store?.subscribe((event) => {
    if (event.type !== 'journal') return;
    if (model.agentProposalFrame) { model.agentProposalFrame = null; model.changed(); }
    void capture();
  }), [capture, model.store]);
  return <div className="agent-preview">
    <div className="agent-preview-image">{(model.agentProposalFrame?.frame ?? frame) ? <img src={model.agentProposalFrame?.frame ?? frame ?? ''} alt="Локальный предпросмотр агента" /> : <span className="quiet small">{status}</span>}</div>
    <div className="agent-preview-controls"><span className="quiet small" role="status">{model.agentProposalFrame ? `Вариант: ${model.agentProposalFrame.label}` : status}</span><div>
      <label><span className="agent-sr">Обновление предпросмотра</span><select aria-label="Обновление предпросмотра" value={interval} onChange={(e) => setIntervalValue(e.target.value)}><option value="manual">Вручную</option>{[30, 10, 5, 1].map((n) => <option key={n} value={n}>{n} с</option>)}</select></label>
      {model.agentProposalFrame ? <button className="small" onClick={() => { model.agentProposalFrame = null; model.changed(); }}>Текущий кадр</button> : <button className="small" onClick={() => void capture()}>Обновить</button>}</div>
    </div><p className="quiet small agent-preview-note">Кадр остаётся на этом компьютере.</p>
  </div>;
}

function AgentTools({ model }: { model: AppModel }) {
  useModel(model);
  const [settings, setSettings] = useState(DEFAULT);
  const [saved, setSaved] = useState(() => BeatTitlesSettings.safeParse(loadPref('agentBeatTitles', null)).data ?? null);
  const [group, setGroup] = useState<'ready' | 'mine'>('ready');
  const [query, setQuery] = useState('');
  const [variant, setVariant] = useState('Чёткий');
  const [marker, setMarker] = useState(model.doc?.markers[0]?.id ?? '');
  const [layerIds, setLayerIds] = useState<string[]>([]);
  const [checked, setChecked] = useState<{ seq: number; target: BeatTitlesTarget } | null>(null);
  const [message, setMessage] = useState('');
  const bridge = useRef<AgentBridge | null>(null);
  const applying = useRef(false);
  const sel = model.selection;
  const shotId = sel?.kind === 'layer' ? sel.shot : sel?.kind === 'shot' ? sel.id : model.shotHere()?.shot.id;
  const scene = model.activeComposition ? `compositions/${model.activeComposition}` : shotId ? `shots/${shotId}` : '';
  const titles = (model.activeComposition ? model.doc?.compositions.find((c) => c.id === model.activeComposition)?.layers : model.doc?.shots.find((s) => s.id === shotId)?.layers)?.filter((l) => l.type === 'text2d') ?? [];
  const layers = layerIds.filter((id) => titles.some((l) => l.id === id));
  const paths = scene ? layers.map((id) => `${scene}/layers/${id}`) : [];
  const path = paths.join('|');
  useEffect(() => () => { bridge.current?.stop(); model.agentProposalFrame = null; }, [model]);
  useEffect(() => { setLayerIds([]); }, [scene]);
  useEffect(() => { setChecked(null); bridge.current?.stop(); bridge.current = null; model.agentProposalFrame = null; model.changed(); }, [model, path, marker]);
  useEffect(() => { if (bridge.current) { bridge.current.stop(); bridge.current = null; setChecked(null); model.agentProposalFrame = null; model.changed(); } }, [model, group, query]);
  useEffect(() => model.store?.subscribe((event) => {
    if (event.type !== 'journal' || !bridge.current || applying.current) return;
    bridge.current.stop(); bridge.current = null; setChecked(null);
    model.agentProposalFrame = null; model.changed();
    setMessage('Проект изменился: повторите проверку варианта.');
  }), [model, model.store]);
  const invalidate = () => { bridge.current?.stop(); bridge.current = null; setChecked(null); setMessage(''); model.agentProposalFrame = null; model.changed(); };
  const check = () => {
    bridge.current?.stop(); bridge.current = null; setChecked(null);
    if (!paths.length || layers.length !== layerIds.length || !marker) { setMessage('Выберите 2D-титр и метку в проекте.'); return; }
    const b = model.createAgentBridge('test');
    const started = b.start('Титры по битам', paths);
    if (!started.ok) { setMessage(started.error.message); return; }
    bridge.current = b;
    const target: BeatTitlesTarget = { scene, layers, marker };
    const r = b.dryRun(settings, target);
    if (!r.ok) {
      setMessage(r.error.code === 'locked' ? 'Этот слой сейчас выделен для ручной правки. Выберите шот на таймлайне и повторите проверку.' : r.error.message);
      b.stop(); bridge.current = null; return;
    }
    setChecked({ seq: r.seq, target }); setMessage(`Готово к применению: ${r.commandCount} ключа.`);
  };
  const preview = async () => {
    if (!checked || !bridge.current || !model.store || !model.doc) return;
    const store = model.store, current = bridge.current, seq = checked.seq;
    const snapshot = current.preview(settings, checked.target, seq);
    if (!snapshot.ok) { setMessage(snapshot.error.message); return; }
    const at = model.doc.markers.find((m) => m.id === checked.target.marker);
    if (!at) { setMessage('Метка больше не найдена.'); return; }
    setMessage('Строю локальный предпросмотр…');
    const rendered = await model.agentPreview().request(resolveTime(timeContext(model.doc), at.time), 480, snapshot.doc);
    if (bridge.current !== current || model.store !== store || store.seq !== seq) { setMessage('Проект изменился: повторите проверку.'); return; }
    if (rendered.status === 'ready') { model.agentProposalFrame = { frame: rendered.frame, label: variant }; model.changed(); setMessage('Предпросмотр показан; проект ещё не изменён.'); }
    else if (rendered.status === 'error') setMessage(rendered.message);
    else setMessage('Предпросмотр отменён; повторите запрос.');
  };
  const apply = () => {
    if (!checked || !bridge.current) return;
    if (checked.target.scene !== scene || checked.target.layers.join('|') !== layers.join('|') || checked.target.marker !== marker) { invalidate(); return; }
    const current = bridge.current;
    applying.current = true;
    let r: ReturnType<AgentBridge['apply']>;
    try { r = current.apply(settings, checked.target, checked.seq); } finally { applying.current = false; }
    setMessage(r.ok ? 'Применено одной операцией. Откат доступен в истории.' : r.error.message);
    current.stop(); bridge.current = null; setChecked(null); model.agentProposalFrame = null; model.changed();
  };
  return <div className="agent-tools">
    <div className="agent-automation-title">Инструменты <span>повторяемые действия</span></div>
    <div className="agent-tool-filter" role="tablist" aria-label="Инструменты"><button role="tab" aria-selected={group === 'ready'} onClick={() => setGroup('ready')}>Готовые</button><button role="tab" aria-selected={group === 'mine'} onClick={() => setGroup('mine')}>Мои</button></div>
    <input type="search" className="agent-tool-search" aria-label="Поиск инструментов" placeholder="Поиск инструментов" value={query} onChange={(e) => setQuery(e.target.value)} />
    {!'титры по битам'.includes(query.trim().toLowerCase()) ? <p className="quiet small">Инструменты не найдены.</p> : group === 'mine' && !saved ? <p className="quiet small">Сохранённых настроек пока нет.</p> : <>
      <h3>Титры по битам</h3><p className="quiet small">Анимирует прозрачность выбранного 2D-титра на метке. Уже анимированную прозрачность не заменяет.</p>
      {group === 'mine' && saved && <button className="small" onClick={() => { setSettings(saved); setVariant('Свои'); invalidate(); }}>Загрузить мои настройки</button>}
      <div className="agent-variants" role="radiogroup" aria-label="Вариант титров">
        {([
          ['Мягкий', 'Тише и плавнее', 0.25, 0.6],
          ['Чёткий', 'Заметный акцент', 0.5, 0.4],
          ['Резкий', 'Сильный короткий удар', 0.75, 0.25],
        ] as const).map(([name, description, strength, returnSeconds]) => <label key={name}><input type="radio" name="agent-variant" checked={variant === name} onChange={() => { setVariant(name); setSettings({ ...settings, strength, returnSeconds }); invalidate(); }} /><span><strong>{name}</strong><small>{description}</small></span></label>)}
      </div>
      <div className="agent-tool-fields">
        <label>Титры <select multiple size={Math.min(3, Math.max(2, titles.length))} aria-label="Титр для инструмента" value={layerIds} onChange={(e) => { setLayerIds(Array.from(e.target.selectedOptions, (o) => o.value)); invalidate(); }}>{titles.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label><p className="quiet small">Несколько титров: Ctrl/Cmd + клик.</p>
        <label>Метка <select aria-label="Метка инструмента" value={marker} onChange={(e) => { setMarker(e.target.value); invalidate(); }}><option value="">Выберите метку</option>{model.doc?.markers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        <label>Сила <input aria-label="Сила титров по битам" type="number" min="0" max="1" step="0.05" value={settings.strength} onChange={(e) => { setSettings({ ...settings, strength: Number(e.target.value) }); setVariant('Свои'); invalidate(); }} /></label>
        <label>Возврат, с <input aria-label="Возврат титров по битам" type="number" min="0.02" max="5" step="0.05" value={settings.returnSeconds} onChange={(e) => { setSettings({ ...settings, returnSeconds: Number(e.target.value) }); setVariant('Свои'); invalidate(); }} /></label>
      </div>
      <div className="agent-tool-actions"><button onClick={check}>Проверить</button><button disabled={!checked} onClick={() => void preview()}>Показать вариант</button><button className="primary" disabled={!checked} onClick={apply}>Применить</button>{checked && <button onClick={() => { bridge.current?.stop(); bridge.current = null; invalidate(); setMessage('Вариант отклонён, проект не изменён.'); }}>Отклонить</button>}<button onClick={() => { const parsed = BeatTitlesSettings.safeParse(settings); if (parsed.success) { savePref('agentBeatTitles', parsed.data); setSaved(parsed.data); setMessage('Настройки сохранены без привязки к проекту.'); } else setMessage('Проверьте параметры.'); }}>Сохранить</button></div>
      {message && <p role="status" className="small">{message}</p>}
    </>}
  </div>;
}

function AgentHistory({ model }: { model: AppModel }) {
  useModel(model);
  const history = model.store?.history ?? [];
  const entries = history.filter((r) => r.author === 'claude' && r.kind === 'tx').slice(-20).reverse();
  return <div className="agent-history"><h3>История действий</h3>{!entries.length ? <p className="quiet small">Действий агента пока нет.</p> : entries.map((entry) => {
    const reverted = history.some((r) => r.kind === 'revert' && r.reason === `откат операции ${entry.id}`);
    return <div className="agent-history-item" key={entry.id}><div><strong>{entry.reason || 'Изменение проекта'}</strong><span className="quiet small">Одна операция · {entry.commands.length} команд</span></div><button className="small" disabled={reverted} onClick={() => { const r = model.store?.revertTransaction(entry.id); if (r && !r.ok) model.toast(r.error.message, 'error'); else model.toast('Действие агента отменено'); }}>{reverted ? 'Отменено' : 'Отменить действие агента'}</button></div>;
  })}</div>;
}
