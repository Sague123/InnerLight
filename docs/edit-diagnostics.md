# Проверка монтажа — контракт для моста

`diagnoseEdit(doc, request)` из `src/core/analysis/diagnostics/index.js`. Чистое чтение: документ не меняется, команды
не выполняются. К Store, MCP, UI и `src/index.ts` модуль не подключён.

## Запрос

```ts
{
  scope?: { compId?: string; shotId?: string; range?: { from: number; to: number } },   // без него — весь проект
  sync?: {
    report: AnalysisReport,            // от analyzeForEdit
    markerIds?: string[]; musicIds?: string[],   // с чем сверять — выбирает человек
    confirmedIds?: string[],           // кандидаты, подтверждённые человеком
    pairs?: { candidateId: string; target: string }[],
    toleranceFrames?: number,          // 1
    windowSec?: number                 // 0.5 — для пары по близости
  }
}
```

## Ответ (`innerlight.edit-diagnostics/1`)

`findings[]` по времени таймлайна и `checks[]`: у каждой из трёх проверок `done` / `partial` / `unavailable` и причины.
**Пустой `findings` при статусе не `done` не означает «всё в порядке»** — мост должен показывать `notes`.

```json
{"findingId":"sync.offbeat:m1#0001:a/va:k","check":"sync","code":"offbeat","severity":"warning",
 "ref":{"shotId":"a","trackId":"vt1","layerId":"va","candidateId":"m1#0001","markerId":"k"},
 "sourceTime":2.5,"parentTime":2.5,"range":[2.4,2.5],"measure":{"value":100,"unit":"ms","frames":6},
 "explanation":"Событие позже цели «k» на 100 мс (6 кадр.); пара выбрана по близости — проверьте, что это та метка. Может быть задумано.",
 "confidence":{"level":"reported","reason":"расхождение посчитано точно, но пара «событие — метка» — догадка по близости"},
 "detection":{"source":"game-metadata","confidence":0.95,"confirmedBy":"metadata"},
 "pairing":{"basis":"nearest","target":{"type":"marker","id":"k"}},
 "fixes":[
  {"summary":"Прокрутить исходник в шоте на 0.100 с (…)","commands":[{"type":"set_param","target":"shots/a/layers/va/params/start","value":1.1}]},
  {"summary":"Сдвинуть шот на -0.100 с (…)","commands":[{"type":"move_shot","shot":"a","start":{"s":0.9},"end":{"s":4.9}}]}]}
```

- `severity`: `warning` или `info`. `error` не выдаётся: ни одна проверка не доказывает ошибку монтажёра.
- `parentTime: null` — момент не переводится на таймлайн однозначно. Такие находки не отсекаются по `range`.
- `detection.confidence` — вес детектора события; `confidence` — насколько надёжна сама находка.
- `findingId` собран из id объектов, не из времён. Для sync он включает id кандидата, стабильный только при том же отчёте.

## Коды

| code | severity | что измерено |
|---|---|---|
| `offbeat` | warning | подтверждённое событие дальше допуска от метки или удара, мс и кадры |
| `black-gap` | warning ≤ 3 кадров, иначе info | ни на одной видимой дорожке нет шота |
| `comp-gap` | так же | в композиции с клипами нет ни одного рисующего слоя |
| `transition-inactive` | warning | переход задан, но стык не впритык — в кадре его не будет |
| `transition-too-long` | warning | половины переходов не помещаются в шот |
| `key-spike` | warning | ключ, окружённый соседними ближе кадра |
| `sub-frame-keys` | info | два разных значения ближе кадра |
| `speed-overshoot-reverse` | warning | ключи скорости ≥ 0, а безье уходит ниже нуля |
| `remap-overshoot-reverse` | warning | ключи ремапа растут, а кривая откатывается |
| `source-jump` | info | ремап перескакивает на «стоп»-ключе |

Не считаются находками: наложения разных дорожек, ступеньки скорости на «стоп», пресеты замаха и перелёта.
Наложения на одной дорожке не проверяются — их запрещает схема.

## Применение правок

Только после подтверждения человека, все `commands` одного варианта — одним `dispatch`. После этого запросить проверку
заново: остальные находки и `fixes` могли устареть. Права Claude проверяет `Store`.

## Не проверено и ограничения

- Только synthetic-фикстуры, Linux. Настоящие проекты и записи не проверялись; Windows и macOS тоже.
- Применением проверены: прокрутка и сдвиг шота, `set_shot`, `set_transition`, `set_local_layer_range`, прямой отрезок, удаление ключа.
- Прокрутка исходника предлагается только для слоя прямо в шоте без своей скорости и ремапа. Во вложенных композициях — нет.
- Правки не проверяют права и блокировки всех объектов (только дорожку шота): отказ вернёт `Store`.
- Дыры не учитывают непрозрачность и прозрачное видео; в композиции — фон и нижние сцены.
- Ключи параметров с выражением, поведением или макросом не судятся. Пост-эффекты шота и композиции не просматриваются.
- Скачки значений между далеко расставленными ключами не оцениваются: это художественный выбор.
