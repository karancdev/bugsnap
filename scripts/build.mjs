import { build } from 'esbuild';
import { copyFile, mkdir, stat } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
await build({ entryPoints: ['src/widget/index.ts'], outfile: 'dist/widget.js', bundle: true, minify: true, format: 'iife', target: 'es2022' });
const { size } = await stat('dist/widget.js');
if (size >= 20_000) throw new Error(`Widget exceeds its byte budget: ${size}`);
await build({ entryPoints: ['src/web/dashboard.ts'], outfile: 'dist/dashboard.js', bundle: true, format: 'esm', target: 'es2022' });
await build({ entryPoints: ['src/server/main.ts'], outfile: 'dist/server.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node24' });
await Promise.all(['index.html', 'dashboard.html', 'site.css'].map(name => copyFile(`src/web/${name}`, `dist/${name}`)));
console.log(`Widget: ${size} bytes minified`);
