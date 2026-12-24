# 规则表 rules.json 使用说明

规则表告诉 HostGuard：房主遇到某种情况（某个菜单、某个过场、某个地点……）时该做什么。
默认规则只有几条。用的时间越长，管理员根据“卡住指纹”加的规则越多，自动处理得越好。

- 服务器上的文件：`data/game/Mods/HostGuard/rules.json`
- 镜像里的默认版本：`src/HostGuard/rules.json`（`build.sh` 复制到 `docker/mods/HostGuard/`）
- 格式检查的代码：`src/HostGuard.Core/RuleTable.cs`（HostGuard 用）和 `docker/web-panel/api/hostguard-rules.js`（面板用）

## 1. 规则什么时候起作用

规则在两个地方用：

1. **平时（自动驾驶）**：有人在线、房主身上开着菜单、过场、对话等时，HostGuard 先看有没有匹配的规则，有就照做。两次操作至少隔 `Autopilot.InputIntervalMs` 毫秒（默认 500），同一个画面最多做 `Autopilot.MaxRetriesPerSignature` 次（默认 5）。
2. **恢复梯子的 L1**：判定卡住后，第一步按匹配的规则做（见 [runbook.md](runbook.md) 第 2 节）。

没人在线、游戏暂停时（`IDLE_PAUSED`），以及启动、标题画面、加载中，不会自动操作。

有些画面 HostGuard 永远不碰，规则也不行：准备确认框（“等待其他玩家”）、标题画面、出货画面里的确认和存档画面。有问题选项的对话框只有 `choose` 动作能回答，其他动作会被拒绝（`question_up`）。

## 2. 文件格式

```json
{
  "version": 3,
  "note": "随便写，给人看的说明",
  "rules": [
    {
      "id": "shipping-menu",
      "match": { "menuType": "ShippingMenu" },
      "action": { "type": "confirm_menu" },
      "note": "过夜出货结算菜单，按确定继续。"
    }
  ]
}
```

最外层只能有这三个字段：

| 字段 | 要求 |
|---|---|
| `version` | 正整数。改了规则就加 1，方便对照；镜像更新默认规则时也靠它判断新旧 |
| `rules` | 数组 |
| `note` | 可选，文字 |

每条规则：

| 字段 | 要求 |
|---|---|
| `id` | 非空文字，不能重复。不写时自动叫 `rule-<序号>`，建议写 |
| `match` | 对象，至少一个字段，见下表 |
| `action` | 对象，见第 3 节 |
| `enabled` | 可选，`true` / `false`，默认 `true`。写 `false` 等于先留着不用 |
| `note` | 可选，文字 |

可以写 `//` 注释，最后一项后面多一个逗号也没关系。**不认识的字段会报错**（防止拼错字段名后规则悄悄不生效）。

### match 的字段

全部写了的字段都相等才算匹配。文字区分大小写。

| 字段 | 和状态文件里哪个字段比 | 例子 |
|---|---|---|
| `state` | `state`（基础状态） | `IN_MENU`、`IN_EVENT`、`IN_FESTIVAL`、`IN_MINIGAME`、`ACTIVE`、`WAIT_SLEEP`…… |
| `menuType` | `menuType`，菜单的类名（不带命名空间） | `ShippingMenu`、`LevelUpMenu`、`DialogueBox` |
| `eventId` | `eventId` | 过场的编号 |
| `festivalId` | `festivalId` | 节日编号 |
| `location` | `location`，房主所在地点 | `Farm`、`FarmHouse` |
| `minigame` | `minigame` | 小游戏的类名 |
| `dialogueUp` | `dialogueUp` | `true` / `false`（这个是布尔值，不加引号） |

注意：`state` 和的是“基础状态”，卡住时也还是 `IN_MENU` 这一类，所以写 `STUCK`、`RECOVERING`、`SAFE_MODE` 格式上能通过，但永远匹配不上。

### 多条规则都匹配时

`match` 里字段多的优先；一样多的按文件里的先后。所以写得越具体越优先。

## 3. 动作

| `type` | 其他字段 | 做什么 |
|---|---|---|
| `confirm_menu` | 无 | 按当前菜单的“确定” |
| `close_menu` | 无 | 关掉当前菜单 |
| `press_key` | `key`：`Escape`、`Enter`、`Space`、`Y`、`N` 之一（大小写要完全一样） | 按一个键 |
| `skip_event` | 无 | 跳过当前过场。节日和节日过场里不跳 |
| `advance_dialogue` | 无 | 推进一句对话 |
| `choose` | `index`（0–20）或 `textContains`（文字），二选一 | 回答问题选项。含 `Policy.NeverChoose` 里字样（购买、丢弃、卖……）的选项永远不选 |
| `warp` | `location`（必填）、`tile: [x, y]`（必填，0–10000） | 把房主传到某地某格 |
| `park` | `tile: [x, y]`（必填）、`location`（可选） | 把房主停到某一格；不写地点就是当前地点 |
| `wait` | `seconds`（1–3600） | 什么都不做，等这么多秒 |
| `escalate` | 无 | 直接升到 L4：通知管理员 |
| `notify` | `message`（最多 200 个字符） | 在游戏聊天里发一句话。可以写 `messages.json` 里的键名，也可以直接写文字。同一个画面只发一次 |

写了动作用不到的字段也会报错。

## 4. 默认规则（版本 3）

