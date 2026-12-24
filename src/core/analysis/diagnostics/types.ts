/** «Проверка монтажа»: формат результатов для моста. Только чтение: команды в fixes — предложения, их никто не применяет. */
export const DIAGNOSTICS_SCHEMA = 'innerlight.edit-diagnostics/1';

export type Check = 'sync' | 'continuity' | 'curve';
/** error не выдаётся: ни одна из этих проверок не доказывает, что монтажёр ошибся. */
export type Severity = 'warning' | 'info';

export interface Ref {
  compId?: string; shotId?: string; trackId?: string; layerId?: string;
  /** Полный путь параметра, как target команд. */
  param?: string;
  keyIds?: string[]; markerId?: string; candidateId?: string; relatedIds?: string[];
}

export interface Fix {
  summary: string;
  /** Общие команды приложения; без поля — только ручное действие. Применять после подтверждения человека. */
  commands?: Record<string, unknown>[];
}

export interface Finding {
  /** Из проверки, кода и id объектов (не из времён): тот же дефект после мелких правок — тот же id. */
  findingId: string;
  check: Check;
  code: string;
  severity: Severity;
  ref: Ref;
  /** Секунды исходного файла; null — не о файле или момент неоднозначен. */
  sourceTime: number | null;
  /** Секунды таймлайна; null — не переводится однозначно (или композиция нигде не стоит). */
  parentTime: number | null;
  /** Отрезок на таймлайне. */
  range: [number, number] | null;
  /** Отрезок во времени композиции — у находок внутри неё. */
  localRange?: [number, number];
  /** Все экземпляры композиции, где находка видна. */
  instances?: { instance: string; parentTime: number }[];
  measure: { value: number; unit: 'ms' | 'frames' | 's' | '%'; frames?: number };
  explanation: string;
  /** measured — посчитано по документу; reported — со слов метаданных или человека. value — вес источника, не вероятность. */
  confidence: { level: 'measured' | 'reported'; reason: string };
  /** Откуда событие и с каким весом — отдельно от достоверности самой находки (только sync). */
  detection?: { source: string; confidence: number | null; confirmedBy: 'metadata' | 'human' };
  pairing?: { basis: 'explicit' | 'nearest'; target: { type: 'marker' | 'music'; id: string } };
  fixes: Fix[];
}

export interface CheckStatus { check: Check; status: 'done' | 'partial' | 'unavailable'; notes: string[] }

export interface Diagnostics {
  schema: typeof DIAGNOSTICS_SCHEMA;
  scope: { compId: string | null; shotId: string | null; range: [number, number] | null };
  fps: number;
  findings: Finding[];
  checks: CheckStatus[];
  readOnly: true;
}
