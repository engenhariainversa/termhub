// Injects the prerendered home page (src/prerender.tsx, built by `vite build --ssr` into .ssr/) into
// dist/index.html. Run by `npm run build` after the client build (TER-1334).
import { readFile, rm, writeFile } from 'node:fs/promises';

const ssrDir = new URL('../.ssr/', import.meta.url);
const target = new URL('../dist/index.html', import.meta.url);
const ROOT = '<div id="root"></div>';

const { render } = await import(new URL('prerender.js', ssrDir).href);
const html = await readFile(target, 'utf8');
if (!html.includes(ROOT)) throw new Error(`prerender: ${ROOT} not found in dist/index.html`);
const body = render();
await writeFile(target, html.replace(ROOT, `<div id="root">${body}</div>`));
await rm(ssrDir, { recursive: true, force: true });
console.log(`prerender: ${body.length} chars of HTML in dist/index.html`);
