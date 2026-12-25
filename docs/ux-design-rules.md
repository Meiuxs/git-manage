# Git Manager UX 设计规则（定稿）

> 状态：定稿（2026-12-18）
> 适用范围：`packages/openchamber/panel`（OpenChamber 面板）；`packages/vscode` 使用 VS Code 主题变量，但其中的交互、层级、文案与可访问性原则同样适用。
> 效力：本文件是当前界面**视觉与交互的唯一规范来源**。与旧版 IDEA 对照文档（`docs/git-ux-detail.md`、`docs/git-ide-feature-spec.md`）冲突时，以本文件为准；旧文档仅作功能清单参考。

---

## 1. 设计原则

1. **宿主优先**：颜色、字体、字号、圆角全部跟随 OpenChamber 宿主主题；独立预览只提供回退值，不另起一套视觉。
2. **层级靠结构，不靠缩小字号**：用缩进、色阶、字重、留白表达层级；同一层级的文字保持同一字号刻度。
3. **布局面做减法**：靠表面色阶、半像素描边与 hairline 分区，不堆 1px 边框、不逐行画线。
4. **每个操作都有反馈**：加载、空态、错误、成功、禁用原因必须可见；不可静默失败。
5. **信息渐进**：正文只承载主信息，元信息弱化；计数、哈希、日期使用等宽数字且不抢标题。
6. **复用而非复制**：同类元素共用同一语义 class 与 token；禁止复制一份样式再单独微调，避免字重/字号漂移。

---

## 2. 主题与设计令牌

- 组件只消费 `--gm-*` 语义变量；`--oc-*` 只在 `styles.css` 顶部 token 块映射，组件规则不得直接使用。
- 组件规则中禁止写死十六进制颜色；颜色必须来自语义 token（`theme-css.test.ts` 会守卫）。
- 深色模式由宿主写入 `:root[data-oc-theme="dark"]` 驱动，宿主未提供该属性时才回退 `prefers-color-scheme`；禁止为单个组件单独写一套深色覆盖。
- 语义色角色：

| 分组 | Token | 用途 |
| --- | --- | --- |
| 表面 | `--gm-bg`、`--gm-elevated`、`--gm-panel-bg`、`--gm-panel-strong-bg`、`--gm-muted-surface`、`--gm-field-bg` | 画布、控件、侧栏、输入框分层 |
| 文字 | `--gm-fg`、`--gm-elevated-fg`、`--gm-muted`、`--gm-subtle`、`--gm-faint` | 正文 → 次要 → 元信息；关键信息不得用 `faint` |
| 主色 | `--gm-primary`、`--gm-primary-text`、`--gm-primary-fg`、`--gm-accent-tint`、`--gm-accent-soft` | 选中、当前态、链接、图标着色 |
| 状态 | `--gm-success(-text)`、`--gm-warning(-text)`、`--gm-error(-text)`、`--gm-info(-text)` | 领先/落后、增删行、成功/警告/错误 |
| 交互 | `--gm-hover`、`--gm-selection`、`--gm-active`、`--gm-focus`、`--gm-focus-ring` | 悬停、选中、聚焦 |
| 线条 | `--gm-hairline`、`--gm-hairline-strong`、`--gm-edge`、`--gm-edge-strong` | 分区线与控件描边 |

- 状态不能只靠颜色表达：当前分支同时有 `✓` 图标 + 加粗 + 底色；领先/落后同时有数字 + `↑/↓` 箭头；错误态同时有图标/文案。

---

## 3. 排版与字号

字号一律使用 `--gm-text-*` rem 变量（`1rem` = 宿主正文字号，默认 14px），禁止 `font-size: Npx`。

| Token | 默认值 | 用途 |
| --- | --- | --- |
| `--gm-text-2xs` | 12px | 分组标题、计数、哈希、日期、元信息 |
| `--gm-text-xs` | 12.5px | 次要说明、徽标文字 |
| `--gm-text-label` | 12px | 标签页、视图导航、分组标题等控件文字 |
| `--gm-text-sm` / `--gm-text-base` | 13px | 正文：分支名、提交信息、文件夹标题、菜单、输入框 |
| `--gm-text-lg` | 16px | 对话框标题、首屏标题 |

