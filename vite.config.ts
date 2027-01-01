import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import pkg from './package.json' with { type: 'json' };

/**
 * "/" è il sito vetrina (public/index.html), la web app è app.html.
 * In sviluppo le rotte dell'app (/oggi, /accedi, ...) devono servire app.html,
 * come fanno in produzione le rewrite di Firebase Hosting.
 */
const LEGAL = ['privacy', 'cookie', 'termini', 'dpa'];
const SITE_PAGES = new Set(['/', '/index.html', ...LEGAL.flatMap((p) => [`/${p}`, `/${p}.html`])]);
function appShellFallback(): Plugin {
  const rewrite = (req: { url?: string; headers: { accept?: string } }) => {
    const path = (req.url ?? '/').split('?')[0];
    const isPage = req.headers.accept?.includes('text/html') && !path.includes('.', path.lastIndexOf('/'));
    if (SITE_PAGES.has(path)) {
      if (LEGAL.includes(path.slice(1))) req.url = `${path}.html`;
      return;
    }
    if (isPage) req.url = '/app.html';
  };
  return {
    name: 'agendly-app-shell-fallback',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => (rewrite(req), next()));
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, _res, next) => (rewrite(req), next()));
    },
  };
}

// Versione allegata alle segnalazioni di errore: data e ora della build (sovrascrivibile da ambiente).
process.env.VITE_RELEASE ??= `${pkg.version}+${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;

export default defineConfig({
  appType: 'mpa',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [
    appShellFallback(),
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'favicon.ico', 'apple-touch-icon.png', 'logo/*.svg'],
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2,webmanifest}'],
        globIgnores: ['splash/**', 'icons/mstile-*', 'ocr/**'],
      },
      manifest: {
        id: '/',
        name: 'Agendly',
        short_name: 'Agendly',
        description: 'La tua giornata, sotto controllo. Agenda personale con promemoria e notifiche urgenti.',
        lang: 'it',
        dir: 'ltr',
        start_url: '/oggi',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        theme_color: '#2563EB',
        background_color: '#F8FAFC',
        categories: ['productivity'],
        icons: [
          ...[48, 72, 96, 128, 144].map((s) => ({ src: `/icons/icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png', purpose: 'any' })),
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-256.png', sizes: '256x256', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-384.png', sizes: '384x384', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [
          { name: 'Nuovo impegno', short_name: 'Aggiungi', url: '/nuovo', icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] },
          { name: 'Oggi', url: '/oggi', icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] },
        ],
      },
      devOptions: { enabled: false, type: 'module' },
    }),
  ],
  build: {
    rollupOptions: {
      input: { app: 'app.html' },
      output: {
        manualChunks: {
          firebase: ['firebase/app', 'firebase/auth', 'firebase/firestore', 'firebase/messaging'],
          react: ['react', 'react-dom', 'react-router-dom'],
        },
      },
    },
  },
});
