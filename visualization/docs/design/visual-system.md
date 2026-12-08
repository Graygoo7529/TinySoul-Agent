# 视觉系统设计（Luminous）

## 设计目标

「Luminous · 有光的工作台」：LiveStatus 运行态的流光与呼吸边框是全系统的语言——运行 = 光在流动，域 = 光的颜色，层级 = 光的抬升。

- 四档空间表面极性（方案 5A · 纯黑通透工作台）：主画布底（`--bg`）· 略亮框架侧栏层（`--bg-sidebar`，承载 `NavRail`、`TopBar`、`StatusBar` 及 Workspace/Home/Memory/Settings 侧栏与页头）· 下沉凹槽面（`--bg-sunken`）· 悬浮抬升卡（`--bg-elev`），层级靠明度极性 + 半透微晶 hairline 边框 + 光泽投影表达。
- 深色（纯黑黑曜工作台）为默认主题：主画布采用去藏青偏色的近纯黑 `--bg: #060709`，配深邃通透的烟熏黑晶框架侧栏 `--bg-sidebar: #0a0c10`、超深内凹槽 `--bg-sunken: #030406`、悬浮卡 `--bg-elev: #13151b` 与通透微晶细线 `rgba(255, 255, 255, 0.076)`，形成 `6 → 10 → 19` 的等距黑晶明度阶梯；浅色采用温润宣纸色系（Sonnet Warm Paper，`#faf9f5` 暖象牙主画布、`#f2f0e7` 微暖亚麻框架侧栏、`#ece9de` 下沉层、`#141413` 暖炭墨字与半透暖墨细线 `rgba(28, 27, 24, 0.095)`）。亮暗双主题由 CSS 变量驱动（`.dark` class 切换），所有组件只消费 token，不硬编码色值。
- aurora 强调渐变 + 行动域色系统；语义色（success/warning/danger/info）各配 soft 底。
- 紧凑密度、清晰排版、动效服务于"运行中"语义。

## 颜色 Token

完整定义见 `src/styles/index.css`（`:root` 浅色 / `.dark` 暗色），经 `@theme inline` 映射为 Tailwind 工具类（`bg-bg-elev`、`text-fg-muted`、`border-line`、`bg-accent-soft`、`text-domain-web` 等）。

### 中性底与文字

```css
/* 浅色（暖纸） */  --bg: #faf9f5;  --bg-sidebar: #f2f0e7;  --bg-elev: #ffffff;  --bg-sunken: #ece9de;
/* 暗色（纯黑） */  --bg: #060709;  --bg-sidebar: #0a0c10;  --bg-elev: #13151b;  --bg-sunken: #030406;
--fg / --fg-muted / --fg-faint；分层阅读墨色 --prose-doc-fg / --prose-doc-heading 与 --prose-chat-fg / --prose-chat-heading；半透 --line / --line-strong hairline。
```

### 强调色：aurora 渐变与三级修饰光效

`--accent-grad`（135° 深靛 `#4f46e5` → 蓝 `#2563eb`，无紫、白字对比达标）用于 primary 主操作按钮与发送按钮。镂空微光描边与晶面高光脊按三级职责表达状态与主次：
- **L1 动态流光主入口（`.aurora-sheath` / `.btn-aurora-action` / `.btn-aurora-send`）**：6s 平缓流动的 1px 空心极光边，用于推理强度即时覆盖、顶栏运行中轮次徽章、通用微光月历 `CalendarPopover` 的活动选中格、Workspace 只读态 `编辑` 主入口、全局顶部「整理（`ReflectionDialog`）」面板的 `✦ 开始 Home/Memory 整理` 主提交按钮，以及主对话 `Composer` 与工作区悬浮输入舱的核心发送键帽（`.btn-aurora-send` 未输入/不可发时呈静默内凹暗晶态，可发送就绪时点亮 `.aurora-sheath` 空心极光细边与半透靛紫黑晶高光内核）。
- **L2 交互容器晶面顶脊与静谧细框（`.aurora-sheath-calm` / `.composer-box` / `.slash-menu-card`）**：`Composer` 静置时顶缘嵌有中心渐隐的 1px 极光高光脊，悬停/聚焦时平滑唤醒完整空心流光描边；`luminous` 回答卡片流式时展现流动极光带，落定后收拢为顶脊静态微光金线；Slash 快捷菜单带顶脊微光，选中项及 `NavRail`、分段器、方案生效卡、目录选中行统一使用 `.aurora-sheath-calm`。
- **L3 天顶极光微光场与分界切线（`.studio-stage` / `.header-glint`）**：在不改变近纯黑 `#060709` 基底的前提下，主阅读、工作区、运行态与设置舞台顶部承接极低透明度的靛青极光漫射，文档内页头底边叠入柔和中心微光切线，消除大面积死黑平面的沉闷感（`minimal` 风格自动收敛隐藏）。
LiveStatus 另有 `text-shine` 流光标题与 `live-border` 呼吸边框。品牌实心主按钮配 `--shadow-brand`（顶部内高光 + 靛色晕）。

