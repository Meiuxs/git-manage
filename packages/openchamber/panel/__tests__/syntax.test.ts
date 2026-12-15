/**
 * diff 行语法高亮 tokeniser 单元测试
 * 覆盖各类 token 的识别、拼接可还原原行、以及边界输入不崩溃
 */
import { describe, it, expect } from 'vitest';
import {
  tokenize,
  detectLanguage,
  highlightLines,
  highlightText,
  languageLabel,
  type LanguageId,
  type SyntaxToken,
} from '../syntax';

/** 把 token 序列的 text 拼回原行，用于验证不吞字符 */
function reassemble(tokens: { text: string }[]): string {
  return tokens.map(t => t.text).join('');
}

describe('语法高亮 tokeniser', () => {
  it('应把关键字、标识符、数字、字符串、操作符分别识别', () => {
    const tokens = tokenize('const x = 42;');
    const kinds = tokens.map(t => t.kind);
    expect(kinds).toContain('keyword');   // const
    expect(kinds).toContain('number');    // 42
    expect(kinds).toContain('operator');  // =
    expect(reassemble(tokens)).toBe('const x = 42;');
  });

  it('应识别字符串（含引号整体作为 string，不拆开）', () => {
    const tokens = tokenize(`msg = "hello world"`);
    const str = tokens.find(t => t.kind === 'string');
    expect(str?.text).toBe('"hello world"');
    expect(reassemble(tokens)).toBe(`msg = "hello world"`);
  });

  it('应识别 // 行注释（从 // 到行尾整体为 comment）', () => {
    const tokens = tokenize('a = 1; // 这是注释 b = 2');
    const comment = tokens.find(t => t.kind === 'comment');
    expect(comment?.text).toBe('// 这是注释 b = 2');
    expect(reassemble(tokens)).toBe('a = 1; // 这是注释 b = 2');
  });

  it('应把函数调用标识符识别为 function（后跟括号）', () => {
    const tokens = tokenize('print(x)');
    const fn = tokens.find(t => t.text === 'print');
    expect(fn?.kind).toBe('function');
  });

  it('应把大写开头的标识符识别为 type', () => {
    const tokens = tokenize('const obj = new Foo()');
    const type = tokens.find(t => t.text === 'Foo');
    expect(type?.kind).toBe('type');
  });

  it('普通小写标识符应为 variable，不误判为关键字', () => {
    const tokens = tokenize('count = total;');
    const varToken = tokens.find(t => t.text === 'count');
    expect(varToken?.kind).toBe('variable');
  });

  it('拼接所有 token 的 text 应精确还原任意原行（不吞不重）', () => {
    const lines = [
      '',
      '   ',
      'if (a <= b && c !== d) { return a + b; }',
      'const s = `template ${x} string`;',
      'x = 0x1F + 1.5e-3;',
      '名字 = 值; // 中文内容',
    ];
    for (const line of lines) {
      expect(reassemble(tokenize(line))).toBe(line);
    }
  });

  it('转义引号不应提前结束字符串', () => {
    const tokens = tokenize('s = "a \\" b";');
    const str = tokens.find(t => t.kind === 'string');
    expect(str?.text).toBe('"a \\" b"');
    expect(reassemble(tokens)).toBe('s = "a \\" b";');
  });
});

/** 把多行 token 结果拼回原文本，验证所有语言都不丢字符 */
function reassembleLines(tokens: SyntaxToken[][]): string {
  return tokens.map(line => line.map(token => token.text).join('')).join('\n');
}

describe('语言自动识别', () => {
  it('按扩展名识别常见语言', () => {
    expect(detectLanguage('src/app.ts')).toBe('typescript');
    expect(detectLanguage('src/app.tsx')).toBe('typescript');
    expect(detectLanguage('src/app.js')).toBe('javascript');
    expect(detectLanguage('package.json')).toBe('json');
    expect(detectLanguage('styles/main.css')).toBe('css');
    expect(detectLanguage('index.html')).toBe('html');
    expect(detectLanguage('README.md')).toBe('markdown');
    expect(detectLanguage('scripts/run.py')).toBe('python');
    expect(detectLanguage('deploy.sh')).toBe('shell');
    expect(detectLanguage('docker-compose.yml')).toBe('yaml');
    expect(detectLanguage('Cargo.toml')).toBe('toml');
    expect(detectLanguage('query.sql')).toBe('sql');
    expect(detectLanguage('main.go')).toBe('go');
    expect(detectLanguage('lib.rs')).toBe('rust');
    expect(detectLanguage('Main.java')).toBe('java');
    expect(detectLanguage('main.kt')).toBe('kotlin');
    expect(detectLanguage('server.cpp')).toBe('cpp');
    expect(detectLanguage('Program.cs')).toBe('csharp');
    expect(detectLanguage('config.rb')).toBe('ruby');
    expect(detectLanguage('index.php')).toBe('php');
    expect(detectLanguage('Dockerfile')).toBe('dockerfile');
    expect(detectLanguage('Makefile')).toBe('makefile');
  });

  it('无扩展名时回退到内容嗅探，无法判断为纯文本', () => {
    expect(detectLanguage('', '#!/usr/bin/env python3\nprint(1)')).toBe('python');
    expect(detectLanguage('bin/runner', '#!/bin/bash\necho hi')).toBe('shell');
    expect(detectLanguage('data', '{"a": 1}')).toBe('json');
    expect(detectLanguage('data', '<?xml version="1.0"?><root/>')).toBe('xml');
    expect(detectLanguage('notes.txt', 'plain text content')).toBe('plaintext');
    expect(detectLanguage('a.ts', 'const x = 1; // 扩展名优先')).toBe('typescript');
  });

  it('展示语言名称', () => {
    expect(languageLabel('typescript')).toBe('TypeScript');
    expect(languageLabel('csharp')).toBe('C#');
  });
});

