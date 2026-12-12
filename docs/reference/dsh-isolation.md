# DSH 隔离与可见性:能力矩阵与三角色工作区方案

> **这是研究笔记,不是契约。** 和 [dsh-context/](dsh-context/README.md) 同一性质:描述
> DeepSeek Harness(以及 `/data/dsh-home/profiles/web` 里装的插件)的内部行为,给迁移与
> 多角色分家做依据。它不描述 `dsh-gantt` 本身,也不构成兼容性承诺。
>
> 写成于 2026-12-02,2026-12-07 补了第三节各层的源码复核(persona、`KEY.md` 注入、`AGENTS.md`
> 链、personal 工作区、MCP 隔离),依据本机 `/data/app/node_modules/@deepseek-ai/` 的安装版本与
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

这一节换一条分类轴:第二节按「隔离键 × 是否常驻」排,这里按「**token 什么时候花出去**」分。
三层 = 三种进入上下文的方式:常驻 = 注册进 `PromptContext` 每轮自动渲染;按需 = 调工具时正文才进来;
看不见 = 没有任何受支持通道够得到。末尾每项都附**本会话实证**(2026-12-07「各层记忆隔离性分析」,
cwd `/data/home/ws-plugin`,session `4a4224e6-3887-4545-abe1-75fe3b5f0db2`)。

### 3.1 每轮常驻(付 token)

1. 系统提示词(persona + 工具说明,含 gantt 的六件套)
2. `memory:snapshot`:**`user` + `memory` + `key`** 三条轨
3. skill **目录**(只有 `name` + `description`,不含正文)
4. `AGENTS.md` 链(用户全局链 + 项目链,各 64KB 预算)
5. gantt:`gantt:protocol` 静态段 + `gantt:focus` 聚焦链路(有聚焦任务时)

#### 3.1.1 persona 从哪读(2026-12-07 复核)

上面第 1 条的 persona 不是从某个 `persona.md` 读的,是一条 **patch → config → section** 的链:

| 环节 | 位置 | 事实 |
|---|---|---|
| 段位与注册 | `dsh-system-prompt/lib/index.js:10-46,216-244` | Config 持 `personaPrefix` / `personaSuffix`,注册成 `deployment:persona-prefix`(order **0**)与 `deployment:persona-suffix`(order **10200**);另有固定的 `harness:identity`(order -1000)= "You are an AI agent powered by DeepSeek Harness." |
| 全局默认值 | `dsh-base/cordis.patch.yml:528-531` → `dsh-web-app/cordis.patch.yml:17-20` | base 是空串,web bundle 覆盖成 `You are a coding agent powered by the {{model}} model.`;`{{model}}` 渲染时替换成当前模型 |
| 用户覆盖 | `/data/dsh-home/profiles/web/cordis.patch.yml` | 本profile **没有** `system-prompt` 行,所以走 web bundle 默认 |
| preset 遮蔽 | `dsh-persona/lib/index.js:35-47` | preset 里挂 `dsh-persona`,用**同名 section** 注册,覆盖而不是追加(不会重复)。`standard`/`ptc` preset 各带同一句 prefix(`dsh-web-app/presets/standard.patch.yml:11-14`);`gantt-long-run` 带自己的「你是甘特长城分发者…」(`dsh-gantt/cordis.patch.yml:29-30`,可读副本 `docs/long-run-persona.md`);`minimal` 用 `complete: true` 把整份提示词换成一句 persona |

所以「人格跟着 preset 走」(第一节第 24 行)的出处在此:改人格要么改 profile patch(全局,重启生效),
要么在 preset 里挂 `dsh-persona`(重开会话生效)。**AGENTS.md 不是人格**,它是「规矩」,热加载。

**本会话实证**:系统提示词里先是固定的 `harness:identity`,接着是
`You are a coding agent powered by the go-free model.` —— `{{model}}` 被解析成当前模型
`go-free`(profile patch 的 `agent-default-model`,`cordis.patch.yml:18-22`)。本会话无聚焦任务,
`gantt:protocol` 静态段仍在,`gantt:focus` 缺席。

**本会话实证(其余常驻项)**:

- `memory:snapshot`:注入的是 `key` 桶 `ab59bdbac583`(`/data/home/ws-plugin`)的 5 条 dsh-gantt
  约定;全局 `user`/`memory` 实际为空(`USER.md` 1 字节、`MEMORY.md` 不存在),但段照样注册。
