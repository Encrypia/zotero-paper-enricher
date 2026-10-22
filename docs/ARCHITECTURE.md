# 项目目录与边界

本文件为设计约定；具体字段签名由任务 01 在检查旧源码后形成 contracts v1。

```text
Zotero-paper-enricher/
  AGENTS.md
  README.md
  todolist/                 # 每个对话的独立任务单
  legacy/0.1.2/             # 01 提取的旧版本只读快照
  src/
    contracts/              # 公共类型和服务接口，仅 01 管理
    core/                   # 生命周期、任务队列、事件与限速，仅 01 管理
    app/                    # 组装、注册、Zotero 入口，仅 12 管理
    modules/
      storage/              # 唯一的业务持久化与 Zotero 写入层
      abstract/             # 原文摘要候选
      fulltext/             # 全文获取与有定位的文本抽取
      citations/            # 有方向的引文网络与来源计数
      metrics/              # 期刊指标、年份、学科及体系
      ai/                   # AI 服务适配、凭据、用量与缓存
      notes/                # 有证据的 AI 简记
      keywords/             # 关键词归一与结构化检索
      recommendations/      # 候选生成、可复现排序和推荐说明
    ui/                     # 面板与侧栏，通过公共服务调用
  types/                    # Zotero 类型补充，仅 01
  tests/
    core/
    modules/<module>/
    ui/
    integration/
  scripts/                  # 构建和发布，仅 12；初始由 01 建立
  docs/release/             # 验证、安装与回退说明
  work/                     # 本地临时材料，不作为交付源码
  dist/                     # 构建产物，不能提交密钥
```

## 模块接口原则

每个业务模块对外入口为自身 index.ts；可按需要建立 service.ts、providers/、adapters/、schemas/ 等目录，但不要求空造所有文件。接口依赖 src/contracts，运行时服务通过注入获得；禁止直接导入其他模块内部实现。

建议公共服务能力如下，名称仅作为 01 的设计输入：

| 服务 | 输入与输出职责 |
| --- | --- |
| Identity/Storage | 标识解析、读模型、候选校验、写入、历史、迁移 |
| Abstract | 条目身份和可用材料 → 原文摘要候选与证据 |
| Fulltext | 身份和附件状态 → 全文候选；附件 → 带定位文本 |
| Citations | 身份、方向、分页预算 → 图节点/边与来源覆盖 |
| Metrics | 期刊身份和年份 → 分体系指标记录 |
| AI | 任务、材料、结构要求和预算 → 经校验生成结果与用量 |
| Notes | 文本/摘要及证据 → 简记候选 |
| Keywords | 文本及证据 → 结构化索引；查询 → 可追溯命中 |
| Recommendations | 收藏夹快照、图和索引 → 排序候选与理由事实 |

所有异步服务接收取消信号和任务上下文。错误、时间、来源、版本和不完整状态由公共契约表达。模块不得各建一套不兼容的身份、队列或存储。

## 数据边界

- 摘要写 abstractNote；AI 简记、译文与原文摘要分离。
- 附件由 Zotero 管理；独立指标和引文图不写 libraryCatalog/callNumber。
- 写入集中到 storage；网络供应商适配留在所属模块。AI 请求集中到 ai。
- AI 凭据由 ai 安全管理，业务存储仅保存配置引用；日志与导出脱敏。
- citations 输出 citing → cited 有向边；计数保留数据源，不跨源相加。
- recommendations 默认排除当前收藏夹已收录文献；“草稿未引用”必须另有草稿引用输入。
- 独立本地索引不自动获得 Zotero 同步能力；首版设计导入导出，后续再实现可验证同步方案。

## 集成过程

业务模块先用 contracts 的 mock 独立实现，在 HANDOFF.md 记录依赖与变更请求。12 统一接线；若发现公共契约不够，由 01 修订契约，再由受影响模块跟进。不能以跨目录临时补丁代替接口协调。