- 组件规则不直接写 rem 字号，统一消费 `--gm-text-*` 变量；刻度最小为 12px（`--gm-text-2xs`）。1rem 跟随宿主正文字号（默认 14px）缩放。
- 等宽字体 `--gm-mono` 只用于哈希、代码/差异、邮箱、控制台等技术内容。
- 单行标题/分支名/路径超长时使用省略号，不折行；需要完整内容时通过 `title` 或详情区展示。

### 左栏树形层级（固定规则）

| 层级 | 元素 | 字号/字重 | 颜色/状态 |
| --- | --- | --- | --- |
| 分区标题 | 工作树、本地、远程 | 12px / 600、大写、字距 `0.04em`、吸顶 | `muted`，悬停 `fg` |
| 分区计数 | `(15)`、`(56)`、`(6)` | 12px / 400、`tabular-nums` | `subtle`；所有分区共用 `.gm-branch-group-count` |
| 文件夹 / 远程 origin | 本地文件夹、`origin`、远程文件夹 | **13px** / 500 | `muted`，悬停 `fg`；层级靠 28px/48px 缩进与 caret/图标表达 |
| 分支行 | 分支名 | 13px / 400；当前分支 600 | 当前分支 `primary-text` + `✓`；选中态用 `selection` 底 |
| 工作树行 | 首行 caret + 目录名 + main/锁标记；次行分支图标 + 绑定分支 | 首行 13px / 400；次行 12.5px / 400 | 默认展开绑定分支；行首 caret / 整行可点击折叠展开（`role="treeitem"` + `aria-level="2"` + `aria-expanded`，Enter/Space），折叠后隐藏次行；次行 `subtle`，detached 显示短哈希，无分支明确提示；超长省略，完整路径通过 `title` 查看；提供打开入口时 `title` 追加双击提示，bare 行追加不可用原因 |
| 领先/落后徽标 | `3↑`、`2↓` | 12.5px / 700、`tabular-nums` | 领先 `success-text`、落后 `info-text` |

> 注意：分组标题的 `font-weight: 600` 会向子元素继承，计数必须显式 `font-weight: 400` 或复用已有计数 class；文件夹标题与分支项同为 `--gm-text-sm`。

---

## 4. 布局与间距

- 面板骨架（左 → 右）：
  - 侧栏图标栏：44px 宽，纵向图标按钮 30×30。
  - 左栏分支面板：默认 `clamp(220px, 18vw, 300px)`；含项目切换、视图导航（本地更改 / 所有提交）、分支树；可拖动调整宽度（最小 220px，并给中栏与详情栏保留可用宽度），收起时整个左栏与拖动条隐藏。
  - 中栏：提交列表或工作区视图，`flex: 1`、`min-width: 0`，自身滚动。
  - 右栏详情：历史视图默认 `clamp(380px, 35vw, 700px)`（宽屏 `clamp(560px, 40vw, 860px)`），工作区视图 `clamp(360px, 45vw, 900px)`；最小 280px，可拖动且保留中栏最小可用宽度；工作区干净时整栏与拖动条隐藏。
