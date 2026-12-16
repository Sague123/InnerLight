import { useState } from 'react';
import { KEY_OPERATIONS, type KeyOperation } from '../keys-edit.js';
import type { AppModel } from '../model.js';

export function KeyOperations({ model }: { model: AppModel }) {
  return <select aria-label="Операции с ключами" value="" onChange={(e) => model.runKeyOperation(e.target.value as KeyOperation | 'copy' | 'paste')}>
    <option value="">Операции с ключами…</option>
    {KEY_OPERATIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
    <option value="copy">Копировать ключи</option>
    <option value="paste" disabled={!model.keyClip}>Вставить ключи</option>
  </select>;
}

export function KeyOperationDialog({ model, operation }: { model: AppModel; operation: KeyOperation }) {
  const spec = KEY_OPERATIONS.find((item) => item.id === operation)!;
  const [value, setValue] = useState('initial' in spec ? String(spec.initial) : '');
  const close = () => { model.keyOperation = null; model.changed(); };
  if (!('step' in spec)) return null;
  const n = Number(value);
  const valid = value !== '' && Number.isFinite(n) && (operation === 'shift' ? n !== 0
    : operation === 'scale' ? n > 0 && n !== 1 : n >= 2 && n <= 100 && Number.isInteger(n));
  return <div className="palette-back" onMouseDown={close}>
    <form className="palette key-operation" role="dialog" aria-label={spec.label} onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') close(); }}
      onSubmit={(e) => { e.preventDefault(); if (valid) { model.runKeyOperation(operation, n); close(); } }}>
      <label>{spec.label}<input autoFocus type="number" step="any" required value={value} onChange={(e) => setValue(e.target.value)} /></label>
      <div className="row"><button type="submit" disabled={!valid}>Применить</button><button type="button" onClick={close}>Отмена</button></div>
    </form>
  </div>;
}
