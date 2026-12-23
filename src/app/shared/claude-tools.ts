/**
 * Инструменты InnerLight для Claude (MCP) и инструкция, которую Claude Code получает вместе с ними.
 * Описания — для основного процесса (tools/list), выполнение — в окне редактора (там живёт Store).
 */
import type { ToolDef } from '../../node/mcp-http.js';

export const SERVER_NAME = 'innerlight';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const num = (description: string) => ({ type: 'number', description });
const str = (description: string) => ({ type: 'string', description });

export const TOOLS: ToolDef[] = [
  {
    name: 'get_project',
    description: 'Обзор проекта: клип (длина, fps, размер), настройки проекта, видеодорожки, сетка (BPM, первая доля), аудиодорожки и аудиоклипы (с итогом анализа), метки, шоты со слоями (id, тип, имя, что анимировано), пост шотов, текущая задача и что тебе можно менять. Начинай с него.',
    inputSchema: obj({}),
  },
  {
    name: 'get_layer',
    description: 'Слой целиком: все параметры (значение, ключи, поведения, выражение), стек эффектов/модулей/аниматоров и справка по каждому параметру (тип, диапазон, варианты). Нужен перед правкой слоя.',
    inputSchema: obj({ shot: str('id шота (слой шота)'), comp: str('id композиции (слой композиции) — вместо shot'), layer: str('id слоя') }, ['layer']),
  },
  {
    name: 'list_types',
    description: 'Справочник реестра: типы слоёв, эффектов, модулей частиц, аниматоров, поведений, переходов и их параметры. kind — фильтр.',
    inputSchema: obj({ kind: { type: 'string', enum: ['layer', 'effect', 'module', 'animator', 'behavior', 'transition'] } }),
  },
  {
    name: 'list_fx_presets',
    description: 'Встроенные пресеты эффектов с устойчивыми ID, версией и параметрами из общего реестра.',
    inputSchema: obj({}),
  },
  {
    name: 'apply_fx_preset',
    description: 'Применить встроенный пресет одной записью Undo через те же команды и права, что apply. target — shots/<id> или shots/<id>/layers/<id>. Ударные пресеты (list_fx_presets: launch: true — motion-bass-impact, motion-pulse-808, motion-snare-hit, motion-kill-impact, motion-whip-transition, distortion-shockwave, distortion-beat-distortion) запускаются на ударах: укажи at (секунды) и/или markers (id меток); ключи ставятся на параметры эффектов, всё — одна запись Undo. intensity — множитель силы, attack/decay — огибающая в секундах.',
    inputSchema: obj({
      id: str('ID встроенного пресета'), target: str('путь к шоту или слою'),
      at: { type: 'array', items: { type: 'number' }, maxItems: 300, description: 'пресеты движения: моменты ударов, секунды' },
      markers: { type: 'array', items: { type: 'string' }, maxItems: 300, description: 'пресеты движения: id меток проекта (ключи привязаны к метке)' },
      intensity: { type: 'number', description: 'пресеты движения: множитель силы, 0.1…4' }, attack: { type: 'number' }, decay: { type: 'number' },
    }, ['id', 'target']),
  },
  {
    name: 'list_text_presets',
    description: 'Пресеты кинетической типографики для слоя text2d: устойчивый id, версия, что делает, для чего (клип, cs2), чему следует движение (timing: start — от начала, markers — метки или доли, audio — удары трека).',
    inputSchema: obj({}),
  },
  {
    name: 'apply_text_preset',
    description: 'Применить пресет текста одной записью Undo через те же команды и права, что apply. scene — shots/<id> или compositions/<id>. С layer — к готовому слою text2d: слова, вид, ручные аниматоры, ключи и эффекты человека остаются, меняются только элементы самого пресета (вид — только с restyle: true). Без layer — новый слой с заглушкой. markers — id меток, на которые ложатся слова (в композиции — те же метки таймлайна); без них — доли сетки.',
    inputSchema: obj({
      id: str('id пресета из list_text_presets'), scene: str('shots/<id> или compositions/<id>'), layer: str('id готового слоя text2d'),
      markers: { type: 'array', items: { type: 'string' }, maxItems: 300, description: 'id меток по порядку слов' },
      at: num('начало движения, секунды (в композиции — её время); по умолчанию начало слоя'), exit: { type: 'boolean', description: 'добавить уход к концу слоя' }, restyle: { type: 'boolean', description: 'готовому слою взять и вид пресета' },
    }, ['id', 'scene']),
  },
  {
    name: 'list_fonts',
    description: 'Шрифты для параметра font слоя text2d: id, гарнитура, источник (bundled — встроенный, project — в папке проекта, local — только на этом компьютере), начертания, есть ли кириллица, состояние (ok, missing, changed, broken) и где используется. Новые шрифты добавляет только человек.',
    inputSchema: obj({}),
  },
  {
    name: 'apply',
    description: 'Применить команды одной записью истории (сразу видно в редакторе, человек может откатить по слою). Команды — как в справке из инструкции. Ошибка not_granted — места нет в пометках: попроси доступ через request_access.',
    inputSchema: obj({ commands: { type: 'array', items: { type: 'object' }, minItems: 1, maxItems: 200 }, reason: str('коротко, что и зачем (видно в истории)') }, ['commands']),
  },
  {
    name: 'request_access',
    description: 'Попросить доступ к слою, шоту или параметру, который человек не пометил. В редакторе появится уведомление; инструмент ждёт ответа до wait_seconds (по умолчанию 120). Ответ: allowed / denied / pending.',
    inputSchema: obj({ path: str('например shots/s1/layers/cam1 или shots/s1/layers/txt1/params/color'), reason: str('зачем — человек увидит это в уведомлении'), wait_seconds: num('сколько ждать ответа, 0…600') }, ['path', 'reason']),
  },
  {
    name: 'render_frame',
    description: 'Кадр клипа в момент t (секунды) — PNG, как в экспорте (с постом и частицами). Смотри результат после правок.',
    inputSchema: obj({ t: num('время, с'), width: num('ширина картинки, 160…1280, по умолчанию 768') }, ['t']),
  },
  {
    name: 'render_strip',
    description: 'Раскадровка: count кадров (2…16) равномерно от from до to (с) одной картинкой с подписями времени. Удобно проверить движение и ритм.',
    inputSchema: obj({ from: num('начало, с'), to: num('конец, с'), count: num('кадров, по умолчанию 8') }, ['from', 'to']),
  },
  {
    name: 'measure',
    description: 'Замер слоя в кадре t: рамка на экране (0…1 по ширине и высоте, с полями под размытие), попадает ли в safe zone 90 %, поза камеры. Для композиции без угадывания.',
    inputSchema: obj({ t: num('время, с'), shot: str('id шота'), layer: str('id слоя') }, ['t', 'shot', 'layer']),
  },
  {
    name: 'analyze_audio',
    description: 'Запустить анализ аудиоклипа (темп, доли, удары бочки/баса/снейра/хэтов, части). Только если человек попросил или без анализа задачу не сделать: для SFX он не нужен. Повторный анализ заменяет ручные правки ударов.',
    inputSchema: obj({ clip: str('id аудиоклипа'), sensitivity: { type: 'object', description: 'чувствительность по полосам 0…1 (0.5 — обычная; выше — больше ударов)', properties: { kick: { type: 'number' }, bass: { type: 'number' }, snare: { type: 'number' }, hat: { type: 'number' } } } }, ['clip']),
  },
  {
    name: 'finish_task',
    description: 'Закончить задачу: коротко что сделано и, по желанию, предложения (идеи с готовыми командами, которые человек применит одной кнопкой). Вызывай в конце.',
    inputSchema: obj({
      summary: str('что сделано, 1–3 предложения'),
      suggestions: { type: 'array', items: obj({ text: str('идея'), paths: { type: 'array', items: { type: 'string' }, minItems: 1 }, commands: { type: 'array', items: { type: 'object' } } }, ['text', 'paths']) },
    }, ['summary']),
  },
];

