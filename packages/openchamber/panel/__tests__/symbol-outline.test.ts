/**
 * 差异符号大纲单元测试：多语言符号提取与符号菜单跳转控件。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { extractDiffSymbols, createDiffSymbolControl } from '../components/symbol-outline';
import type { DiffLine } from '../state';
import { setLocale, t } from '../i18n';

function linesFrom(entries: Array<[DiffLine['type'], string, number?]>, newStart = 1): DiffLine[] {
  let oldLine = newStart;
  let newLine = newStart;
  return entries.map(([type, content, explicitLine]) => {
    if (type === 'delete') return { type, content, oldLine: explicitLine ?? oldLine++ };
    if (type === 'add') return { type, content, newLine: explicitLine ?? newLine++ };
    return { type, content, oldLine: explicitLine ?? oldLine++, newLine: explicitLine ?? newLine++ };
  });
}

beforeEach(() => {
  setLocale('en');
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('extractDiffSymbols', () => {
  it('提取 TypeScript/JavaScript 的函数、方法、类、接口、类型与枚举，忽略控制关键字', () => {
    const lines = linesFrom([
      ['context', 'export interface User {'],
      ['add', 'type Role = "admin" | "user";'],
      ['add', 'export enum Status {'],
      ['add', 'export class UserService {'],
      ['add', '  private async load(id: string): Promise<void> {'],
      ['add', '  if (ready) {'],
      ['add', 'export function main() {'],
      ['add', 'const helper = (value: number) => {'],
      ['context', 'const removedFn = () => {'],
      ['delete', 'function deletedFunction() {'],
    ]);
    const symbols = extractDiffSymbols('src/app.ts', lines);
    expect(symbols).toEqual([
      { name: 'User', kind: 'interface', line: 1 },
      { name: 'Role', kind: 'type', line: 2 },
      { name: 'Status', kind: 'enum', line: 3 },
      { name: 'UserService', kind: 'class', line: 4 },
      { name: 'load', kind: 'method', line: 5 },
      { name: 'main', kind: 'function', line: 7 },
      { name: 'helper', kind: 'function', line: 8 },
      { name: 'removedFn', kind: 'function', line: 9 },
    ]);
    // 删除行不参与符号提取
    expect(symbols.some(s => s.name === 'deletedFunction')).toBe(false);
  });

  it('识别 Python 函数与类，支持 async 与缩进', () => {
    const lines = linesFrom([
      ['add', 'class Service:'],
      ['add', '    async def fetch(self, item):'],
      ['add', 'def main():'],
      ['add', '    if ready:'],
    ], 10);
    expect(extractDiffSymbols('service.py', lines)).toEqual([
      { name: 'Service', kind: 'class', line: 10 },
      { name: 'fetch', kind: 'function', line: 11 },
      { name: 'main', kind: 'function', line: 12 },
    ]);
  });

  it('识别 Java/Kotlin/C# 的类、接口、枚举与函数/方法', () => {
    const java = extractDiffSymbols('App.java', linesFrom([
      ['add', 'public class App {'],
      ['add', 'public interface Runner {'],
      ['add', 'public enum Mode {'],
      ['add', 'public static void main(String[] args) {'],
      ['add', 'private final void run() {'],
    ]));
    expect(java.map(s => [s.name, s.kind])).toEqual([
      ['App', 'class'],
      ['Runner', 'interface'],
      ['Mode', 'enum'],
      ['main', 'method'],
      ['run', 'method'],
    ]);

    const kotlin = extractDiffSymbols('App.kt', linesFrom([
      ['add', 'data class User(val id: String)'],
      ['add', 'private suspend fun load(id: String) {'],
      ['add', 'fun main() {'],
    ]));
    expect(kotlin.map(s => [s.name, s.kind])).toEqual([
      ['User', 'class'],
      ['load', 'function'],
      ['main', 'function'],
    ]);
  });

  it('识别 Go 与 Rust 的声明', () => {
    const go = extractDiffSymbols('main.go', linesFrom([
      ['add', 'type Config struct {'],
      ['add', 'type Reader interface {'],
      ['add', 'func (s *Server) Start() error {'],
      ['add', 'func main() {'],
    ]));
    expect(go.map(s => [s.name, s.kind])).toEqual([
      ['Config', 'struct'],
      ['Reader', 'interface'],
      ['Start', 'function'],
      ['main', 'function'],
    ]);

    const rust = extractDiffSymbols('lib.rs', linesFrom([
      ['add', 'pub struct Client {'],
      ['add', 'pub enum Error {'],
      ['add', 'pub trait Handler {'],
      ['add', 'impl Client {'],
      ['add', 'pub async fn send(&self) {'],
    ]));
    expect(rust.map(s => [s.name, s.kind])).toEqual([
      ['Client', 'struct'],
      ['Error', 'enum'],
      ['Handler', 'trait'],
      ['Client', 'class'],
      ['send', 'function'],
    ]);
  });

  it('C/C++ 与未知扩展名使用宽松函数/类型识别', () => {
    const cpp = extractDiffSymbols('src/main.cpp', linesFrom([
      ['add', 'class Parser {'],
      ['add', 'int parse(const char* input) {'],
      ['add', 'static void reset() {'],
    ]));
    expect(cpp.map(s => [s.name, s.kind])).toEqual([
      ['Parser', 'class'],
      ['parse', 'function'],
      ['reset', 'function'],
    ]);
  });
});

describe('createDiffSymbolControl', () => {
  function setup(lines: DiffLine[]) {
    const content = document.createElement('div');
    content.innerHTML = lines
      .filter(line => line.newLine !== undefined)
      .map(line => `<div data-new-line="${line.newLine}">${line.content}</div>`)
      .join('');
    const host = document.createElement('div');
    const handle = createDiffSymbolControl({
      getPath: () => 'src/app.ts',
      getLines: () => lines,
      getContent: () => content,
    });
    host.append(handle.element, content);
    document.body.appendChild(host);
    return { handle, content, host };
  }

  it('按钮有可访问名称，点击弹出符号菜单并在选中后滚动高亮对应新行', () => {
    vi.useFakeTimers();
    const lines = linesFrom([
      ['add', 'export function main() {'],
      ['add', 'export function helper() {'],
    ]);
    const { handle, content } = setup(lines);
    expect(handle.element.getAttribute('aria-label')).toBe(t('file.symbols'));
    expect(handle.element.getAttribute('aria-haspopup')).toBe('menu');
    expect(handle.element.getAttribute('aria-expanded')).toBe('false');

    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    handle.element.click();
    expect(handle.element.getAttribute('aria-expanded')).toBe('true');

    const menu = document.getElementById('git-dropdown-menu')!;
    expect(menu).not.toBeNull();
    const items = Array.from(menu.querySelectorAll<HTMLElement>('.gm-dropdown-item'));
    expect(items.map(item => item.textContent)).toEqual([
      t('file.symbolItem', { name: 'main', line: 1 }),
      t('file.symbolItem', { name: 'helper', line: 2 }),
    ]);
    // 菜单文案不包含未本地化的类型代码词 title
    expect(items[0]!.title).toBe('');

    items[1]!.click();
    const target = content.querySelector('[data-new-line="2"]') as HTMLElement;
    expect(target.classList.contains('gm-diff-symbol-target')).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });

    vi.advanceTimersByTime(1600);
    expect(target.classList.contains('gm-diff-symbol-target')).toBe(false);
    vi.useRealTimers();
  });

  it('无符号文件显示空态分组，点击不影响内容', () => {
    const { handle } = setup(linesFrom([['add', 'const value = 1;']]));
    handle.element.click();
    const menu = document.getElementById('git-dropdown-menu')!;
    const group = menu.querySelector('.gm-dropdown-group') as HTMLElement;
    expect(group.textContent).toBe(t('file.noSymbols'));
    expect(menu.querySelectorAll('.gm-dropdown-item')).toHaveLength(0);
  });

  it('dispose 关闭菜单并清理高亮定时器', () => {
    vi.useFakeTimers();
    const lines = linesFrom([['add', 'export function main() {']]);
    const { handle, content } = setup(lines);
    handle.element.click();
    (document.querySelector('#git-dropdown-menu .gm-dropdown-item') as HTMLElement).click();
    const target = content.querySelector('[data-new-line="1"]') as HTMLElement;
    expect(target.classList.contains('gm-diff-symbol-target')).toBe(true);

    handle.dispose();
    expect(document.getElementById('git-dropdown-menu')).toBeNull();
    vi.advanceTimersByTime(2000);
    expect(target.classList.contains('gm-diff-symbol-target')).toBe(true);
    vi.useRealTimers();
  });
});
