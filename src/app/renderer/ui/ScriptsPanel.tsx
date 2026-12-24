import { useEffect, useRef, useState } from 'react';
import { commandCatalog } from '../../../core/agent/command-catalog.js';
import type { AgentBridge } from '../../../core/agent/bridge.js';
import { loadPref, savePref, type AppModel } from '../model.js';
import { useModel } from './App.js';
import './scripts-panel.css';

const catalog = commandCatalog();
const templates: Record<string, object> = {
  add_composition: { type: 'add_composition', id: 'scene', name: 'Сцена', kind: '3d', duration: 4 },
  add_shot: { type: 'add_shot', id: 'shot', name: 'Сцена', start: { s: 0 }, end: { s: 4 }, comp: 'scene' },
  add_local_layer: { type: 'add_local_layer', comp: 'scene', layer: { id: 'title', type: 'text3d', name: 'Титр' } },
  set_param: { type: 'set_param', target: 'compositions/scene/layers/title/params/opacity', value: 1 },
  set_key: { type: 'set_key', target: 'compositions/scene/layers/title/params/opacity', key: { time: { s: 1 }, v: 1 } },
};
type Config = { mcpServers: Record<string, { type: string; url: string; headers: { Authorization: string } }> };
export function ScriptsPanel({ model }: { model: AppModel }) {
  useModel(model);
  const [source, setSource] = useState('[]');
  const [choice, setChoice] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [checked, setChecked] = useState<number | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [saved, setSaved] = useState(() => loadPref<{ name: string; source: string }[]>('agentScripts', []));
  const [name, setName] = useState('');
  const [readback, setReadback] = useState('');
  const [config, setConfig] = useState<Config | null>(null);
  const [at, setAt] = useState(0), [from, setFrom] = useState(0), [to, setTo] = useState(1);
  const [frames, setFrames] = useState<{ time: number; src: string }[]>([]);
  const bridge = useRef<AgentBridge | null>(null);
  const connected = useRef(false);
  const connecting = useRef(false);
  const generation = useRef(0);
  const write = (s: string) => setLog((prev) => [...prev.slice(-39), s]);
  useEffect(() => () => { generation.current++; bridge.current?.stop(); if (connected.current || connecting.current) void model.stopAgentConnection(); }, [model]);
  useEffect(() => model.store?.subscribe((event) => { if (event.type === 'journal') setChecked(null); }), [model, model.store]);
  const parse = () => { try { const value: unknown = JSON.parse(source); return value; } catch { write('Ошибка: нужен JSON-массив команд.'); return null; } };
  const ensureSession = () => {
    if (bridge.current) return bridge.current;
    if (!scopes.length) { write('Выберите разделы проекта, которые разрешаете менять.'); return null; }
    const b = model.createAgentBridge('test'), start = b.start('Пакет команд', scopes);
    if (!start.ok) { write(start.error.message); return null; }
    bridge.current = b; model.changed(); return b;
  };
  const check = () => {
    setChecked(null); const commands = parse(); if (!commands) return;
    const b = ensureSession(); if (!b) return;
    const result = b.commandsDryRun(commands);
    if (!result.ok) { write(`Проверка: ${result.error.code} · ${result.error.message}`); return; }
    setChecked(result.seq); write(`Проверено: ${result.commandCount} команд; проект не изменён.`);
  };
  const apply = () => {
    if (checked === null || !bridge.current) return;
    const commands = parse(); if (!commands) return;
    const result = bridge.current.commandsApply(commands, checked);
    setChecked(null);
    if (!result.ok) { write(`Не применено: ${result.error.code} · ${result.error.message}`); return; }
    write(`Применено одной операцией: ${result.txId}. Доступны Undo и Redo.`); model.changed();
  };
  const stop = async () => {
    generation.current++;
    bridge.current?.stop(); bridge.current = null; setChecked(null); setConfig(null);
    if (connected.current || connecting.current) { connected.current = false; await model.stopAgentConnection(); }
    write('Сеанс завершён; доступ отозван.'); model.changed();
  };
  const connect = async () => {
    const b = ensureSession(); if (!b) return;
    const run = ++generation.current; connecting.current = true;
    try { const c = await model.openAgentConnection(b); if (run !== generation.current || bridge.current !== b) { await model.stopAgentConnection(); return; } connected.current = true; setConfig(c); write('Локальная сессия открыта. Конфигурация содержит секрет; передавайте её только доверенному клиенту.'); }
    catch (error) { write(`Сессия не открыта: ${error instanceof Error ? error.message : String(error)}`); b.stop(); bridge.current = null; }
    finally { connecting.current = false; }
  };
  const insert = () => {
    if (!catalog.commands.some((x) => x.type === choice)) { write('Выберите команду из каталога.'); return; }
    const parsed = parse(); if (!Array.isArray(parsed)) { write('Нужен JSON-массив.'); return; }
    setSource(JSON.stringify([...parsed, templates[choice] ?? { type: choice }], null, 2)); setChecked(null);
  };
  const snapshot = () => { const b = model.createAgentBridge('test'); const value = b.state(); b.stop(); setReadback(JSON.stringify(value, null, 2)); };
  const preview = async (times: number[]) => {
    if (times.some((t) => !Number.isFinite(t) || t < 0 || t > (model.doc?.comp.duration ?? 0))) { write('Кадры должны быть внутри длительности проекта.'); return; }
    const store = model.store, seq = store?.seq, made: { time: number; src: string }[] = [];
    write('Рендер локального предпросмотра…');
    for (const time of times) {
      const result = await model.agentPreview().request(time, 320);
      if (model.store !== store || store?.seq !== seq) { write('Проект изменился; старые кадры отброшены.'); return; }
      if (result.status !== 'ready') { write(result.status === 'error' ? result.message : 'Предпросмотр отменён.'); return; }
      made.push({ time, src: result.frame });
    }
    setFrames(made); write(`Готово кадров: ${made.length}. Плейхед не менялся.`);
  };
  return <section className="scripts-panel" aria-label="Скрипты">
    <header><strong>Скрипты</strong><span>Пакет команд проекта</span></header>
    <p className="quiet small">JSON-команды проходят проверку и применяются одной операцией. Код не исполняется.</p>
    <div className="scripts-scope"><strong>Разрешить изменения</strong>{(['compositions', 'shots'] as const).map((scope) => <label key={scope}><input type="checkbox" disabled={!!bridge.current} checked={scopes.includes(scope)} onChange={(e) => setScopes(e.target.checked ? [...scopes, scope] : scopes.filter((x) => x !== scope))} />{scope === 'compositions' ? 'Все композиции' : 'Все шоты'}</label>)}</div>
    <label className="scripts-label">Команды JSON<textarea aria-label="Команды JSON" spellCheck={false} value={source} onChange={(e) => { setSource(e.target.value); setChecked(null); }} onKeyDown={(e) => { e.stopPropagation(); if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); check(); } }} /></label>
    <div className="scripts-row"><input aria-label="Тип команды" list="agent-command-types" value={choice} placeholder="Тип команды…" onChange={(e) => setChoice(e.target.value)} /><datalist id="agent-command-types">{catalog.commands.map((c) => <option key={c.type} value={c.type} />)}</datalist><button onClick={insert}>Добавить</button></div>
    <div className="scripts-row"><button onClick={check}>Проверить</button><button className="primary" disabled={checked === null} onClick={apply}>Применить</button><button onClick={() => model.undo()} disabled={!model.store?.canUndo}>Undo</button><button onClick={() => model.redo()} disabled={!model.store?.canRedo}>Redo</button></div>
    <details><summary>Каталог команд и параметры</summary><p className="quiet small">{catalog.schema}. Единицы и границы — из реестра; доступен только безопасный поднабор.</p><pre>{JSON.stringify(catalog, null, 2)}</pre></details>
    <details><summary>Состояние сцены</summary><button onClick={snapshot}>Обновить состояние</button><pre>{readback || 'Нажмите «Обновить состояние».'}</pre></details>
    <details><summary>Сохранить и повторить</summary><p className="quiet small">Текст может содержать идентификаторы текущего проекта: проверьте их перед повтором.</p><div className="scripts-row"><input aria-label="Название скрипта" value={name} placeholder="Название" onChange={(e) => setName(e.target.value)} /><button onClick={() => { if (!name.trim() || !Array.isArray(parse())) return; const next = [...saved.filter((x) => x.name !== name.trim()), { name: name.trim(), source }]; setSaved(next); savePref('agentScripts', next); write('Скрипт сохранён локально.'); }}>Сохранить</button></div>{saved.map((item) => <button key={item.name} onClick={() => { setSource(item.source); setChecked(null); }}>{item.name}</button>)}</details>
    <details><summary>Локальный MCP для доверенного клиента</summary><p className="quiet small">Сессия открывается только по вашему действию. После остановки токен отзывается.</p><div className="scripts-row"><button disabled={!!config} onClick={() => void connect()}>Открыть сеанс</button><button onClick={() => void stop()}>Остановить</button>{config && <button onClick={() => void (async () => { try { await navigator.clipboard.writeText(JSON.stringify(config)); write('Конфигурация скопирована.'); } catch { write('Не удалось скопировать конфигурацию.'); } })()}>Скопировать конфигурацию</button>}</div></details>
    <details><summary>Локальные кадры</summary><div className="scripts-row"><button onClick={() => void preview([model.time])}>Текущий кадр</button><label>Время, с <input aria-label="Время кадра" type="number" value={at} onChange={(e) => setAt(Number(e.target.value))} /></label><button onClick={() => void preview([at])}>Кадр</button><label>От <input aria-label="Начало просмотра" type="number" value={from} onChange={(e) => setFrom(Number(e.target.value))} /></label><label>До <input aria-label="Конец просмотра" type="number" value={to} onChange={(e) => setTo(Number(e.target.value))} /></label><button onClick={() => void preview([from, (from + to) / 2, to])}>3 кадра</button></div><div className="scripts-frames">{frames.map((f, i) => <figure key={i}><img src={f.src} alt={`Кадр ${f.time.toFixed(2)} с`} /><figcaption>{f.time.toFixed(2)} с</figcaption></figure>)}</div></details>
    <div className="scripts-log" role="log" aria-label="Результаты команд">{log.length ? log.map((item, i) => <div key={i}>{item}</div>) : <span className="quiet">Результаты появятся здесь.</span>}</div>
  </section>;
}
