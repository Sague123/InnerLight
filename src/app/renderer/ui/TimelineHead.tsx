import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Правая часть шапки таймлайна: операции с ключами, «Масштаб», «Весь клип». Таймлайн рисует их у себя в коде
 * (там его состояние), а на экране они стоят в одной строке с вкладками композиций — через портал в слот шапки.
 * Без шапки (отдельные панели таймлайна и графа) всё остаётся на своём месте в панели инструментов.
 * `undefined` — шапки нет; `null` — слот ещё не создан (первый кадр), рисовать нечего.
 */
export const HeadSlot = createContext<HTMLElement | null | undefined>(undefined);

export function HeadTools({ children }: { children: ReactNode }) {
  const slot = useContext(HeadSlot);
  if (slot === undefined) return <>{children}</>;
  return slot ? createPortal(children, slot) : null;
}