describe('多语言语法高亮', () => {
  it('任意语言的多行文本都能逐行无损还原', () => {
    const samples: Array<[LanguageId, string]> = [
      ['typescript', 'const answer: number = 42;\nfunction run(name: string) {\n  return `hi ${name}`; // note\n}\n'],
      ['javascript', 'const list = [1, 2, 3];\nconsole.log(list.map(item => item * 2));\n'],
      ['json', '{\n  "name": "demo",\n  "count": 3,\n  "ok": true,\n  "none": null\n}'],
      ['css', '.btn {\n  color: #ff6600;\n  padding: 8px 12px; /* box */\n}\n@media (min-width: 600px) { .btn { display: flex; } }'],
      ['python', 'def add(a, b):\n    """doc\n    string"""\n    # comment\n    return a + b'],
      ['shell', '#!/usr/bin/env bash\nfor f in *.ts; do\n  echo "$f" # show\n  echo ${HOME}\ndone'],
      ['yaml', 'name: demo\nitems:\n  - id: 1\n    enabled: true # flag\n'],
      ['toml', 'title = "demo"\n[server]\nport=8080\n'],
      ['sql', "SELECT id, name FROM users -- query\nWHERE name = 'O''Brien' AND active = true;"],
      ['html', '<!DOCTYPE html>\n<!-- comment\nspanning -->\n<div class="box" data-id=1>\n  <script>const x = 1; // inline\n  </script>\n</div>'],
      ['markdown', '# Title\n\n- item with `code` and [link](https://example.com)\n\n```ts\nconst x = 1;\n```'],
      ['diff', 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;'],
      ['ruby', 'def greet(name)\n  puts "hi #{name}" # note\nend'],
      ['java', 'public class Main {\n  public static void main(String[] args) {\n    System.out.println("hi");\n  }\n}'],
      ['rust', 'fn main() {\n    println!("hi"); // note\n    let x: i32 = 1;\n}'],
      ['plaintext', 'just plain text\n第二行'],
    ];
    for (const [language, text] of samples) {
      expect(reassembleLines(highlightText(text, language))).toBe(text);
    }
  });

  it('跨行块注释与多行字符串保持状态', () => {
    const ts = highlightLines(['/* start', 'still comment', 'end */ const x = 1;'], 'typescript');
    expect(ts[0]!.every(token => token.kind === 'comment')).toBe(true);
    expect(ts[1]!.every(token => token.kind === 'comment')).toBe(true);
    expect(ts[2]!.some(token => token.kind === 'comment' && token.text.includes('end */'))).toBe(true);
    expect(ts[2]!.some(token => token.kind === 'keyword' && token.text === 'const')).toBe(true);

    const py = highlightLines(['s = """line1', 'line2"""', 'x = 1'], 'python');
    expect(py[0]!.some(token => token.kind === 'string' && token.text.includes('"""line1'))).toBe(true);
    expect(py[1]!.some(token => token.kind === 'string' && token.text.includes('line2"""'))).toBe(true);
    expect(py[2]!.some(token => token.kind === 'number' && token.text === '1')).toBe(true);
  });

  it('分别识别关键字、函数、类型、数字、字符串、注释与操作符', () => {
    const rows = highlightLines(['const value: number = 42; // note', 'run(value, "text")'], 'typescript');
    const kinds = rows.flat().map(token => `${token.kind}:${token.text}`);
    expect(kinds).toContain('keyword:const');
    expect(kinds).toContain('type:number');
    expect(kinds).toContain('number:42');
    expect(kinds).toContain('comment:// note');
    expect(kinds).toContain('function:run');
    expect(kinds).toContain('string:"text"');
  });

  it('HTML 内嵌 script 与 Markdown 围栏代码复用对应语言高亮', () => {
    const html = highlightLines(['<script>', 'const x = 1;', '</script>'], 'html');
    expect(html[1]!.some(token => token.kind === 'keyword' && token.text === 'const')).toBe(true);
    expect(html[2]!.some(token => token.kind === 'keyword' && token.text === 'script')).toBe(true);

    const md = highlightLines(['```python', 'def run():', '```'], 'markdown');
    expect(md[1]!.some(token => token.kind === 'keyword' && token.text === 'def')).toBe(true);
  });

  it('YAML 键名与补丁增删行按语义着色', () => {
    const yaml = highlightLines(['name: demo', 'items:'], 'yaml');
    expect(yaml[0]!.some(token => token.kind === 'type' && token.text === 'name')).toBe(true);
    expect(yaml[0]!.some(token => token.kind === 'variable' && token.text === 'demo')).toBe(true);

    const diff = highlightLines(['diff --git a/a b/a', '--- a/a', '@@ -1 +1 @@', '-old', '+new', ' ctx'], 'diff');
    expect(diff[0]![0]!.kind).toBe('meta');
    expect(diff[1]![0]!.kind).toBe('meta');
    expect(diff[2]![0]!.kind).toBe('keyword');
    expect(diff[3]![0]!.kind).toBe('delete');
    expect(diff[4]![0]!.kind).toBe('insert');
    expect(diff[5]![0]!.kind).toBe('plain');
  });
});