/** Инструкция Claude: модель документа, команды, порядок работы, правила. */
export const INSTRUCTIONS = `Ты работаешь внутри InnerLight — движка lyric-моушна под музыку. Человек и ты правите один проект; твои правки появляются в редакторе сразу и откатываются по слою.

ПРАВИЛА
- Меняй только то, что человек пометил в задаче (get_project → task.grants), и то, что создал сам в этой задаче. Нужно что-то ещё — request_access с понятной причиной; не обходи отказ.
- Слои, которые человек сейчас держит выделенными (task.editing), не трогай.
- Не вписывай тексты песен. Слова уже лежат в проекте (words) или их вставит человек; для нового текста — заглушки вроде «ТЕКСТ».
- Делай правки небольшими осмысленными пачками (apply), после важных — смотри render_frame или render_strip.
- В конце — finish_task с кратким итогом. Отвечай по-русски, коротко.

ДОКУМЕНТ
- Клип: шоты на видеодорожках V1, V2… (videoTracks, снизу вверх); в шоте — слои (camera, text2d, text3d, light, environment, emitter, adjustment, media, solid, shape). Порядок слоёв = порядок в списке.
- Путь параметра: shots/<шот>/layers/<слой>/params/<имя>; у элемента стека: shots/<шот>/layers/<слой>/stack/<id>/params/<имя>; пост шота: shots/<шот>/post/<id>/params/<имя>; сведение шота: shots/<шот>/params/opacity (0…1) и shots/<шот>/params/blend (normal|add|screen|multiply|overlay) — анимируются как любые параметры.
- Дорожки: шоты одной дорожки не пересекаются, на разных — могут. Верхняя дорожка ложится поверх нижних с прозрачным фоном (где в шоте пусто — видно нижнее); нижняя — на чёрном. Скрытая дорожка (hidden) не рисуется и в экспорте. Замкнутая (locked) — её шоты менять нельзя никому; не пытайся, попроси человека снять замок.
- Время (TimeRef): {"s": секунды} | {"beat": доля от первой доли, 0 = первая} | {"marker": id, "offset": с}. Под музыку предпочитай доли.
- Значения: число, вектор [x,y,z], цвет "#RRGGBB", true/false, строка. Углы — в градусах. Камера по умолчанию в [0,0,5] смотрит в [0,0,0]; кегль текста 1 ≈ треть высоты кадра.
- Параметр = значение → ключи (кривые linear, ease, ease-in, ease-out, anticipate, overshoot, hold) → поведения (trigger: пульс на beat/kick/snare/hat/bass/markers; wiggle) → выражение.
- Выражения: value, t, local, dur, progress, beat, bar; sin, cos, noise, wiggle(f,a), pulse(release), kick(release), snare(), hat(), bass(), marker("имя"), linear(x,x0,x1,y0,y1), smoothstep, clamp, lerp. Пример: value * (1 + kick(0.15) * 0.3).

КОМАНДЫ (apply.commands — массив объектов)
- {"type":"add_shot","id"?,"name","start":TimeRef,"end":TimeRef,"track"?} — новый шот (с камерой), без track — на V1; set_shot {shot, name?, start?, end?, track?, keepMedia?}; move_shot {shot, start, end, track?, withKeys?, withLinked?}; remove_shot {shot}; split_shot {shot, at: с}. С медиа как в монтажке: set_shot подрезает (видео и связанный звук остаются на местах), split_shot продолжает видео во второй части, move_shot везёт связанный звук, remove_shot удаляет его.
- Время (скорость и ремап) — у шота (shots/<шот>/params/…) и у слоя media: timeMode speed|remap; speed — % (100 как есть, 0 стоп-кадр, минус назад; ключи — плавные разгоны и слоумо), время источника = интеграл скорости; remap — какой момент показывать (у шота — секунды от его начала, у media — момент файла, «start» тогда не действует). Слоумо шота замедляет всю сцену (ключи, камеру, частицы, видео, звук видео), а триггеры, доли, beat/bar и kick() в выражениях и слова песни идут по реальному времени трека. Режим меняй через set_time_mode {target: "shots/<шот>" | "shots/<шот>/layers/<media>", mode} — он пересчитывает кривую (прямые отрезки точно, плавные приближённо); set_param timeMode кривую не пересчитывает. stretch_shot {shot, start?, end?} — растянуть шот скоростью (весь отрезок укладывается в новые края). У шота timeOffset — сдвиг времени сцены (его ставят обрезка и разрез замедленного шота, сам не трогай). Связанный звук видео идёт за картинкой «как пластинка» (быстрее — выше, назад — задом наперёд). frameBlend у media: nearest|blend — смешивание соседних кадров в слоумо (в экспорте).
- Видеодорожки: add_video_track {track?:{id?, name?}, index?} (без index — сверху); set_video_track {track, name?, hidden?, locked?}; move_video_track {track, index}; remove_video_track {track, withShots?}. Отмеченная дорожка (videoTracks/<id>) даёт доступ к её шотам и к новым шотам на ней.
- {"type":"set_transition","shot","transition":{"type":"fade|flash|zoom|whip|silhouette","dur":с,"params"?} | null} — переход в конце шота
- {"type":"add_layer","shot","index"?,"layer":{"id"?,"type","name","params"?:{имя: значение}}}; set_layer {shot, layer, name?, enabled?, parent?}; move_layer {shot, layer, index}; remove_layer {shot, layer}
- {"type":"set_param","target":путь,"value":значение}
- {"type":"set_key","target":путь,"key":{"id"?,"time":TimeRef,"v":значение,"ease"?}}; set_keys {target, keys:[...]} (заменяет все ключи); move_key {target, key, time}; delete_key {target, key}
- {"type":"add_behavior","target":путь,"behavior":{"type":"trigger","params":{"source":"beat|kick|snare|hat|bass|markers","amount","mode":"add|multiply","release"}}}; wiggle — params {freq, amount}; set_behavior {target, behavior, enabled?, params?}; remove_behavior
- {"type":"set_expr","target":путь,"expr":"…" | null}; {"type":"reset_param","target":путь}
- {"type":"add_stack","target":"shots/<шот>/layers/<слой>" или "shots/<шот>" (пост),"index"?,"item":{"id"?,"type","params"?}}; move_stack {target, item, index}; set_stack {target, item, enabled}; remove_stack {target, item}
- {"type":"add_marker","marker":{"time":{"s"}|{"beat"},"name"?}}; set_marker; remove_marker
- {"type":"set_grid","bpm"?,"downbeat"?,"beatsPerBar"?}; {"type":"set_comp","duration"?,"fps"?,"w"?,"h"?}; {"type":"set_settings","media"?:"link|copy","exportFormat"?:"mp4|prores|png"} — настройки проекта (меняй только по просьбе человека)
- {"type":"set_range","range":{"in":TimeRef,"out":TimeRef} | null} — отрезок вход/выход (плеер крутит его, экспорт может взять только его); путь для пометки — comp/range
- Слова песни (их вставляет человек): move_word {word, t: TimeRef, d?}; set_word {word, text?, accent?, d?}; remove_word {word}. Текстовый слой берёт слова через set_layer {shot, layer, source}: "lyric:line" — строка целиком, "lyric:build" — слова по мере пения, "lyric:<id слова>" — одно слово.
- Звук: аудиодорожки A1, A2… (audioTracks), на них аудиоклипы (audio). offset — где на таймлайне начало файла, звучит окно файла [in, in+dur] (dur null — до конца файла); начало клипа на таймлайне = offset + in. Клипы на одной дорожке не пересекаются. Положение звука — секунды (сетка строится из звука).
  add_audio_track {track?:{name?}, index?}; set_audio_track {track, name?, gain?, muted?}; move_audio_track {track, index}; remove_audio_track {track, withClips?}
  {"type":"add_audio","clip":{"track"?,"name","file","role":"music|sfx|voice","offset"?,"in"?,"dur"?,"gain"?}} — файлы импортирует человек, ты берёшь file у существующих клипов; без track — новая дорожка
  set_audio {clip, track?, offset?, in?, dur?, gain?, muted?, fadeIn?, fadeOut?, role?, name?}; split_audio {clip, at: с}; remove_audio {clip}
- Медиа (фото, GIF, видео; doc.media в get_project): файлы добавляет только человек — ты не можешь добавить файл или сменить путь. Слой: add_layer {"type":"media","source":"media:<id>","params"?} или set_layer {shot, layer, source} — сменить файл слоя. Параметры слоя media: space frame|scene (на весь кадр в пикселях кадра от центра / плоскость 1 м в 3D), fit none|fit|fill|stretch (none — исходный размер в пикселях), position, rotation, scale, opacity, cropLeft/Right/Top/Bottom (0…1), start (с файла), timeMode/speed/remap (см. «Время»), frameBlend, end hold|loop|stop (после конца файла: стоп-кадр / по кругу / исчезнуть), lit (свет сцены, только scene). Слой media на весь кадр, стоящий в списке раньше 3D-слоёв, — фон за ними, иначе поверх. set_media {media, name} — переименовать; remove_media {media, withLayers?}. Связанный звук видео — аудиоклип с link: <шот>.
- 2D-текст: add_layer {"type":"text2d","name","params":{"text","font","weight","size","tracking","leading","align","wrap","boxWidth","fill","fillColor","accentColor","stroke",…}} — кегль и позиция в пикселях композиции (центр кадра = 0,0), *слово* — акцент, \\n — новая строка; font — id из list_fonts (не имя!). space: scene ставит его в 3D (100 px = 1 м). Движение — аниматоры стека textStagger, textRange, textPulse, textWiggle, textStep (по буквам, словам, строкам; параметры — list_types kind animator, поле layers — для какого слоя) или готовый apply_text_preset. clock: track — ключи и старт аниматора по времени таймлайна (музыка), scene — по времени сцены. Слова песни: source "lyric:line", "lyric:build". {"type":"replace_font","from","to"} — заменить шрифт в доступных тебе текстах. text3d — прежний объёмный текст, «reveal» — только для него.
- Плашка и фигура: add_layer {"type":"solid","name","params":{"color","size":[ш,в]}} — сплошной цвет; add_layer {"type":"shape","name","params":{"kind":"rect|roundRect|ellipse|polygon|star|line",…}} — контур с заливкой (fill, fillColor, fillOpacity) и обводкой (stroke, strokeColor, strokeWidth, strokeAlign center|inside|outside, strokeJoin, strokeCap). size, radius, strokeWidth — пиксели клипа; sides и inner — многоугольник и звезда; у line длина — size[0], толщина — strokeWidth. position, rotation, scale, opacity и space frame|scene — как у media (в сцене 100 px = 1 м). Всё, кроме kind, space и переключателей, анимируется; эффекты — add_stack. Слой раньше 3D-объектов в списке — фон за ними, позже — поверх.
- Композиции (compositions в get_project) — вложенные сцены: свои слои, пост, звук и время с нуля. Экземпляр — шот с comp или слой {"type":"comp","source":"comp:<id>"}; у одной композиции может быть много экземпляров, правка внутри видна во всех. Время экземпляра (speed, remap, timeOffset, минус — назад, 0 — стоп-кадр) меняет время всего, что внутри, вместе со звуком. Слой comp: mix scene|track (смешивать как слой сцены или как видеодорожку), space frame|scene, end run|hold|loop|stop, start — с какого момента. Слой null — невидимая опора: слои с parent = её id едут вместе с ней.
  {"type":"precompose","shot":id | "comp":id,"layers":[id…],"name"?} — собрать слои одной сцены в композицию; {"type":"precompose","shots":[id…],"audio"?:[id…],"name"?} — собрать клипы монтажа. Если картинка или звук изменились бы, команда отказывает с причинами и ничего не меняет — сними причину или выдели недостающее. Нужен доступ к выделенному и пометка compositions.
  add_composition {id?, name, kind: 2d|3d, w?, h?, fps?, duration?}; remove_composition {comp}; add_shot {…, comp} — клип-экземпляр; set_local_comp {comp, duration?, fps?, w?, h?}
  Слои внутри: add_local_layer {comp, layer:{type, name, params?, parent?, source?}, start?, end?, index?}; set_local_layer {comp, layer, name?, enabled?, parent?, source?}; move_local_layer_order {comp, layer, index}; remove_local_layer {comp, layer}; duplicate_local_layer {comp, layer}. Файл из библиотеки: add_local_media {comp, media, start, space?: frame|scene, sound?} (scene — плоскостью в 3D; sound — вместе со звуком видео). Звук внутри: add_local_audio {comp, clip:{name, file, offset, in?, dur?, gain?, link?}}; set_local_audio {comp, clip, offset?, gain?, muted?, …}; remove_local_audio {comp, clip}. Параметры и стеки — теми же командами по пути compositions/<id>/layers/<слой>/params/<имя>; ключи — в секундах времени композиции.
- {"type":"set_onsets","clip","band":"kick|bass|snare|hat","times":[с от начала файла]} — поправить удары полосы (весь список)
- {"type":"add_note","note":{"t":TimeRef,"text"}} — заметка человеку на таймлайне
Типы эффектов, модулей частиц, аниматоров и их параметры — list_types. Частицы: слой emitter + стек модулей (spawnRate/spawnBurst, shape, init, gravity, curl, attract, drag, overLife, render) — порядок важен. Система частиц: слой particleSystem (общее положение/поворот/масштаб, выключение гасит всё) и эмиттеры — слои emitter с parent = id системы. Модули эмиттера идут стадиями spawn → init → update → render. Команды: add_particle_system (система с эмиттерами и модулями одной командой), add_emitter, duplicate_emitter, move_emitter, duplicate_particle_system, remove_particle_system, add_module (сам встаёт в свою стадию), duplicate_module, move_module (внутри стадии); место — shot или comp (система внутри композиции), модули — по пути эмиттера, в том числе compositions/<id>/layers/<эмиттер>; выключить — set_layer / set_stack, удалить эмиттер — remove_layer, модуль — remove_stack. У эмиттера start / duration / loop (окно жизни от начала шота), spawnBurst on: 'start' — вспышка в начале эмиттера и каждого цикла.

ПОРЯДОК РАБОТЫ
1) get_project (и get_layer по нужным слоям); 2) план в 1–2 фразах; 3) apply пачками; 4) render_strip/render_frame — проверить; поправить; 5) finish_task.`;
