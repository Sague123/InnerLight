# Контракт интеграции

Что перенести в движок и где. Порядок — по шагам: каждый даёт рабочий результат и свой тест. Строки и имена указаны по коммиту `6e00729`.

## 1. Типы

| Что | Куда |
| --- | --- |
| `TEXT2D_PARAMS`, `ANIMATOR_PARAMS` (`src/text/specs.ts`) | `src/core/registry.ts` обычными `register(...)` |
| `ease.ts`, `rand.ts`, `layout.ts`, `animate.ts`, `geometry.ts` | `src/core/text/` — чистый TypeScript, без DOM и Node |
| `sfnt.ts`, `variation.ts`, `font.ts` | `src/core/text/`; `opentype.js` уже в зависимостях |
| `raster.ts`, `hdr.ts` | `src/app/renderer/render/` |
| `import-font.ts`, `system-fonts.ts` | `src/node/` |

Документ — прежний формат, версия схемы не меняется:

```ts
{ id: 'type', type: 'text2d', name: 'Текст', params: { text: { value: 'ОДИН *ДВА*' }, font: { value: 'Oswald' }, … },
  stack: [{ id: 'type_in', type: 'textStagger', enabled: true, params: { unit: …, sync: …, land: … } }] }
```

Единицы: место и ширина блока — пиксели композиции от центра, y вверх; сдвиги, размытие, разброс и трекинг аниматоров — в кеглях; поворот положительный — против часовой стрелки.

В списки типов ядра и рендера добавить `text2d`:

- `PLANES` в `src/core/draw-order.ts` — порядок, «в кадре» и «в сцене», эффекты;
- `LOCAL_LAYER_TYPES` в `src/core/commands.ts` — иначе `add_local_layer` отвечает отказом;
- `IMAGE_LAYER_TYPES` в `src/core/second-input.ts` — текст как маска и второй вход;
- `lyricText` в `src/core/evaluate.ts` — сейчас условие `l.type === 'text3d'`;
- `LOCAL_TYPES` и `starterParams` в `src/app/renderer/params.ts`; `Library.tsx`, `Picker.tsx`, `type-icons.tsx`, `Inspector.tsx`, `Viewport.tsx`.

`precompose.ts` берёт `VISUAL`, который собирается из `PLANES`. Проверить: кого из аниматоров предлагает Picker. Новые — только `text2d`, старый `reveal` — только `text3d`; сейчас реестр этого не различает, нужен признак вроде `targets: ['text2d']`.

## 2. Команды и Undo

Новых команд для слоя и аниматоров **не нужно**: `add_layer`, `add_local_layer`, `set_param`, `set_key`, `set_keys`, `add_stack`, `move_stack`, `remove_stack`, `add_behavior`, `set_expr` работают через реестр. Обратные патчи считает `applyPatch`. Проверено: `tests/presets.test.ts`.

Реакция на звук двумя путями:

1. «Удар волной» и «По очереди» сами слушают события (`eventTimes` — тот же источник, что у `trigger`);
2. `trigger`, `follow`, `wiggle` или выражение на любом числовом параметре. Удобнее всего — «Влияние» (`amount`).

Поведения схема разрешает только числам и векторам. Цвет, текст, флаги и варианты анимируются ключами (и выражениями, где они это умеют).

## 3. Кадр

По правилу проекта рендер читает `Frame`, а не документ. Сейчас `drive.ts` заглядывает в документ за событиями и диапазоном слоя — это нужно перенести в `evaluate`:

```ts
interface LayerFrame { …; text2d?: { local: number; dur: number; real: number; realStart: number; seed: number; events: Record<string, number[]> } }
```

Дальше рендеру хватает кадра и набора шрифтов:

```ts
const layout = layoutText(textStyle(l.params), fonts);              // место букв, кэш внутри
const text = animateText(layout, l.params, l.stack, clock, fonts);  // матрицы, цвета, маски
drawText(ctx, text, comp.w, comp.h, view);                          // пиксели; view = 1 — экспорт
toLinear(ctx, texture);                                             // верное смешение с HDR
```

Превью и экспорт различаются только `view`. Размытие движения отдельной работы не требует: подкадры — это те же кадры в другое время.

Ветка `text2d` в `frame-renderer.ts` встаёт рядом с `#mediaLayer`. С ней заработают «Эхо» (рендер сам вызовет `evaluate` на другое время) и частицы из текста (`#pointsOf`: точки — из контуров `GlyphDraw`). Для Claude `measure` отдаёт `frameBox(text, w, h)` — рамку без единого пикселя.

