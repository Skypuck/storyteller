/**
 * 把扩展通道构建产物复制为仓库根 index.js（manifest.json 的 js 入口）。
 * 用 node 运行以保证跨平台（Windows / macOS / Linux 通用）。
 * 用法：node scripts/copy-extension-entry.mjs
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const from = resolve(root, 'dist-extension', 'index.js');
const to = resolve(root, 'index.js');

if (!existsSync(from)) {
  console.error(`[copy-extension-entry] 找不到构建产物：${from}，请先跑 vite 扩展构建。`);
  process.exit(1);
}
mkdirSync(dirname(to), { recursive: true });
copyFileSync(from, to);
const bytes = statSync(to).size;
console.log(`[copy-extension-entry] 已生成 ${to}（${bytes} 字节）。`);
