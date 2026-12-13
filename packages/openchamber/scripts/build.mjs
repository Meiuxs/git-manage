#!/usr/bin/env node
/**
 * 扩展构建脚本
 * 用 esbuild 的 JS API 打包面板与服务，并复制面板静态资源。
 *
 * 用法：
 *   node scripts/build.mjs                # 构建全部
 *   node scripts/build.mjs --panel-only   # 只构建面板
 *   node scripts/build.mjs --service-only # 只构建服务
 *
 * 与旧脚本的 `cp` 相比，这里不依赖 POSIX 工具，Windows / Linux / macOS 行为一致。
 */

import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(PKG_ROOT, 'dist');
const only = process.argv[2];

/** 构建面板（IIFE）并复制 index.html / styles.css */
async function buildPanel() {
  const outDir = path.join(DIST, 'panel');
  await mkdir(outDir, { recursive: true });
  await build({
    entryPoints: [path.join(PKG_ROOT, 'panel/main.ts')],
    bundle: true,
    format: 'iife',
    outfile: path.join(outDir, 'main.js'),
    platform: 'browser',
    // 面板在沙箱 iframe 里首屏解析，压缩后体积约减半，冷启动更快
    minify: true,
    logLevel: 'warning',
  });
  await copyFile(path.join(PKG_ROOT, 'panel/index.html'), path.join(outDir, 'index.html'));
  await copyFile(path.join(PKG_ROOT, 'panel/styles.css'), path.join(outDir, 'styles.css'));
}

/** 构建 service（CJS，宿主以 Node 运行） */
async function buildService() {
  const outDir = path.join(DIST, 'service');
  await mkdir(outDir, { recursive: true });
  await build({
    entryPoints: [path.join(PKG_ROOT, 'service/main.ts')],
    bundle: true,
    format: 'cjs',
    outfile: path.join(outDir, 'main.js'),
    platform: 'node',
    target: 'node20',
    logLevel: 'warning',
  });
}

if (only !== '--service-only') await buildPanel();
if (only !== '--panel-only') await buildService();
console.log('[build] 构建完成 dist/');
