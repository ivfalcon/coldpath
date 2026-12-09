import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { ramal } from 'ramal/vite';
import { defineConfig, type Plugin } from 'vite';

const MANIFEST_ENDPOINT = '/__ramal/manifest.json';
const MANIFEST_PATH = resolve(import.meta.dirname, '.ramal/manifest.json');

function previewManifestPlugin(): Plugin {
  return {
    name: 'ramal-playground-preview-manifest',
    configurePreviewServer(server) {
      server.middlewares.use(MANIFEST_ENDPOINT, (_req, res) => {
        readFile(MANIFEST_PATH, 'utf8')
          .then((content) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(content);
          })
          .catch(() => {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Manifest not found' }));
          });
      });
    },
  };
}

export default defineConfig({
  plugins: [ramal({ include: ['src/checkout.ts'] }), previewManifestPlugin()],
});