### 行动域色（domain hues）

与后端行动域一一对应的一致色，各配 `-soft` 底；用于 DomainChip（Badge 色调）、ActionCard 家族图标盒、MessageStackView 分区点：

| 域 | 色（浅色 / 暗色） | token |
|---|---|---|
| core | indigo（= accent） | `--domain-core(-soft)` |
| workspace | blue `#2563eb / #60a5fa` | `--domain-workspace(-soft)` |
| execution | orange `#ea580c / #fb923c` | `--domain-execution(-soft)` |
| web | teal `#0d9488 / #2dd4bf` | `--domain-web(-soft)` |
| home | purple `#9333ea / #c084fc` | `--domain-home(-soft)` |
| memory | pink `#db2777 / #f472b6` | `--domain-memory(-soft)` |
| maintenance | slate | `--domain-maintenance(-soft)` |

Badge 十色调全部经 token：gray/green/red/yellow/blue/accent 用语义变量，purple/teal/orange/pink 映射到 home/web/execution/memory 域色。组件侧经 `domainHueClasses(domain)`（`components/trace/semantic.tsx`）取静态类名。

### 语境段色（Context segment hues）

Context 窗口条、已用构成细条与段预算行由前端 `segmentPresentation` 表统一映射色相与纹理：有对应行动域的 owner 直接复用域色（`home`、`memory`、`workspace`、`jobs`→`execution`、`trace`→`accent`）；归档工作区（`workspace_archive`）复用 `workspace` 色并叠加斜纹纹理；无行动域的段使用独立 `--seg-*` token（`session` 为 teal、`plan` 为 emerald、`connections` 为 amber，固定文本段 `identity/inputs/journal` 共用 `--seg-neutral-1..3` 中性灰阶），保证同槽相邻段色相清晰可辨且中性灰只用于固定文本段。配置视图的固定上限使用 `.ctx-lane-outline` 轮廓块表达“容量上限而非实占”，弹性池份额与实时已用使用 `.ctx-lane-solid` 实色块。

### 语义色

`--danger/--success/--warning/--info` 各配 `--*-soft`；状态语义（成功绿、失败红、超时/警示黄、信息蓝）与域色正交——域色表达"谁在行动"，语义色表达"结果如何"。

## 层级、光泽与玻璃

- **elevation 投影**：`--shadow-card`（e1 卡片：顶部 1px 内高光 + 接触影 + 氛围影）、`--shadow-pop`（e2 弹层/抽屉：内高光 + 大氛围影）、`--shadow-brand`（渐变品牌件：内高光 + accent 色晕）。同级表面只用对应档位的投影，不再混用 shadow-sm。
- **玻璃拟态**：Trace、ModelCall、Context Inspector、SearchPanel 等右侧覆盖层使用 `.glass-panel`（88% `--bg-sidebar` 底 + 20px blur + 1.25 饱和），在近纯黑主画布之上形成清晰的磨砂建筑层景深；浮层菜单（如 Slash 快捷菜单、宿主菜单）使用 `.glass-elev`。
- **暗色辉光**：运行中的 LiveStatus 卡在暗色主题下有低透明度 accent 辉光（`.dark .live-border` box-shadow）。
- **z-index 刻度**：`--z-overlay(40) < --z-drawer(50) < --z-toast(60) < --z-subdrawer(70)`，组件经 `z-(--z-*)` 消费，不硬编码数字。
- **统一焦点环**：`--focus-ring`（3px accent-soft），Composer 用 `focus-within:shadow-(--focus-ring)`，文本输入统一 `focus-ring` 类。

