# e2e 测试台（规格 M1）

这个目录用来把“房主卡住”的情况写成场景，对着一台正在运行的服务器跑，自动判定结果并出报告。

分两部分：

- **离线部分**：场景文件校验、判定逻辑、报告生成、夹具计划。不需要游戏，任何装了 Python 3 和 PyYAML 的机器都能跑。
- **真实运行**：必须有一台真的在跑的服务器，也就是用你自己 Steam 账号下载的星露谷 1.6 + SMAPI + HostGuard。仓库里没有、也不会放游戏文件和存档，所以真实运行只能在你自己的机器上做。

只用 Python 标准库和 PyYAML，不需要装别的。

## 离线检查（不需要游戏）

```bash
# 单元测试（判定、报告、IPC 读写、夹具、场景校验，以及用假 HostGuard 走一遍执行流程）
python3 -m pytest tests/e2e -q

# 校验全部场景文件，打印每个场景要做的事，不连服务器
python3 tests/e2e/run.py --dry-run

# 场景清单、覆盖检查、生成的场景是不是最新
python3 tools/enumerate_scenarios.py
python3 tools/enumerate_scenarios.py --check
python3 tools/enumerate_scenarios.py --festivals   # 节日目录
python3 tools/enumerate_scenarios.py --write       # 改了 e2elib/catalog.py 或 festivals.py 后重新生成

# 夹具步骤预览，不连服务器
python3 tools/make_fixture.py --list
python3 tools/make_fixture.py day_before_spring13 --dry-run --sleep
```

`--dry-run` 有任何场景文件不合格时返回 2，全部合格返回 0。

## 真实运行前的准备

1. **用测试存档，不要用正式存档。** 很多场景会改游戏日期、让房主睡觉、存档，甚至杀进程重启。测试台每次改存档前会先备份到 `data/backups/e2e/`（容器里是 `/home/steam/.local/share/puppy-stardew/backups/e2e/`），但还是只建议在测试存档上跑。
2. 服务器在跑：Puppy 容器（默认容器名 `puppy-stardew`）+ HostGuard，`config.json` 里 `Ipc.Enabled` 是 `true`。
3. 需要改日期的场景要 HostGuard 的 **`TestMode: true`**（`Mods/HostGuard/config.json`），改完重启容器。测完记得改回 `false`，正式服务器不要开。
   - HostGuard 在状态文件最外层写 `testMode`（就是 `config.json` 的 `TestMode`）。是 `true` 时测试台直接认，不用加参数；是 `false` 时不跑，加 `--assume-testmode` 也不跑。只有状态文件里没有这个字段时（比如更早的 HostGuard 版本），才要加 `--assume-testmode` 表示你确认已经打开。
4. 重启、备份类场景还需要 Supervisor 在跑（`SUPERVISOR_ENABLED=true`，默认就是）。
5. 本机能用 `docker exec` 进容器（默认传输方式）。
6. 跑 T1 场景时不要有真人玩家在线；有人在线时 T1 场景会被跳过。

## 真实运行

```bash
# 冒烟（6 个核心场景，几分钟）
python3 tests/e2e/run.py --smoke

# 一个场景
python3 tests/e2e/run.py --id festival_day_spring13

# 全部 T1，包括会重启游戏的场景
python3 tests/e2e/run.py --tier T1 --allow-destructive --assume restart_budget

# 也可以用 pytest 跑冒烟（规格 6.8）
E2E_LIVE=1 python3 -m pytest tests/e2e -m smoke -q
```

退出码：0 没有失败（跳过不算失败）；1 有失败或出错；2 场景文件有错或者连不上服务器。

常用参数：

