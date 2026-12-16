import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'jsdom',
    // 含真实 git 仓库的集成用例在并行负载或慢磁盘环境下可能超过默认 5s
    testTimeout: 15000,
    include: ['**/*.test.ts'],
    // vscode 包依赖 vscode 模块替身，由 packages/vscode/vitest.config.ts 单独运行
    // .agents/.claude 是工具生成的隔离工作区副本，不参与本仓库测试
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'packages/vscode/**',
      '**/packages/vscode/**',
      '.agents/**',
      '.claude/**',
    ],
    // service 路由测试需要真实文件系统与 git，跑在 node 环境
    environmentMatchGlobs: [['**/service/__tests__/**', 'node']],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './packages'),
    },
  },
});
