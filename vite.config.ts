import { defineConfig } from 'vite';

/**
 * 里程碑 1 MVP 构建配置：
 * 将 src/bridge/main.ts 打包为单文件 IIFE 产物 dist/narrative-engine.js，
 * 供 SillyTavern JS-Slash-Runner（酒馆助手）直接加载运行。
 */
export default defineConfig({
  build: {
    lib: {
      entry: 'src/bridge/main.ts',
      name: 'StorytellerNarrativeEngine',
      formats: ['iife'],
      fileName: () => 'narrative-engine.js',
    },
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2020',
  },
});