## 排版

- **双层字体分离**：
  - 界面字体（`--font-sans`，默认 `Noto Serif SC` 思源宋体开源可变字体并随附 SIL OFL 1.1 许可证，支持切换 `Inter Variable` / `system` / `serif`；界面固定 1.5 行高，衬线界面态自动采用 `445` 字重稳固小字号笔画）：承载导航栏、按钮、表单、徽章与紧凑轨迹面板（`.md-compact`）。
  - 文档与对话字体（`--font-prose`，默认 `Noto Serif SC`，支持 `inherit` / `inter` / `system` / `serif`）：承载对话气泡（`.bubble-user`）、最终回答卡片（`.answer-card .md-body`）及工作区 / Home / Memory 文档阅读与即时预览编辑器（`.md-editor`），默认基准字号 `15px`（衬线正文采用 `438` 字重稳固横画），独立消费正文行距（`--prose-line-height`，默认 `1.7`）与段落间距（`--prose-paragraph-gap`，默认 `0.75em`）。暗色模式下采用护眼阅读色带并将行内 `strong` 与章节标题解耦：文档正文 `#d1d6df`（行内加粗 `--prose-doc-strong: #dadee6`、标题 `#e4e8ef`），对话回答正文 `#cfd5de`（行内加粗 `--prose-chat-strong: #d8dee7`、标题 `#e6eaf1`、用户气泡 `#d1d6ec`）；行内 `strong` 使用温润半粗字重（衬线 `545` / 无衬线 `560`，标题衬线 `605`），避免光渗下的双重高亮突兀感，UI 控件短标签保持 `--fg` 高清晰度。
- 等宽（`--font-mono`）：`JetBrains Mono Variable` → Cascadia Code / Consolas 回退（代码、link、ID、token 计数）；代码块字号（`--code-font-size`，默认 `13px`，可调范围 `11–18px`）独立驱动文档代码块、富块源码视图、`json` 结构树、即时预览编辑器代码块及工作区源码视图。
- 数字场景（计时器、统计、token 计数）启用 `tabular-nums` 防止跳动。
- 层级：15 正文 → 13 导航/按钮 → 12 辅助 → 11/10 时间戳与角标。

## 圆角 / 间距

- 圆角递进：按钮/徽章 6px（rounded-md）→ 输入/折叠块/行 8px（rounded-lg）→ 卡片/弹窗 12px（rounded-xl）→ 聊天气泡 16px（rounded-2xl，用户去右上、Agent 去左上）。
- 卡片内边距 16px；步骤栈/列表间距 4–6px。

## 模块化三大表面插槽体系（Composable Surface Slots）

项目共享界面设置（`PresentationService` → `presentation/configs/interface.toml`）将界面外观拆分为正交、可自由组装的三大物理表面插槽，分别映射至根节点属性 `<html data-ui-style>`、`<html data-backdrop>` + `<html data-backdrop-motion>` 与 `<html data-chrome-style>`：

- **插槽 ① · 对话卡片与气泡（`component_style`）**：
  - **`luminous` · 温润光泽（默认）**：磨砂高光气泡；强化镜面顶缘高光（Specular Rim）与漫反射阴影；流式阶段直接在 `14px` 悬浮卡面上显现正文，配顶部流动极光细带与靛蓝光束光标，结算时柔光收拢定格为带 1px 静态极光金线顶脊的通透文档卡（极光凝结）。
  - **`etched` · 科技蚀刻**：微晶描边气泡；流式阶段为暗色石墨终端机窗 + 青色准星角标 + 荧光绿块状光标 + 扫描刷新带，结算时蚀刻头自上而下擦除，凝结为 `6px` 圆角的微内凹铭牌（四角荧光绿 L 准星 + 柔和内框线）。
  - **`minimal` · 极简阅读**：低饱和素雅气泡，移除多层阴影与光晕；回答区域采用无外框正文流，仅以左侧 `2px` 渐隐导引细线承托，流式阶段以 `1.5px` 主题色细竖线光标直接落墨，代码块与表格保留清爽 `1px` 线框（纸面落墨）。
