# HostGuard 文档索引

基于上游 `AmigaMeow/puppy-stardew-server` 提交 `b96db42`。参考 JunimoServer 提交 `4e4e4eb`（MIT）。
现在的内容对应完整版（HostGuard 1.0.0 + Supervisor + 面板“房主状态”页 + 部署和中继 + e2e 测试台）。

**存档名优先级**：`.env` 的 `SAVE_NAME` → HostGuard `config.json` 的 `SaveName` → 面板选的存档 → 最近保存的存档。

## 给管服务器的人

| 文档 | 内容 |
|---|---|
| [launch-checklist.md](launch-checklist.md) | 从买服务器到开服当天，按顺序打勾 |
| [runbook.md](runbook.md) | 日常运维：状态是什么意思、出状况怎么办、备份恢复、通知、升级游戏、Steam 登录、玩家加入 |
| [rules-guide.md](rules-guide.md) | 规则表 `rules.json`：格式、默认规则、从反复出现的卡住加规则、怎么生效 |
| [config-reference.md](config-reference.md) | 所有环境变量和 `config.json` 配置项、默认值、范围 |
| [networking.md](networking.md) | 直连、自建 VPS 中转（frp）、端口保护、手机加入 |

## 给开发和测试的人

| 文档 | 内容 |
|---|---|
| [architecture.md](architecture.md) | 各模块之间的接口约定（文件格式、命令、API、环境变量），以及实现和约定的差异 |
| [decisions.md](decisions.md) | 做了什么、没做什么、为什么（空闲冻结、AI 截图、存档租约等） |
| [changes.md](changes.md) | 自上游基线和自第一批 v2 以来改了什么，风险 |
| [testing.md](testing.md) | 不需要游戏的测试命令和结果；在有游戏的机器上要做的检查 |
| [spec-errata.md](spec-errata.md) | 规格文档、评估和上游 README 里需要更正的说法 |

## 各模块自己的说明

- 模组：[`src/HostGuard/README.md`](../../src/HostGuard/README.md)
- 预装位置、规则表复制、版本锁定：[`docker/mods/HostGuard/README.md`](../../docker/mods/HostGuard/README.md)
- Supervisor：[`docker/supervisor/README.md`](../../docker/supervisor/README.md)
- e2e 测试台：[`tests/e2e/README.md`](../../tests/e2e/README.md)
- 桩编译检查：[`tests/HostGuard.Stubs/README.md`](../../tests/HostGuard.Stubs/README.md)
- 许可声明：[`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md)
