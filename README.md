# Zotero Paper Enricher

目标：统一全文、原文摘要、引用网络、期刊指标、AI 简记、关键词及分类阅读推荐。

当前状态：仓库内为已验证的单体插件 0.1.6 基线（[src/main.js](src/main.js) 等；`node --test tests/runner.test.cjs tests/startup.test.cjs` 27 项通过，XPI 与 Zotero 运行验证记录一致）。todolist 的模块化重构尚未开始，各模块目录只有占位 HANDOFF。本机已安装的自定义插件 0.1.2 可由基础任务只读提取到 `legacy/0.1.2`。

- 任务入口：[todolist/README.md](todolist/README.md)
- 结构与接口边界：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 公共协作规则：[AGENTS.md](AGENTS.md)
- 0.1.6 安装与使用：[使用说明.md](使用说明.md)；真实网络试抓记录见 [试抓与验证报告.md](试抓与验证报告.md)

建议先完成 01 的公共契约，再在多个对话开发各模块。目录骨架不是已实现接口，不能据此声称重构后的插件可运行；01 也不应假定 `src/` 为空。

**公共契约已冻结：v1.1.1**（`src/contracts/README.md`）。业务模块按 `src/contracts/index.ts` 的类型与服务接口开发，用 `src/contracts/mocks/` 离线开发，公共接口变更只走 01。

开发命令（Node v24.22.1、TypeScript 7.0.2）：

```text
npm run typecheck
npm test
```

