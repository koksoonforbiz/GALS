import { defineConfig, type Plugin, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';

/**
 * Two-door split: one Vite config factory, three consumers.
 *
 *   vite.config.ts          admin   → dist          (plain `vite` dev + legacy `build`)
 *   vite.config.admin.ts    admin   → dist-admin    (private door image)
 *   vite.config.student.ts  student → dist-student  (public door image)
 *
 * The door is injected as the compile-time constant `__GALS_DOOR__`
 * (declared in vite-env.d.ts, read in src/door.ts). Route strings are
 * NOT switched on it — each HTML entry imports a different app module
 * (src/entry-admin.tsx vs src/entry-student.tsx), so the student bundle
 * simply never includes teacher modules. See docs/two-door/route-table.md.
 */
export type Door = 'student' | 'admin';

export interface DoorBuildOptions {
  /** Output directory, relative to apps/web. */
  outDir: string;
  /**
   * HTML entry, relative to apps/web. Defaults to index.html (admin).
   * When it isn't index.html the emitted file is renamed to index.html so
   * nginx's `try_files ... /index.html` works identically for both doors.
   */
  input?: string;
}

// GALS_API_TARGET: optional dev-only override, e.g. when 3000 is taken by a
// WSL portproxy and the API runs natively on another port.
const apiTarget =
  process.env.GALS_API_TARGET ??
  (process.env.DOCKER_ENV === '1' ? 'http://api:3000' : 'http://localhost:3000');
const collabTarget = process.env.GALS_COLLAB_TARGET ?? 'http://localhost:4100';
const minioTarget = process.env.DOCKER_ENV === '1' ? 'http://minio:9000' : 'http://localhost:9000';

/** Rename the built HTML entry (e.g. student.html) to index.html. */
function renameHtmlEntry(from: string): Plugin {
  return {
    name: 'gals:rename-html-entry',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const entry = bundle[from];
      if (!entry) {
        this.error(`Expected the build to emit ${from} but it did not.`);
      }
      entry.fileName = 'index.html';
      delete bundle[from];
      bundle['index.html'] = entry;
    },
  };
}

/**
 * pdf.js character maps and standard font data, served from /pdfjs/ on our
 * own origin (src/lib/pdfDocumentOptions.ts). They used to come from unpkg,
 * which the production Content-Security-Policy (connect-src 'self') blocks.
 * Copied into the build; served straight from node_modules in dev.
 */
const PDFJS_ASSET_DIRS = ['cmaps', 'standard_fonts'] as const;
function pdfjsAssets(): Plugin {
  const pdfjsRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist');
  return {
    name: 'gals:pdfjs-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\/+/, '');
        const [dir] = rel.split('/');
        const file = path.resolve(pdfjsRoot, rel);
        if (!PDFJS_ASSET_DIRS.includes(dir as (typeof PDFJS_ASSET_DIRS)[number])) return next();
        if (!file.startsWith(path.join(pdfjsRoot, dir) + path.sep) || !fs.existsSync(file))
          return next();
        res.setHeader('Content-Type', 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const dir of PDFJS_ASSET_DIRS) {
        for (const name of fs.readdirSync(path.join(pdfjsRoot, dir))) {
          const file = path.join(pdfjsRoot, dir, name);
          if (!fs.statSync(file).isFile()) continue;
          this.emitFile({
            type: 'asset',
            fileName: `pdfjs/${dir}/${name}`,
            source: fs.readFileSync(file),
          });
        }
      }
    },
  };
}

export function createDoorConfig(door: Door, build: DoorBuildOptions): UserConfig {
  const input = build.input ?? 'index.html';
  const plugins: Plugin[] = [react(), pdfjsAssets()];
  if (input !== 'index.html') plugins.push(renameHtmlEntry(input));

  return defineConfig({
    // Plain HTTP on localhost. Browsers treat http://localhost as a secure
    // context, so WebGazer, getUserMedia, mic, and clipboard APIs all work
    // without any SSL cert setup. HTTPS is only needed when serving from a
    // non-localhost hostname (e.g. a LAN IP or a domain).
    plugins,
    define: {
      __GALS_DOOR__: JSON.stringify(door),
      // Git SHA of the build (docker --build-arg APP_BUILD), 'dev' locally.
      __APP_BUILD__: JSON.stringify(process.env.APP_BUILD || 'dev'),
    },
    build: {
      outDir: build.outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: path.resolve(__dirname, input),
      },
    },
    resolve: {
      alias: {
        'react-pdf': path.resolve(__dirname, 'node_modules/react-pdf'),
        'pdfjs-dist': path.resolve(__dirname, 'node_modules/pdfjs-dist'),
      },
    },
    optimizeDeps: {
      include: [
        '@tiptap/react',
        '@tiptap/starter-kit',
        '@tiptap/extension-underline',
        '@tiptap/extension-text-align',
        '@tiptap/extension-link',
        '@tiptap/extension-placeholder',
        '@tiptap/extension-text-style',
        '@tiptap/extension-font-size',
        'react-pdf',
        'pdfjs-dist',
        // Collab workspace editors (lazy chunks): pre-bundled at dev-server start, so the
        // first lazy import does not trigger a re-optimisation mid-page (two React copies).
        '@fortune-sheet/react',
        '@fortune-sheet/core',
        '@tiptap/extension-table',
        '@tiptap/extension-highlight',
        '@tiptap/extension-subscript',
        '@tiptap/extension-superscript',
        '@tiptap/extension-list/task-list',
        '@tiptap/extension-list/task-item',
        '@tiptap/extensions/character-count',
        '@tiptap/extension-text-style/color',
        '@tiptap/extension-text-style/font-family',
        '@tiptap/extension-text-style/font-size',
      ],
    },
    server: {
      port: 5173,
      host: '0.0.0.0',
      hmr: {
        clientPort: 5173,
      },
      // Polling is required when source files live on a Windows filesystem
      // mounted into WSL2 (/mnt/d/...). Linux inotify does not receive
      // change events across the 9P filesystem boundary, so without polling
      // Vite never detects edits and keeps serving stale compiled output.
      watch: {
        usePolling: true,
        interval: 1000,
      },
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
        },
        '/socket.io': {
          target: apiTarget,
          changeOrigin: true,
          ws: true,
        },
        // Collaborative project course real-time service (apps/collab).
        // Only reached when a collab page opens a connection.
        '/collab': {
          target: collabTarget,
          changeOrigin: true,
          ws: true,
        },
        // Proxy presigned S3/MinIO requests to avoid CORS issues
        '/s3': {
          target: minioTarget,
          changeOrigin: true,
          rewrite: (p) => p.replace(/^\/s3/, ''),
        },
      },
    },
  });
}
