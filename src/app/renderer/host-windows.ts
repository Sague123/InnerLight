/**
 * Окна, в которых живут панели: главное окно и окна панелей, вынесенных из дока (dockview popout).
 *
 * Код всех панелей выполняется в главном окне, а события мыши и клавиатуры в окне панели до главного
 * окна не доходят. Поэтому слушатели «на всё окно» (тянуть мышью, закрыть меню щелчком мимо, Esc, горячие
 * клавиши) вешаются через allWindows / allDocuments: они висят на каждом открытом окне, а когда окно панели
 * открывается или закрывается — добавляются к нему или снимаются. Событие приходит настоящим, со своим target,
 * поэтому проверки «щелчок внутри меню?» и «печатают в поле?» работают как в главном окне.
 */

/** События, которые слушаются во всех окнах; остальные (resize, blur, beforeunload…) — только у главного. */
const SHARED = new Set(['mousedown', 'mousemove', 'mouseup', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click', 'dblclick', 'contextmenu', 'wheel', 'keydown', 'keyup']);

type Fn = EventListenerOrEventListenerObject;
type Opts = boolean | AddEventListenerOptions | undefined;
interface Entry { on: 'window' | 'document'; type: string; fn: Fn; opts: Opts }

const capture = (o: Opts) => (typeof o === 'boolean' ? o : !!o?.capture);
const main = (): Window | null => (typeof window === 'undefined' ? null : window);
const extra = new Set<Window>();
const entries: Entry[] = [];

const targetOf = (w: Window, on: Entry['on']): EventTarget => (on === 'window' ? w : w.document);

interface Hub<M> {
  addEventListener<K extends keyof M & string>(type: K, fn: (e: M[K]) => void, opts?: Opts): void;
  removeEventListener<K extends keyof M & string>(type: K, fn: (e: M[K]) => void, opts?: Opts): void;
}

function hub<M>(on: Entry['on']): Hub<M> {
  const h = {
    addEventListener(type: string, fn: Fn, opts?: Opts) {
      const m = main();
      if (m) targetOf(m, on).addEventListener(type, fn, opts);
      if (!SHARED.has(type)) return;
      if (entries.some((e) => e.on === on && e.type === type && e.fn === fn && capture(e.opts) === capture(opts))) return;
      entries.push({ on, type, fn, opts });
      for (const w of extra) { try { targetOf(w, on).addEventListener(type, fn, opts); } catch { /* окно уже закрыто */ } }
    },
    removeEventListener(type: string, fn: Fn, opts?: Opts) {
      const m = main();
      if (m) targetOf(m, on).removeEventListener(type, fn, opts);
      const i = entries.findIndex((e) => e.on === on && e.type === type && e.fn === fn && capture(e.opts) === capture(opts));
      if (i < 0) return;
      entries.splice(i, 1);
      for (const w of extra) { try { targetOf(w, on).removeEventListener(type, fn, opts); } catch { /* окно уже закрыто */ } }
    },
  };
  return h as unknown as Hub<M>;
}

/** Как window.addEventListener, но для мыши и клавиатуры — во всех окнах приложения. */
export const allWindows = hub<WindowEventMap>('window');
/** Как document.addEventListener, но для мыши и клавиатуры — во всех окнах приложения. */
export const allDocuments = hub<DocumentEventMap>('document');

/** Окно панели открылось: повесить на него все общие слушатели. */
export function attachWindow(w: Window) {
  if (w === main() || extra.has(w)) return;
  extra.add(w);
  for (const e of entries) targetOf(w, e.on).addEventListener(e.type, e.fn, e.opts);
}

/** Окно панели закрывается: снять слушатели. */
export function detachWindow(w: Window) {
  if (!extra.delete(w)) return;
  for (const e of entries) { try { targetOf(w, e.on).removeEventListener(e.type, e.fn, e.opts); } catch { /* уже закрыто */ } }
}

/** Привести набор окон панелей к тому, что открыто сейчас; true — набор изменился. */
export function syncWindows(open: Window[]): boolean {
  let changed = false;
  for (const w of [...extra]) if (!open.includes(w)) { detachWindow(w); changed = true; }
  for (const w of open) if (!extra.has(w) && w !== main()) { attachWindow(w); changed = true; }
  return changed;
}

/** Все окна приложения: главное и окна панелей. */
export const openWindows = (): Window[] => { const m = main(); return m ? [m, ...extra] : [...extra]; };

/** Документ, в котором сейчас фокус (окно панели или главное) — для «печатают ли в поле» и правки текста. */
export function focusedDocument(): Document {
  for (const w of extra) { try { if (w.document.hasFocus()) return w.document; } catch { /* закрыто */ } }
  return document;
}

/** Окно, в чьём документе лежит узел (для requestAnimationFrame и т. п.); без узла — главное. */
export const winOf = (n?: Node | null): Window => n?.ownerDocument?.defaultView ?? window;

/** Первый элемент по селектору — в главном окне или в окнах панелей. */
export function queryAllWindows(selector: string): Element | null {
  for (const w of openWindows()) { try { const el = w.document.querySelector(selector); if (el) return el; } catch { /* закрыто */ } }
  return null;
}

/** Сколько общих слушателей висит (для тестов: не протекают ли). */
export const sharedListenerCount = () => entries.length;

/**
 * Заголовок окна панели в ОС (панель задач, Mission Control, Alt+Tab): названия активных вкладок окна.
 * Пусто — просто «InnerLight».
 */
export function popoutTitle(names: readonly (string | undefined)[]): string {
  const list = [...new Set(names.map((n) => n?.trim()).filter((n): n is string => !!n))];
  return list.length ? `${list.join(' · ')} — InnerLight` : 'InnerLight';
}