- **插槽 ② · 全站舞台画布（`backdrop`）与画布动感（`backdrop_motion`）**：
  - 统一驱动全高对话舞台 `.chat-stage-shell`（消除底部横断分割条，让居中毛玻璃 `.composer-box` 悬浮于连续完整的星辰/极光/网格画布之上，滚动区底缘经 `.chat-scroll-fade` 柔和消融）以及 Workspace、Home、Memory、Runtime、Settings 的主内容舞台 `.studio-stage`（文档滚动区施加边缘羽化的曜石护眼阅读柔幕，源码行号侧采用左锚定遮罩确保行号与正文零噪点、右侧留白自然透景）；`AppShell` `<main>` 顶缘（紧贴 `TopBar` 下沿）跨全站六大视图常驻 `1px` 晶面分割线 `.chat-stage-crest`（`[data-app-crest]`），当活跃 User Turn 或 Home/Memory Reflection Turn 正在执行（未处于等待用户回复或预算暂停）时呈现 `7.5s` 超慢速极光漫流。
  - 四档画布：`starfield`（默认，深空星云暗带 + 互质非周期多星等矢量微星与四角星芒，浅色自动切换暖纸晴昼星图）、`aurora`（天顶双色极光帷幕 + 细微星尘）、`blueprint`（24px/120px 双级工程坐标网格 + 校准准星 + 冷青顶晕）、`plain`（纯净真黑/暖纸）。
  - 三档纯 GPU 合成层动感 `backdrop_motion`（`off` / `subtle` 默认 / `vivid`，经 `.stage-fx-host` 的 `.stage-fx-a / b / c / d` 纯 `translate3d` 与 `opacity` 合成动画驱动，`reduced_motion` 或 `plain` 时自动静止）：`starfield` 将中亮星拆入四组互质平铺星层（`1093×829`、`887×643`、`733×577`、`947×709`），按两组互质周期（`11.6s` 与 `16.6s`）的 `180°` 反相互补恒光通量呼吸曲线配斜向微视差漂移运行——单层星群谷值下探至 `0.04–0.05` 隐入夜空再柔和复亮至 `0.95–1.0`，而互补对总星光在任意时刻恒定守恒，既保证非周期群星交替明灭又彻底消除拍频全灭空窗；`blueprint` 呈现校准准星缓移与冷青光子扫描波；`aurora` 呈现极光帷幕轻柔舒展。
- **插槽 ③ · 侧栏与顶栏外框（`chrome_style`）**：
  - 统一驱动全站左端 `NavRail`（`.chrome-rail`）、顶部 `TopBar`（`.chrome-header` / `.chrome-header-float`）、底部状态栏与设置操作栏（`.chrome-bar`），以及各工作台的左侧栏（`.chrome-sidebar`）和页头栏（`.chrome-header`）；动效与主画布插槽正交解耦，仅随 `backdrop_motion` 与 `reduced_motion` 联动。
  - 四档外框：`starfield`（默认，星雾磨砂——去除中段灰雾遮罩，以 `#0a0c10` 烟熏黑晶基底配顶底边缘极光折射、`1px` 内侧晶面高光脊，并在 `.chrome-sidebar`、`.chrome-rail`、`.chrome-header` 与 `.chrome-header-float` 独立层叠上下文内以宽跨度互质瓦片 `613×479` / `587×463` 承载约为主画布 `78%` 密度的微星层与 `180°` 反相恒光通量明灭曲线，使深邃半透的黑晶外框透出清澈从容的漂移明灭银星，层次通透内敛、不喧宾夺主）、`aurora`（极光琉璃，平滑双色柔晕无星粒）、`blueprint`（精密蚀刻，16px 微缩仪器格与青色校准顶晕）、`plain`（纯净暗曜）。

