import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

function lucideDirectImportsPlugin() {
  let exportMap: Record<string, string> | null = null;
  return {
    name: 'lucide-direct-imports',
    apply: 'build' as const,
    enforce: 'pre' as const,
    buildStart() {
      if (exportMap) return;
      try {
        const barrelPath = path.resolve(
          process.cwd(),
          'node_modules/lucide-react/dist/esm/lucide-react.mjs'
        );
        const barrelSrc = fs.readFileSync(barrelPath, 'utf8');
        const map: Record<string, string> = {};
        const lineRe = /export\s*\{([^}]+)\}\s*from\s*['"](\.\/icons\/[^'"]+)['"]/g;
        let m: RegExpExecArray | null;
        while ((m = lineRe.exec(barrelSrc)) !== null) {
          const target = m[2].replace('./', 'lucide-react/dist/esm/');
          for (const part of m[1].split(',')) {
            const asMatch = part.trim().match(/^default\s+as\s+(\w+)$/);
            if (asMatch) map[asMatch[1]] = target;
          }
        }
        exportMap = map;
      } catch {
        exportMap = {};
      }
    },
    transform(code: string, id: string) {
      if (!exportMap || id.includes('node_modules') || !/\.(tsx?|jsx?)$/.test(id)) return null;
      if (!code.includes('lucide-react')) return null;
      let changed = false;
      const out = code.replace(
        /import\s*\{([^}]+)\}\s*from\s*['"]lucide-react['"]\s*;?/g,
        (full, specifiers) => {
          const parts = specifiers.split(',').map((s: string) => s.trim()).filter(Boolean);
          const lines: string[] = [];
          for (const p of parts) {
            const aliasMatch = p.match(/^(\w+)(?:\s+as\s+(\w+))?$/);
            if (!aliasMatch) return full;
            const orig = aliasMatch[1];
            const local = aliasMatch[2] || orig;
            const target = exportMap?.[orig];
            if (!target) return full;
            lines.push(`import ${local} from '${target}';`);
          }
          changed = true;
          return lines.join('\n');
        }
      );
      return changed ? { code: out, map: null } : null;
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    lucideDirectImportsPlugin(),
    react(),
    tailwindcss(),
    {
      name: 'safe-vite-client-ws',
      apply: 'serve',
      transform(code, id) {
        if (id.includes('/@vite/client') || id.includes('client.mjs')) {
          return code.replace(
            'ws.send(JSON.stringify(data));',
            'if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(data)); }'
          );
        }
      },
    },
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.png', 'apple-touch-icon.png', 'logo.png'],
      manifest: {
        id: '/',
        name: 'WalkWalk',
        short_name: 'WalkWalk',
        description: 'Empowering communities through walking and sustainable eco-tourism in Nepal.',
        theme_color: '#7ABA42',
        background_color: '#F7F4EF',
        display: 'standalone',
        start_url: '/?utm_source=pwa&utm_medium=homescreen',
        scope: '/',
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        cacheId: 'wnw-pwa-v2',
        cleanupOutdatedCaches: true,
        skipWaiting: true,
        clientsClaim: true,
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,ico,png,svg,woff,woff2}'],
        globIgnores: ['**/assets/aistudio/**'],
        navigateFallback: undefined,
        ignoreURLParametersMatching: [/.*/],
        runtimeCaching: [
          {
            urlPattern: ({ request, url }) =>
              request.mode === 'navigate' &&
              url.origin === self.location.origin &&
              !url.pathname.startsWith('/api/') &&
              !url.pathname.startsWith('/images/'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'pages-app-shell',
              networkTimeoutSeconds: 4,
              matchOptions: {
                ignoreSearch: true,
              },
              cacheableResponse: {
                statuses: [200],
              },
              plugins: [
                {
                  cacheKeyWillBeUsed: async ({ request }) => new URL('/', request.url).href,
                  cacheWillUpdate: async ({ response }) => {
                    if (!response || response.status !== 200 || response.type !== 'basic') {
                      return null;
                    }
                    if (response.redirected) {
                      return new Response(response.clone().body, {
                        status: response.status,
                        statusText: response.statusText,
                        headers: response.headers,
                      });
                    }
                    return response;
                  },
                  cachedResponseWillBeUsed: async ({ cachedResponse }) => {
                    if (cachedResponse && cachedResponse.redirected) {
                      return new Response(cachedResponse.clone().body, {
                        status: cachedResponse.status,
                        statusText: cachedResponse.statusText,
                        headers: cachedResponse.headers,
                      });
                    }
                    return cachedResponse;
                  },
                  handlerDidError: async ({ request }) => {
                    const rootUrl = new URL('/', request.url).href;
                    const fallback =
                      (await caches.match(rootUrl, { ignoreSearch: true })) ||
                      (await caches.match('/index.html', { ignoreSearch: true })) ||
                      (await caches.match('/', { ignoreSearch: true }));
                    if (fallback && fallback.redirected) {
                      return new Response(fallback.clone().body, {
                        status: fallback.status,
                        statusText: fallback.statusText,
                        headers: fallback.headers,
                      });
                    }
                    return fallback;
                  },
                },
              ],
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'gstatic-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
        type: 'module',
      },
    }),
  ],
  build: {
    outDir: 'build',
    emptyOutDir: true,
    sourcemap: false,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 3000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (
              id.includes('react') ||
              id.includes('scheduler') ||
              id.includes('react-dom') ||
              id.includes('leaflet') ||
              id.includes('react-leaflet')
            ) {
              return 'vendor-core';
            }
            if (id.includes('firebase')) {
              return 'vendor-firebase';
            }
            if (id.includes('three')) {
              return 'vendor-three';
            }
            if (id.includes('recharts') || id.includes('d3')) {
              return 'vendor-recharts';
            }
            if (id.includes('jspdf') || id.includes('html2canvas') || id.includes('purify')) {
              return 'vendor-pdf';
            }
            if (id.includes('@turf')) {
              return 'vendor-turf';
            }
          }
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    strictPort: true,
    hmr: false,
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
});
