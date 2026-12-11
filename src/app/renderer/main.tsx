import { createRoot } from 'react-dom/client';
import { AppModel } from './model.js';
import { App } from './ui/App.js';

const model = new AppModel(window.innerlight);
// для автотестов и отладки: состояние окна доступно из консоли разработчика
(window as unknown as { __innerlight: AppModel }).__innerlight = model;
window.addEventListener('beforeunload', () => { void model.flush(); });
createRoot(document.getElementById('root')!).render(<App model={model} />);
