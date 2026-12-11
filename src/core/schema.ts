import { z } from 'zod';

/** Версия схемы документа. При изменении — миграция в migrate.ts. */
export const SCHEMA_VERSION = 1 as const;

export const Id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, 'id: латиница, цифры, _ и -, начинается с буквы');
export const Author = z.enum(['user', 'claude']);

export const Vec = z.array(z.number()).min(1).max(4);
export const Value = z.union([z.number(), Vec, z.string(), z.boolean()]);

/** Время ключа: секунды от начала клипа или абсолютная доля от downbeat (едет вместе с BPM). */
export const KeyTime = z.union([
  z.object({ s: z.number().min(0) }).strict(),
  z.object({ beat: z.number().min(0) }).strict(),
]);

export const Ease = z.enum(['linear', 'ease', 'ease-in', 'ease-out', 'anticipate', 'overshoot', 'hold']);

export const Key = z
  .object({ id: Id, time: KeyTime, v: Value, ease: Ease })
  .strict();

export const Prop = z
  .object({
    value: Value,
    keys: z.array(Key),
    /** Выражение, например onBeat(2,'push'). Пока хранится как текст, вычисление — с этапа рендера. */
    expr: z.string().max(2000).nullable(),
  })
  .strict();

export const Animator = z
  .object({
    id: Id,
    preset: z.string().min(1),
    range: z.enum(['letter', 'word', 'line']),
    params: z.record(z.string(), Value),
  })
  .strict();

export const LayerType = z.enum(['text3d', 'particles', 'model', 'code']);

export const Layer = z
  .object({
    id: Id,
    type: LayerType,
    name: z.string().max(200),
    /** Источник: 'lyric:<wordId>' для текста, путь к ассету для модели, модуль для кода. */
    source: z.string().max(500).nullable(),
    props: z.record(z.string(), Prop),
    animators: z.array(Animator),
    params: z.record(z.string(), Value),
  })
  .strict();

export const Push = z.object({ id: Id, beat: z.number().min(0), strength: z.number().min(0).max(2) }).strict();

export const Camera = z
  .object({
    props: z.record(z.string(), Prop),
    handheld: z.object({ amp: z.number().min(0), freq: z.number().min(0), drift: z.number().min(0) }).strict(),
    pushes: z.array(Push),
    focus: z.object({ target: z.string().nullable(), pull: z.number().min(0) }).strict(),
  })
  .strict();

export const Transition = z.object({ type: z.string().min(1), dur: z.number().positive() }).strict();

export const Shot = z
  .object({
    id: Id,
    name: z.string().max(200),
    start: z.number().min(0),
    end: z.number().positive(),
    /** Переход в КОНЦЕ шота, к следующему. null — прямая склейка. */
    transition: Transition.nullable(),
    camera: Camera,
    layers: z.array(Layer),
    post: z.record(z.string(), Value),
  })
  .strict();

export const Word = z
  .object({ id: Id, t: z.number().min(0), d: z.number().positive(), text: z.string().max(200), accent: z.boolean() })
  .strict();

export const Audio = z
  .object({
    file: z.string().nullable(),
    offset: z.number(),
    bpm: z.number().min(20).max(400),
    downbeat: z.number().min(0),
    onsets: z.array(z.number().min(0)),
    words: z.array(Word),
  })
  .strict();

export const MacroDrive = z.object({ path: z.string().min(1), min: z.number(), max: z.number() }).strict();
export const Macro = z
  .object({ id: Id, name: z.string().max(100), value: z.number().min(0).max(1), drives: z.array(MacroDrive) })
  .strict();

export const NoteStatus = z.enum(['open', 'in_progress', 'resolved']);
export const Note = z
  .object({ id: Id, t: z.number().min(0), text: z.string().max(2000), status: NoteStatus, author: Author })
  .strict();

export const Comp = z
  .object({
    w: z.number().int().min(16).max(8192),
    h: z.number().int().min(16).max(8192),
    fps: z.number().positive().max(240),
    duration: z.number().positive().max(3600),
    seed: z.number().int(),
  })
  .strict();

export const Project = z
  .object({
    version: z.literal(SCHEMA_VERSION),
    comp: Comp,
    audio: Audio,
    shots: z.array(Shot),
    macros: z.array(Macro),
    notes: z.array(Note),
    meta: z
      .object({
        /** Кто последним правил свойство. 'user' = закреплено от прямых правок Claude. */
        owner: z.record(z.string(), Author),
        /** Кто создал шот, слой, толчок или макрос. Удалить созданное человеком Claude может только через предложение. */
        created: z.record(z.string(), Author),
      })
      .strict(),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const seen = new Map<string, string>();
    const claim = (id: string, where: string) => {
      const prev = seen.get(id);
      if (prev) ctx.addIssue({ code: 'custom', message: `id «${id}» повторяется: ${prev} и ${where}` });
      else seen.set(id, where);
    };
    for (const s of doc.shots) {
      claim(s.id, `shot`);
      if (s.end <= s.start) ctx.addIssue({ code: 'custom', message: `шот ${s.id}: end должен быть больше start` });
      if (s.end > doc.comp.duration + 1e-9)
        ctx.addIssue({ code: 'custom', message: `шот ${s.id} выходит за длину клипа` });
      for (const l of s.layers) claim(l.id, `layer в ${s.id}`);
      for (const p of s.camera.pushes) claim(p.id, `push в ${s.id}`);
    }
    const sorted = [...doc.shots].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1]!, b = sorted[i]!;
      if (b.start < a.end - 1e-9) ctx.addIssue({ code: 'custom', message: `шоты ${a.id} и ${b.id} пересекаются` });
    }
    for (const w of doc.audio.words) claim(w.id, 'word');
    for (const m of doc.macros) claim(m.id, 'macro');
    for (const n of doc.notes) claim(n.id, 'note');
  });

export type ProjectDoc = z.infer<typeof Project>;
export type ShotT = z.infer<typeof Shot>;
export type LayerT = z.infer<typeof Layer>;
export type PropT = z.infer<typeof Prop>;
export type KeyT = z.infer<typeof Key>;
export type KeyTimeT = z.infer<typeof KeyTime>;
export type ValueT = z.infer<typeof Value>;
export type AuthorT = z.infer<typeof Author>;
export type CameraT = z.infer<typeof Camera>;