- skill 目录:清单里有 12 项(`codex-cli-calling`、`dsh-doc`…),每项只有 name+description;
  为查 persona 我才用 `skill` 工具把 `dsh-doc` 正文拉进来。
- `AGENTS.md`:本会话出现 `Additional instructions from: dsh-gantt/AGENTS.md` —— 读到
  `dsh-gantt/docs/reference/**` 后增量注入的(第五节第 8 条),我没有 `cd`。

#### 3.1.2 5 条约定怎么对上 KEY.md(2026-12-07 复核)

不是「另外一份记忆」,就是那个桶里的 `KEY.md` 文件,原文逐条搬进快照:

| 环节 | 位置 | 事实 |
|---|---|---|
| 桶名 | `dsh-memory-evolve/lib/store.js:481-483,589-610` | `projectHash(cwd) = sha1(cwd).digest('hex').slice(0,12)` → `ab59bdbac583`;`locate('key', agent)` → `memories/projects/<hash>/KEY.md`,`project` 轨同目录但写 `MEMORY.md` |
| 读取 | `store.js:712-715,784-788` | `entriesOf('key')` → `readRaw` 读 `readFileSync(path, 'utf8')` → `parseEntries` 按 `\n§\n` 切段 |
| 快照 | `dsh-memory-evolve/lib/index.js:597-632` | `keyAgent = agent?.session?.header?.cwd ? agent : undefined`;无 cwd 直接没有这段;按分支过滤后每条 `- ` 开头渲染 |
| 显示 | `store.js:185-194` | 全量注入时剥掉 `[summary:…]`(身份证 `[id:…]` 也剥),所以上下文里看到的是日期 + 正文,不是文件里的摘要标记 |

**本会话实证**:`KEY.md` 共 13 行、5 段(§ 在第 3/6/9/12 行),快照里就是 5 条 bullet,
顺序和日期一一对应:

| KEY.md 行 | 快照条目开头 |
|---|---|
| 1–2 | `[2026-11-14] dsh-gantt 日常开发不走 PR…` |
| 4–5 | `[2026-11-16] dsh 插件注册助手工具时…` |
| 7–8 | `[2026-11-17] dsh-gantt 的 MCP worker 契约…` |
| 10–11 | `[2026-11-17] dsh-gantt 线上形态…` |
| 13 | `[2026-11-17] dsh-gantt 客户端 markdown 渲染…` |

前 4 条文件里带 `[summary:…]`,注入时被剥掉;第 5 条没有摘要标记。本会话 cwd 不是 git
仓库(第四节第 225 行),`gitBranch` 返回 `undefined` → 不做分支过滤、5 条全进;
若带 `[branch:…]` 标记则只在当前分支命中时进(`store.js:79-92`,`index.js:600-605`)。
同目录的 `KEY-archive.md` 与 `MEMORY.md` **不注入**——前者是归档,后者是 project 轨。

#### 3.1.3 AGENTS.md 链怎么处理(2026-12-07 复核)

这条链由 `dsh-agent-instructions` 插件管,和 persona、和记忆轨都是**不同机制**:
它不是系统提示词的一个 section,而是插件合成的 user 角色 `<system-reminder>` 消息。

| 环节 | 位置 | 事实 |
|---|---|---|
| 配置 | `dsh-agent-instructions/lib/index.js:16-31`;base `cordis.patch.yml:307-310`、web preset `presets/cordis.patch.yml:18-21` | 候选文件 `AGENTS.md`、`CLAUDE.md` + `.local` 覆盖;根标记 `.git`;`maxBytes` 每条链 65536(用户全局链、项目链各一份,不是共享一份) |
| 基线 | `index.js:721-750,830-878,1318-1390` | 用户全局根(`$DSH_HOME/AGENTS.md`、`$AGENTS_HOME/AGENTS.md`)+ `findProjectRoot`(向上找 `.git`,找不到回退 cwd)到 cwd 的 `ancestorChain`,每个目录按候选名探测;`session/event` 首轮进基线,格式 `Instructions from: <path>` |
| 预算/去重 | `index.js:477-509,794-820,326-459` | 内容 trim 后同组重复只留最早;超预算先省掉更宽泛的,再截最具体的,输出 `omitted/truncated` 标记 |
| 动态增量 | `index.js:1264,1285-1296,1463-1518` | `tools/result` 只对 `read`/`write`/`edit` 且带 `file_path` 的执行生效;取 touched path 相对 cwd 的下级目录 `descendantDirsBetween` |
| 增量渲染 | `index.js:258-291,1096-1256` | 新增 = `Additional instructions from: <path>`;改动 = `Updated instructions from: <path>`;删除 = `Instructions removed: <path>`;按 digest/version 跳过未变文件,渲染进 `agent.inbox` 下一步 |
| 优先级 | `index.js:124,257-267` | 「more specific instructions take precedence」;不覆盖 system/developer/直接用户指令;用户全局的写「apply to all work」,项目目录的写「apply to work under `<scope>`」 |

