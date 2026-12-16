import { dark, EASE, light, MS, weights } from '@task-board/tokens';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const name = (key: string) => `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
const declare = (values: object, prefix = '', unit = '') =>
  Object.entries(values)
    .map(([key, value]) => `${name(prefix ? `${prefix}-${key}` : key)}:${value}${unit}`)
    .join(';');

/** The tokens written into the page itself: the first frame already has its colours, so nothing flashes. */
const tokens = (): Plugin => ({
  name: 'task-board-tokens',
  transformIndexHtml: {
    order: 'pre',
    handler: (html) =>
    html.replace(
      '/* tokens */',
      [
        `:root,.see-light{${declare(light)};${declare(weights)};${declare(MS, '', 'ms')};${declare(EASE, 'ease')};color-scheme:light}`,
        `:root[data-theme="dark"],.see-dark{${declare(dark)};color-scheme:dark}`,
        `@media(prefers-color-scheme:dark){:root:not([data-theme]){${declare(dark)};color-scheme:dark}}`,
        'html{background:var(--win)}',
      ].join('\n'),
    ),
  },
});

export default defineConfig(({ mode }) => ({
  plugins: [react(), tokens()],
  base: './',
  build: {
    target: ['chrome120', 'safari17'],
    rolldownOptions: { input: mode === 'lab' ? 'lab.html' : 'index.html' },
    outDir: mode === 'lab' ? 'dist-lab' : 'dist',
    chunkSizeWarningLimit: 900,
  },
  server: { host: '127.0.0.1', port: 4640, strictPort: true, proxy: { '/api': process.env.TASKBOARD_URL ?? 'http://127.0.0.1:4631', '/files': process.env.TASKBOARD_URL ?? 'http://127.0.0.1:4631', '/jira-files': process.env.TASKBOARD_URL ?? 'http://127.0.0.1:4631' } },
}));
