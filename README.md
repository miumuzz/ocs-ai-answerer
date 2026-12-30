# OCS AI 题库（本地服务版）

给 [OCS 网课助手](https://github.com/ocsjs/ocsjs) 加一个**用你自己大模型 API 答题**的题库。

不买题库、不搭云服务器、不改 OCS：在本机起一个只监听 `127.0.0.1` 的小服务，OCS 把题目发过来，服务调用你的模型，把答案按 OCS 的格式还回去。

```
OCS ──POST http://127.0.0.1:8787/answer──▶ 本地服务 ──▶ 大模型 API
     ◀── {question, answer} ─────────────────────────────┘
```

- **零依赖**：只用 Node 内置模块，不用 `npm install`
- **零配置服务器**：双击 `start.bat` 就有配置页，填 API 即可
- **不碰浏览器**：不注入脚本、不改 `fetch`、不需要 `@connect`，不存在 `Failed to fetch`
- **支持**：单选、多选、判断、填空（含多空）、**简答/名词解释/论述/计算题**、**图片题**（图片题需 OCS 5.x 开启「图片题优化」并配置支持看图的模型）；连线/完形/阅读理解会返回「未搜到」，交给 OCS 其它题库或人工

> 只支持 OCS 的题库接口，不修改 OCS 本体。OCS 负责刷课、点选项、翻页、提交，这个服务只负责出答案。

---

## 快速开始

### 1. 装 Node.js（只需一次）

到 <https://nodejs.org/> 下载 **LTS**（18 以上），一路「下一步」。

### 2. 启动

**Windows：双击 `server/start.bat`**

其他系统：

```bash
node server/ocs-ai-server.mjs
# 换端口：node server/ocs-ai-server.mjs --port=8788
# 不自动开浏览器：--no-open
```

看到这样的输出就好了（黑窗口别关，关了服务就停）：

```
  OCS AI 题库 已启动
  面板： http://127.0.0.1:8787/
  题库地址： http://127.0.0.1:8787/answer
  停止： Ctrl + C
```

### 3. 配置 API

浏览器打开 <http://127.0.0.1:8787/>：

1. 选服务商（自动带出地址和模型），或手动填
2. **地址、Key、模型三者要匹配**（见下表）
3. 点「测试连接」，显示 `连接成功 · 832ms · deepseek-flash` 即通
4. 点「保存」→ 写入 `server/config.json`（本机文件，已被 `.gitignore` 排除）

| 服务商 | 地址（base URL） | 模型示例 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-flash`（支持看图、默认开启思考） |
| 智谱 | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` |
| 通义 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| Kimi | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| 本地 Ollama | `http://127.0.0.1:11434/v1` | `qwen2.5:7b` |

> 任何 OpenAI 兼容接口都行，包括中转站；只需要 base URL + Key + 模型名。

### 4. 接进 OCS

配置页点 **「复制 OCS 题库配置」**，然后：

OCS 面板 → **通用 → 全局设置 → 题库配置** → 粘贴 → 保存。

```json
[
  {
    "name": "AI 答题（本地服务）",
    "homepage": "http://127.0.0.1:8787/",
    "url": "http://127.0.0.1:8787/answer",
    "method": "post",
    "type": "fetch",
    "responseType": "json",
    "headers": { "Content-Type": "application/json" },
    "data": {
      "title": "${title}",
      "options": "${options}",
      "type": "${type}",
      "suggestion_title": "${suggestion_title}",
      "suggestion_options": "${suggestion_options}",
      "images": { "handler": "return (env) => env.images" }
    },
    "handler": "return (res) => (res && res.answer ? [res.question, res.answer] : undefined)"
  }
]
```

- OCS 弹「域名不在白名单」的警告：**点确定忽略**。那条检查只针对 `GM_xmlhttpRequest`，本地服务走的是普通 fetch。
- 改端口后，JSON 里的 `url` 也要跟着改。
- **图片题**：`suggestion_title` / `suggestion_options` 是 OCS 把图片 URL 换成「图片1、图片2…」后的题干与选项；`images` 必须用 `handler` 原样取 `env.images`，不能写成 `"${images}"`（占位符是字符串替换，会把 base64 数组用逗号拼在一起，破坏 data URL）。在 OCS → 通用 → 全局设置 → 高级设置里确认「**图片题优化**」已勾选（OCS 5.x 才有）。
- 升级过本服务后，请重新点一次「复制 OCS 题库配置」并覆盖旧配置——旧配置没有 `images` 字段，图片题仍然看不到。

### 5. 开始

回到作业页，让 OCS 开始答题。黑窗口会实时打印：

```
[12:45:01] ✓ 新时代党中央创造性提出… → A (1832ms)
[12:45:04] ✓ 下列属于水果的有？ → A. 苹果===C. 香蕉 (2104ms)
[12:45:06] ✗ 连线题… · 暂不支持的题型：line
```

---

## 工作原理

1. OCS 把当前题拼成 `{ title, options, type, images, suggestion_title, suggestion_options }`，POST 到 `http://127.0.0.1:8787/answer`
2. 服务用内置提示词请求你的模型：先写 `analysis`（关键推理）再给 `answer`、`confidence`，只返回 JSON
3. 题目带图片时，图片按 `图片1…图片N` 的顺序作为 OpenAI 兼容的 `image_url` 内容块发给支持视觉的模型
4. 解析 JSON（带容错：代码块、尾逗号、中文引号、散文兜底），把答案对齐到 OCS 发来的选项文本
5. 选择题/判断题置信度低于阈值且未允许「猜测也提交」时返回 `{}`（OCS 视为未搜到）；填空/简答不套用该门槛，避免整题空白；低置信度答案不写缓存
6. 返回 `{ question, answer }`，由 OCS 自己点选项 / 填框 / 翻页

### 填空 / 简答题怎么处理的
OCS 把**填空、简答、名词解释、论述、计算**全部按 `type: "completion"` 发过来，并不区分；之前服务一律当“填空题”处理，会让简答题也被拆成数组、用 `===` 拼接，导致 OCS 填不进去。现在：
- **题干有空格标记**（`____` / `（ ）`）：按空数返回字符串数组，多空用 `===` 连接；答案段数会被调整到与空数一致，每个空内部的 `# | ; ； === ---` 会换成安全字符，防止 OCS 二次拆分。
- **题干没有空格标记**（简答/名词解释/论述/计算）：返回一整段答案（分点用换行），绝不加 `===`。
- 填空/简答不套用置信度门槛，模型给了答案就会返回。
- 提示词按“有没有空”分别约束输出形态；若 OCS 页面本身识别不到答题框（`options` 为 0 个），任何题库都填不进去，需要更新 OCS。

### 为什么之前正确率低
- **模型名**：DeepSeek 的 `deepseek-chat` 已退役，实测它被路由到 `deepseek-flash` 的**非思考模式**（reasoning_tokens=0）；现在应填 `deepseek-flash`，默认开启思考，专业题正确率明显更高（`deepseek-v4-pro` 是纯文本备选，不支持看图）。
- **max_tokens 太小**：思考模式下思维链也计入 `max_tokens`，1024 可能把 JSON 截断或挤成空内容；默认已提到 8192（截断时还会自动翻倍重试，最高 32768），超时从 25s 提到 45s。
- **看不到图片 / 公式**：旧题库配置没有请求 `images`，提示词还写着「你无法查看图片」；题干里的图片 URL 对模型只是噪声，专业题（公式、图表、电路、代码截图）只能靠猜。
- **提示词逼着猜**：旧提示词要求「即使信息不足也必须作答」且 reason 只有 40 字，没有任何推理步骤；现在要求先分析再作答、多选逐项核对，并允许低置信度不提交。
- **选项前缀重复**：OCS 传的选项本身带 `A. `，旧提示词又加了一次变成 `A. A. xxx`。
- **错误答案被缓存**：旧逻辑不管置信度都写缓存；现在低于 0.6 不缓存，且指纹包含题型和图片。

> 提示词只是其中一环；模型名/思考模式、图片、max_tokens 和置信度门槛都要一起到位。

答案格式（关键）：

| 题型 | 返回什么 | 例子 |
| --- | --- | --- |
| 单选 | **选项原文**（不是字母） | `B. 北京` |
| 多选 | 选中的选项原文，用 `===` 连接 | `A. 苹果===C. 香蕉` |
| 判断 | 选项里的「对/错」原文，找不到就 `对`/`错` | `对` |
| 填空（题干有 `____` / `（ ）`） | 各空答案用 `===` 连接，段数=空数 | `北京===上海` |
| 简答/论述/计算（题干无空） | 一整段文本，分点用换行，不加 `===` | `负反馈降低增益……` |
| 不支持 | 返回 `{}`，OCS 视为「未搜到」 | — |

选择「选项原文」而不是字母，是因为 OCS 的匹配器优先按选项文本归一化比对，回显它自己发来的那串文本命中率最高。

---

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/` | 配置页（填 API、测试、复制题库配置） |
| POST | `/config` | 保存 `{baseUrl, apiKey, model, subject, temperature, maxTokens, thinking, visionModel, visionBaseUrl, visionApiKey, minConfidence, guessWhenUnsure}` |
| POST | `/test` | 用当前配置发一次最小请求，验证 Key/地址/模型 |
| POST | `/answer` | OCS 题库接口：`{title, options, type, images?, suggestion_title?, suggestion_options?}` → `{question, answer}` |
| GET | `/health` | `{ok, configured, model, baseUrl}` |
| GET | `/wrapper.json` | 当前端口对应的 OCS 题库配置 |

安全：

- 只监听 `127.0.0.1`，局域网和外网访问不到
- API Key 只写在本机 `server/config.json`，不上传、不写日志
- 无遥测、无第三方请求（除了你自己配置的模型接口）
- 服务没有鉴权，同机其它程序也能调用 —— 本地工具的常态，介意就关掉窗口

---

## 排错

| 现象 | 处理 |
| --- | --- |
| 双击 bat 报一堆「不是内部或外部命令」 | 旧版 bat 换行/编码问题，用仓库里的纯 ASCII + CRLF 版本 |
| 双击一闪而过 | 没装 Node。命令行执行 `node -v` 确认 |
| `Node.js 版本太旧` | 装 LTS（18+） |
| 端口被占用 | 已经开着一个了；或 `start.bat --port=8788` 换端口（题库 url 同步改） |
| 浏览器打不开 `127.0.0.1:8787` | 服务没起来，看黑窗口报错 |
| OCS 报 `Failed to fetch` | 确认服务在跑（浏览器开 `/health`）；确认题库 `url` 是 `http://` 且端口一致 |
| OCS 报题库请求超时 | 服务端单次 AI 默认 45 秒、不重试；思考模式较慢可把 `thinking` 设为 `low`，或换更快模型 / 调小 `max_tokens`（`config.json` 里的 `timeout` 也可改，但别超过 OCS 的等待时间） |
| 大量「未作答」 | 看黑窗口 `✗` 行：`401` 是 Key/余额；`模型没有返回可解析的答案` 换更强模型或调大 `max_tokens`；`匹配不到选项` 多半是选项被平台做成图片 |
| 答案不准（专业课） | 用设置页里的 `deepseek-flash` + 开启思考（默认）；填「科目」；题目含图片时检查「图片题优化」和识图模型；不要再用 `deepseek-chat` |
| 图片题还是看不到 | 确认 OCS 是 5.x、已勾选「图片题优化」、题库配置已**重新复制**（含 `images` 字段）；DeepSeek 的识图模型必须填 `deepseek-flash`（`deepseek-v4-pro` 看不了图）；其它服务商把「识图模型」填成其视觉模型 |
| 低置信度题被跳过 | 想让它照样提交，在设置页把「低于最低置信度时」改成「仍按最可能答案提交」，或把最低置信度调低 |
| 雨课堂「自动考试」里填空报「题目为空」、判断/主观题显示「答案和选项不匹配」 | 这是 OCS 5.8.0/5.12.1 雨课堂考试适配器的问题（发给题库的 `type=unknown` / 题干为空 / 主观题没有 resolver），不是题库格式问题。见 [docs/OCS雨课堂考试修复说明.md](docs/OCS雨课堂考试修复说明.md)，使用 `vendor/ocs-5.12.1-yuketang-exam-fix.user.js`（或运行 `node tools/patch-ocs-yuketang-exam.mjs` 重新生成） |

---

## 开发

```bash
npm test          # 93 个测试，零依赖（node:test）
npm start         # 等同 node server/ocs-ai-server.mjs
```

测试覆盖：文本归一化与相似度、答案↔选项匹配、模型输出容错解析、OpenAI 兼容客户端（含 401/JSON 模式降级、思考参数、截断提示与自动翻倍重试）、图片解析与多模态消息、提示词（选项去重/图片说明/先分析后作答/填空与简答区分）、填空与简答的 OCS 格式兼容（含 OCS completion 解析器复刻验证）、题干题型兜底、OCS 雨课堂考试补丁的作用域与版本校验、本地服务全部路由与 CORS 预检、大请求体、OCS 题库配置生成。

不想用 `start.bat` 的话，`node server/ocs-ai-server.mjs` 效果一样。

### 目录

```
.
├── server/
│   ├── start.bat            Windows 双击启动
│   ├── ocs-ai-server.mjs    HTTP 服务 + 配置页（零依赖）
│   ├── config.example.json  配置示例（手动改配置时参考）
│   └── config.json          你的配置（首次保存生成，已 gitignore）
├── src/
│   ├── answerer.js          {title,options,type} → AI → OCS 答案格式
│   ├── constants.js         答案分隔符
│   ├── config.js            默认配置、服务商预设
│   ├── match.js             答案 ↔ 选项匹配（字母/文本/位置）
│   ├── bank.js              答案缓存（服务端用内存实现）
│   ├── store.js             GM/localStorage 兜底存储（浏览器场景复用）
│   ├── ai/
│   │   ├── client.js        OpenAI 兼容请求、重试、错误人话化
│   │   ├── prompt.js        系统提示词
│   │   └── parse.js         JSON 容错解析
│   ├── net/request.js       GM_xmlhttpRequest / fetch 封装
│   └── util/{text,misc}.js  文本工具
├── docs/
│   ├── OCS题库指南.md              官方 AnswererWrapper 协议本地副本
│   ├── OCS雨课堂考试修复说明.md     雨课堂考试报错根因 + 补丁用法
│   └── 决策记录.md                  需求 / 方案 / 变更记录
├── tools/patch-ocs-yuketang-exam.mjs  给官方 OCS 用户脚本打雨课堂考试补丁
├── vendor/ocs-5.12.1-yuketang-exam-fix.user.js  已打补丁的 OCS 5.12.1（脚本猫/油猴导入）
└── tests/                   node:test
```

### 加新题型 / 改提示词

- 提示词：`src/ai/prompt.js`
- 答案格式与题型映射：`src/answerer.js` 的 `normalizeType` / `toOcsAnswer`
- 想支持连线题：OCS 的 `line` 题型需要按 DOM 顺序给配对，可以在 `toOcsAnswer` 里加分支，返回 `A===B===C` 形式，并在 OCS 侧确认解析

---

## OCS 题库指南与雨课堂补丁

- 题库配置协议（AnswererWrapper / handler / 自定义字段解析 / 占位符 / 图片题参数）的本地副本：[docs/OCS题库指南.md](docs/OCS题库指南.md)，来源是官方文档 <https://docs.ocsjs.com/docs/other/api> 并对照 OCS 源码校对。
- 雨课堂「自动考试」的填空/判断/主观题失败，经截图与 OCS 源码定位为 OCS 自身考试适配问题（`type=unknown`、题干为空、主观题无 resolver）。补丁脚本：[tools/patch-ocs-yuketang-exam.mjs](tools/patch-ocs-yuketang-exam.mjs)；已打好补丁的 OCS 5.12.1 用户脚本：[vendor/ocs-5.12.1-yuketang-exam-fix.user.js](vendor/ocs-5.12.1-yuketang-exam-fix.user.js)。安装/验证步骤见 [docs/OCS雨课堂考试修复说明.md](docs/OCS雨课堂考试修复说明.md)。

## 题库是什么？

**题库 = 「题目 → 答案」的数据库 + 查询接口**，本质是查表；大模型是现场推理。

| | 题库 | 大模型 |
| --- | --- | --- |
| 命中时 | 接近 100% 准 | 80~95%，会一本正经胡说 |
| 覆盖 | 只覆盖收录过的题 | 任何题都能答 |
| 成本 | 按次/按月买 | 按 token，1000 题约一块钱 |
| 风险 | 题库可能过期、来源存疑 | 图片题、乱码题抓瞎 |

本项目就是把「大模型」包装成 OCS 眼里的一个题库，所以它和真题库可以同时存在：OCS 会把多个题库的答案都收上来，再按自己的匹配算法择优。

---

## 已知限制

- 图片题：需要 OCS 5.x 开启「图片题优化」，且模型支持看图（DeepSeek 用 `deepseek-flash`；`deepseek-v4-pro` 是纯文本）
- 雨课堂「自动考试」在 OCS 5.8.0/5.12.1 自身有适配缺陷（`type` 不传、填空题题干取不到、主观题没有 resolver），需用本仓库的 OCS 补丁版；详见 [docs/OCS雨课堂考试修复说明.md](docs/OCS雨课堂考试修复说明.md)
- 连线题 / 完形填空 / 阅读理解：不处理，返回「未搜到」
- 超星字体加密题（题干显示为方块/私有区字符）：无法识别，建议手动
- 服务是单进程内存缓存（只缓存置信度 ≥ 0.6 的答案），重启后缓存清空
- 没有做 HTTPS / 鉴权，仅限本机使用

---

## 许可

MIT。见 [LICENSE](LICENSE)。

OCS 的 answer-wrapper 协议（`AnswererWrapper`、`handler` 字符串、`${title}` 占位符）参考了 [ocsjs/ocsjs](https://github.com/ocsjs/ocsjs)（MIT）的公开源码，本项目的实现代码为独立编写。

本项目仅供学习与自测使用。请遵守所在学校的学术诚信规定，使用风险自负。
