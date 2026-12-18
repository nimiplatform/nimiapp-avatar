import { build } from 'esbuild';
import {copyFile} from 'node:fs/promises';
import { prepareElectronIcons } from './app-icons.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
prepareElectronIcons(appRoot);

const result = await build({
  entryPoints: [path.join(appRoot, 'src-electron/preload.cts')],
  outfile: path.join(appRoot, 'dist-electron/preload.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
  metafile: true,
  logLevel: 'silent',
});
for (const output of Object.values(result.metafile?.outputs || {})) {
  for (const imp of output.imports || []) {
    if (imp.external && imp.path.startsWith('@nimiplatform/')) {
      throw new Error(`Electron preload bundle must not retain external Nimi import: ${imp.path}`);
    }
  }
}

await copyFile(path.join(appRoot,'src-electron/controls.html'),path.join(appRoot,'dist-electron/controls.html'));
await build({
 entryPoints:[path.join(appRoot,'src/controls.tsx')],
 outfile:path.join(appRoot,'dist-electron/controls.js'),
 bundle:true,format:'iife',platform:'browser',target:'chrome137',jsx:'automatic',
 define:{'process.env.NODE_ENV':'"production"'},minify:true,
});
