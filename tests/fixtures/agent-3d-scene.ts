export const sceneCommands = [
  { type: 'add_composition', id: 'stage', name: 'Сцена', kind: '3d', duration: 4, camera: false },
  { type: 'add_local_layer', comp: 'stage', layer: { id: 'cam', type: 'camera', name: 'Камера', params: { position: [0, 0, 5], target: [0, 0, 0] } } },
  { type: 'add_local_layer', comp: 'stage', layer: { id: 'lamp', type: 'light', name: 'Свет', params: { kind: 'directional', castShadow: true, intensity: 2 } } },
  { type: 'add_local_layer', comp: 'stage', layer: { id: 'title', type: 'text3d', name: 'Титр', params: { text: 'INNER', geometry: 'extruded', size: 1 } } },
  { type: 'add_stack', target: 'compositions/stage/layers/title', item: { id: 'mat', type: 'material', params: { color: '#FFAA55', roughness: 0.4 } } },
  { type: 'set_key', target: 'compositions/stage/layers/title/params/rotation', key: { time: { s: 0 }, v: [0, 0, 0] } },
  { type: 'set_key', target: 'compositions/stage/layers/title/params/rotation', key: { time: { s: 1 }, v: [0, 25, 0] } },
  { type: 'add_shot', id: 'shot3d', name: 'Сцена', start: { s: 0 }, end: { s: 4 }, comp: 'stage' },
];