### 通用组件细节

- **NavRail**：顶部悬浮无外框灵动角色 `<TinySoulBot mode="mascot" />`（圆润外壳嵌套电子眼屏、水灵双圆角胶囊眼与头顶四芒灵魂星点，随空闲轻眨、思考巡视、执行聚光、等待歪头、离线小憩切换神情，悬停微倾回应、点击轮换纯表情彩蛋）；导航列采用纤巧镂空线性图标（`strokeWidth={1.65}`），激活 tab 使用通透浮起底配 `.aurora-sheath-calm` 1px 静谧极光微光细框（`minimal` 风格自动降级为单色细线）；跨页点击进入 `Workspace`、`Home`、`Memory` 三大二分知识工作台时侧栏默认展开（若从侧栏已收起的工作台切入新工作台，触发 `0 → w-68` 连贯滑出过渡；若从已展开工作台切入另一已展开工作台，保持 `272px` 分割线稳定不动并施加 `.animate-studio-enter` 轻柔透明度微融），在已激活的工作台页再次点击 `NavRail` 同一图标即可连贯收起或展开该页左侧栏（无右侧舞台额外展开按钮）；左下角在亮暗切换与系统设置上方设「宿主与连接」图标入口，点击向右上方展开毛玻璃浮层展示连接地址、重启后端（二次确认）与退出登录。
- **按钮与分段器**：primary（aurora 渐变底白字）/ secondary / ghost / danger / outline 五变体，xs/sm/md 三档高度；核心发送按键采用 `.btn-aurora-send`（禁用态静默内凹暗晶，就绪态 `.aurora-sheath` 流光描边 + 半透靛紫高光内核，运行中空输入停止键协调为半透绯晶细边键帽）；分段切换（`SegmentedControl` 与 `Tabs`）统一使用带 `.aurora-sheath-calm` 微光细框的激活滑块；`EmptyState` 图标统一承载于 `44×44` 通透微晶圆角底座。
- **三级状态签（`StatusPill` / `PresetMatchBadge` / `Badge`）**：常态就绪、可写、已配置、已启用与连通状态使用圆角细线微点胶囊 `StatusPill`（干净通透底配 `5px` 语义微点或语义图标）；运行方案主匹配使用纯极光四芒星胶囊 `PresetMatchBadge`（`✦ 当前生效`）；领域与计数铭牌使用极淡透明色底配 `1px` 同色系内描边的 `Badge`；模型族与提供方标识使用明暗独立调校的极光宝石光谱（`prismForId`）。
- **Composer**：e1 抬升输入卡（shadow-card），focus-within 时 accent 边框 + 统一焦点环；提示符 `>` 随组件风格呈现终端绿光、靛蓝微光或克制单色；左下留作输入提示与附件扩展区，右下按 `2 + 2` 竖线分组排列运行方案轻胶囊、恒宽推理强度按钮（覆盖态 `.aurora-sheath` 流光细边）、会话语境 SVG 占用环（共用 `.aurora-sheath-calm` / `.aurora-sheath-hover` 细边）与 `.btn-aurora-send` 流光发送/半透绯晶停止键帽。
- **会话大纲（`ChatOutlineRail`）**：对话容器右缘有界刻度轨（最多 10 条横线刻度 + 顶槽历史入口 + 底槽回最新 + 左浮问答双段预览卡），随 `data-ui-style` 自适应切换直角仪器微刻线（`etched`）、圆润柔光胶囊与镜面高光卡（`luminous`）或素墨细横线与无影纸卡（`minimal`）。
- **开关原语（`Switch`）、通用微光月历（`CalendarPopover`）与可收展纯净二分知识工作台几何**：全站布尔开关（ACP、MCP、键值对、草稿字段、模型参数与界面偏好）统一消费 `components/ui/Switch.tsx`（像素级固定 `40×22px` 轨道 + `left-[2px] top-[2px] 18×18px` 滑块，不受密度系数挤压偏移）；日期选择在 Workspace、Memory 与全局 `ReflectionDialog` 中统一复用无彩色圆点的 `components/ui/CalendarPopover.tsx`（侧栏 `variant="icon"` 始终维持 `28×28px` 纯图标方钮，切至历史归档只读日仅切换温润琥珀金高亮态而不横向展开日期文字；弹出 `.glass-elev` 黑晶磨砂月历浮层 + `.aurora-sheath-calm` 微光外框，支持跨月 `/v2/days?before=` 懒加载，纯以静默暗字、微晶抬升亮格、今日 `1px` 主题暗环内框、活动选中格动态极光流光细边与归档只读选中格琥珀微光细边表达四级日期状态）；全局认知整理统一收归 `TopBar` 的 `整理`（`Sparkles` 图标，在 Memory 页打开时自动聚焦 `Memory 整理`），面板内采用弹簧滑块双模式切换（`SegmentedControl` 配 `{count} 项` / `{count} 天` 简洁计数徽章）、无冗余前缀图标的等高单行同构范围槽（Memory 采用紧凑横向推荐日期胶囊与同行 `CalendarPopover` `variant="pill"` 并配 `motion` 交叉淡入过渡，消除切换跳变）及 `.aurora-sheath .btn-aurora-action` 流光主提交按钮；Workspace、Home 与 Memory 均去除跨全宽次级顶栏与侧栏常驻筛选框，统一采用紧贴全站顶缘流光分割线的「左 `272px`（`w-68`）可收展侧栏（`CollapsibleStudioSidebar` 外层宽度裁剪过渡 + 内层定宽微视差滑移，过渡零文字重排并完整保留目录状态与星图角度）+ 右主舞台」纯净二分架构，侧栏顶行分段器统一配备 `11.5px` 纤细线性图标并与右侧文档单行抬头（`min-h-10 py-0.5`）严格保持 `40px` 单像素水平分割基准线对齐、共享一键复制 `ref` 引用与宽适书页阅读留白 `.doc-reading-scroll`（`padding: 28px clamp(36px, 5vw, 60px)`、`max-w-[78ch]`）：
  - **Workspace**：侧栏顶行按 `[ListTree 大纲 | FolderTree 文件 | Trash2 回收站]` 排列（初始默认激活 `文件`）并配纯图标 `CalendarPopover` 入口，`文件` 视图次行排布 `[新建文件 | 新建文件夹 | 上传 | 检索]` 微型图标栏，悬停 Markdown 文件行时在侧栏右缘外经 Portal 浮现 `.glass-elev .aurora-sheath-calm` 首个 `# H1` 一级标题微光浮签（优先读取实时草稿与 `mtime_ns` 版本缓存，未加载文件经防抖只读 `max_chars=2048` 有界轻读）；`大纲` 视图（`WorkspaceOutlinePanel`）直接消费当前文档或编辑草稿的内存投影，提供跳过代码块的 Markdown `H1–H6` 层级树（标题 `#slug` 与后端 `disclosure.py` 严格一致，贯通阅读态、TipTap 即时编辑态、预览态、源码行号态跳转及 `#标题` 引用路由自动定位）与 `.py / .ts / .rs / .go / .toml / .json` 轻量符号树、Scroll-Spy 章节跟随高亮及一键复制片段引用；右侧只读态突出流光 `编辑` 主入口并精简冗余源码按钮（编辑态保留 `[编辑 | 预览 | 源码]` 三态切换），Markdown 即时编辑器（`.md-editor`）支持 `/` 四项毛玻璃快捷菜单、单层磨砂语法着色代码块与实时 KaTeX `$$` 公式卡片；右侧舞台右下角承载多步伴读与流光速记组件 `WorkspaceCompanionDock`（`SearchPanel` 打开时自动退避，无贴边侧签与冗余 `×` 按钮，点击外部或按 `Esc` 收拢，静置态与展开功能栏通过共享 `layoutId` 连续弹性形变过渡：静置态默认为 `right-2.5 bottom-2` 的 `36×36px` SVG 极光阅读进度环 **星环功能球**，可在展开后的 `.glass-elev .aurora-sheath-calm` 功能图标胶囊栏 `[实时字数/行数 | ✦ 随手对话 | 文档大纲 | 回到顶部 ↑ | 形态切换]` 中一键切换并直接变形收拢为零间隙贴合右下交界角 `right-0 bottom-0` 的 `22px` 无流光 **静默微晶角签**；再次展开 **`.aurora-sheath` 流光悬浮输入舱** 配备 `.btn-aurora-send` 流光发送键，空闲态支持直接发送到主对话并在发送后无 Toast 丝滑收拢回静置态，亦可通过 `移交主对话 ↗` 将内容追加拼接至主对话 `Composer` 并跳转聚焦）。
  - **Home**：常驻侧栏顶行左侧以 `[Layers 生效中 | House 基线 | GitCompareArrows 变更]`（无计数后缀、无大纲项）直映运行时生效层、长期接受基线与待审 overlay 差异，右侧放置 `检索` 图标按钮。
  - **Memory**：侧栏顶行左侧以 `[Clock 近期记忆 | Library 记忆库]` 两栏切换，右侧在 `近期记忆` 下展示 `[日历 | 检索]`、在 `记忆库` 下展示 `[类型筛选浮层 | 检索]`（激活单类型筛选时收敛为对应几何图标微光胶囊）；`近期脉络` 去除彩色圆点，统一由线性图标与 `YYYY-MM-DD` 日期序列引导置顶今日 `Memory.md` 与近期已沉淀 `Daily` 日志（未整理归档日自动回退归档 `Memory.md`，已整理日支持与原始 `Memory.md` 一键互切），下方汇聚近期直接关联/更新的活跃结构化知识；五类持久记忆采用去亮粉的低饱和星雾宝石色板与纤细几何图标（`daily` `BookMarked` 暖砂金、`entity` `Box` 冷雾冰蓝、`concept` `Compass` 星云堇紫、`fact` `CheckCircle2` 温润玉绿、`note` `Feather` 银雾石板）；侧栏底部以无界渐隐微光切线融合常驻 **深空针尖三维记忆星图（`MemoryStarMap`）**（所有连线严格来自真实 `memory:*` 引用边，省去画布内常驻文本标签与机械轨道环，以微缩针尖星核、焦点十字四芒衍射星针、纤细半透星轨光丝与随天球同步旋转的三维视差深空微星尘营造浩瀚星空感，切换记忆文档时执行 `680ms` 球面大圆旋转聚焦，悬停浮现毛玻璃星名微签，支持一键铺满右侧主舞台进入可拖拽旋转缩放的全画幅星图模式）。