**本会话实证**:cwd `/data/home/ws-plugin` 本身无 `.git`,`findProjectRoot` 回退 cwd,
而 cwd 根部没有 `AGENTS.md`/`CLAUDE.md`,两个用户全局根也没有该文件 → **基线链为空**。
上一轮我用 `read`/`grep` 碰了 `dsh-gantt/docs/reference/**`,触到 `dsh-gantt` 下级目录,
于是 `descendantDirsBetween` 把 `dsh-gantt/AGENTS.md` 加进 scope,下一轮前合成那条
`Additional instructions from: dsh-gantt/AGENTS.md` —— 这就是你看到的整段注入,
它**不是**因为改了 persona,也不是因为 `cd`(工作目录投影没动)。

#### 3.1.4 personal 工作区的 `AGENTS.md` / `README.md` 会不会触发(2026-12-07 复核)

结论:**两者都不会在本会话触发**;把会话 cwd 换成 `/data/home/personal`,
也只有 `AGENTS.md` 会作为基线自动注入,`README.md` 永远不是指令候选。

| 情形 | `personal/AGENTS.md` | `personal/README.md` |
|---|---|---|
| 本会话(cwd=`/data/home/ws-plugin`) | 不进基线、不进增量 | 不进任何自动通道 |
| cwd=`/data/home/personal` 的会话 | 基线命中(该工作区自身的规矩) | 仍不进自动通道,只能 `read` 按需看 |

- **基线**:两个用户全局根由 `resolveDshHome()` / `resolveAgentsHome()` 给出,
  实测为 `/data/dsh-home` 与 `/data/home/.agents`,固定探 `<root>/AGENTS.md`
  (`index.js:161-178,555-572`),两个文件当前都不存在。项目链从 `findProjectRoot(cwd)`
  到 cwd 逐目录探候选;本会话 cwd 无 `.git` → root 回退 ws-plugin,链里只有 ws-plugin,
  personal 是**兄弟目录**不在链上。反过来,personal 自己有 `.git`,所以以它为 cwd 的
  会话 root=personal,自然探到 `personal/AGENTS.md`(那份「每次开工先读 wiki/history」)。
- **增量**:`tools/result` 只对 `read`/`write`/`edit` 的 `file_path` 取
  `descendantDirsBetween(root=cwd, touchedPath)`;该函数算 `relative(cwd, dirname(touched))`,
  一旦 `..` 开头就返回 `[]`(`index.js:684-690`)。所以本轮我 `read` 过
  `/data/home/personal/AGENTS.md` 和 `README.md`,下一轮仍只注入 `dsh-gantt/AGENTS.md`,
  没有 personal 的痕迹——**读别的工作区的文件不会把那边的规矩带过来**。
- **`README.md`**:候选名只有 `AGENTS.md`、`CLAUDE.md` 及对应 `.local` 覆盖
  (`index.js:16-18`),插件全文没有 README 这个候选;`personal/README.md:9`
  写的「`AGENTS.md` 给 agent 的工作区指令(DSH 自动加载)」说的是前者,
  不是 README 自身。README 只能作为普通文件在 3.2 层按需拉取。
- **跨会话**:别的会话的 scopeMessages 不投影进来(3.3),所以即便 personal 会话
  已经加载过它的 AGENTS.md,也不会漏到本会话。

#### 3.1.5 MCP 工具/资源的隔离维度(2026-12-07 复核)

