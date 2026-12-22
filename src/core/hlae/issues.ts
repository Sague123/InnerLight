/** Предупреждения и ошибки импорта: машинный код + текст для человека (по-русски, как интерфейс InnerLight). */
export type IssueLevel = 'error' | 'warning' | 'info';

export interface Issue {
  level: IssueLevel;
  /** Стабильный код (`cam.version`, `seq.gap`…): по нему UI выбирает подсказку, а тесты — проверяют. */
  code: string;
  message: string;
  /** Файл или проход, к которому относится. */
  where?: string;
}

export const issue = (level: IssueLevel, code: string, message: string, where?: string): Issue =>
  where === undefined ? { level, code, message } : { level, code, message, where };

export const hasErrors = (xs: readonly Issue[]) => xs.some((x) => x.level === 'error');

/** Сжать список номеров в диапазоны: [3,4,5,9] → «3–5, 9». */
export function ranges(nums: readonly number[], max = 8): string {
  const out: string[] = [];
  let i = 0;
  while (i < nums.length && out.length < max) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j]! + 1) j++;
    out.push(i === j ? `${nums[i]}` : `${nums[i]}–${nums[j]}`);
    i = j + 1;
  }
  if (i < nums.length) out.push('…');
  return out.join(', ');
}
