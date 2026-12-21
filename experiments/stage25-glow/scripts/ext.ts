import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
const p = await b.newPage();
console.log(await p.evaluate(`(() => { const gl = document.createElement('canvas').getContext('webgl2'); return { cbf: !!gl.getExtension('EXT_color_buffer_float'), fl: !!gl.getExtension('OES_texture_float_linear'), maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE), units: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS), cbhf: !!gl.getExtension('EXT_color_buffer_half_float') }; })()`));
await b.close();
