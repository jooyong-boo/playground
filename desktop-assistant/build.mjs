// 앱 코드를 dist/ 로 묶는다. main 은 ESM, preload 는 sandbox 때문에 CJS, 화면은 브라우저용 IIFE.
import { build } from 'esbuild';
import fs from 'node:fs/promises';

const common = { bundle: true, sourcemap: false, logLevel: 'info', target: 'es2023' };
await fs.rm('dist', { recursive: true, force: true });
await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.mjs', platform: 'node', format: 'esm', external: ['electron', '@napi-rs/keyring', 'electron-updater', 'npm'] }),
  build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/renderer/app.ts'], outfile: 'dist/renderer/app.js', platform: 'browser', format: 'iife' }),
]);
await Promise.all([
  fs.copyFile('src/renderer/index.html', 'dist/renderer/index.html'),
  fs.copyFile('src/renderer/style.css', 'dist/renderer/style.css'),
  fs.copyFile('src/core/toolHost.mjs', 'dist/toolHost.mjs'),
]);