| 参数 | 说明 |
|---|---|
| `--smoke` / `--tier T1` / `--category festival` / `--id ID` | 选场景，可以组合 |
| `--assume-testmode` | 状态文件里没有 `testMode` 字段时，确认 HostGuard 开了 TestMode（状态文件写了 `false` 时没用） |
| `--allow-destructive` | 允许杀进程、重启游戏的场景（标了 `destructive`） |
| `--assume NAME` | 确认某个测试台自己准备不了的前提已经手工准备好，见下表 |
| `--allow-players-online` | 有人在线时也跑 T1（不建议） |
| `--transport local` | 不用 `docker exec`，直接读写宿主机上的数据目录（见下面环境变量） |
| `--report-dir DIR` / `--baseline FILE` | 报告位置、和哪个基线比较 |

需要手工准备的前提（`--assume`）：

| 名字 | 意思 |
|---|---|
| `shipping_bin_items` | 房主出货箱里有东西（晚上会弹出货菜单） |
| `host_levelup_pending` | 房主今天的经验够升级（晚上会弹升级菜单） |
| `host_letter_open` | 房主现在开着一封信（用 VNC 打开） |
| `host_menu_open` | 房主现在开着一个不会自己关的菜单（用 VNC 打开） |
| `wedding_tomorrow` | 存档里明天有婚礼 |
| `desert_unlocked` | 已经修好公交车 |
| `idle_freeze_enabled` | 开了实验性的空闲冻结（`IDLE_FREEZE=true`） |
| `restart_budget` | Supervisor 最近一小时的重启次数还没到上限，今天也还没有 L5 重启 |
| `chat_admin_bot` | 测试客户端的玩家 ID 在 `Chat.Admins` 里（只认 ID，不认名字；测试客户端在聊天里发 `!whoami` 能看到）。另外 IP 直连开着时（默认开着），`Chat.AdminRequiresSteam=true`（默认）会拒绝所有 `!admin`，要测就先关掉 IP 直连或把它改成 `false`（见 `docs/hostguard/runbook.md` 第 13 节）（测试台打印的前提说明里没写这一条）。目前没有场景用到它 |

没确认的前提、没开的开关都会让场景显示为“跳过”并写明原因，不会算通过。

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `E2E_TRANSPORT` | `docker` | `docker` 或 `local` |
| `E2E_CONTAINER` | `puppy-stardew` | 容器名 |
| `E2E_DOCKER` / `E2E_DOCKER_USER` | `docker` / `steam` | docker 命令和 exec 用户 |
| `E2E_RUN_DIR` | 容器里 `/home/steam/.local/share/puppy-stardew/run` | 运行时目录。`local` 方式下必须设置（这个目录不在数据卷里，要自己加一个绑定挂载） |
| `E2E_HG_DATA_DIR`、`E2E_SUPERVISOR_DIR`、`E2E_SAVES_DIR`、`E2E_BACKUPS_DIR`、`E2E_SMAPI_LOG` | 按接口约定的容器路径；`local` 方式下是项目目录下的 `data/...` | 一般不用改 |
| `E2E_REPORT_DIR` | `tests/e2e/reports` | 报告根目录 |
| `E2E_BOT_CMD` | 空 | T2 测试客户端的驱动程序，见下文 |
| `E2E_KILL_PATTERN` | `StardewModdingAPI` | 崩溃场景里 `pkill -f` 用的进程名 |
| `E2E_COMMAND_SOURCE` | `panel` | 命令文件里的 `source` 字段 |

测试台只通过接口约定里的文件 IPC 和服务器打交道：读 `run/hostguard-state.json`、写 `run/commands/*.json` 并读 `done/` 里的结果、读 `logs/hostguard/events.jsonl` 和 SMAPI 日志。`docker` 方式下另外会在容器里：读 `/proc/net/udp` 和 `/proc/net/udp6`、用 `tar` 做备份、从容器内部调 Supervisor 的本机 API（令牌只在容器里读，不会打印）、崩溃场景里用 `pkill` 杀游戏。测试台自己从来不执行 `docker restart` 或 `docker compose`。

## 夹具

规格里说夹具是导出的存档目录，这里**不这么做**：存档属于游戏数据和个人数据，不进仓库。夹具在这里是一份“计划”：用 TestMode 白名单里的 SMAPI 控制台命令（`world_setyear`、`world_setseason`、`world_setday`、`world_settime`）把正在跑的测试存档改到某一天。

