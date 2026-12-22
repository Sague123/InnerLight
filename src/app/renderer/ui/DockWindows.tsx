/**
 * Отдельные окна ОС для панелей дока (dockview popout).
 *
 * Окно панели — пустая страница app://innerlight/popout.html без своего кода: dockview переносит в неё DOM группы,
 * а рисует и обрабатывает всё по-прежнему главное окно. Поэтому проект один, модель одна, история Undo общая.
 * Закрыли окно — группа возвращается на прежнее место в доке (это делает dockview).
 */
import type { IDockviewHeaderActionsProps } from 'dockview-react';
import { createContext, Fragment, useContext, useEffect, useState } from 'react';
import { Icon } from './Icons.js';

/** Адрес окна панели: того же origin, что и главное окно (dockview проверяет это сам). */
export const POPOUT_URL = new URL('./popout.html', globalThis.location?.href ?? 'app://innerlight/').toString();

/** Можно ли выносить панели в окна ОС: только из нашего origin (в file:// и тестах без Electron — нельзя). */
export const popoutSupported = () => typeof window !== 'undefined' && window.location.protocol === 'app:';

/** Окно, в котором сейчас показана панель: главное или окно панели. Слушатели, RAF и порталы — к нему. */
export const HostWindow = createContext<Window | null>(null);
/** Окно панели (или главное, если контекста нет). */
export const useHostWindow = (): Window => useContext(HostWindow) ?? window;
/** Документ панели: для порталов меню и подсказок, чтобы они открывались в том же окне, что и панель. */
export const useHostDocument = (): Document => useHostWindow().document;

type PanelApi = { getWindow(): Window; onDidLocationChange(cb: () => void): { dispose(): void } };

/**
 * Обёртка панели: знает, в каком окне панель, и при переезде в другое окно пересоздаёт содержимое
 * (канвас WebGL, ResizeObserver, requestAnimationFrame и слушатели привязаны к своему окну).
 * Состояние при этом не теряется: оно в модели, а не в компонентах.
 */
export function PanelHost({ api, children }: { api: PanelApi; children: React.ReactNode }) {
  const [win, setWin] = useState<Window>(() => api.getWindow());
  useEffect(() => {
    const sync = () => setWin(api.getWindow());
    sync();
    const d = api.onDidLocationChange(sync);
    return () => d.dispose();
  }, [api]);
  return <HostWindow.Provider value={win}><Fragment key={windowId(win)}>{children}</Fragment></HostWindow.Provider>;
}

const ids = new WeakMap<Window, number>();
let next = 1;
const windowId = (w: Window) => { let id = ids.get(w); if (!id) { id = next++; ids.set(w, id); } return id; };

/** Кнопка в шапке любой группы: вынести группу в отдельное окно ОС или вернуть её в док. */
export function PopoutButton(p: IDockviewHeaderActionsProps) {
  if (!popoutSupported() || !p.activePanel) return null;
  const out = p.group.api.location.type === 'popout';
  return (
    <button className="ghost small dock-popout" aria-label={out ? 'Вернуть панель в окно InnerLight' : 'Вынести панель в отдельное окно'}
      title={out ? 'Вернуть в окно InnerLight (то же, что закрыть это окно)' : 'В отдельное окно — его можно перенести на другой монитор; закроешь — панель вернётся на место'}
      onClick={() => {
        if (out) p.group.api.getWindow().close();
        else void p.containerApi.addPopoutGroup(p.group, { popoutUrl: POPOUT_URL });
      }}><Icon name={out ? 'dockin' : 'popout'} /></button>
  );
}
