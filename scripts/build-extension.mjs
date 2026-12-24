import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const outDir = path.resolve('dist-extension');
const rootDir = path.resolve('.');

async function run() {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // 1) Content script as a single self-contained IIFE bundle (no external chunk loading on foreign origins)
  console.log('Building extension content script (IIFE)...');
  await build({
    root: rootDir,
    publicDir: false,
    configFile: false,
    plugins: [react()],
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir,
      emptyOutDir: false,
      minify: 'esbuild',
      sourcemap: false,
      lib: {
        entry: path.resolve(rootDir, 'src/extension/content.tsx'),
        name: 'MiniTimerContent',
        formats: ['iife'],
        fileName: () => 'content.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 2) Background service worker as a single ES module bundle
  console.log('Building extension background service worker...');
  await build({
    root: rootDir,
    publicDir: false,
    configFile: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir,
      emptyOutDir: false,
      minify: 'esbuild',
      sourcemap: false,
      lib: {
        entry: path.resolve(rootDir, 'src/extension/background.ts'),
        formats: ['es'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 3) Popup UI (popup.html + popup.js + popup.css)
  console.log('Building extension popup...');
  await build({
    root: rootDir,
    base: './',
    publicDir: false,
    configFile: false,
    plugins: [react()],
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir,
      emptyOutDir: false,
      minify: 'esbuild',
      sourcemap: false,
      rollupOptions: {
        input: path.resolve(rootDir, 'popup.html'),
        output: {
          entryFileNames: 'popup.js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: (assetInfo) => {
            if (assetInfo.name && assetInfo.name.endsWith('.css')) {
              return 'popup.css';
            }
            return 'assets/[name]-[hash][extname]';
          },
        },
      },
    },
  });

  // 4) Copy manifest.json and icons
  fs.copyFileSync(
    path.resolve(rootDir, 'extension/manifest.json'),
    path.resolve(outDir, 'manifest.json'),
  );

  const srcIcons = path.resolve(rootDir, 'extension/icons');
  const destIcons = path.resolve(outDir, 'icons');
  fs.mkdirSync(destIcons, { recursive: true });
  for (const file of fs.readdirSync(srcIcons)) {
    fs.copyFileSync(path.join(srcIcons, file), path.join(destIcons, file));
  }

  console.log(`Extension built successfully in ${outDir}`);
}

run().catch((err) => {
  console.error('Extension build failed:', err);
  process.exit(1);
});
