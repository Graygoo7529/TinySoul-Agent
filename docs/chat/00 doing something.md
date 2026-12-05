
## WorkSpace
- workspace 资源 pinned 标记，日切不归档；检查归档最长保持时间；
- Job Directory 默认属性 pinned；
- workspace 类型和动作支持，pdf/ppt/word/excel/scv、图片、二进制
- 图片输入使用场景：workspace 图片和 input 图片；input 复制到工作区，旧 user turn 使用图片引用，可通过工作区工具本轮次读取图片内容；当 frame 模型不支持图片时，message stack 不产生异常（不回放 base64）

## Coding
- coding 能力由 execution/workspace/sub-agent domain 构成，workspace 写设计，execution 亲自调研分析，sub-agent 写代码；coding 通过 skill 组合基础能力体现
- 元能力：查看自身编码
- ACP Subagent 和状态呈现
- Subagent 配置和使用
- Subagent ACP 模式
- Subagent 支持 headless 模式（ agy -p "任务"  跑完即退出、JSON 输出）
- Execution 状态呈现
- 后台 bash/terminal 状态和执行情况
- 后台 ACP/MCP 连接和运行中的情况
- subagent 配置
- 进程(jobs)、subagent 监控
- subagent：hint（一种是派遣做事，coding；一种是收集信息，甚至不要做出判断/给出报告，仅仅 hint 窄出，再由自己去调研探索）

## Context
- todo/milestone 跨越会话
- 哪些提示词 user 哪些 system

## Session Map
- 会话语义地图的维护（turn 前/turn 后/turn 中自发）；
- 记忆 add，以及 日常运行中 home 积极地改写和提交，包括临时 script 提交 script 长期 
- 前端 background context 扩展呈现语义地图


## Agent Behavior & Intelligence Interaction
- 新增 core action：发散方案 redirect / scout（research and exploration）—— 灵感启发、思路、建议；提出“战略性方向”；
- 新增 core action：决策、建议；判断“战略性方向”；
- 新增 core action：知识供应；
- 改进 core action：reason、review 反思、修复和建议；
- 新增 core action：中间叙事（运行中回答）
- 检查当前最终回答以外的气泡
- 考虑其它气泡：中间回答、图片、表情包、对于划线 Comment 的回答
- comment 模式（Delta）：划线弹出评论框，评论块出现在下方的输入区；Agent 可以额外对于划线的批注进行回答；权衡：是否引入额外 action 在最终回答以外专门回答（并以额外气泡的形式弹出）；
- core actions 以及 comment 在会话历史和 Session Map 如何呈现？


- 检查 markdown 块渲染，代码块设计为插件形式，允许后续 agent 产生更多代码块类型并进行渲染，类似 obsidian 丰富的 markdown 插件改造的渲染支持；
- Tikzjax 渲染支持，Skill，如何检查语法正确？—— 需要通过专用动作来写这种代码块得到反馈吗？如何反馈渲染效果自检（语法正确是一方面、还有视觉上的效果体验）；tiz 渲染 - skill 配置 - tiz 格式校验和视觉检测；

- by the way 模式：不进入 turn/session；btw 输入位置；
- comment 模式也可与 btw 结合：comment 也可以用于 btw
- 界面优化和添加到对话（grok、kimi)，改进现有界面的复制链接、添加到对话，与右键菜单栏联动；改进记忆界面的知识库搜索可添加到对话；


- 表情包：内置搜索、选择发送追加（类比 comment）；绘制新表情，加入新表情，删除表情，从指定网址下载表情（skill、站点收藏）
- 表情库的理解和检索；
- 表情库的维护和生态；


## Memory/Home Reflection
- memory 节点类型和连接建立的有效性；
- 考虑 memory-note 是否可以删除；
- 检查 memory/home 中的引用（前向/反向）是如何体现和应用的；考虑是否需要 memory 引用结构，还是在文本中写入引用即可（组织和维护、去除过度结构化和程序级 meta 维护）；
- meta 前端展示（typora）；
- 初始 memory 注入（是否需要 turn 级别，还是 memory 级别）；
- 迁移 gpt、kimi 的好的 skills


## Libraries
- library 作为用户接口；libraries 与 agent 自行维护的 memory/home 存在区别，memory/home 只会有纯文本可读的数据（md、py），但 libraries 存在多模态数据类型；应考虑在存入 libraries 时就对存入数据进行解析，例如 pdf 2 md、image 2 description；值得考虑得是，workspace 把图片和文档视为同等存在，但 libraries 可能需要考虑将原始 pdf/image 作为文档的一种附属；因为，例如一篇 pdf 解析出多个图片，或者一个 md 内嵌多个图片，把这些图片同时传入 libraries 参与检索不是好的策略；更进一步的设计时，对 libraries 的文档建立更抽象的文档概念；在试图传入 pdf 时，将其解析为 md、同时将关联的图片嵌入在 md 里，此外对图片进行识别，把图片包含的内容转为可检索的文字也写到 md 里，最终以 md 作为参与这一份文档检索的文本依据；之后，生成并传入这份文档的资源标签/属性/摘要等元信息，打包原始 pdf、md、关联图片）完成上传，而当下载这份文档到工作区时，可以考虑下载这份文档的原始 pdf 或全部已解析内容；

- action：上传至 libraries 和从 libraries 中下载；
- action：从 libraries 中检索；
- 手工上传和 action 上传的一致性（额外的解析、结构维护由谁做）；上传后目录结构的组织和维护（建议时间戳笔记 + 时间戳附件）；是否需要有标签/属性（便于 search，但应当与现有其它类型的 search 一致）；


## MCP & Tools
- MCP 的配置和应用，最新 MCP 协议对齐
- skill over mcp
- Openai-search
- DeepSeek Search
- Kimi Datasource 
- Maths
- Image Gen
- Web-star：给出搜索域名推荐/（kimi）数据库/推荐的核心网站（课程）：如 斯坦福/MIT课程资料或课程笔记/Arxiv；一个”收藏夹“，让 agent 去记忆一些”好用“的网站；优秀的数据站点（去检索或寻找资源和信息）；—— 工具还是 skill 更合适？
- Learning：主动找一些学习内容，优秀的学习网页、知识星球、公众号、博客进行探索、推送、学习

## Browser Use & Comnputer Use
- 对于外部环境的感知能力（桌面精灵自带 or 主对话 core action 载入）
- 后台 browser 状态呈现，（内置）浏览器页面和协调操纵
- Ego lite
- https://github.com/lexmount/moli
- Computer Use
- browser & computer use
- computer-use：agent、框架、监控
  - 框选观测区/控制区
  - 两层循环，内层轻量 react agent 持续观测和行动，输入意图至完成；外层分解输入意图，记录关键页面内容（截图或内容，形式有工作区记录、上下文直接内容）；可中间截图、读取截图信息、理解解析保存页面内容或吸取页面信息到上下文中

## 前端优化
- 右键菜单

## 桌面精灵模式
- 形象设计，bug 修复和进一步改进
- 双击展开对话或悬浮球；
- 单击快速输出（运行中-btw 进度；闲置-问候/自定义 btw 提问）

## 主机部署和迭代优化
- 在主机部署后端，在远程笔记本使用前端
- 数据目录备份指令（增量更新）
- 开发版本快速更新至部署版本