- **JSON 树（`JsonTree` / `JsonBlock`）**：配色直接对齐沉稳化的 Muted Mist 语法色板（`--jt-key` / `--jt-string` / `--jt-number` / `--jt-boolean` / `--jt-punct`），每行预留等宽折叠槽位 `.jt-gutter` 使同级可展开节点与普通键值节点严格垂直对齐，嵌套层级在父节点箭头正下方绘制 hairline 导轨线（`.jt-children`）；独立诊断面板默认采用无顶光沉稳底板（`framed={true}`），Markdown `json` 块内无外框无缝嵌入（`framed={false}`）并共享 `--code-font-size`、`1.65` 行高及嵌套结构一键「全部折叠 / 全部展开」与源码切换。
- **引述块**（intent/reasoning/thinking 呈现）：accent 左边线 + 浅底色（`border-l-2 border-accent/40 bg-bg-sunken/60`），避免大面积 accent 色块并置；`md-calm` 将 Markdown 加粗降为 500，思考文本可读不喧闹。
- **终端块**（stdout/stderr/命令）：无顶光沉稳黑曜磨砂底（`rgba(10, 12, 16, 0.88)` + 低调细描边 + 雾铅灰字 `#b6bfcc`），stderr 红、命令行蓝——双主题下保持一致的可读性；exit 0 用 success token。
- **Markdown、语法高亮与沉稳磨砂代码块**（`.md-body`）：正文与标题“上松下紧”间距统一由 `--prose-paragraph-gap` 驱动，普通行内 `:not(pre) > code:not(.ref-chip-link)` 采用暖灰/暗曜底配微敛淡靛字（暗色 `#a5b0e2`），可路由协议引用（`workspace:`、`memory:`、`home:`、`session:`、`turn:trace`）渲染为带微晶细边的可交互引用胶囊 `.ref-chip-link`（常态温润银靛字 `#b5c0e6` / `#433f87`，悬停浮现 1px 空心极光细边与微光晕）；表格/引用/任务列表齐全；普通与常见编程语言代码块（Python、TS/JS、Rust、Go、C/C++、Java、Shell/PowerShell、JSON、TOML、YAML、SQL、HTML/CSS、Markdown、Diff、LaTeX 等）经本地 `highlight.js` 同步渲染低饱和「星雾（Muted Mist）」双主题语法色板，基础代码字色使用沉稳雾铅灰（暗色 `#b8bfc9` / 浅色 `#35332f`），字号由 `--code-font-size`（默认 `13px`）统一控制；普通/高亮代码块、`json` 树、`math` 公式、`mermaid` 图表及源码切换态（`.md-code-wrap` 与 `.cb-frame`）共用完全一致的 `1.45×` 段落外边距、`18px` 左内边距、无顶部光泽渐变的均匀沉稳磨砂底板与无底边分割线轻语顶栏（`.md-code-head` / `.cb-frame-header`），随 `luminous` / `etched` / `minimal` 三套风格自然适配；TikZ 矢量图在暗色主题下衬以 `.dark .cb-tikz` 暖白微晶内画板以保证黑墨线条与彩色标注的完整对比度；数学经 remark-math + KaTeX 排版（`$行内$` / `$$块级$$` / `\(...\)`，KaTeX 字体随包体分发）。变体：`.md-calm` 柔化加粗为 500；`.md-inline` 单行预览（思考面板折叠态——块元素与代码块行内化、隐藏代码顶栏、字重压平、链接惰性、数学行内尺寸且正立、省略号截断；整行 11.5px/380 细体微斜 oblique 8° + fg-faint，左端 12px 留白）；`.thinking-md` 展开态思考排版（与预览同字号同风格，fg-muted 更易读，加粗 500、斜体记号正立、公式正立）。

