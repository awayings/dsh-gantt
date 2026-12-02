# DSH 隔离与可见性:能力矩阵与三角色工作区方案

> **这是研究笔记,不是契约。** 和 [dsh-context/](dsh-context/README.md) 同一性质:描述
> DeepSeek Harness(以及 `/data/dsh-home/profiles/web` 里装的插件)的内部行为,给迁移与
> 多角色分家做依据。它不描述 `dsh-gantt` 本身,也不构成兼容性承诺。
>
> 写成于 2026-12-02,依据本机 `/data/app/node_modules/@deepseek-ai/` 的安装版本与
> `/data/dsh-home/profiles/web/node_modules/` 下的插件。**行号会漂移**,事实以源码为准;
> 本文每条结论后面都标了出处,方便以后重验。

---

## 〇、先立两个轴

「谁能看见我、我能看见谁」不是一个问题,是两件事:

| 轴 | 问的是什么 | 由什么决定 |
|---|---|---|
| **隔离轴** | 凭什么分家 | 五种键(目录 / 项目根 / 会话 / 分支 / preset) |
| **可见轴** | 谁在上下文里 | 三层(常驻 / 按需 / 结构性看不见) |

一句话记住:

> **文件跟着 `cd` 走,记忆跟着会话走,人格跟着 preset 走。**

三者挂在不同的键上,所以"搬工作区"、"换目录"、"换 preset" 是三件互不覆盖的事。

---

## 一、隔离轴:五种键

| 键 | 由谁决定 | 什么时候锁定 | 挂在它上面的能力 |
|---|---|---|---|
| **cwd(目录字符串)** | 会话创建时的路径 | **创建时,之后不可变** | 会话分桶、memory `project`/`key`、dtodo `project`、daily 标签、skill/AGENTS 的解析起点 |
| **projectRoot(项目根)** | 最近的含 `.git` 祖先;找不到就是 cwd 自己 | **每次请求现算**(cwd 变则变) | skills 的 project 两层、AGENTS.md 项目链起点 |
| **会话 id** | 会话创建 | — | gantt `focus`、`work_sessions`、`schedule this_session`、轨迹、子 agent 树 |
| **git 分支** | 仓库状态 | 现算 | `key` 轨的 branch 过滤、worktree 并行 |
| **preset id** | 创建后**首轮之前**选 | **首轮跑完即锁死** | 工具集、人格、skill 根组合、模型路由 |

### 1.1 cwd 是不可变的,`cd` 改的是别的东西

```js
// dsh-memory-evolve/lib/store.js:481
projectHash(cwd) = sha1(cwd).slice(0, 12)          // 原始字符串,不做归一化
```

```js
// dsh-memory-evolve/lib/index.js:597,1207,1389,1437
const cwd = exec?.agent?.session?.header?.cwd
```

`header.cwd` 只在会话创建时写入,之后**没有任何代码再改它**。而 `cd` 改的是另一个对象:

```js
// dsh-tool-working-directory/lib/index.js:41
ctx.workingDirectory.ensure(agent, signal) / .set(agent, args.cd, signal)

// dsh-api-session-controller/lib/index.js:3183-3186
cwd = observation.projections.values.workingDirectory ?? observation.header.cwd ?? defaultDirectory
```

**结论:`cd` 不会分裂记忆,也不会污染别人的桶。** 在一个工作区的会话里 `cd` 到任何子目录,
记忆照样写回创建时的那个桶。

### 1.2 最容易被忽略的坍缩:projectRoot ≠ cwd

```js
// dsh-agent-instructions/lib/index.js:649-657  (.git 是唯一默认标记,见 :16)
findProjectRoot(cwd) { 从 cwd 往上找含 .git 的目录;走到 / 还没找到 → return resolve(cwd) }
```

| 用途 | 用哪个键 | 出处 |
|---|---|---|
| memory `project` / `key`、dtodo `project` | **原始 cwd 字符串** | `dsh-memory-evolve/lib/store.js:481` |
| skills 的 `.dsh/skills`、`.agents/skills` | **projectRoot** | `dsh-skill-filesystem/lib/index.js:160-173` |
| AGENTS.md 项目链的起点 | **projectRoot** | `dsh-agent-instructions/lib/index.js:748,1100` |

