/** Пресеты материала: значения параметров (слот не трогают — пресет ложится туда, куда его применили). */
export interface MaterialPreset { id: string; name: string; params: Record<string, unknown> }

const PBR = { model: 'pbr', metalness: 0, roughness: 0.4, emissive: '#000000', emissiveIntensity: 0, opacity: 1, transmission: 0, ior: 1.5, thickness: 0.2, dispersion: 0, clearcoat: 0, iridescence: 0, bump: 0 };

export const MATERIAL_PRESETS: MaterialPreset[] = [
  { id: 'chrome', name: 'Хром', params: { ...PBR, color: '#F2F4F7', metalness: 1, roughness: 0.06 } },
  { id: 'gold', name: 'Золото', params: { ...PBR, color: '#FFC861', metalness: 1, roughness: 0.22 } },
  { id: 'plastic', name: 'Матовый пластик', params: { ...PBR, color: '#E9E5DF', roughness: 0.75 } },
  { id: 'glass', name: 'Стекло', params: { ...PBR, color: '#FFFFFF', roughness: 0.02, transmission: 1, ior: 1.5, thickness: 0.3, dispersion: 2 } },
  { id: 'water', name: 'Вода', params: { ...PBR, color: '#CDEBFF', roughness: 0.04, transmission: 1, ior: 1.333, thickness: 0.5, bump: 0.25, bumpScale: 3, bumpSpeed: 0.4 } },
  { id: 'neon', name: 'Неон', params: { ...PBR, color: '#FF4FA0', roughness: 0.3, emissive: '#FF4FA0', emissiveIntensity: 4 } },
  { id: 'pearl', name: 'Перламутр', params: { ...PBR, color: '#F7F1EA', roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.08, iridescence: 1, iridescenceIOR: 1.35 } },
  { id: 'toon', name: 'Тун', params: { ...PBR, model: 'toon', color: '#FFB067', toonSteps: 3 } },
];
