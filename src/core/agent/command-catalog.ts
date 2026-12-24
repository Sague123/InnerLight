import { z } from 'zod';
import { Command, type CommandT } from '../commands.js';
import { listSpecs, type NodeKind } from '../registry.js';

/** The public agent subset deliberately excludes expressions, file paths and arbitrary code. */
export const AGENT_COMMAND_TYPES = ['add_composition', 'add_shot', 'add_layer', 'add_local_layer', 'add_stack', 'set_param', 'set_key', 'set_keys', 'move_key', 'delete_key', 'set_local_comp'] as const;
const allowed = new Set<string>(AGENT_COMMAND_TYPES);
const kinds: NodeKind[] = ['shot', 'layer', 'material', 'effect', 'animator', 'behavior', 'transition'];
export function commandCatalog() {
  const commands = Command.options.filter((option) => allowed.has(option.shape.type.value)).map((option) => ({
    type: option.shape.type.value, schema: z.toJSONSchema(option),
  }));
  return {
    schema: 'innerlight.agent-commands/1', commands,
    nodeTypes: kinds.flatMap((kind) => listSpecs(kind).map((spec) => ({ kind, type: spec.type, label: spec.label, params: spec.params, ...(spec.stack ? { stack: spec.stack } : {}) }))),
    time: { seconds: '{"s":number}', beat: '{"beat":number}', marker: '{"marker":id,"offset":seconds}', note: 'Время ключей — по существующей модели целевой сцены; проверьте часы параметра. Длительности и смещения — секунды, если параметр не указывает иное.' },
    restrictions: ['Только перечисленные команды.', 'Пути к файлам, код, выражения и изменение источника запрещены.', 'Из add_stack разрешён материал без карты текстуры.', 'Дополнительно действуют права задачи и блокировки Store.'],
    examples: [{ type: 'set_param', target: 'shots/shot1/layers/title1/params/opacity', value: 0.8 }, { type: 'set_key', target: 'shots/shot1/layers/title1/params/opacity', key: { time: { s: 1 }, v: 1 } }],
  };
}
export function validateAgentCommands(input: unknown): { ok: true; commands: CommandT[] } | { ok: false; error: { code: 'invalid'; message: string; index?: number } } {
  const fail = (message: string, index?: number) => ({ ok: false as const, error: { code: 'invalid' as const, message, ...(index === undefined ? {} : { index }) } });
  if (!Array.isArray(input) || !input.length || input.length > 100) return fail('Нужно от 1 до 100 команд');
  const commands: CommandT[] = [];
  for (const [index, raw] of input.entries()) {
    const parsed = Command.safeParse(raw);
    if (!parsed.success) return fail(`Некорректная команда: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, index);
    const cmd = parsed.data;
    if (!allowed.has(cmd.type)) return fail(`Команда «${cmd.type}» пока недоступна агенту`, index);
    if ((cmd.type === 'add_layer' || cmd.type === 'add_local_layer') && cmd.layer.source != null) return fail('Изменение источника через пакет пока недоступно', index);
    if (cmd.type === 'add_stack' && (cmd.item.type !== 'material' || (cmd.item.params && Object.hasOwn(cmd.item.params, 'map')))) return fail('Разрешён только материал без пути к текстуре', index);
    if (cmd.type === 'set_param' && /\/(?:map|file|source|module)$/.test(cmd.target)) return fail('Пути к файлам и исходники недоступны', index);
    commands.push(cmd);
  }
  return { ok: true, commands };
}