**记忆不会因为上层的 `.git` 而合并,但技能和 AGENTS.md 会往上跑。**
这就是第五节第 6 条那个坑的根:`/data/home/clawd/projects/easy_tdx-dispatch` 自己没有 `.git`,
projectRoot 会落到 `/data/home/clawd`,技能目录去 `/data/home/clawd/.dsh/skills` 找。

### 1.3 preset 是首轮锁

```js
// dsh-agent-preset-registry/lib/index.js:766-775
async select(agent, agentPreset) {
  ... if (boundary.openTurnStartSeq !== null || boundary.lastTurn > 0)
        throw new RemoteError("agent-preset/locked", "This session has already started")
```

preset 选择的记录写进会话日志(`agent-preset/selected`),之后想换只能**重开会话**。
子 agent 的规则:

- `subagent` / `workflow`:不显式指定时继承父级已组合的 preset
  (`dsh-subagent/lib/index.js:294`:`selectedPreset ?? parent.ctx.get("agentPresets")?.composedPreset(parent.ctx)`)。
- `subagent` 的 `cwd` 参数会**覆写**子会话的工作目录(`dsh-tool-subagent/lib/index.js:369,456`),
  所以子会话的 memory 桶跟着它走。
- `subagent_fork` 继承父级上下文,因此**不允许**另选 preset
  (`dsh-subagent/lib/index.js:3270`: `UNSUPPORTED_CAPABILITY`)。

---

## 二、能力矩阵

「全局」= 所有工作区共用一份;「按 cwd」= 一工作区一份;「按会话」= 一对话一份。

| 能力 | 隔离键 | 粒度 | 进上下文吗 | 跨界手段 |
|---|---|---|---|---|
| 工作区登记 | 目录路径 | 全局一份 `workspace.json` | 否 | Web GUI 建;agent 无此工具 |
| 会话历史 | cwd → 目录分桶 | 按 cwd | 只有本会话 | `bash` 直接读别的目录(无墙) |
| `AGENTS.md` 用户全局链 | 无(全局) | 全局 | **常驻** | 就是共享的 |
| `AGENTS.md` 项目链 | projectRoot → cwd | 按 projectRoot | **常驻** | 子目录再放一份;文件触达即增量发现 |
| skills 用户层 | 无(全局) | 全局 | **目录常驻**,正文按需 | 共享 |
| skills 项目层 | projectRoot | 按 projectRoot | 同上 | 符号链接目录(被发现器跟随) |
| skills bundled | 安装包 | 全局 | 同上 | 不能按工作区关 |
| memory `user` | 无(全局) | 全局 | **每轮注入** | 就是共享的 |
| memory `memory` | 无(全局) | 全局 | **每轮注入** | 就是共享的 |
| memory `key` | cwd(+分支) | 按 cwd | **每轮注入** | 无受支持路径,只能 `cat` |
| memory `project` | cwd | 按 cwd | **从不注入**,按需读 | 同上 |
| memory `daily` | 无(全局,按天) | 全局 | **从不注入**,按需读 | 就是共享的 |
| dtodo `life`/`work` | 无(全局) | 全局 | 按需(`dtodo list`) | 就是共享的 |
| dtodo `project` | cwd | 按 cwd | 按需 | 支持 `cwd` 参数跨项目查 |
| dtodo `daily` | 无(按日期) | 全局 | 按需 | 就是共享的 |
| gantt 任务树 | 无(单库) | 全局 | 聚焦链路常驻 | 就是共享的(这是它的价值) |
| gantt `focus` / `work_sessions` | 会话 id | 按会话 | 有聚焦任务时常驻 | 面板点选换聚焦 |
| `schedule` | 目标会话 | 按条目 | 到点投递 | `new_once`/`new` 继承创建者的 cwd 与 preset |
| 子 agent | cwd(可覆写)+ 继承 preset | 按会话 | fork 带历史前缀 | 显式传 `cwd`/`preset` |
| 模型路由 | profile | 全局 | — | 需改 profile/preset |
| MCP servers / 渠道 | profile | 全局 | 工具说明常驻 | 就是共享的 |