结论:**MCP 默认没有工作区(cwd)隔离——它是 Host/profile 级全局能力**,所有工作区、
所有会话、所有 preset 共用同一批服务器和工具。但「可见性」这一层可以按 scope 定制,
preset 有几种有限手段,**做不到**「只有某个工作区才看得见某台 MCP 服务器」。

**本会话实证**:`mcp__siyuan__*` 一串工具(`sql`/`block`/`search` 等)和
`list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource` 常驻工具清单,
来源是 profile 的 Host 级 `mcp-manager` 行(`profiles/web/cordis.patch.yml:144-153`,
`servers.siyuan` 指向集群内 Service,token 走 `${credential:SIYUAN_API_TOKEN}`)。
本会话 cwd=`/data/home/ws-plugin`、agent preset=`standard`;把 cwd 切到别处、读 personal
的文件,这批工具一行没变——MCP 不读 `header.cwd`:三个 MCP 包源码里的 `cwd` 只作为
stdio 子进程的工作目录字段出现(`dsh-mcp-client/lib/index.js:119,313,381`),与会话工作区无关。

| 维度 | 由什么决定 | 隔离性 | 出处 |
|---|---|---|---|
| 服务器清单/连接 | `mcp-manager` 的 `config.servers`(profile,Settings 可写) | **全局**:一份 fleet 管所有会话/插件;插件也能 `register()` 自己的服务器,生命周期跟插件 | `dsh-mcp-manager/README.md:12,28,84-104` |
| 工具命名 | `mcp__<serverName>__<tool>` | 同一 scope 内 `serverName` 唯一(重名后一个拒载);**不同 scope 可重名**,工具与传输各自隔离 | `dsh-mcp-client/README.md:78-84,119-122`;`lib/index.js:1409-1413,1473-1480` |
| 工具可见性 | scope 链:注册在祖先 scope 的工具被所有后代 agent 继承;后代注册的对祖先不可见 | **按 agent scope**,不按 cwd | `dsh-scope/README.md:7-9,49-52`;`dsh-mcp-client/README.md:147` |
| 资源发现/读取 | `dsh-mcp-resources` 三个共享工具 + 调用 agent scope 里的 server 名 | 共享工具按需出现;资源正文只在 `read_mcp_resource` 调用时进历史;无订阅、无自动注入 | `dsh-mcp-resources/README.md:12,34,38-40,118-124` |
| 凭据 | `${credential:REF}` 走 profile 的 credentials provider | 全局共享;解析值在诊断里 `[redacted]`,轮换触发重连 | `dsh-mcp-manager/README.md:82`;`dsh-mcp-client/README.md:101-105` |
| 服务端数据 | MCP 服务器自己实现 | **完全在 DSH 之外**:DSH 不按 cwd/工作区过滤 MCP 返回内容;siyuan 看得到哪些笔记本由 siyuan 自己决定 | 三个包的源码无 cwd 过滤(同上) |

**preset 能定制什么(以及边界)**:

1. **把 MCP 服务器放进 preset 的 `plugins`**:用一条普通 `dsh-mcp-client` 行
   (`serverName` / transport / url),而不是 Host 的 `mcp-manager`。官方说明确:服务器只属于
   一个 agent preset 而非整个 Host 时用前者;manager 只管全局面,preset 挂的静态实例既不
   出现在 manager 列表也不受它治理(`dsh-mcp-manager/README.md:32,179`)。效果:**这批工具
   只在该 preset 的 agent 可见**,`serverName` 与其他 scope 不冲突。注意静态 preset 的插件
   挂在 preset scope(preset-registry README:56),同 preset 的所有会话共享,**不是每会话一份**。
2. **按单个 Agent 隔离**:要 `ctx.agents.create({ setup })` 在 `agent.ctx` scope 里挂
   mcp-client(`dsh-agent-loop/README.md:59-69`);不同 Agent scope 可复用同名 server,
   工具与传输互不影响(`dsh-mcp-client/README.md:147`)。这是插件代码,**不是 preset YAML
   配置项**——配置型 agent 没有 setup hook(agent-loop README:235)。
