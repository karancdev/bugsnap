import { build } from 'esbuild';
import { copyFile, mkdir, stat } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
await build({ entryPoints: ['src/widget/index.ts'], outfile: 'dist/widget.js', bundle: true, minify: true, format: 'iife', target: 'es2022' });
const { size } = await stat('dist/widget.js');
if (size >= 20_000) throw new Error(`Widget exceeds its byte budget: ${size}`);
await build({ entryPoints: ['src/web/dashboard.ts'], outfile: 'dist/dashboard.js', bundle: true, format: 'esm', target: 'es2022' });
await build({ entryPoints: ['src/web/login.ts'], outfile: 'dist/login.js', bundle: true, format: 'esm', target: 'es2022' });
await build({ entryPoints: ['src/web/landing.ts'], outfile: 'dist/landing.js', bundle: true, minify: true, format: 'esm', target: 'es2022' });
await build({ entryPoints: ['src/web/prompt-tool.ts'], outfile: 'dist/prompt-tool.js', bundle: true, minify: true, format: 'esm', target: 'es2022' });
await build({ entryPoints: ['src/web/redactor-tool.ts'], outfile: 'dist/redactor-tool.js', bundle: true, minify: true, format: 'esm', target: 'es2022' });
await build({ entryPoints: ['src/server/main.ts'], outfile: 'dist/server.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node24' });
const pages = ['index.html', 'dashboard.html', 'login.html', 'llms.txt', 'site.css', 'robots.txt', 'sitemap.xml', 'og-image.png', 'launch.mp4', 'launch-poster.jpg',
  'blog.html', 'blog-silent-bugs.html', 'blog-bugsnap-vs-marker-jam.html', 'blog-auto-masking-screenshots.html', 'alternatives-marker-io.html', 'alternatives-jam-dev.html', 'guide-privacy-safe-bug-widget.html',
  'alternatives-usersnap.html', 'alternatives-sentry-user-feedback.html', 'guide-ai-coding-agent-bug-reports.html',
  'tool-bug-report-prompt-generator.html', 'guide-nextjs-bug-report-widget.html', 'guide-react-vite-bug-report-widget.html', 'guide-webflow-bug-report-widget.html', 'guide-astro-bug-report-widget.html',
  'tool-log-privacy-redactor.html', 'alternatives-bugherd.html', 'alternatives-logrocket.html', 'guide-nuxt-vue-bug-report-widget.html', 'guide-sveltekit-bug-report-widget.html',
  'privacy.html', 'contact.html'];
await Promise.all(pages.map(name => copyFile(`src/web/${name}`, `dist/${name}`)));
await mkdir('dist/worker-assets/files', { recursive: true });
await Promise.all([...pages, 'widget.js', 'dashboard.js', 'login.js', 'landing.js', 'prompt-tool.js', 'redactor-tool.js'].map(name =>
  copyFile(`dist/${name}`, `dist/worker-assets/files/${name}`)));
console.log(`Widget: ${size} bytes minified`);