夹具名：

- `current`：不改，直接用当前状态
- `date_<季节>_<日>[_y<年>][_t<时间>]`：比如 `date_fall_28`、`date_winter_28_y2_t1800`
- `day_before_<节日>[_t<时间>]`：节日前一天，比如 `day_before_spring13`

**节日一定要从前一天真睡过去。** 用 debug 命令直接把日期改到节日当天，游戏不会加载当天的节日数据，测出来的结果没有意义。所以节日场景都先到前一天，再用 `test_sleep_host` 让房主真睡一晚。直接写节日当天的 `date_...` 夹具时，校验会给出提醒。

`tools/make_fixture.py` 可以单独把服务器带到某个夹具：

```bash
python3 tools/make_fixture.py day_before_spring13 --sleep --meta-out /tmp/spring13-meta.json
```

它按顺序做：读状态文件 → 状态文件的 `testMode` 不是 `true`（没有这个字段时也没加 `--assume-testmode`）就拒绝 → 房主不在 ACTIVE/IDLE_PAUSED、心跳不新鲜、有人在线、正在恢复或在安全模式时拒绝 → **先备份**（失败就停，什么都不改）→ 发改日期的命令 → 加 `--sleep` 时再睡一晚并核对节日当天的 `isFestivalDay` 和 `festivalId` → 输出记录（游戏、SMAPI、HostGuard 版本，日期，备份文件，命令行）。退出码：0 完成，1 完成但核对没通过，2 用法错误或连不上，3 拒绝执行。

`run.py` 跑场景时也是一样：第一个会改存档的场景之前先备份一次，备份失败就不跑会改存档的场景。

## 场景

每个场景一个 YAML 文件，放在 `scenarios/`，文件名就是场景 id。字段：

| 字段 | 说明 |
|---|---|
| `schemaVersion` | 固定 1 |
| `id`、`title` | id 等于文件名；title 写中文 |
| `category` | `smoke festival passive_festival season menu event recovery restart backup chat network idle` |
| `tier` | `T1` 只有房主；`T2` 房主 + 测试客户端 |
| `markers` | `smoke slow destructive night experimental` |
| `fixture` | 见上 |
| `preconditions` | 见上面的 `--assume` 表 |
| `setup` | 额外的控制台命令（只能用 TestMode 白名单里的） |
| `actions` | 动作列表，见下 |
| `expect` | 判定条件，见下 |
| `timeout_seconds` | 整个场景的硬超时，超时算失败 |
| `confidence` | `high medium low`：对“场景本身是否符合游戏实际”有多大把握 |
| `notes`、`skip_reason` | 说明；写了 `skip_reason` 的场景总是跳过 |

动作：`advance_day`（`test_sleep_host` 后等日期加一，`nights` 可以睡多晚）、`wait_state`、`wait_event`、`wait_online`、`wait_restart`（等进程号变化并回到正常）、`sleep`、`console`、`hostguard_command`（`expect_accepted` / `expect_error`）、`kill_game`、`check_udp_listen`、`check_backup`、`supervisor_status`、`supervisor_clear_halt`、`bot`（T2）。

判定：`day_advanced`、`final_date`、`final_state`、`max_stuck_seconds`、`required_events`、`forbidden_events`、`no_log_patterns`（SMAPI 日志正则）、`seen_snapshot`（场景期间某一秒的状态里出现过这些字段值）、`pid_changed`、`final_online_count`。另外每个场景都会检查：所有动作都成功、状态文件符合接口约定（比如 `onlineCount` 和 `onlinePlayers` 人数一致）、结束时心跳还新鲜。

几个容易踩的地方，判定里已经考虑：

- 在线人数和在线名单都不能算正在断开的玩家；两者对不上时判失败。
- 游戏可能只绑在 IPv6 双栈上，监听检查同时读 `/proc/net/udp` 和 `/proc/net/udp6`；`rx_queue` 是字节数，不是包数。
- 客户端连房主大约 45 秒等不到回应就会超时断开，所以空闲冻结唤醒场景里，客户端加入和在线检查都只给 45 秒；重启类 T2 场景里客户端会被断开，之后要重新加入。