3. **隐藏全局 MCP 工具**:preset 插件里调 `ctx.tools.restrict({ deny: ['mcp__siyuan__asset'] })`
   (或 `allow` 白名单),只遮住该 scope 继承来的全局工具;mask 相交、scope 自己的注册豁免,
   被点名的必须是全局/祖先已注册的工具名(`dsh-tools/README.md:86-88`;`lib/index.js:446-467`)。
   仍需插件代码,preset YAML 没有 restriction 字段;被遮的工具不进模型工具清单,但服务器
   连接本身还在(不是「断开服务器」)。
4. **不能做的**:`isolate` 只控制服务实例(realm),不控制贡献可见性,且 provider 与消费者
   必须在同一个 `cordis:group`,entry-local 的 isolate 不会传进 `agent.ctx`
   (`composition-reference.md:18`;`preset-registry/README.md:58`)——它不是「让某 preset
   看不到某 MCP」的开关。按服务器维度的工具 allow/deny 还在 dev note,未实现
   (`dsh-mcp-manager/README.md:194`);资源订阅、MCP prompt 模板同样不支持。要让两个工作区
   看到不同数据,只能由 MCP 服务器端按调用方做鉴权/投影,DSH 这一侧没有 workspace 维度的
   MCP 过滤扳手。

### 3.2 按需拉取(调工具才付)

`project` / `daily` 记忆、skill 正文、`dtodo list`、`gantt_context`、任何文件内容。

源码里写得很直白:

```js
// dsh-memory-evolve/lib/index.js:83
// daily / project memory (per-turn proactive writes — never injected, see renderSnapshot)
```

写进 `project`/`daily` 是**每轮主动做**的(我们每轮收尾写 daily+project 就是它),但写进去 ≠ 读出来。

**本会话实证**:`projects/ab59bdbac583/MEMORY.md` 已 280 条,`daily/2026-12-07.md` 也在写,
但两者都不在上下文里;要 `memory list target=project|daily` 才看得到。这轮为回答 persona 问题,
按需调用了 `read`(三份 `cordis.patch.yml` / `index.js`)、`grep`、`skill`(dsh-doc)、`memory`、`dtodo list`
——这些正文和结果只在工具返回那一刻才计费。

### 3.3 结构性看不见

- 别的 cwd 的 `key` / `project`(除非 `bash cat`,无受支持通道)
- 别的会话的历史(除非解包 session JSONL)
- 别的 preset 才挂的工具(工具集来自 preset 组合)
- 别的 scope 的 MCP server(per-preset / per-agent 的 `dsh-mcp-client` 工具只在自己 scope 链可见)
- 别的 projectRoot 的 skills(发现器只读 cwd 对应的那一个 projectRoot)
- 没有 cwd 的会话:**完全没有 `key` 注入**(`index.js:597` 的 `keyAgent` 直接是 `undefined`)

**本会话实证**:

- 别的 cwd:`/data/home/personal` 的 `key` 在 `5ecdded47249` 桶,本会话 `memory target=key`
  只会解析到 `ab59bdbac583`,**没有**「指定别的桶」的参数。
- 别的会话历史:本会话前几轮的结论只因压缩摘要才留在上下文里;看别的会话要解包
  `/data/dsh-home/sessions/--data-home-ws-plugin--/<id>/session.v4.jsonl.zstd`。
- 别的 preset 才挂的工具:`gantt_agents` / `gantt_delegate` 与 scoped knowledge 两件套只
  `gantt-long-run` preset 挂,本会话工具清单里没有。
- MCP 不按工作区分:本会话的 `mcp__siyuan__*` 来自 Host 全局 mcp-manager,换工作区/换 preset
  (只要还是这个 profile)仍在;反过来,per-preset / per-agent 的 MCP 工具不会漏进别的 scope。
- 别的 projectRoot 的 skills:`/data/home/personal/.dsh/skills` 的 `llm-wiki`、`hermes-history`
  不在本会话目录里(第四节的对照表就是活证据)。
