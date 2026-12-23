import { createRoot } from 'react-dom/client';
import { fontsReady } from './fonts.js';
import { ClaudeSession } from './claude/session.js';
import { frameBase64, fxStats, fxTargetCount } from './claude/snapshot.js';
import { AppModel } from './model.js';
import { App } from './ui/App.js';
import { openWindows } from './host-windows.js';

const model = new AppModel(window.innerlight);
model.claude = new ClaudeSession(model);
// для автотестов и отладки: состояние окна доступно из консоли разработчика
(window as unknown as { __innerlight: AppModel }).__innerlight = model;
// кадр как в экспорте (все видимые дорожки сведены) — PNG base64; для кадровых автотестов
(window as unknown as { __frame: (t: number, w?: number) => Promise<string> }).__frame = (t, w) => frameBase64(model.doc!, model.project?.dir ?? null, t, w);
// окна панелей, вынесенных из дока (для автотестов)
(window as unknown as { __innerlightWindows: () => Window[] }).__innerlightWindows = openWindows;
(window as unknown as { __fxTargets: () => number }).__fxTargets = fxTargetCount;
(window as unknown as { __fxStats: typeof fxStats }).__fxStats = fxStats;
window.addEventListener('beforeunload', () => { void model.flush(); });
void fontsReady().then(() => createRoot(document.getElementById('root')!).render(<App model={model} />));