- 拖动条宽 7px，居中 1px hairline，悬停/聚焦变 `--gm-focus`；双击复位；键盘 ←/→ 每次 16px。
- 间距使用 2/4/6/8/10/12 的节奏；列表行高约 28px，导航/页签项 32px，控件高 30px（紧凑 26px）。
- 圆角由 `--gm-radius` 派生：`--gm-control-radius`、`--gm-small-radius`、`--gm-popup-radius`，不写裸数值。
- 滚动区域必须带 `min-width: 0` / `min-height: 0`；各分区独立滚动，工具栏过窄时横向滚动且隐藏滚动条，不挤坏尾部按钮。
- 控制台底栏：左侧命令列宽 `clamp(220px, 28%, 320px)`（顶部固定搜索/仅失败工具条 + 下方列表独立滚动），右侧输出 `flex: 1` 独立滚动、命令头吸顶。
- 响应式：`≥1500px` 历史视图详情栏加宽到 `clamp(560px, 40vw, 860px)`（差异对比优先，提交列表仍保留可读宽度）；`≤1180px` 详情栏收窄到 340px（下限 260px）；`≤1040px` 隐藏作者等次要列，并同步切换到下方窄宽单列布局——保证 `>1040px` 的全屏页面仍保持三栏，`≤1040px` 的侧栏/窄窗不再出现三栏挤压。
- 窄宽侧栏面板（`≤1040px`，含宿主 rail panel 常见 320–700px，以及全屏窗口收缩到 1041–1180 临界区）：改为上下堆叠的单列布局——左侧 44px 图标栏通高；顶部条常驻「项目切换 + 视图导航（本地更改 / 所有提交）+ 当前分支按钮」；中栏（提交列表 / 工作区）在上、详情栏（差异 / 提交详情）在下，各占约一半高度（本地更改视图列表占 `1.15fr`）；横向拖动条隐藏，拖动产生的内联宽度由网格接管。分支树改为从顶部条下方展开的浮层抽屉（高度随内容收缩、最大 `min(60vh, 420px)`，超出由列表内部滚动）；入口有两个且共用同一状态：侧栏图标（`aria-expanded` + `aria-controls="gm-branch-panel-host"`）与顶部条分支按钮（分支图标 + 当前分支名 + 箭头，`aria-expanded` 驱动高亮与箭头旋转；宽屏隐藏），窄宽下即使引用徽标被隐藏也能看到当前分支。窄宽下默认收起，选择分支/视图/工作树、点击下方内容或按 `Esc` 后收起；打开时焦点移入抽屉搜索框，`Esc` 或选择分支收起后若焦点原先在抽屉内则归还给分支入口，点击外部收起不抢焦点；工作区干净时详情栏隐藏且不再保留空行（`gm-content-area--detail-hidden`）。`≤420px` 进一步隐藏提交日期与引用徽标（把宽度留给提交信息），提交工具栏改为两行（搜索框独占一行、筛选与动作按钮同行）避免尾部动作被挤出视野。
- 提交表单窄宽适配：`≤1040px` 压缩表单外边距与字段间距；`≤480px` 把 Description 与 Amend 折叠到「更多选项」按钮（原生 button，`aria-expanded` + `aria-controls`，展开后文案切换为收起选项），默认只保留提交标题与提交/提交并推送按钮，表单高度由约 198px 降到约 90px，避免把上方列表与详情挤没；展开后表单容器限高 `42vh` 且内部可滚动，Description 默认 2 行、最多 6 行（宽屏仍为 3–8 行），按钮等宽铺满操作行，320px 宽下仍可输入标题并提交/取消展开；窄宽折叠规则与组件内 `matchMedia('(max-width: 480px)')` 行数计算保持一致。
- 侧栏面板与全屏页面共用同一份构建产物：manifest 的 `panel.entry` 与 `page.entry` 指向同一个 `dist/panel/index.html`；全屏页面在 `>1040px` 时沿用三栏布局，`≤1040px` 与侧栏面板共用同一套窄宽布局。
- 用 `hidden` 控制的 flex 容器必须补 `[hidden] { display: none; }`，避免 `display: flex` 覆盖浏览器默认样式。

---

## 5. 组件状态规则

- **悬停**：背景 `--gm-hover`；文字可由 `muted` 提亮到 `fg`。
- **选中 / 当前**：选中态优先于当前态；当前分支 `--gm-accent-tint` + 加粗；列表选中 `--gm-selection`。
- **禁用**：`opacity` 约 0.45–0.5 + `cursor: not-allowed`，并通过 `title` / `aria-label` 说明不可用原因；禁用按钮拦截点击。
- **焦点**：鼠标点击不画焦点环；键盘操作必须有 `:focus-visible`（2px `--gm-focus`，默认 `outline-offset: -2px`）。输入框聚焦用描边 + focus ring 表达。
- **图标**：SVG 使用 `currentColor`，尺寸随所在行；装饰性图标加 `aria-hidden="true"`。
- **按钮**：原生 `<button type="button">`；纯图标按钮必须有 `title` 与 `aria-label`；开关/筛选按钮同步 `aria-pressed`，折叠头同步 `aria-expanded`（必要时带 `aria-controls`）。
- **浮层（菜单/弹窗/Toast）**：使用 `--gm-popup-bg` / `--gm-popup-shadow` 的玻璃表面；入场动效只动 `opacity` / `transform`（`gm-popup-in` / `gm-dialog-in`），并在 `prefers-reduced-motion: reduce` 下关闭。
- **空态 / 加载 / 错误**：
  - 空态：居中图标（`--gm-accent-tint` 底）+ 说明 + 可执行入口（如「新建分支」「添加 worktree」）。
  - 加载：首屏用 `role="status"` + `aria-live="polite"` 提示当前步骤（慢启动提示 2.5s、超时重试 20s 且超时区 `role="alert"`）；耗时操作顶部显示细进度条，期间禁用重入；差异/详情加载态用 `role="status"`。
  - 错误：错误色文案 + 重试/复制入口；加载失败不得伪装成空态。提交列表加载失败展示 `.gm-commit-error`（`role="alert"`、`commit.loadListFailed` 文案 + 重试按钮，重试按当前分支/路径过滤重新拉取），无数据时只显示错误条、不显示「暂无提交」空态，刷新/加载更多失败时保留已有列表并在顶部挂错误条；分支加载失败在树顶部展示 `.gm-branch-error`（`role="alert"` + 重试），不显示为空树；工作区刷新失败、差异加载失败、worktree 加载失败同样用 `role="alert"` + 重试入口，空态用 `role="status"`。仓库探测请求失败（网络/服务异常，非服务未授权）不得展示「非 Git 仓库」空态，改为 `.oc-sdk-empty[role="alert"]` 的 `main.probeFailedTitle/Body` 错误文案 + 重试按钮，点击重试重新走首屏加载与仓库探测；仅 `isGitRepository` 明确返回 `false` 才显示 not-repo 空态。

