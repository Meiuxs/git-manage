/**
 * 提交图线组件
 * 可视化分支合并图
 * 车道配色走语义 token（由 __styles__/commit-graph.css 映射到 --gm-* 主题变量）：
 * - HEAD / 当前车道：primary
 * - 合并点：warning
 * - 其余车道：muted / border 中性色（不再硬编码蓝/红等色值）
 */

import { CommitInfo } from '../state';

/**
 * 车道语义色 token（非颜色字面量，映射规则见 __styles__/commit-graph.css）
 * 循环顺序保证相邻车道颜色可区分：中性两色交替，主色留首位
 */
const LANE_TOKENS = [
  'primary',
  'muted',
  'border',
  'subtle',
  'muted-surface',
  'elevated',
];

/** 图线列信息 */
export interface GraphColumn {
  hash: string;
  column: number;
  /** 语义色 token（如 'primary'），由 CSS 映射为 --gm-* 变量色 */
  color: string;
  /**
   * 悬空车道：该列在本行之下没有任何真实出现在列表中的提交（父提交被过滤掉或在分页之外）。
   * 悬空列不得画延续到下一行的连线，否则会把相邻两行里毫不相干的提交连成一条线
   */
  dangling?: true;
}

/** 读取父提交列表（旧数据或外部来源可能缺失 parents 字段） */
function parentsOf(commit: CommitInfo): string[] {
  return Array.isArray(commit.parents) ? commit.parents : [];
}

/**
 * 计算图线布局，返回每行的列信息
 * 过滤（搜索 / 作者 / 日期 / 仅第一父 / 隐藏合并）之后父提交可能不在列表中：
 * 这类列标记为 dangling，由 generateRowGraphSVG 按「父不在列表」处理（不画跨行连线）
 */
export function calculateGraphRows(commits: CommitInfo[]): GraphColumn[][] {
  const rows: GraphColumn[][] = [];
  const columnMap = new Map<string, number>(); // hash -> column
  let nextColumn = 0;

  // 建立 hash 到 commit 的映射
  const commitMap = new Map<string, CommitInfo>();
  for (const commit of commits) {
    commitMap.set(commit.hash, commit);
  }

  for (let index = 0; index < commits.length; index += 1) {
    const commit = commits[index]!;
    let column: number;

    // 如果已经有列分配，使用它
    if (columnMap.has(commit.hash)) {
      column = columnMap.get(commit.hash)!;
    } else {
      column = nextColumn++;
      columnMap.set(commit.hash, column);
    }

    // 当前列信息
    const rowColumns: GraphColumn[] = [];

    // 为父提交分配列
    const parents = parentsOf(commit);
    for (let i = 0; i < parents.length; i++) {
      const parentHash = parents[i];
      if (!columnMap.has(parentHash)) {
        if (i === 0) {
          columnMap.set(parentHash, column);
        } else {
          columnMap.set(parentHash, nextColumn++);
        }
      }
    }

    // 收集当前活跃的列
    const activeColumns = new Set<number>();
    for (const c of columnMap.values()) {
      activeColumns.add(c);
    }

    // 为每个活跃列创建信息
    for (const col of activeColumns) {
      // 找到这个列对应的 hash
      let hash = '';
      for (const [h, c] of columnMap.entries()) {
        if (c === col) {
          hash = h;
          break;
        }
      }
      const color = LANE_TOKENS[col % LANE_TOKENS.length];
      // 该列在本行之下是否还有真实提交：没有则车道悬空（父提交被过滤掉或在分页之外）。
      // 位于既有列上的后续提交必然已作为父提交预分配了列，此刻查 columnMap 即可判定；
      // 末行没有下一行可连，不标记（保持末行列信息与原有形状一致）
      const grounded = index === commits.length - 1
        || commits.slice(index + 1).some(later => columnMap.get(later.hash) === col);
      rowColumns.push(grounded ? { hash, column: col, color } : { hash, column: col, color, dangling: true });
    }

    rows.push(rowColumns);
  }

  return rows;
}

