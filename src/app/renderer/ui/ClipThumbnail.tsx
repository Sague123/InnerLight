import { useEffect, useState } from 'react';
import type { MediaT } from '../../../core/schema.js';

/** Миниатюра использует тот же разрешённый проекту источник, что и превью. */
export function ClipThumbnail({ dir, media }: { dir: string; media: MediaT }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    let blob: string | null = null;
    setSrc(null);
    // у последовательности кадров и трека камеры одного файла для миниатюры нет
    if (media.kind === 'sequence' || media.kind === 'camtrack') return () => {};
    void (async () => {
      const preview = await window.innerlight.mediaPreview(dir, media.file, media.kind as 'image' | 'gif' | 'video', media.alpha);
      if (preview.url) {
        if (!disposed) setSrc(preview.url);
        return;
      }
      if (preview.read) {
        const bytes = await window.innerlight.readMedia(dir, preview.read);
        blob = URL.createObjectURL(new Blob([bytes.slice().buffer]));
        if (disposed) URL.revokeObjectURL(blob);
        else setSrc(blob);
      }
    })().catch(() => {});
    return () => { disposed = true; if (blob) URL.revokeObjectURL(blob); };
  }, [dir, media.file, media.kind, media.alpha]);
  if (!src) return null;
  return media.kind === 'video'
    ? <video className="clip-thumb" src={src} muted preload="metadata" />
    : <img className="clip-thumb" src={src} alt="" />;
}