---

## 6. 交互规则

- 分支点击：单击选中并加载该分支提交，同时回到历史视图；`Ctrl/Cmd` 点击累加多选（用于两分支比较）；点击空白清除选中与分支过滤。
- 分支树可访问语义与键盘：`.gm-branch-list` 作为 `role="tree"`（`aria-label="分支与工作树"`、`aria-multiselectable="true"`）；工作树头、本地/远程分区、origin、文件夹与分支行统一为 `role="treeitem"` + `tabindex="0"` + `aria-level`（分区 1、本地文件夹/origin 2、根分支 2、文件夹内分支 3、远程文件夹 3、远程文件夹内分支 4），可折叠项带 `aria-expanded`，分支行带 `aria-selected`，当前分支带 `aria-current`；子项容器为 `role="group"`，纯布局容器 `role="none"`。键盘：↑/↓ 在可见树节点（含工作树行，跳过折叠隐藏项）移动；Home/End 到首/尾；→ 展开折叠项或进入第一个子项；← 折叠或回到父项；Enter/Space 切换折叠或激活分支（复用 click 事件处理，重绘后焦点回到对应分组/分支；窄宽抽屉收起时不把焦点抢回隐藏抽屉）。所有 `role="treeitem"` 必须有 `:focus-visible` 焦点环；右键菜单、双击打开工作树、Ctrl/Cmd 多选等既有行为保持不变。
- 树节点折叠：点击分组/文件夹标题切换展开，不触发空白清除；当前分支首次加载自动展开所在文件夹并滚入视野。工作树行默认展开并显示绑定分支，点击整行/caret 或按 Enter/Space 可单独折叠/展开该行的绑定分支，折叠状态在搜索/刷新后保留。
- 右键是操作入口：分支、提交、文件、worktree 的操作集中在右键菜单；菜单项带 `disabled/danger` 语义，危险操作必须二次确认；禁用项通过 `title` 说明不可用原因。
- 打开工作树本地更改：Worktrees 行右键菜单提供「查看本地更改」，行双击为快捷入口；单次点击 / Enter / Space 仍只折叠展开绑定分支，不触发打开。bare 工作树不可打开：菜单项置灰并给出原因，双击时弹出可见提示。
  - 目标为当前目录：直接切到「本地更改」视图并刷新；目标为其他目录：先探测 Git 工作区有效性，再切换项目并强制落在「本地更改」视图（即使工作区干净也展示干净空态）。预检失败、非仓库或刷新失败显示错误 toast，不静默失败。
  - 切换到非会话目录后沿用既有安全边界：宿主 files 源文件编辑保持禁用，仅保留只读差异查看与仓库内写操作。
