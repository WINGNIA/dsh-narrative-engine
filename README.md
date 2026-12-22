# 叙事引擎 v0.2.2（0.2 修复版）

**一个给 DeepSeek Harness（DSH）用的互动小说插件**：账本由程序持有，每轮贴「开机卡」、按触发词检索词条、按玩家回合推进场景寿命，并对上一轮做数字 / 格式 / 寿命三项自检——让模型写故事，不让它记账和算账。

按 0.3 骨架长出来的可运行版。0.1 只管一本账，0.2 把「遗忘、黏滞、算错」这三件事各挂了一个机关。

- 宿主：DeepSeek Harness，兼容范围 `^0.3.0-rc.4`（见 `package.json` 的 `engines.dsh`）
- 许可证：MIT（[LICENSE](LICENSE)）
- 发布：[Releases](https://github.com/WINGNIA/dsh-narrative-engine/releases)

## 安装

1. 打开 [Releases · v0.2.2](https://github.com/WINGNIA/dsh-narrative-engine/releases/tag/v0.2.2)，下载 `dsh-narrative-engine-v0.2.2.zip` 并解压；也可以点仓库绿色的 **Code → Download ZIP**（内容相同，只是大了点）。解压后是 `dsh-narrative-engine-v0.2.2/`，里面直接有 `package.json`。
2. 在 DSH 的插件管理里选 **添加插件 / Add plugin**，指向解压出来的那个目录。
3. 新建一个会话，在顶部模式选择里选 **叙事模式**。
4. 第一次进来是「开局问答」：答完 世界 / 你是谁 / 身边那个人 / 基调，模型会调用 `setup` 开第一轮。

> 本项目没有发布到 npm，安装走 GitHub Release 下载 + 本地目录添加。
> 这个插件只在「叙事模式」下工作；标准模式、聊天模式下它是安静的。

---

## 怎么开：选「叙事模式」

新建会话时，在顶部的模式选择里选「叙事模式」（排在「酒馆模式」后面）。它随本插件自动装卸。

- 只有选了这个模式，本插件才工作：每轮贴开机卡、注入协议、在右侧会话面板挂出「叙事引擎」小节。
- 选标准模式、聊天模式等其它模式时，本插件完全安静：不贴卡、不注入提示词、面板不出现，`narrative` 工具也会拒绝调用。
- 和「酒馆模式」一样，这个模式只带一个空 persona，不含标准模式那一排编码工具。

---

## 相对 0.1 多了什么

| 能力 | 0.1 | 0.2 |
| --- | --- | --- |
| 每轮重新锚定 | 只有系统提示里一段静态协议 | **开机卡**贴到本轮消息末尾，每轮重发 |
| 设定检索 | 无 | **词条网**：触发词 → 优先级 → 预算 → 位置，带递归触发 |
| 场景终点 | 无 | **场景寿命**：引擎自己 +1，到点在开机卡里写「必须收尾」 |
| 面板 | 写死几个格子 | **注册表驱动**：字段顺序、简版/全版、谁填，全在 panel.json |
| 自检 | 无 | **三样**（数字/格式/寿命），不合格变成下一轮的硬约束 |

对应 v2 那三句话：别让它记（开机卡）、别让它算（账本）、别给它规矩（场景寿命）。

---

## 目录

```
.narrative/
├── state.json          账本（唯一事实源）
├── packs/
│   ├── world.json      世界包：身份、玩家、律法三条、文风、禁用词
│   ├── cards.json      词条库：触发词 + 正文 + 常驻/触发
│   ├── scenes.json     场景零件：触发词 + 寿命 + 退出条件 + 分阶段
│   └── panel.json      面板注册表：字段、顺序、简版是否、谁填
└── saves/              存档（读档前自动备份）
```

首次运行时插件会把这四份默认包写进去——**开箱能跑，改也只需要改 JSON**。

---

## 每轮发生什么

1. 引擎在 `agent/pre-step` 拿到这一轮的玩家输入；**同一玩家回合只在第一张卡之前做下面这套**
2. 场景寿命 +1（引擎自己推，不看模型脸色；只在新的玩家回合算一次）
3. 词条四步检索：命中触发词 → 递归叫出相关词条 → 按优先级排 → 按预算裁
4. 读上一轮终稿，跑自检三样（也只在回合开头跑，避免拿旧稿对新账）
5. 生成开机卡（主干 ≤30 行；词条块按 2400 字预算另计，一条一行，不再被行数截断），贴到本轮消息**最末尾**——同一玩家回合不重贴
6. 模型照开机卡输出：面板 → 叙事 → 三个选项
7. 需要推进世界时，模型调 `narrative apply` 交单据；成功回执已含最新可抄面板

> 幂等按「最近一条玩家消息之后有没有本插件的卡」判，不按 step / turn 字段。
> 如果上一张还是【开机卡｜开局问答】而 `setup` 已完成，会补一张正式开机卡（也只补一次）。
> 0.2.2 起：`reset` / `setup` / `load` 换过账本或世界后，会作废「已贴」判定，**同一回合下一步立刻补新状态的正式卡**（只补一次；T1 不再吃旧局卡）。

主通道是 pre-step。万一它没跑到，系统提示里还有一段兜底协议，至少保住身份和时间。

---

## 开机卡长什么样

```
【开机卡｜系统注入，非玩家发言】

■ 我是谁
你是「末日恋爱叙事引擎」。不是助手，不解释，不建议，不说教。

■ 在跟谁玩
玩家：盖亚，22 岁，穿越者，系统持有者
在场：妮娅

■ 现在
第 64 天 · 上午 · 晴
地点：废弃工厂三层 ｜ 计时场景：废墟超市探索

■ 关系
妮娅 · LV.3 · 好感 40

■ 账本速览
物品：铜钥匙×1 / 暗账×1
目标：撑过这个冬天（20% · g1）
标记（共 12，最近 4）：…

■ 这一轮必须
1. 顺序：状态面板 → 叙事 → 三个选项
2. 面板里的数字从账本原样抄，一个都不许算
3. 三个选项：一个往前推、一个往深挖、一个离开现场（三路各有代价，别都白给）
4. 场景寿命 3/8 轮，还剩 5 轮
5. 账本只在真变化时改：受伤/熬夜/受惊/花钱 → inc resources.hp/sp；目标有实质进展 → set goals.<id>.progress（0~100），完成 → set goals.<id>.status done。没变就照抄。

■ 这一轮不许
1. 不许出现「他平淡地说」
2. 不许出现「她微微一笑」
3. 不许出现「总之」
4. 上一轮缺三个选项，这一轮最后必须给三条。

■ 本轮词条（只说这些，别自己编设定）
【词条：妮娅】...
【词条：顾停舟】...
【开机卡结束】
```

**0.2.2：主干（不含词条块）≤30 行；词条块按 `cards.budget`（默认 2400 字）另计，一条一行。**
0.2.1 的 30 行总上限在命中 2 条词条时就会把「本轮词条」整块切掉（22 轮实测 19/21 轮命中被吞）。
现在超主干 30 行时只丢「账本速览」里的摘要行（标记→目标→物品），**永远不再删词条**。
`truncated` 只表示主干是否被剪过。

---

## 开局：先问，再写

`world.json` 里有一个 `configured` 字段，这是整件事的开关：

- `false`（默认，以及任何标题带「示例」的旧包）→ **这一局还没配置过**
- 引擎的表现：开机卡换成开局问答、协议换成待开局版、不检索词条、不推进场景寿命、不出状态面板
- 你回答四个问题（世界 / 你是谁 / 身边那个人 / 基调）之后，模型调 `narrative(action="setup")` 写入世界包，`configured` 变 `true`

```json
{
  "action": "setup",
  "world": {
    "title": "民国谍战 · 上海 1937",
    "identity": "你是「上海谍影」的叙事引擎。只写故事，不解释不建议不说教。",
    "player": "叶卿红，军统译电员，实际身份待定",
    "tone": "冷峻、短句，动作先于台词",
    "banned": ["他平淡地说", "她微微一笑"]
  },
  "characters": [
    { "name": "叶卿红", "triggers": ["叶卿红", "她", "女主"], "text": "……" },
    { "name": "高桥勇", "triggers": ["高桥", "日本人"], "text": "……" }
  ],
  "scenes": [
    { "name": "76 号审讯室", "triggers": ["审讯", "76号"], "max": 8 }
  ]
}
```

`setup` 会做四件事：写三个包、把旧账本备份成 `state.backup.json`、把新账本重置到第 1 天、**自动进入第一个场景零件**（写入 `scene.id/name/location`、`life.max/exit`，`used=0`）。不这么做的话 `life.max` 会停在 0，14 轮寿命只是躺在 scenes.json 里的一句摆设。

**想换一局**：把 `world.json` 里的 `configured` 改回 `false`（或者直接删掉 `.narrative/packs/` 让它重新释放），下一次对话就会重新问一遍。

> 这条流程原本应该属于 0.3 骨架里的「进入端口 → 初始化操作」，第一版漏做了，所以曾经无论怎么重开都是示例世界。现在补上了。

---

## 四个包怎么改

### world.json

```json
{
  "title": "末日恋爱",
  "engineName": "末日恋爱叙事引擎",
  "identity": "你是「……」。不是助手，不解释，不建议，不说教。",
  "player": "盖亚，22 岁，穿越者，系统持有者",
  "rules": {
    "law": ["玩家说的算数", "说不清的以新的为准", "都不管用就问"],
    "style": "冷峻、短句、少形容词。动作先于台词。",
    "banned": ["他平淡地说", "她微微一笑"]
  }
}
```

`banned` 会直接变成开机卡里的「这一轮不许」，最多取 3 条。

### cards.json

```json
{
  "budget": 2400,
  "cards": [
    { "id": "nia", "name": "妮娅", "load": "always", "priority": 90,
      "triggers": ["妮娅", "她"], "text": "黑长直，泪痣……" }
  ]
}
```

- `load: "always"` 每轮都在，不受预算裁剪
- `load: "trigger"` 命中触发词才进
- **递归触发**：词条正文里如果出现别的词条的触发词，那个词条会被自动叫出来，深度最多 2 层

这是「网代替树」的实现：你只管在正文里自然地提到别的名字，连接自己会接上。

### scenes.json

```json
{
  "scenes": [
    { "id": "ruins-market", "name": "废墟超市探索",
      "triggers": ["超市", "补给"], "max": 8,
      "exit": ["拿到关键物资", "满 8 轮", "玩家说走了"],
      "stages": ["第 1-2 轮：入场", "第 3-5 轮：主要事件", "第 6-8 轮：收尾"] }
  ]
}
```

`max` 是寿命。引擎每轮自动 +1，到点在开机卡里明说「必须收尾」——这是治黏滞的正药：不是限制它，是给它一个能到达的地方。

`setup` 完成时自动进入第一个场景。之后换场景只用 `narrative(action="scene", id="ruins-market", location="…")`：它把 id / name / max / exit 一起写上、`used` 归零。`location` 可选——场景名是个大区（如「西灯堤·退潮暗渠」）、正文实际在更细的小地点（如「旧闸房」）时，用它把面板地点接上；省略就写场景名。**`scene.id / scene.name / scene.life.*` 是引擎保留字段，模型用 `apply` 写会被拒**，否则就会出现「只改了 location 没改 max」的空转。`apply` 写 `scene.location` 时如果和场景名完全不沾边，回执里会给一条 warn（不拒绝）。

### panel.json

```json
{
  "fields": [
    { "key": "clock.day", "label": "天数", "order": 1, "brief": true, "source": "ledger", "format": "第 {v} 天" },
    { "key": "scene.life", "label": "场景寿命", "order": 20, "brief": true, "source": "auto", "format": "{v}" },
    { "key": "attitude", "label": "她对你的态度", "order": 30, "brief": true, "source": "ai", "format": "{v}" }
  ]
}
```

`source` 三选一，这是「别让它算」落到字段级：

- `ledger` —— 从账本抄，引擎渲染，模型只念
- `auto` —— 引擎算（场景寿命、目标、物品、关系）
- `ai` —— 只有这种字段模型可以自由写（态度）

`brief: false` 的字段只出现在全版面板里。

---

## 自检三样

| 查什么 | 怎么查 | 不过怎么办 |
| --- | --- | --- |
| 格式 | 面板 → 叙事 → 选项，顺序在不在 | 下一轮开机卡的「不许」里加一条 |
| 数字 | 账本里的数有没有出现在面板段 | 同上，点名是哪几个数 |
| 寿命 | 场景用了几轮 | 到点就要求在开机卡里收尾 |

**关键：不合格不会重试到死。** 它变成下一轮的一条硬约束，模型下一轮必须照做。这就是 0.3 说的「自检要有出口」。

自检在**新玩家回合开头**对**上一轮终稿**只跑一次：此时账本还停在上一轮结束的状态，不会把「本轮中途扣了 SP」误判成「上一轮抄错」。第一段叙事产出之前（只有开局问候）不跑。

面板展开后能看到上一轮的判定，三个 ✓/✗ 就是这三样。

模型也可以主动交卷：`narrative(action="check", text="…本轮打算输出的内容…")`。

---

## 工具

一个工具，动作：

```
read     看面板；默认还回物品/关系/最近 8 个标记/日志摘要；detail:"full" 回全量
apply    交变更单据（被拒则状态不变）；成功后回执带最新可抄面板 + 同样的账本速览
validate 只校验
save / load / list / reset
cards    列词条，带 text 可以试命中
scene    列场景，带 id 可以进入
check    对一段文本跑自检三样
packs    看包内容，带 name 看某一份
version  版本检查（package.json / 运行时 / 内核 / 界面标签 + engines.dsh）
```

单据统计按 `set / inc / push / consume`。场景字段只留内容两件：`scene.location`、`scene.summary`；切场景、寿命上限、寿命计数都归引擎。

0.2.2 起账本的数字层真的能动了（0.2.1 里 goals 只能 push、progress 永远 0）：

- `set goals.<id>.progress` / `inc goals.<id>.progress`（0~100）；`set goals.<id>.status`（active/done/failed）；`set goals.<id>.text`
- `set journal.<seq>.text` / `set journal.<seq>.day`：只此一个入口允许改旧日志（洗错字）；新日志仍然只能 `push`
- 目标 id 会出现在开机卡「目标：…（20% · g1）」和 read 回执里，模型能直接引用

```json
{ "action": "apply", "note": "把膏包交给贺知县",
  "ops": [
    { "op": "consume", "path": "inventory", "value": { "name": "阿芙蓉膏一包", "qty": 1 } },
    { "op": "set", "path": "flags.已交膏包", "value": true }
  ] }
```

普通单据示例：

```json
{ "action": "apply", "note": "超市搜到第二层",
  "ops": [
    { "op": "inc", "path": "resources.sp", "value": -8 },
    { "op": "inc", "path": "clock.day", "value": 1 },
    { "op": "push", "path": "journal", "value": { "text": "仓储间的门开了" } }
  ] }
```

---

## 面板

右侧会话面板里的「叙事引擎」小节（排在「环境」下面），默认展开。收起后只留一行摘要，展开看：

- 状态面板（简版 / 全版可切）
- 场景零件 + 寿命进度条（到点变黄）
- 上一轮自检三样 + 下一轮约束
- 本轮命中的词条 + 被预算裁掉的词条

数据来自 Host 的只读路由 `/narrative/state?session=…`，带同源鉴权。

---

## 版本与版本检查

- 插件管理列表显示的是 `locale/*.json` 的 `meta.title`，所以标题里直接带版本：`叙事引擎 v0.2.2` / `Narrative Engine v0.2.2`。**每次升版本要一起改 locale/zh.json、locale/en.json**，否则 `check:version` 失败。
- 一致的真值是 `package.json` 的 `version`；`index.js` 的 `ENGINE_VERSION`、`engine.js` 的 `ENGINE_VERSION` 必须等于它。
- 插件管理页「叙事引擎」详情底部（`plugins.detail.section` slot）新增「版本检查」小节：读 `/narrative/version`，显示插件包 / 运行时 / 内核 / DSH 兼容范围，带「再检查一次」。改了源码但还没重载时，它会明确显示「运行时旧版本 ≠ package.json 新版本——需要重载插件」。
- 叙事模式会话侧栏的「叙事引擎」面板里也显示同一份「版本检查」；`/narrative/state` 带 `versionCheck`；`narrative(action="version")` 也能查。
- `package.json` 已声明 `engines.dsh: "^0.3.0-rc.4"`，由 DSH 插件管理器做兼容性检查；不满足的 DSH 版本会得到 `incompatible-version`，不会静默加载。
- CLI：`node scripts/check-version.mjs`（或 `npm run check:version`）；四项一致返回 0，不一致退出码 1 并列出是哪项。

---

## 验证

```powershell
& '<node>' --test tests/engine.test.mjs tests/packs.test.mjs tests/runtime.test.mjs tests/version.test.mjs
```

当前 52 条（含 9 条走真实临时 `.narrative` 的 runtime 测试 + 3 条版本检查测试），覆盖账本原子性、时间不倒流、词条递归、预算裁剪、面板两套、开机卡主干行数上限（词条块另计，命中 4 条全在）、自检三样、按回合幂等 / 寿命只推一次、setup 自动进场景、引擎字段保护、账本速览、consume、goals 进度 / journal 更正、reset+setup 重贴卡、scene location 参数、版本一致性 / engines.dsh / narrative(action="version")。
本次修复的回归测试在 `tests/runtime.test.mjs`、`tests/version.test.mjs`；如果宿主限制子进程，可用 `node --test --test-isolation=none ...`。

实测清单见交付说明。

---

## 实现要点（踩过的坑，别再踩一遍）

**1. 开机卡不能去改用户那条消息。**

宿主交给 pre-step 的消息对象是冻结的（`Object.isExtensible === false`），直接改 `content` 会静默失败——不报错、不抛异常，卡就是贴不上，日志里也看不出来。

正确做法是**追加一条独立消息**：

```js
const base = await next()
const merged = [...(base.messages ?? [])]          // base.messages 可能是空的
for (const m of payload.messages ?? []) if (!merged.includes(m)) merged.push(m)
merged.push({ id: randomUUID(), role: 'user',
  content: [{ type: 'text', text: card.text }],
  source: { kind: 'plugin:narrative-engine', plugin: 'narrative-engine' } })
return { ...base, messages: merged }
```

注意 `source.kind` 不能写作 `'plugin'`（那是已退役的旧来源），要写成 `plugin:<名字>`。

**2. 幂等键认「最近一条玩家消息之后的卡」，既不是当前 step 的 merged，也不是 `turn` 字段。**

工具续步时当前 step 的 `merged` 里没有上一步的卡——拿它判断就会**每个 step 贴一张**（实测 129 张正式卡 / 31 个叙事回合）。
现在从 `agent.session.deriveMessages()` + 本步 merged 拼出历史，从末尾往前找：先遇到本插件的卡 → 本回合已贴；先遇到玩家消息 → 还没贴。开局卡与正式卡用不同标记，setup 完成会补一次正式卡。`agent/pre-step` 不再依赖 `payload.turn` 去重。

**3. 工作区目录从会话头取。**

`workingDirectory.defaultDirectory` 是部署兜底值（本机是 profile 目录），不是会话工作区。
`agent.session.header.cwd` 才是会话创建时定死的那个目录；拿不到时再退到 `workingDirectory.get(session)`、最后退到根会话。

**4. 兜底锚定必须单独存在。**

pre-step 万一没跑到，系统提示里的那段短锚定（身份 / 现在 / 寿命 / 顺序）是最后一道保险。
它刻意做得比开机卡短——不跟主通道抢 token。

---

## 已知边界

- 仍是单工作区：状态跟着最近活跃的会话走，多会话并存会串
- 词条检索是按字符串命中，不做语义匹配（够用，也便宜）
- 自检看的是上一轮输出，滞后一轮；它防的是"一直错"，不是"这一轮错"
- 面板文案固定中文，没接 Client locale

---

## 下一版该往哪走

按 0.3 那张图，还没做的两件：

1. **一局的收尾**：存档 / 退出 / 换零件 / 开新局的操作面
2. **进入端口**：让玩家能直接改包，不用去翻 JSON

但按 0.3 最小可运行版的说法——先跑十轮，用那张表数据决定改哪里。这三样现在都能验，别急着加第四样。

---

## 参与、反馈、许可

- 报告 bug / 提建议：用 [Issues](https://github.com/WINGNIA/dsh-narrative-engine/issues) 里的模板。
- 想改代码：先看 [CONTRIBUTING.md](CONTRIBUTING.md)；跑测试用 `npm test` 或上面「验证」里的 `node --test` 命令。
- 参与本项目即表示同意 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- 本项目采用 [MIT License](LICENSE)。
