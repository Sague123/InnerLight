import type { AppModel } from '../model.js';
import { ClipThumbnail } from './ClipThumbnail.js';

export function ProjectMedia({ model }: { model: AppModel }) {
  const doc = model.doc!;
  return (
      <section aria-label="Медиа проекта">
        <h3>Медиа проекта</h3>
        <details><summary>Импорт файлов…</summary><button onClick={() => void model.importMedia(undefined, undefined, null, true)}>Фото и видео…</button><button onClick={() => void model.importAudio(undefined, undefined, true)}>Аудио…</button></details>
        {doc.media.map((media) => <div key={media.id} draggable onDragStart={(e) => { e.dataTransfer.setData('application/x-innerlight-media', media.id); e.dataTransfer.effectAllowed = 'copy'; }} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
          <div style={{ width: 48, height: 30, overflow: 'hidden', position: 'relative' }}>{model.project && <ClipThumbnail dir={model.project.dir} media={media} />}</div>
          <span>{media.name} <small className="quiet">{media.kind === 'video' ? 'Видео' : media.kind === 'gif' ? 'GIF' : 'Изображение'}</small></span>
          <button aria-label={model.activeComposition ? `Добавить ${media.name} в прекомп` : `Добавить ${media.name} на видеодорожку`} title={model.activeComposition ? 'Добавить слой в открытую композицию' : 'Добавить клип на видеодорожку главной композиции'} onClick={() => model.placeLibraryMedia(media.id)}>{model.activeComposition ? 'В прекомп' : 'На дорожку'}</button>
        </div>)}
        {[...new Map([...doc.audioAssets, ...doc.audio.filter((clip): clip is typeof clip & {file: string} => !!clip.file)].map((clip) => [clip.file, clip])).values()].map((clip) => <div key={clip.file} draggable={!model.activeComposition} onDragStart={(e) => { e.dataTransfer.setData('application/x-innerlight-audio', clip.file); e.dataTransfer.effectAllowed = 'copy'; }}>{clip.name} <small className="quiet">Аудио</small> <button disabled={!!model.activeComposition} title={model.activeComposition ? 'Аудио в композиции пока не поддерживается' : undefined} aria-label={`Добавить ${clip.name} на аудиодорожку`} onClick={() => void model.placeLibraryAudio(clip)}>На аудио</button></div>)}
      </section>
  );
}
