import { defineConfig } from 'astro/config';

// Set `site` to the real domain before launch, so canonical links and a sitemap can be added.
export default defineConfig({
  devToolbar: { enabled: false },
  prefetch: { prefetchAll: true, defaultStrategy: "hover" },
  vite: {
    optimizeDeps: { include: ['pdf-lib', 'pdfjs-dist/legacy/build/pdf.mjs', 'fflate'] },
    server: { hmr: process.env.NO_HMR ? false : undefined },
  },
});