**读法**:凡是「常驻」的,都在每轮 token 账单里;凡是「按 cwd」且「常驻」的(`key`),
就是分家的主战场——它是唯一既按工作区隔离、又自动进上下文的东西。

---

## 三、可见性三层

### 3.1 每轮常驻(付 token)

1. 系统提示词(persona + 工具说明,含 gantt 的六件套)
2. `memory:snapshot`:**`user` + `memory` + `key`** 三条轨
3. skill **目录**(只有 `name` + `description`,不含正文)
4. `AGENTS.md` 链(用户全局链 + 项目链,各 64KB 预算)
5. gantt:`gantt:protocol` 静态段 + `gantt:focus` 聚焦链路(有聚焦任务时)

### 3.2 按需拉取(调工具才付)

`project` / `daily` 记忆、skill 正文、`dtodo list`、`gantt_context`、任何文件内容。

源码里写得很直白:

```js
// dsh-memory-evolve/lib/index.js:83
// daily / project memory (per-turn proactive writes — never injected, see renderSnapshot)
```

### 3.3 结构性看不见

- 别的 cwd 的 `key` / `project`(除非 `bash cat`,无受支持通道)
- 别的会话的历史(除非解包 session JSONL)
- 别的 preset 才挂的工具(工具集来自 preset 组合)
- 别的 projectRoot 的 skills(发现器只读 cwd 对应的那一个 projectRoot)
- 没有 cwd 的会话:**完全没有 `key` 注入**(`index.js:597` 的 `keyAgent` 直接是 `undefined`)

---

## 四、实测:本仓库就是隔离样本

同一台 DSH、同一个用户,两个工作区的会话看到的技能目录不一样:

| | `/data/home/ws-plugin`(本会话) | `/data/home/personal` |
|---|---|---|
| projectRoot | 自己(无 `.git`,回退 cwd) | 自己(有 `.git`) |
| 项目技能根 | `.dsh/skills` 不存在 | `.dsh/skills/` = `llm-wiki`、`hermes-history` |
| 技能目录里有 `llm-wiki` 吗 | **没有** | 有 |
| `key` 注入内容 | dsh-gantt 的开发约定 | 个人 wiki 的读写纪律 |

**这就是「技能根按工作区隔离」的活证据**:不是靠意志,是靠目录。
`memory key` 同理——本次会话注入的是 gantt 的提交/部署约定,而不是个人 wiki 的规矩。

---

## 五、八个坑(都验过)

1. **路径字符串不归一化。** `projectHash` 直接 `sha1(原始字符串)`,不去尾斜杠、不 `realpath`、
   不向上归一到项目根。`/data/home/personal` 和 `/data/home/personal/` 是**两个桶**。
   而 `projectLabel`(`store.js:494`)会去尾斜杠——所以标签一样、桶不一样,最难查。

2. **从子目录建会话 = 新桶。** GUI 默认用工作区根,但脚本/调度/`subagent cwd=` 传别的路径,
   就会静默多一个桶,表现为"记忆丢了"。

3. **子 agent 的 `cwd` 会改写记忆落点。** `subagent(cwd: ...)` 让子会话把 `project`/`key`
   写进另一个桶。派活时别顺手改 cwd,除非你就是要它记在那儿。

4. **preset 首轮锁死,fork 不能换。** 走错门只能重开会话;`subagent_fork` 想换 preset 会直接报
   `UNSUPPORTED_CAPABILITY`。

5. **`daily` 是全局混轨。** 所有工作区写进同一个 `daily/YYYY-MM-DD.md`,靠标签区分:
   `[HH:MM] [git 分支] [标签] 正文`(`store.js:674`)。标签取 `projectLabel` = **basename**
   (basename 少于 3 字符或是纯数字时退化成两段)。所以两个都叫 `invest` 的工作区在每日日志里
   **无法区分**。

6. **projectRoot 会上移。** 子目录没有自己的 `.git` 时,技能目录和 AGENTS.md 项目链挂到上层仓库。
   自己 `git init` 一次就解决。