- 左侧工具栏：动作按职责分组并画细分隔线；激活态用 `--gm-accent-tint`；不可用时置灰并提示原因。
- 视图切换：有未提交改动默认进「本地更改」，干净仓库进「所有提交」；切换只改显隐，不销毁重建表单状态。
- 异步与竞态：请求前设进行中标志防重入；目录切换等场景用 pending 标记补刷；失败统一走错误提示（toast/dialog），不吞错。
- 合并/拉取冲突（对齐 IDEA）：检测到冲突（含「已有未合并文件」被拦截）时不只弹 toast，必须弹出冲突对话框，列出全部冲突文件并在「本地更改」中可见，提供「放弃合并」（`git merge --abort`，失败留有错误提示）与「稍后处理」两个出口；对话框支持 Escape / 点击遮罩关闭。
- 键盘：`Esc` 关闭浮层/对话框；菜单支持方向键高亮（`gm-menu-active`）；拖动条支持方向键微调；控制台列表支持 ↑/↓/Home/End 切换并同步 `aria-activedescendant`。
- 控制台：命令列表两行展示命令与状态/耗时/退出码；顶部搜索框按命令/目录/输出/状态/退出码实时筛选（显示 `匹配数/总数`，Esc 或清除按钮复位），失败命令提供「仅失败 (n)」开关（`aria-pressed`，无失败时隐藏），无匹配显示空态与「清除筛选」；右侧命令头吸顶，支持复制命令/目录/输出，输出按 stdout/stderr 分区并显示各自行数、等宽自动换行；新日志仅在停留在最新可见项时自动跟随；清空必须二次确认并同时复位筛选，失败保留数据并提示。

---

## 7. 文案与国际化

- 所有界面可见文案（标题、按钮、placeholder、tooltip、空态、toast、错误）必须走 `panel/i18n.ts` 的 `t()`，禁止硬编码；详见 `packages/openchamber/I18N.md`。
- 新增 key 必须补齐全部 12 种语言块；带参数占位符写作 `{name}`；日期格式使用 `getLang()`，不写死 `'zh-CN'`。
- 日志 `console.*` 与代码注释保持中文，不参与翻译。
- 文案原则：动词开头、短句、说明后果；确认框写清「将发生什么」；错误信息写清「原因 + 下一步动作」；不使用内部术语或缩写堆叠。
- 数字/时间：计数使用并排括号 `(N)` 或徽标，等宽数字；相对时间统一走 `time.*`。

---

## 8. 可访问性

- 所有可交互元素可用键盘到达且焦点可见；组件语义与 ARIA 对齐：`role="tree/treeitem/group"`、`role="tablist/tab/tabpanel"`、`aria-selected`、`aria-current`、`aria-expanded`、`aria-pressed`、`aria-label`、`role="separator" + aria-orientation`；加载/空态用 `role="status"`，错误条用 `role="alert"`。
- 响应 `prefers-reduced-motion: reduce`：关闭动画并把过渡时长降到接近 0。
- 文字对比度：元信息使用 `--gm-subtle`（约 4.4:1）；`--gm-faint` 仅用于极次要辅助信息，不承载关键状态。
- 颜色不作为唯一信息通道；图标/文字/字重至少再提供一个冗余信号。

---

## 9. 测试与验收

界面改动提交前至少确认：

1. **CSS 守卫**：`packages/openchamber/panel/__tests__/theme-css.test.ts` 通过——无 hex 颜色、无 px 字号、token 完整、浮层动效与 reduced-motion 保留。
2. **组件样式断言**：测试用 `theme-helpers.ts` 的 `expectThemedClass` / `expectNoHardcodedHex` / `expectOnlyRuntimeInlineStyles`；只断言语义 class 与无硬编码色值，不断言像素。
3. **回归用例**：修复视觉/交互问题后，在对应测试补充断言（如计数复用 `gm-branch-group-count`、文件夹标题字号与分支一致）。
4. **i18n**：新增文案同步 12 种语言并跑 `i18n.test.ts`。
5. **实测**：亮/暗主题、窄宽断点边界与常用宽度（320/380/480/700/960/1000/1040/1041/1100/1722px，重点确认 1040 与 1041 的布局切换）、提交表单折叠/展开、`>1040px` 全屏三栏无回归、长文本省略、`hidden` 显隐、分支树键盘（Tab/↑↓←→/Home/End/Enter/Space/Esc）与焦点可见、加载态/空态/错误态（无仓库、无提交、分支失败、提交加载失败、网络错误、重试恢复）各走一遍；端到端等待用 `waitFor` 条件轮询，不用固定 sleep。

---

## 10. 相关文档

- `docs/git-ide-feature-spec.md`、`docs/git-ux-detail.md`：IntelliJ IDEA 功能与交互对照（历史参考）。
- `docs/spec-coverage.md`：规格覆盖盘点。
- `docs/git-version-compat.md`：最低 Git 2.20.0 兼容性约束。
- `packages/openchamber/I18N.md`：多语言机制与 key 约定。