## 动效

- `fade-in`（0.18s）用于弹层与消息进入；`slide-in-right`（0.22s）用于抽屉；drawer 用 0.24s cubic-bezier 推入。
- 运行态统一 `pulse-dot` / `spin-slow`；LiveStatus 专属 `text-shine`（2.6s 流光）、`live-border`（2.8s 呼吸）、`answer-in`（0.5s 浮现）、`xfade`（0.28/0.36s 交叉淡入淡出 + 0.36s 高度收放，`Crossfade` 承载抬头交换）、`grow-in`（0.45s 高度展开，grid 0fr→1fr，reduced-motion 下直落终态）；步骤滚动、思考行浮现、最终回答打字机（`useTypewriter`，时长按长度缩放约 0.5–2s）与就地更新由 **motion 库**驱动（height auto tween、`AnimatePresence` 退出/坍缩、reduced-motion 经 `useReducedMotion` 直落终态），节拍时间线详见 chat.md；思考面板 `.thinking-slate`（固定一行，Expand 平滑释放）与步骤视口 `.steps-viewport`（16rem 固定最大高度 + 溢出闩锁 + 底边 2.5rem 渐变消融）配合 `ChatView` 顶部停泊跟随（`TOP_ANCHOR`）共同稳定卡片呼吸边框；陈述层（抬头与思考）经 1500ms 原子节拍合并并发爆发（`useThrottledValue`），步骤轨迹监听未节流 feed、经放行游标按自身节奏逐条入栈（陈述层 thinking 前进时 drain 队列至该思考条目为止，积压 ≥10 条时放出最旧 6 条）；activity 条目携带稳定 `seq` 与源事件时间戳，全量重建不重挂载、时间不漂移。
- LlmTaskDrawer 弹出用 `sub-drawer-in`（0.22s slide+settle）。
- 交互反馈只用 `transition-colors`，不用 spring/scale；无限动效全部服务"运行中"语义。
- `prefers-reduced-motion` 下禁用流光/呼吸/浮动类动效。