7. **开了 sync 之后 `project` 桶换名。** `todo.js:187-191`:sync 已初始化的项目用 `projectId`
   目录,否则才用 `projectHash` 目录。同一份记忆在两种状态下路径不同。

8. **AGENTS.md 挂"触达",不挂 `cd`。** 初始链按会话工作目录算,之后是 `read`/`write`/`edit`
   成功触达更深目录时**增量**补进来,内容没变不重复注入。本文写作过程中就现场发生过一次:
   读到 `dsh-gantt/docs/reference/**` 之后,下一轮就多了一条
   `Additional instructions from: dsh-gantt/AGENTS.md` —— 我没有 `cd`。

---

## 六、方案:三个角色、三个工作区

| | W1 内容生产 | W2 个人空间 | W3 投资研发 |
|---|---|---|---|
| 干什么 | 投资内容 → 文章/视频 | 日记式助手、过往与建议 | easy-tdx 因子开发派单 |
| 目录 | `/data/home/clawd/invest` | `/data/home/personal` | `/data/home/clawd/projects/easy_tdx-dispatch` |
| `.git` | ✅ 自己有 | ✅ 自己有 | ❌ **要 `git init`** |
| projectRoot | 自己 | 自己 | 会落到 `/data/home/clawd`(**修掉**) |
| 常驻记忆 | `key` 自己的口径 | `key` 自己的规矩 | `key` 自己的契约 |
| 项目技能 | 写作/发布流程 | `llm-wiki`、`hermes-history` | 派单/复核流程 |
| 人格 | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` |

### 6.1 三层分工(谁管什么,别串)

| 要放的东西 | 放哪 | 生效时机 | 为什么不是别处 |
|---|---|---|---|
| 人格、规矩、口径 | `<工作区>/AGENTS.md` | 下一轮(热加载) | 改一次就生效,不用重启、不用重开会话 |
| 能力、流程 | `<工作区>/.dsh/skills/` | 下一轮(有 watcher) | 随工作区隔离,自动发现 |
| 工具白名单、模型路由 | preset | 重开会话才换 | 只有它真管工具集 |
| 结论、决策、踩坑 | `memory key` | 确认后下一轮 | 唯一"既隔离又常驻"的轨 |

**preset 只在两种情况下动**:要砍工具(比如长跑会话只给 `gantt_agents`/`gantt_delegate`
——`gantt-long-run` 就是现成例子),或要指定模型路由。

### 6.2 记忆分角色,能力共享

- **能力**跟 `cd` 走:数据、脚本、技能目录(可符号链接)、`AGENTS.md` 都能跨角色借。
  文件系统没有墙(`danger-full-access`),所以"共享"不需要设计。
- **记忆**跟会话走:`key`/`project` 物理隔离,`cd` 借不来。
- **混合使用**走两条全局轨:`daily`(时间线,带 `[标签]`)与 `user`(关于这个人的事实)。
  跨角色的判断与口径**不要**放进这两条轨,否则就等于把墙拆了。

### 6.3 为什么不是「1 个工作区 + 3 个 preset」

1. **preset 隔不了记忆。** memory 只认 cwd,三个角色共用一个 cwd 就是共用一份 `key`——
   第一批结论就串味了。这是硬伤,后面几条都只是加分项。
2. **preset 是完整组合,不是增量。** 每个 preset 要自己列一遍 `plugins`,DSH 升级新增的标准插件
   不会自动进来,要维护三份且容易静默缺件。
3. **preset 首轮锁死,fork 不能换。** 走错门只能重开会话,而"换个角色干活"本该是廉价动作。
4. **改一次要动三处。** 人格和规矩改 `AGENTS.md` 是热加载;改 preset 要写 `presets.json` 或重启。

反过来,**工作区不是仓库**:数据靠符号链接(`zhangjing_wiki` 已经这样),没有"搬家成本",
所以"少建工作区"省不下什么。

---

## 七、验收清单

新工作区开工后,逐条过一遍(能查出问题,而不是"感觉没问题"):

1. **技能目录对不对**:在新会话里说「自检:列出你能用的技能」。只该出现该角色的。
2. **桶分家了没有**:
   `ls /data/dsh-home/memories/projects/$(printf %s "<cwd>" | sha1sum | cut -c1-12)`
   应出现 `MEMORY.md` / `KEY.md`;没有就是还没写过。
3. **`key` 注入对不对**:看第一轮系统提示词里「本项目关键记忆」那几条,应该是这个角色的。
4. **projectRoot 对不对**:`git -C <cwd> rev-parse --show-toplevel` 必须等于 `<cwd>`;不等就
   `git init`(第五节第 6 条)。
5. **daily 标签能不能认出角色**:标签只有 basename,命名别撞车(第五节第 5 条)。
6. **会话从哪个目录起**:一律从工作区根起,不要从子目录起,不要用 `subagent(cwd=)` 图省事。
7. **preset 选在开会话时**:首轮之后就改不了了。

---

## 八、速查

### 8.1 已验证的记忆桶

| `sha1(cwd)[:12]` | cwd |
|---|---|
| `ab59bdbac583` | `/data/home/ws-plugin` |
| `8febe792748e` | `/data/home/ws` |
| `5ecdded47249` | `/data/home/personal` |
| `08d7c394826a` | `/data/home/personal/zhangjing_wiki`(只在从子目录建会话时才会出现) |

### 8.2 落盘位置

| 东西 | 路径 |
|---|---|
| 工作区登记 | `/data/dsh-home/storages/workspace.json` |
| 会话 | `/data/dsh-home/sessions/--<cwd 变形>--/<session-id>/` |
| 记忆(全局) | `/data/dsh-home/memories/{USER.md,MEMORY.md,daily/YYYY-MM-DD.md}` |
| 记忆(按 cwd) | `/data/dsh-home/memories/projects/<hash>/{MEMORY.md,KEY.md}` |
| 待办 | `.../TODO-life.md`、`TODO-work.md`、`projects/<hash>/TODOS.md`、`daily/*.todo.md` |
| preset 定义 | `/data/dsh-home/my-agent-preset/presets.json` |
| profile 覆盖 | `/data/dsh-home/profiles/web/cordis.patch.yml` |

### 8.3 源码索引(会漂移,重验用)

| 事实 | 出处 |
|---|---|
| `projectHash` = `sha1(cwd)[:12]`,不归一化 | `dsh-memory-evolve/lib/store.js:481` |
| `projectLabel` = basename(会去尾斜杠) | `store.js:494-503` |
| daily 条目标签 `[HH:MM] [git] [label]` | `store.js:669-676` |
| 快照只注入 user/memory/key | `index.js:546-640`(key 取 `header.cwd`,:597) |
| project/daily 从不注入 | `index.js:83` |
| `header.cwd` 的读取点 | `index.js:597,1207,1389,1437,1804` |
| dtodo 四轨路径 | `todo.js:14-20,177-191` |
| `findProjectRoot`(标记 `.git`,找不到回退 cwd) | `dsh-agent-instructions/lib/index.js:16,649-657` |
| `ancestorChain` | `dsh-agent-instructions/lib/index.js:664-677` |
| skills 六层根与 rank | `dsh-skill-filesystem/lib/index.js:160-173` |
| preset 首轮锁 | `dsh-agent-preset-registry/lib/index.js:766-775` |
| 子 agent 继承 preset | `dsh-subagent/lib/index.js:294` |
| fork 不能另选 preset | `dsh-subagent/lib/index.js:3270` |
| 子 agent 的 `cwd` 覆写 | `dsh-tool-subagent/lib/index.js:369,456` |
| `cd` 只改投影 | `dsh-tool-working-directory/lib/index.js:41`、`dsh-api-session-controller/lib/index.js:3183-3186` |

---

## 九、一句话总结

**工作区(cwd)决定「记得什么」,`AGENTS.md` 决定「守什么规矩」,skills 决定「会做什么」,
preset 决定「手里有什么」,`cd` 只决定「眼下在哪干活」——五件事各挂各的键,
所以「能力共享、记忆分角色」不需要额外发明机制,它本来就是这套键的默认行为。**
