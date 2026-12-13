// ESLint 9 扁平配置：TypeScript 源码 + Node 脚本统一检查
// 只用 typescript-eslint 的 recommended 规则集，避免一次性引入大量历史告警
import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';

export default [
  {
    // 构建产物、测试临时目录与静态官网不在检查范围
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/reports/**',
      '**/.stryker-tmp/**',
      'website/**',
      'packages/vscode/out-integration/**',
      'packages/vscode/.vscode-test/**',
      '**/.tmp-integration/**',
      '**/tmp-integration/**',
    ],
  },
  {
    files: ['**/*.{ts,mts,cts,js,mjs,cjs}'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: 'module',
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      // 历史代码中 git 输出解析、SDK 边界处存在必要的 any，保留但要求显式书写
      '@typescript-eslint/no-explicit-any': 'warn',
      // 未使用变量统一用下划线前缀显式忽略
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
];
