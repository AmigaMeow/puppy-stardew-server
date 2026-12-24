# Test Suite

## 测试脚本说明

### test-steam-guard.sh
测试Steam Guard验证码输入流程

**用法：**
```bash
export STEAM_USERNAME="your_username"
export STEAM_PASSWORD="your_password"
./tests/test-steam-guard.sh
```

**测试内容：**
- 容器启动
- Steam Guard提示检测
- 验证码输入流程
- 游戏下载成功

### test-mod-loading.sh (TODO)
测试模组加载流程

### test-vnc-connection.sh (TODO)
测试VNC连接

### test-player-connection.sh (TODO)
测试玩家连接流程

## 运行所有测试

没有一键运行全部测试的脚本，按下面的命令逐个运行（都在仓库根目录执行；都离线运行，不需要游戏和 Docker，
结果说明见本文最后一节的表格）：

```bash
(cd tests/HostGuard.Core.Tests && dotnet run -c Release)   # HostGuard.Core 单元测试
bash tests/HostGuard.Stubs/stub-build.sh                     # 模组桩编译检查
(cd docker/supervisor && node test/run.js)                   # Supervisor
(cd docker/web-panel && node test/run.js)                    # Web 面板
bash tests/test-new-features.sh                              # 启动脚本
bash tests/test-deploy.sh                                    # 部署脚本
bash tests/test-relay.sh                                     # 中继（frp）
python3 -m pytest tests/e2e -q                               # e2e 测试台离线部分
```

`test-steam-guard.sh` 要真的启动容器、登录 Steam，只在需要时手动运行（见上文）。

## test-steam-guard.sh 的测试环境

测试需要：
- Docker
- 有效的Steam凭证
- 至少2GB磁盘空间
- 网络连接（下载游戏）

## 清理测试环境

```bash
./tests/cleanup-tests.sh
```

## HostGuard 完整版的测试（不需要游戏、不需要 Docker）

在仓库根目录运行。下面是最近一次结果（以 2026-12-18 的提交为准）；在游戏里要做的检查见 [`docs/hostguard/testing.md`](../docs/hostguard/testing.md)。

| 测试 | 命令 | 最近结果 |
|---|---|---|
| HostGuard.Core 单元测试 | `cd tests/HostGuard.Core.Tests && dotnet run -c Release` | 176 项通过 |
| 模组桩编译检查 | `bash tests/HostGuard.Stubs/stub-build.sh` | `STUB BUILD OK` |
| Supervisor | `cd docker/supervisor && node test/run.js` | 155 项通过（Node 22、Node 12） |
| Web 面板 | `cd docker/web-panel && node test/run.js` | 82 项通过（Node 22、Node 12） |
| 启动脚本（HostGuard 安装、模组切换、版本锁定） | `bash tests/test-new-features.sh` | 108 项通过 |
| 部署脚本（版本锁定、升级回滚、快照保留、docker stop、Steam 登录、模组组合、root 阶段路径检查、`update.sh`） | `bash tests/test-deploy.sh` | 522 项通过 |
| 中继（frp） | `bash tests/test-relay.sh` | 113 项通过 |
| e2e 测试台离线部分 | `python3 -m pytest tests/e2e -q` | 104 通过，1 跳过 |
| e2e 场景校验 | `python3 tests/e2e/run.py --dry-run`、`python3 tools/enumerate_scenarios.py --check` | 通过（53 个场景文件） |

- `tests/HostGuard.Stubs/` 只证明模组代码在“假设的游戏接口”下能编译，正式编译要在装了游戏的机器上跑 `bash src/HostGuard/build.sh`（见该目录的 README）。
- e2e 测试台连真服务器的用法见 [`tests/e2e/README.md`](e2e/README.md)，需要 HostGuard 打开 `TestMode`。状态文件里有 `testMode` 字段，测试台据此判断，一般不用加 `--assume-testmode`。
- Supervisor 和面板要兼容 Node 12，有 Node 12 时用它的 `node` 再跑一遍上面两项。
