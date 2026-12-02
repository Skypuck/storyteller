import { defineConfig } from 'vite';

/**
 * 酒馆扩展通道构建配置：
 * 将 src/bridge/extension-entry.ts 打包为单文件 IIFE 产物，
 * 供 SillyTavern 内置扩展安装通道加载（manifest.json 的 js 字段指向根 index.js）。
 * 构建先产出到 dist-extension/ 暂存，再由 scripts/copy-extension-entry.mjs
 * 复制为仓库根 index.js（避免 outDir 直接指向仓库根的覆盖风险）。
 * CDN 路径不受影响：vite.config.ts 仍产出 dist/narrative-engine.js。
 */
export default defineConfig({
  build: {
    lib: {
      entry: 'src/bridge/extension-entry.ts',
      name: 'StorytellerExtension',
      formats: ['iife'],
      fileName: () => 'index.js',
    },
    outDir: 'dist-extension',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2020',
  },
});