- 本会话有 cwd `/data/home/ws-plugin`,所以 `key` 常驻;无 cwd 的会话连这段都没有。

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
| `entriesOf(key)` 读 `KEY.md` + `\n§\n` 切段 | `store.js:39,53-58,712-715,784-788`;`KEY.md` 路径见 `store.js:589-610` |
| 全量注入剥 `[summary:…]`/`[id:…]` | `store.js:185-194`;`index.js:613-632` |
| `[branch:…]` 过滤与无分支全放行 | `store.js:79-92`;`index.js:597-605` |
| dtodo 四轨路径 | `todo.js:14-20,177-191` |
| `findProjectRoot`(标记 `.git`,找不到回退 cwd) | `dsh-agent-instructions/lib/index.js:16,649-657` |
| `ancestorChain` | `dsh-agent-instructions/lib/index.js:664-677` |
| AGENTS 基线发现(用户全局根 + 目录链 + `.local`) | `dsh-agent-instructions/lib/index.js:16-31,721-750,830-878` |
| AGENTS 增量(`read`/`write`/`edit` touch → 下级目录) | `dsh-agent-instructions/lib/index.js:1285-1296,1096-1127,1463-1518` |
| AGENTS 渲染(基线 `Instructions from:` / 增量 `Additional instructions from:`) | `dsh-agent-instructions/lib/index.js:141-142,257-291,326-335` |
| AGENTS `maxBytes` 65536(每条链) | `dsh-base/cordis.patch.yml:307-310`;`dsh-web-app/presets/cordis.patch.yml:18-21` |
| 指令候选只有 AGENTS/CLAUDE(+`.local`),无 README | `dsh-agent-instructions/lib/index.js:16-18` |
| 用户全局根 = DSH_HOME / AGENTS_HOME,文件名固定 `AGENTS.md` | `dsh-agent-instructions/lib/index.js:161-178,555-572` |
| `descendantDirsBetween` 越出 cwd 返回空(兄弟工作区不触发) | `dsh-agent-instructions/lib/index.js:684-690` |
| skills 六层根与 rank | `dsh-skill-filesystem/lib/index.js:160-173` |
| preset 首轮锁 | `dsh-agent-preset-registry/lib/index.js:766-775` |
| 子 agent 继承 preset | `dsh-subagent/lib/index.js:294` |
| fork 不能另选 preset | `dsh-subagent/lib/index.js:3270` |
| 子 agent 的 `cwd` 覆写 | `dsh-tool-subagent/lib/index.js:369,456` |
| `cd` 只改投影 | `dsh-tool-working-directory/lib/index.js:41`、`dsh-api-session-controller/lib/index.js:3183-3186` |
| persona=`personaPrefix`/`personaSuffix` 两段,段号 0/10200 | `dsh-system-prompt/lib/index.js:10-46,216-244` |
| 全局 persona 默认值(web bundle) | `dsh-web-app/cordis.patch.yml:17-20`(base 空值见 `dsh-base/cordis.patch.yml:528-531`) |
| preset 用同名 section 遮蔽 persona | `dsh-persona/lib/index.js:35-47` |
| gantt-long-run 的 dispatcher persona | `dsh-gantt/cordis.patch.yml:29-30`,可读副本 `docs/long-run-persona.md` |
| MCP 全局面:一份 mcp-manager fleet 管所有会话/工作区,preset 静态实例不受治理 | `dsh-mcp-manager/README.md:12,28,32,84-104,179` |
| MCP scoping:`serverName` 按 scope 预留,不同 scope 可重名 | `dsh-mcp-client/lib/index.js:1409-1413,1473-1480`;`README.md:147` |
| MCP 资源:共享工具按需、server 名从 caller scope 解析、无订阅 | `dsh-mcp-resources/README.md:12,34,38-40,118-124` |
| scope 继承:后代看祖先贡献,反向不行;scope 不是沙箱 | `dsh-scope/README.md:7-9,49-52` |
| `tools.restrict({allow/deny})` 遮全局工具,需 scoped ctx、mask 相交 | `dsh-tools/README.md:86-88`;`lib/index.js:446-467` |
| preset 插件挂 preset scope,agent scope 为子;`isolate` 只控服务实例 realm | `dsh-agent-preset-registry/README.md:56-58`;`composition-reference.md:18` |
| MCP 包无 cwd/工作区过滤(`cwd` 仅 stdio 子进程字段) | `dsh-mcp-client/lib/index.js:119,313,381` |

---

## 九、一句话总结

**工作区(cwd)决定「记得什么」,`AGENTS.md` 决定「守什么规矩」,skills 决定「会做什么」,
preset 决定「手里有什么」,`cd` 只决定「眼下在哪干活」——五件事各挂各的键,
所以「能力共享、记忆分角色」不需要额外发明机制,它本来就是这套键的默认行为。**
