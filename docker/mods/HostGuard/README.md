# HostGuard（预装位置）

这里放编译好的 `HostGuard.dll`（以及 `HostGuard.Core.dll`）和默认的 `rules.json`、`messages.json`。源码在 `src/HostGuard/`、`src/HostGuard.Core/`。

- **开箱即用**：本目录已随仓库提供针对 **Stardew Valley 1.6.15 + SMAPI 4.5.2** 正式编译并通过实机验证的 `HostGuard.dll` 与 `HostGuard.Core.dll`（零警告零错误，不含任何游戏本体或第三方闭源 DLL）。
- 修改源码后可用 `bash src/HostGuard/build.sh` 重新编译（需要装有星露谷 1.6.15 和 SMAPI 4.5.2），脚本会把 DLL、`manifest.json`、默认 `rules.json`、`messages.json`、`config.json`、`THIRD_PARTY_NOTICES.md` 复制到这里。只想更新默认规则表和文案、不编译：`bash src/HostGuard/build.sh --data-only`。
- 如果删掉了 `HostGuard.dll` 或在 `.env` 设 `HOSTGUARD_ENABLED=false`，容器照常启动，只是不启用 HostGuard，自动切回原来的 ServerAutoLoad 和 Always On Server 节日处理。
- `config.json` 只在服务器上还没有 HostGuard 配置时复制过去，之后改 `data/game/Mods/HostGuard/config.json`。`.env` 里的 `HOSTGUARD_*` 留空时按这个文件，填了值以环境变量为准。
- 默认的 `rules.json`、`messages.json` 已经放在仓库的这个目录里，构建镜像前不用再做什么。改了 `src/HostGuard/` 里的那两份之后，运行 `bash src/HostGuard/build.sh --data-only` 把它们同步到这里，再重新构建镜像。
- 存档顺序：`.env` 的 `SAVE_NAME`（有值时一定用它）→ `config.json` 的 `SaveName` → 面板选的存档 → 最近保存的存档。
- 日常运维、规则表、所有配置项见 `docs/hostguard/` 下的 `runbook.md`、`rules-guide.md`、`config-reference.md`。

## 默认规则表和文案怎么进到服务器

`docker/scripts/hostguard-setup.sh` 每次启动时处理 `rules.json` 和 `messages.json`，原则是**你改过的文件绝不覆盖**：

| 服务器上 `data/game/Mods/HostGuard/` 里的情况 | 做什么 |
|---|---|
| 没有这个文件 | 从镜像复制，并在旁边的隐藏文件 `.<文件名>.shipped-sha256` 里记下它的指纹 |
| 和镜像里的一样 | 不动 |
| 是镜像当初放进去的、你没改过（指纹对得上），镜像里有更新的版本 | 换成新版本，旧文件留成 `<文件名>.bak` |
| 你改过（包括在面板里编辑过），镜像里的 `version` 更高 | 不动；新版本放在旁边的 `<文件名>.new`，日志里提示你自己对照合并 |
| 镜像里的 `version` 不比你的高 | 不动 |

“更新的版本”：两个文件都有整数 `version` 时看 `version`；没有 `version`（比如 `messages.json`）时，内容不同就算，但只对没改过的文件生效。

## 换模组组合（ServerAutoLoad / AutoHideHost → HostGuard）

- 第一次装上 HostGuard，或者改了 `HOSTGUARD_ENABLED`、`HOSTGUARD_AUTOLOAD`、`HOSTGUARD_FESTIVALS`、`DISABLE_AUTOHIDEHOST`，启动脚本会切换哪些模组生效。
- **切换前**先把整个 `Saves` 打包到 `data/backups/modstack/saves-<时间>.tar.gz` 并用 `tar -tzf` 检查；备份失败就不切换（`MODSTACK_BACKUP=false` 可以关掉这一步，不建议）。
- **不删任何东西**：停用的模组只是改名为 `Mods/.<名字>.disabled`（SMAPI 不加载点开头的文件夹）。改回开关、`docker compose up -d`，就切回原来的组合。
- 每次切换写一行到 `data/logs/modstack-history.log`。
- 存档本身的格式不会因为换模组而改变；如果切换后出了问题，先切回去，需要时用 `./update.sh restore-saves <备份文件名>` 把存档恢复到切换前（恢复前会再备份一次当前存档）。

## 版本锁定和 1.7 应对方案

支持的组合是**星露谷 1.6.15 + SMAPI 4.5.2**，写在 `docker/versions.env`。

1. 服务器不会自己更新游戏：只有 `data/game` 为空时才会下载；更新只能手动运行 `./update.sh game`（先做快照，再用 SteamCMD 更新，再做只读的版本检查，最后告诉你怎么确认或回滚）。
2. 每次启动时 `game-version-check.sh` 把已安装的游戏和锁定的版本比较；不一致时默认**这次不启用 HostGuard**（`VERSION_LOCK_ACTION=disable-hostguard`），也可以设成只报警（`warn`）或拒绝启动（`stop`）。
3. 1.7 发布后：**保持 1.6.15，不要更新**，直到 SMAPI 出了支持 1.7 的版本，并且 HostGuard 和其他在用的模组都更新并测试过。之后再改 `docker/versions.env`（和 `docker/Dockerfile` 里的 `ARG SMAPI_VERSION`），重新构建镜像，再运行 `./update.sh game`。
4. 提前准备：现在就运行一次 `./update.sh game-snapshot`，把 `data/game` 和存档做成快照，并复制一份到服务器以外。Steam 只提供当前版本，快照是回到 1.6.15 的唯一办法。
5. 玩家的游戏版本必须和服务器一样。1.7 发布前提前通知玩家先别更新。
6. 升级后出问题：`./update.sh game-rollback` 用快照恢复游戏文件；新版本保存过的存档旧版本可能读不了，这时加 `--with-saves` 把存档也恢复到快照时的状态（快照之后的进度会丢）。
