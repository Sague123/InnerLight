# Минимальный реальный take HLAE для проверки импортёра

Одна короткая запись CS2, по которой проверяются четыре вещи, пока известные только по синтетике: **фаза** кадров видео относительно камеры, **камера** (`.cam`: время, FOV, крен), **глубина** (режим и единицы) и **проходы** (раскладка, кадры, совмещение).

Команды взяты из вики advancedfx (страницы `Source2:mirv_streams` и `HLAE-recording-path-reference`). Сам я их в игре не запускал. Одно место помечено «сверить»: там имя опции нужно взять из списка, который выводит HLAE.

## Что снять

- **Демо, свободная камера, ~1 секунда.** Камера **движется**: и сдвиг, и поворот, без резких рывков. Без движения нельзя проверить ни камеру (триангуляция), ни глубину по кадрам.
- **В кадре:**
  - 3–4 **неподвижных угла с чётким контрастом** (ящики, рамы, края стен) — одни близко (2–5 м), другие далеко (20 м и больше);
  - кусок неба;
  - один игрок проходит через кадр.
- **Разрешение 1280×720** (16:9), FOV и масштаб интерфейса — как обычно, ничего не менять во время записи.
- **Объём.** 1 секунда при 300 fps — это 300 кадров на каждый проход, вместе порядка нескольких ГБ. Дольше 1–2 секунд не нужно.

## Команды (консоль CS2 с HLAE)

Поставить демо на паузу (`demo_pause`) в начале выбранного места, выставить свободную камеру и выполнить:

```
mirv_streams record name "D:\hlae\innerlight_test"
mirv_streams record fps 300
mirv_streams record cam enabled 1
mirv_streams record startMovieWav 1

mirv_streams add normal normal
mirv_streams edit normal capture beforeUi

mirv_streams settings add sampler smp60
mirv_streams settings edit smp60
mirv_streams settings edit smp60 fps 60
mirv_streams settings edit smp60 settings afxClassic
mirv_streams add normal normal60
mirv_streams edit normal60 capture beforeUi
mirv_streams edit normal60 settings smp60

mirv_streams add depth depth
mirv_streams edit depth depthMode linear
mirv_streams edit depth depthVal 0
mirv_streams edit depth depthValMax 0
mirv_streams edit depth depthChannels gray
mirv_streams edit depth captureType depthF
mirv_streams edit depth settings afxClassic

mirv_streams add depth depthPyr
mirv_streams edit depthPyr depthMode pyramidalLinear
mirv_streams edit depthPyr depthVal 0
mirv_streams edit depthPyr depthValMax 0
mirv_streams edit depthPyr depthChannels gray
mirv_streams edit depthPyr captureType depthF
mirv_streams edit depthPyr settings afxClassic

mirv_streams add playersMatte players
```

**Сверить:** вторая строка блока `smp60` (`mirv_streams settings edit smp60` без значения) выводит список опций sampler. По вики частота вывода называется FPS. Если в списке она называется иначе, используйте это имя. Весь вывод этой команды скопируйте в заметки: там же видно, как sampler смешивает кадры, и от этого зависит фаза.

Запись:

```
demo_resume; mirv_streams record start
```

Через ~1 секунду:

```
mirv_streams record end; demo_pause
```

Что получится (раскладка HLAE для CS2):

```
D:\hlae\innerlight_test\take0000\
├── cam_main.cam           камера, по строке на кадр 300 fps
├── audio.wav
├── normal\    00000.tga…  300 fps, эталон
├── normal60\  00000.tga…  60 fps через sampler — проверка фазы
├── depth\     00000.exr…  depthF, linear
├── depthPyr\  00000.exr…  depthF, pyramidalLinear
└── players\   00000.tga…  матте игроков
```

## Что прислать

1. Папку `take0000` целиком (можно архивом). Файлы не переименовывать и не пересохранять.
2. `notes.txt`:
   - версия HLAE и дата сборки CS2;
   - разрешение;
   - все введённые команды;
   - вывод `mirv_streams settings edit smp60` и `mirv_streams edit depth`;
   - на каких кадрах (примерно) видны неподвижные углы.
3. По желанию — вывод импортёра на своей машине. На Windows прототип не проверялся; если не запустится, это тоже результат:

```bash
npm run cli -- scan "D:\hlae\innerlight_test" --html preview.html
```

## Что по ней проверим

| Вопрос | Как |
|---|---|
| **Проходы и время** | `scan`: кадров `normal`/`depth`/`players` = строк `.cam`; FPS `.cam` по меткам (300 или 299.99…); у `normal60` в 5 раз меньше кадров; сканер видит его вторым проходом «Кадр (normal) ?» — для импорта по эталону `--assign normal60=ignore`, по 60 fps — `--assign normal=ignore` и `--stream-fps normal60=60` (у последовательности своего FPS нет, а потока с тем же числом кадров нет); старт всех потоков одинаковый |
| **Фаза** | каждый кадр `normal60[j]` сравнивается (PSNR) с кадрами `normal[5j … 5j+4]` и с их средним. Совпал один кадр — фаза `start`/`center`/`end`. Совпало среднее — sampler смешивает выдержку, и тогда камера для закреплённого объекта — середина выдержки, а это отдельное правило в `clock.ts` |
| **Камера** | 3–4 неподвижных угла триангулируются по кадрам `normal` с разным положением камеры; ошибка перепроекции на всех кадрах < 1 px — значит верны время `.cam`, FOV (v2, горизонтальный) и знак крена |
| **Глубина** | отношение `depth / depthPyr` у края кадра должно быть `1 / cos(угла от оси)` — так видно, какой режим по лучу; Depth Pick по углу против его триангуляции — единицы (ожидаем 1 значение = 1 юнит); значения неба — клампы |
| **Матте** | край игрока в `players` совпадает с `normal` того же кадра |

После этого в импортёре:

- исправляются правила по умолчанию: фаза, режим глубины, `scaleSource`;
- синтетический take в тестах приводится к реальной раскладке;
- предупреждения `sync.phase.unknown` и `depth.unconfirmed` остаются только для того, что запись не подтвердила.
