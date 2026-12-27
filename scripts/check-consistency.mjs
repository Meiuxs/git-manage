#!/usr/bin/env node
/**
 * 文档与版本一致性前置检查
 *
 * 检查项：
 * - 根包 / core / openchamber 版本号一致
 * - README 多语言徽章、官网版本号、VSIX 下载链接与包版本同步
 * - CHANGELOG 存在当前产品版本段落
 * - 文档中的相对 Markdown 链接指向真实文件
 *
 * 用法：node scripts/check-consistency.mjs
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];

function fail(message) {
  failures.push(message);
}

function readJson(relPath) {
  return JSON.parse(readFileSync(path.join(ROOT, relPath), 'utf8'));
}

function readText(relPath) {
  return readFileSync(path.join(ROOT, relPath), 'utf8');
}

function expectInclude(relPath, needle, description) {
  const text = readText(relPath);
  if (!text.includes(needle)) {
    fail(`${relPath}: 缺少${description}（期望包含 ${needle}）`);
  }
}

// 1. 包版本对齐
const rootPkg = readJson('package.json');
const corePkg = readJson('packages/core/package.json');
const openchamberPkg = readJson('packages/openchamber/package.json');
const vscodePkg = readJson('packages/vscode/package.json');
const productVersion = openchamberPkg.version;
const vscodeVersion = vscodePkg.version;

if (rootPkg.version !== productVersion) {
  fail(`package.json 版本 ${rootPkg.version} 与 packages/openchamber/package.json 版本 ${productVersion} 不一致`);
}
if (corePkg.version !== productVersion) {
  fail(`packages/core/package.json 版本 ${corePkg.version} 与 packages/openchamber/package.json 版本 ${productVersion} 不一致`);
}

// 2. README 徽章版本
const readmeFiles = readdirSync(ROOT)
  .filter((name) => /^README.*\.md$/.test(name))
  .sort();
if (readmeFiles.length === 0) fail('未找到 README*.md');
for (const file of readmeFiles) {
  expectInclude(file, `version-${productVersion}-blue`, `产品版本徽章 ${productVersion}`);
}

// 3. 官网版本与下载链接
const openchamberPages = ['website/openchamber/zh/index.html', 'website/openchamber/en/index.html'];
for (const file of openchamberPages) {
  expectInclude(file, `"softwareVersion": "${productVersion}"`, `结构化数据中的 OpenChamber 版本 ${productVersion}`);
  expectInclude(file, `v${productVersion} ·`, `页面上的版本标识 v${productVersion}`);
}

const vscodePages = ['website/vscode/zh/index.html', 'website/vscode/en/index.html'];
const vsixFileName = `git-manager-vscode-${vscodeVersion}.vsix`;
for (const file of vscodePages) {
  expectInclude(file, `"softwareVersion": "${vscodeVersion}"`, `结构化数据中的 VS Code 版本 ${vscodeVersion}`);
  expectInclude(file, `v${vscodeVersion} ·`, `页面上的版本标识 v${vscodeVersion}`);
  expectInclude(file, vsixFileName, `VSIX 文件名 ${vsixFileName}`);
  expectInclude(
    file,
    `/download/v${productVersion}/${vsixFileName}`,
    `VSIX 下载路径 v${productVersion}/${vsixFileName}`,
  );
}

// 4. CHANGELOG 当前版本段落
const changelog = readText('CHANGELOG.md');
if (!changelog.includes(`## [${productVersion}]`)) {
  fail(`CHANGELOG.md: 找不到当前产品版本段落 ## [${productVersion}]`);
}

// 5. 文档相对链接可达
function walkMarkdown(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.agents') continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdown(abs, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(abs);
    }
  }
  return out;
}

const markdownFiles = [
  ...readmeFiles.map((name) => path.join(ROOT, name)),
  path.join(ROOT, 'AGENTS.md'),
  path.join(ROOT, 'CONTRIBUTING.md'),
  path.join(ROOT, 'packages/vscode/README.md'),
  ...walkMarkdown(path.join(ROOT, 'docs')),
].filter((abs) => existsSync(abs));

const linkPattern = /!?\[[^\]]*\]\(([^)\s]+)\)/g;
for (const abs of markdownFiles) {
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  // 去掉围栏代码块，避免把示例命令中的括号当成链接
  const text = readFileSync(abs, 'utf8').replace(/```[\s\S]*?```/g, '');
  let match;
  while ((match = linkPattern.exec(text)) !== null) {
    let target = match[1].replace(/^<|>$/g, '').trim();
    if (!target || /^(https?:|mailto:|openchamber:|#)/i.test(target)) continue;
    target = target.split('#')[0].split('?')[0];
    if (!target) continue;
    const resolved = path.resolve(path.dirname(abs), decodeURIComponent(target));
    if (!existsSync(resolved)) {
      fail(`${rel}: 相对链接指向不存在的文件 ${match[1]}`);
    }
  }
}

if (failures.length > 0) {
  console.error(`[check-consistency] 发现 ${failures.length} 项问题：`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}

console.log(
  `[check-consistency] 通过（产品版本 ${productVersion}，VS Code 版本 ${vscodeVersion}，检查 ${markdownFiles.length} 个 Markdown 文件）`,
);