节日、被动节日、季末场景由 `tools/enumerate_scenarios.py --write` 根据 `e2elib/festivals.py` 和 `e2elib/catalog.py` 生成，不要手改；其余场景手写。

### 节日目录

| 节日 | 日期 | 把握 |
|---|---|---|
| 彩蛋节、花舞节、夏威夷宴会、月光水母之舞、星露谷展览会、万灵节、冰雪节、冬日星盛宴 | 春 13、春 24、夏 11、夏 28、秋 16、秋 27、冬 8、冬 25 | 高：和 `src/HostGuard/Util/FestivalDates.cs` 一致，节日 id 用 `<季节><日>` |
| 沙漠节、鳟鱼大赛、鱿鱼节、夜市（1.6 被动节日） | 春 15–17、夏 20–21、冬 12–13、冬 15–17 | 中：凭 1.6 资料写的，没在游戏数据里核对；节日 id 不确定，所以不核对 id |

第一次真实运行时，`festival_day_*` 场景会顺便核对状态文件里的 `isFestivalDay` 和 `festivalId`，目录写错会显示为失败，不会悄悄通过。

## T2 测试客户端

测试台自己没有客户端。T2 场景需要第二个游戏实例（比如单独一个装了 BotClient 的客户端容器），由你提供一个驱动程序，用 `E2E_BOT_CMD` 指定。测试台这样调用它：

```
<E2E_BOT_CMD> <操作> '<JSON 参数>'
```

操作有 `join leave disconnect sleep chat enter_festival leave_festival festival_ready`，参数比如 `{"count":1,"mode":"ip"}`、`{"bot":0,"text":"!event"}`。退出码 0 表示这一步做完了，非 0 表示失败（标准错误输出前 300 个字会写进报告）。没设 `E2E_BOT_CMD` 时所有 T2 场景显示为“跳过（没有测试客户端）”，报告里能看到覆盖缺口。

## 报告

每次真实运行在 `tests/e2e/reports/<UTC 时间>/` 下写：

- `report.json`：全部结果、每项检查、版本、选项、备份路径、按指纹分组的失败、和基线的差异
- `summary.md`：中文摘要（通过/失败/出错/跳过表、每个场景、按类别和节日的覆盖、失败按指纹归类、和基线比较、失败详情）
- 失败的场景另有 `<场景 id>/` 目录：最后的状态文件、场景期间的事件、SMAPI 日志最后 500 行、HostGuard `dump_snapshot` 的回执

“出错”表示测试台或环境的问题（服务器没准备好、备份失败），不是 HostGuard 的结果。把某次 `report.json` 复制成 `tests/e2e/reports/baseline.json`，以后的报告会自动和它比较。`reports/` 下只有 `baseline.json` 会进 git。

## 样例数据

`tests/fixtures/` 只放单元测试用的小样例：状态文件（`hostguard/state-*.json`）、事件日志（`hostguard/events-*.jsonl`）、`/proc/net/udp(6)` 样例和一小段 SMAPI 日志。没有任何游戏文件或存档。

## 已知缺口

- `save_write_kill`（写存档那一刻杀进程）还没实现，只靠文件 IPC 卡不准时间，场景标了不跑。
- 出货菜单、升级菜单、信件、卡住的菜单、婚礼这几个场景需要先用 VNC 手工准备，测试台做不到。
- 菜单类名（`ShippingMenu`、`LevelUpMenu`、`LetterViewerMenu`）按游戏类名假定，以 HostGuard 实际写进状态文件的为准。
- 规格里的 `SKIPPED_STALE_FIXTURE`（夹具版本和游戏版本不符）没有实现：这里的夹具是对当前存档执行的命令，不存在过期的存档夹具。每次报告都会记下游戏、SMAPI、HostGuard 版本。
- 规格里的 Xvfb 截图没有采集。