| id | 匹配 | 动作 | 说明 |
|---|---|---|---|
| `shipping-menu` | `menuType: ShippingMenu` | `confirm_menu` | 过夜出货结算，按确定继续 |
| `level-up-menu` | `menuType: LevelUpMenu` | `confirm_menu` | 升级菜单。普通升级按确定就行；5 级、10 级要选职业，`confirm_menu` 能不能替房主选职业**还没在游戏里验证过**，选不了会走恢复梯子 |
| `letter-viewer` | `menuType: LetterViewerMenu` | `close_menu` | 关掉信件。信里附带的物品会不会丢**没验证**，房主的物品一般不重要 |
| `dialogue-box` | `menuType: DialogueBox` | `advance_dialogue` | **默认关闭**。自动驾驶本来就会在对话停留 `DialogueAdvanceDelayMs`（默认 1.5 秒）后推进，打开这条会跳过这个等待。选择题不会被推进 |

只写了确定在星露谷 1.6 里存在的菜单类名。

## 5. 从反复出现的卡住加一条规则

1. 面板“房主状态”页的“卡住指纹”表，找次数多的行；或者收到 `fingerprint_repeated` 通知。
2. 看这一行的状态、菜单/事件/节日、地点。更多细节在 `data/logs/hostguard/fingerprints.json`（同一条指纹的 `id`、`menuType`、`eventId`、`location`、`ruleHit` 等）。指纹里含游戏日期，同一个菜单不同日子卡住是不同的指纹，要把“菜单 / 事件 / 节日”相同的几行放在一起看。HostGuard 自己判断“反复出现”（`fingerprint_repeated`、从 L1 开始恢复）时也是这样算的：只看状态、菜单、事件、节日、地点、对话，不看日期，24 小时内合计满 `Recovery.RepeatFingerprintThreshold` 次（默认 3）就算。
3. 再看“最近事件”里这个指纹前后的事件（`autopilot_action`、`rule_hit` 的 `action` 和 `detail.reason`），知道已经试过什么、为什么没用。比如 `close_menu` 失败、原因 `protected_menu`，说明那是 HostGuard 不碰的画面，加规则也没用，要人来处理。
4. 卡住的时候点面板“保存当前快照”，快照里有完整的 `menuType`、`eventId`、`location`、`dialogueUp`、问题选项等。
5. 写一条尽量具体的规则。例子：某个菜单关掉就好：

   ```json
   {
     "id": "some-menu-close",
     "match": { "state": "IN_MENU", "menuType": "某菜单类名" },
     "action": { "type": "close_menu" },
     "note": "2026-12 卡过 4 次，关掉就好。指纹 0123456789ab。"
   }
   ```

   某个地点的过场每次都把房主卡住，先只想收到通知：

   ```json
   {
     "id": "event-123-notify",
     "match": { "eventId": "123", "location": "Town" },
     "action": { "type": "escalate" }
   }
   ```

6. 把 `version` 加 1，保存。
7. 让 HostGuard 重新加载（见下一节），然后确认生效：面板“HostGuard 详情”的“版本”里规则版本变成新的数字，“最近事件”里没有新的 `error`；SMAPI 日志里有“规则表已加载：版本 N，M 条”。
8. 下次同样的情况出现时，“最近事件”里应该有 `rule_hit`，指纹表的“命中规则”一栏会显示这条规则的 `id`。

拿不准会不会有副作用的动作，先用 `escalate` 或 `notify`，看几次确认了再换成真正的动作。**不要写可能买东西、丢东西的 `choose`。**

## 6. 改完怎么生效

HostGuard 只在三个时候读规则表：游戏启动时、收到“重新加载规则”命令时、管理员在聊天里打 `!admin reload` 时。它不会自己发现文件变了。

- **直接改文件**（默认做法）：在服务器上改 `data/game/Mods/HostGuard/rules.json`，然后在面板点“重新加载规则”，或者聊天里 `!admin reload`（默认配置下 IP 直连开着，聊天管理员命令会被拒绝，见 [runbook.md](runbook.md) 第 13 节；面板打不开时可以写一个 `reload_rules` 命令文件，做法也在那一节）。
- **在面板里改**：默认只读，只能看和“检查格式”。设 `HOSTGUARD_PANEL_RULES_EDIT=true` 并 `docker compose up -d` 后，可以在面板里编辑，“保存并重新加载”时：先检查格式，有错误不保存；旧文件留一份 `rules.json.bak`，并存进历史 `data/logs/hostguard/rules-history/`（最多 50 份），可以在面板“历史版本”里回滚；每次保存写一行到 `data/logs/supervisor/audit.jsonl`。

**文件有任何一处错误，整个文件都不生效**，HostGuard 继续用上一次加载成功的规则，并写一条 `error` 事件（`detail.where` 是 `rules`，`detail.errors` 列出错误）。SMAPI 日志里也有中文说明。所以改完一定要看一眼有没有生效。

面板的“检查格式”和 HostGuard 认的完全一样：面板说没错的文件，HostGuard 也会接受；面板报错的，HostGuard 也会整个拒绝。面板另外会给几条提醒（比如 `state` 写了 `STUCK`、`RECOVERING`、`SAFE_MODE` 这种永远匹配不上的状态，或者规则没写 `id`），提醒不影响 HostGuard 使用这个文件。面板自己还限制文件最大 256 KB、最多 500 条规则。

文件不存在时（比如镜像里没放默认规则表），HostGuard 照常运行，只是没有规则，并写一条 `error` 事件。

## 7. 升级镜像时你的规则会不会被覆盖

不会。启动脚本处理 `rules.json` 的规则（详见 [`docker/mods/HostGuard/README.md`](../../docker/mods/HostGuard/README.md)）：

- 服务器上没有这个文件：从镜像复制。
- 是镜像放进去的、你没改过，镜像里有更高的 `version`：换成新版本，旧文件留成 `rules.json.bak`。
- 你改过，镜像里有更高的 `version`：不动你的文件；新版本放在旁边的 `rules.json.new`，日志里提示你自己对照合并。