/** 生成单行的图线 SVG */
export function generateRowGraphSVG(
  commit: CommitInfo,
  rowColumns: GraphColumn[],
  nextRowColumns: GraphColumn[] | undefined,
  // columnIndex 属于调用契约占位参数（当前按 rowColumns 定位节点，未消费该列号）
  _columnIndex: number
): string {
  const WIDTH = 80;
  const HEIGHT = 24;
  const COL_WIDTH = 16;
  const PADDING = 8;

  // 找到当前提交的列
  const nodeCol = rowColumns.find(c => c.hash === commit.hash);
  const nodeX = PADDING + (nodeCol ? nodeCol.column : 0) * COL_WIDTH;
  const parents = parentsOf(commit);
  // 合并提交（多父）节点用 warning 语义色，其余取所在车道 token
  const isMerge = parents.length > 1;
  const nodeToken = isMerge ? 'warning' : (nodeCol ? nodeCol.color : LANE_TOKENS[0]);
  const nodeColor = `var(--gm-${nodeToken})`;

  let svg = `<svg class="gm-graph-row" width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">`;

  // 绘制垂直线（从当前行到下一行）
  if (nextRowColumns) {
    for (const col of rowColumns) {
      const x = PADDING + col.column * COL_WIDTH;
      // 悬空列（父不在列表）：即使下一行恰好有同号列也不延续，按「列在本行结束」收笔
      const nextCol = col.dangling ? undefined : nextRowColumns.find(c => c.column === col.column);
      if (nextCol) {
        svg += `<line class="gm-graph-line" x1="${x}" y1="0" x2="${x}" y2="${HEIGHT}" stroke="var(--gm-${col.color})" stroke-width="2"/>`;
      } else {
        // 列在下一行结束
        svg += `<line class="gm-graph-line" x1="${x}" y1="0" x2="${x}" y2="${HEIGHT / 2}" stroke="var(--gm-${col.color})" stroke-width="2"/>`;
      }
    }

    // 绘制新开始的列（悬空列不在下一行冒出新的线头）
    for (const col of nextRowColumns) {
      if (col.dangling) continue;
      if (!rowColumns.find(c => c.column === col.column)) {
        const x = PADDING + col.column * COL_WIDTH;
        svg += `<line class="gm-graph-line" x1="${x}" y1="${HEIGHT / 2}" x2="${x}" y2="${HEIGHT}" stroke="var(--gm-${col.color})" stroke-width="2"/>`;
      }
    }

    // 绘制合并线（如果有多条线需要水平连接；两个父提交各自占列时才画）
    const node = rowColumns.find(c => c.hash === commit.hash);
    if (node && parents.length > 1) {
      const parent1Col = rowColumns.find(c => c.hash === parents[0]);
      const parent2Col = rowColumns.find(c => c.hash === parents[1]);
      if (parent1Col && parent2Col) {
        const x1 = PADDING + parent1Col.column * COL_WIDTH;
        const x2 = PADDING + parent2Col.column * COL_WIDTH;
        svg += `<line class="gm-graph-merge-line" x1="${x1}" y1="${HEIGHT / 2}" x2="${x2}" y2="${HEIGHT / 2}" stroke="${nodeColor}" stroke-width="2"/>`;
      }
    }
  } else {
    // 最后一行，只绘制到中间的垂直线
    for (const col of rowColumns) {
      const x = PADDING + col.column * COL_WIDTH;
      svg += `<line class="gm-graph-line" x1="${x}" y1="0" x2="${x}" y2="${HEIGHT / 2}" stroke="var(--gm-${col.color})" stroke-width="2"/>`;
    }
  }

  // 绘制节点
  svg += `<circle class="gm-graph-node" cx="${nodeX}" cy="${HEIGHT / 2}" r="4" fill="${nodeColor}"/>`;

  svg += '</svg>';
  return svg;
}