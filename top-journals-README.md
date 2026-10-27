# 期刊重点名单数据说明

生成及刊号核验日期：2026-10-24。本次仅更新独立名单数据，尚未接入插件，未修改真实 Zotero 文库。

## 文件与覆盖范围

| 文件 | 标准 | 记录数 | 已有 ISSN-L |
| --- | --- | ---: | ---: |
| [top-journals-nature-index-2026.json](top-journals-nature-index-2026.json) | Nature Index 2026 官网快照 | 177 | 168 |
| [top-journals-ccf-a-2026.json](top-journals-ccf-a-2026.json) | CCF 2026 A 类期刊 | 37 | 37 |
| [top-journals-utd24.json](top-journals-utd24.json) | UTD24 | 24 | 23 |
| [top-journals-ft50-2026.json](top-journals-ft50-2026.json) | FT50 2026 调整版 | 50 | 50 |
| [top-journals-cas-2025.json](top-journals-cas-2025.json) | 中科院 2025 TOP 高校公开表核对版 | 1,789 | 1,734 |

五份名单共 2,077 条“标准—期刊”归属记录，全部已有至少一个核验过的 ISSN；2,012 条有明确 ISSN-L，剩余 65 条保持 null。跨标准重复保留，不代表 2,077 本不同期刊。

- [top-journals.csv](top-journals.csv)：UTF-8 BOM 合并查看表，共 2,077 行。
- [top-journals-index.json](top-journals-index.json)：活动名单索引、状态、计数、SHA-256 和匹配原则。
- [top-journals-ISSN-review.json](top-journals-ISSN-review.json)：覆盖率、冲突处理、被排除刊号、证据批次及更新前备份位置。
- [top-journals-cas-2025.template.json](top-journals-cas-2025.template.json)：已标为 superseded 的空模板，指向新名单；不在活动索引中。

## 中科院 TOP 完整性范围

西北农林科技大学公开的 2025 年分区 Excel 含 21,772 刊，按显式字段“是否TOP期刊=是”筛出全部 1,789 刊，其中 1 区 1,451 刊、2 区 338 刊。未按分区推测 TOP。

与 ShowJCR 2025 详细 CSV、cas-journal-search 公开 JSON 对照，三份表的 TOP 刊名集合差异为 0。参考表可能同源，因此完整性仅指所取得的高校公开总表，不能等同于已独立核验官方最终数据库。原始来源和哈希保存在 source 中。

## 其他名单的核验范围

Nature Index 官网列出 178 个出版物，排除 1 个会议录后保留 177 个期刊名称，其中包含 1 个历史刊名。Monthly Notices of the Royal Astronomical Society: Letters 于 2026 年 1 月合并，保留 historical_listed_title 和 validThrough=2025-12-31。文章类型限制见 articleEligibility，期刊命中不代表单篇论文被收录。

CCF 来自 CCF 编写的 2026 目录 PDF，由上海大学研究实验室公开镜像提供，未验证官网最后一次勘误与镜像完全一致。UTD24 来自官网当前名单，无独立年度版本，editionYear 为 null。FT50 来自牛津大学图书馆公开转载；FT 原文需订阅，本次未直接核实订阅内名单。

## 刊号核验与匹配

每刊保留 title、aliases、issns、issnL、identityVerification、membership、sourceUrl、identityEvidence 等字段。以来源候选刊号定位 OpenAlex/Crossref 元数据并核对刊名；冲突条目另查出版社、ISSN 注册记录等。identityEvidence 记录方法、来源和日期。校验码通过本身不等于身份已确认，ISSN-L 也不是电子版刊号，不由第一个 ISSN 推算。

仅将 issns/issnL 用于当前身份匹配；candidateIdentitySource 为候选审计，historicalIdentifiers 为历史刊号，不得用于当前身份的直接匹配。名称回退只做有证据的严格规范化匹配，不用模糊包含。身份不确定、未命中或版本不适用时返回 unknown；有冲突时不自动选择。

已纠正 FT50 转载中的 Journal of Accountancy and Economics 为 Journal of Accounting and Economics，保留 sourceTitle 和修正证据。IEEE Transactions on Networking、Annals of the American Thoracic Society 及 Mining 期刊的前身刊号与当前身份分开；Methods in Ecology and Evolution 被抑制的 2041-2096 不用于匹配。Engineered Science 来源中校验失败的 2576-989X 已排除。

Nature Index、CCF A、UTD24、FT50、中科院 TOP 是不同体系，必须保留标准和版本，不得合并为无标准的 isTop=true，不得用 Q1 或 1 区推算 TOP。年度等级不能直接回填全部历史年份，期刊名单不能推断单篇论文质量。

## 来源

- Nature Index：[官方 FAQ](https://www.nature.com/nature-index/faq#journals)。
- CCF：[官网](https://www.ccf.org.cn/Academic_Evaluation/By_category/)、[2026 目录 PDF 镜像](https://scdm-shu.github.io/ccf/2026-CCF-Ranking.pdf)。
- UTD24：[官方研究排名网站](https://jsom.utdallas.edu/the-utd-top-100-business-school-research-rankings/)。
- FT50：[牛津大学图书馆转载](https://libguides.bodleian.ox.ac.uk/ft-top50)、[FT 原文（需订阅）](https://www.ft.com/content/3405a512-5cbb-11e1-8f1f-00144feabdc0)。
- 中科院 2025：[高校发布页面](https://ylxy.nwafu.edu.cn/tzgg/8192f9eaa0af46fe9015a5050ccc0fdc.htm)、[Excel 原件](https://ylxy.nwafu.edu.cn/docs/2026-10/a5ebc6d7a914485e89d9edd5f5b6d6e7.xls)；两份参考表 URL 和哈希见 source.crossChecks。
- 刊号：[OpenAlex](https://help.openalex.org/data/sources/attributes/)、[Crossref](https://api.crossref.org/journals)、[ISSN Portal](https://portal.issn.org/)；出版社等逐刊证据见 identityEvidence。

临时下载、缓存和生成脚本位于 work/top-journals-sources，更新前备份位置见核验报告。发布打包前需核对第三方数据使用条件。

## 检查与集成状态

已检查 JSON 解析、名单内标题和刊号冲突、ISSN 校验码、ISSN-L 归属、逐刊身份来源、CAS 显式 TOP 集合一致性、CSV 2,077 行和索引哈希。此前已检查 CCF 10 个领域及 A 类过滤、代表性页面渲染、会议排除及 FT50 名单差异。

未运行插件导入或指标显示测试，未改公共契约、运行时代码、打包配置或已安装插件。后续由指标模块适配数据、基础任务冻结契约、集成任务接线；这些文件不代表运行时 provider 已交付。