Правило детерминизма: случайность — `comp.seed` + путь слоя + id аниматора + его `seed`. `salt` учтён, поэтому сборка в композицию движение не меняет. `geometryHash` — готовая проверка между системами: эталон `tests/golden/geometry.json`.

## 4. Шрифты в проекте

Предлагаемое поле — по образцу `audioAssets`, необязательное, с `.default([])`, без новой версии схемы:

```ts
fonts: z.array(z.object({ id, file, name, license, faces: [...] }).strict()).default([])   // FontAsset в src/text/font-asset.ts
```

| Шаг | Кто | Что |
| --- | --- | --- |
| Выбор файла | `src/node` | `importFont(dir, file)`: проверка, право на встраивание, атомарная копия в `fonts/<имя>-<хеш>.ttf` |
| `add_font` | команда | `addFontPatches`: `insert` в `fonts`; тот же файл — пустой список патчей |
| `remove_font` | команда | `removeFontPatches`: `remove` из `fonts`; файл на диске остаётся, иначе Undo его не вернёт |
| Открытие | `src/node` | `readProjectFont`: путь только внутри `fonts/` |

Порядок поиска: шрифты проекта → встроенные → системные → запасной. Запасной никогда не подставляется молча: имя попадает в `missing`, интерфейс обязан показать предупреждение.

Системный шрифт при выборе лучше сразу копировать в проект, иначе на другой машине текст изменится. Шрифт с запретом встраивания (`fsType = 2`) копировать нельзя: он может остаться только системным, с предупреждением. **Это решение владельца.**

Удаление шрифта, на который ссылается текст: отказать, как с меткой (`remove_marker` без `detach`), или разрешить с предупреждением — **тоже решение владельца**. Сейчас функция разрешает.

## 5. MCP

Три инструмента по образцу `list_fx_presets` и `apply_fx_preset` (`src/app/shared/claude-tools.ts`, `src/app/renderer/claude/session.ts`):

| Инструмент | Вход | Ответ |
| --- | --- | --- |
| `list_text_presets` | — | `listTextPresets()`: id, имя, подсказка, теги, от чего движение |
| `apply_text_preset` | `id`, `scene`, `layer?`, `text?`, `markers?`, `at?`, `exit?`, `restyle?`, `replace?` | `{ ok, txId, layer }` |
| `list_fonts` | `query?` | гарнитуры: начертания, насыщенности, кириллица, откуда |

```ts
const r = textPresetCommands(store.doc, a.id, a);
if (!r) return text('Нет такого пресета, сцены или слоя с 2D-текстом', true);
const done = store.dispatch({ author: 'claude', reason: `пресет ${a.id}`, commands: r.commands });
```

Права проверяет `Store`: нужна задача и пометка на слой (или на шот, если слой новый). Ни один инструмент не меняет документ мимо `dispatch`. `list_types` покажет новые типы сам — он читает реестр. Импорт файла с диска Claude не давать: файл выбирает человек.

`apply_text_preset` на готовом слое меняет только движение; вид — с `restyle`. Повторное применение убирает след прошлого пресета по своим id (`<слой>_k…`, `<слой>_b…`) и не трогает ключи, поведения и эффекты человека. Все прежние *аниматоры* текста при этом снимаются, в том числе добавленные руками; `replace: false` их оставляет.

## 6. Что учесть

- **Ключи пресетов в композициях.** Время ключа в композиции — её собственное, а метка живёт во времени клипа. «Слово в кадр» и «Контур → заливка» держатся на ключах по меткам, поэтому внутри композиции попадут мимо. Остальные пресеты слушают события и работают верно.
- **Имя типа `text2d`** и русские подписи попадут в проекты людей — менять их потом придётся миграцией. Утвердить до переноса.
- **Производительность.** Раскладка и контуры кэшируются; дорога загрузка картинки целиком. При переносе — рамка из `frameBox` и `texSubImage2D` по ней.

## 7. Приёмка при переносе

1. `tests/fonts`, `layout`, `animate`, `presets` переезжают в корневой `tests/` и идут в CI на трёх системах; эталон геометрии совпадает на всех.
2. `tests/render.test.ts` — к кадровым тестам Playwright.
3. Старые проекты открываются без изменений; `text3d` рисует те же кадры, что раньше.
4. Проект со своим шрифтом, перенесённый на другую машину, показывает тот же текст.
