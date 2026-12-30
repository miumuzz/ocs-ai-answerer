# OCS 题库配置指南（本地副本）

> 原先文件夹里的副本没找到（已被删）。本文件按官方文档重新整理，并对照 OCS 源码校对过。
>
> - 官方开发文档：<https://docs.ocsjs.com/docs/other/api>（抓取于 2026-12-31）
> - 源码（本轮核对版本 5.8.0 / 5.12.1）：
>   - `packages/core/src/core/answer-wrapper/answer.wrapper.handler.ts`
>   - `packages/core/src/core/worker/question.resolver.ts`、`resolvers/completion.ts`
>   - `packages/scripts/src/projects/yuketang.ts`、`packages/scripts/src/utils/work.ts`
>   - 2026-12-31 官方最新用户脚本为 5.12.1（`https://cdn.ocsjs.com/ocs.user.js`）
> - 雨课堂「自动考试」在 5.8.0 / 5.12.1 的已知问题与补丁见 [OCS雨课堂考试修复说明.md](OCS雨课堂考试修复说明.md)。

## AnswererWrapper 字段

OCS「通用 → 全局设置 → 题库配置」里填的是一个 **数组**，每个元素是一份题库配置。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | string | 是 | 请求地址，可含特殊占位符 |
| `name` | string | 是 | 题库名称（显示在搜索结果里） |
| `homepage` | string | 否 | 题库首页；只接受 http/https 绝对地址 |
| `data` | Record<string, string \| {handler}> | 否 | POST 时作为 JSON 请求体；GET 时作为查询参数；字段可含占位符或自定义 handler |
| `method` | `"post" \| "get"` | 否 | 默认 `get` |
| `responseType` | `"json" \| "text"` | 否 | 默认 `json`（旧字段 `contentType` 已废弃，含义相同） |
| `type` | `"fetch" \| "GM_xmlhttpRequest"` | 否 | 默认 `fetch`；跨域需要 `GM_xmlhttpRequest` 并配置 `@connect` |
| `headers` | Record<string, string> | 否 | 默认 `{}` |
| `handler` | string | 是 | 响应解析器，见下 |
| `handler_v2` | string | 否 | 新版解析协议，可返回 `{ list, extra }`；旧版 Core 会忽略它，所以通常保留 `handler` 的数组协议 |
| `gui` | string | 否 | 题库只读控件地址（须与 `url` 同源），一般用不到 |

## handler 的约定

`handler` 是一个**字符串**，OCS 用 `Function(handler)()` 生成函数，再把响应（`responseType` 决定是 JSON 对象还是文本）传进去。它可以返回：

1. 一维数组：`[题目, 答案]` → 一条结果
2. 二维数组：`[[题目1, 答案1], [题目2, 答案2]]` → 多条结果
3. 数组第三项为附加数据对象，例如 `{ tags: [...] }`
4. `undefined` → 视为没搜到（题库显示 0 个结果）
5. 想显示「搜不到」的提示：`[res.msg, undefined]`（第二个位置没答案）
6. 题目可以返回 `undefined`，OCS 会自动显示原题：`[undefined, res.answer]`
7. `handler_v2` 可以返回 `{ list: [...], extra: ... }`；兼容旧版时不要改 `handler` 的数组返回格式

**重要**：多选题的答案必须是**一个字符串**（用 OCS 支持的分隔符连接），不能直接把答案写成数组并当作 `answer`。OCS 默认的答案分隔符为：

```
=== , # , --- , ### , | , ; , ；
```

（顺序如上；会按第一个出现的分隔符切分。用户可在「全局设置 → 高级设置 → 答案分隔符」改，但一般保持默认。）

## 自定义字段解析（data 里的 handler）

OCS 4.7.21+ 支持在 `data` 字段里写：

```json
{
  "question": { "handler": "return (env) => env.title.replace('单选题', '')" },
  "options": { "handler": "return (env) => env.options.split('\\n')" }
}
```

- `handler` 里返回一个函数，函数参数是 `env`；OCS 只会检测**第一层嵌套**的 `data` 字段。
- `env` 包含：`title`、`options`、`type`、`images`、`suggestion_title`、`suggestion_options` 等。
- 不是 handler 的字符串字段会做特殊占位符替换；其他类型按原样传递。

## 特殊占位符

可用在 `data` 与 `url` 里：

| 占位符 | 说明 |
| --- | --- |
| `${title}` | 题目标题 |
| `${type}` | 题目类型：`single` / `multiple` / `judgement` / `completion`，可能为空/`unknown` |
| `${options}` | 选项，每行一个（通常已带 `A. ` 前缀），可能为空 |
| `${images}` | 图片题优化开启且有图时存在：base64 data URL **数组**（对应 `[图片1]…`，顺序严格一致） |
| `${suggestion_title}` | 图片 URL 替换为 `[图片N]` 占位符后的题干 |
| `${suggestion_options}` | 图片 URL 替换为 `[图片N]` 占位符后的选项（选项无图时不存在） |

**图片字段注意**：`images` 是数组，必须用字段 handler 原样取：

```json
"images": { "handler": "return (env) => env.images" }
```

不要写成 `"images": "${images}"`（占位符是字符串替换，数组会被逗号拼在一起，data URL 会被破坏）。图片题还需要在 OCS 里开启「图片题优化」（通用-全局设置-高级设置），且题库配置的 `data` 里显式引用了这些字段，OCS 才会把图片传过来。

## 题型（type）

- OCS 面向题库的核心题型只有：`single`（单选）、`multiple`（多选）、`judgement`（判断）、`completion`。
- **填空、简答、名词解释、论述、计算、主观题等在 OCS 侧经常统一映射为 `completion`**（超星、雨课堂的题型映射都是如此）。所以题库不能只按 type 区分填空/简答，还要看题干里有没有 `____` / `（ ）` 等空格标记。
- 超星：判断 3、单选 0、多选 1；2/4/5/6/7/8/9/10 → `completion`；11 连线 `line`；14 完形 `fill`；15 阅读 `reader`。
- 雨课堂：`parseYktQuestionType` 把「填空/简答/问答/主观」都当 `completion`；判断题选项是 √/× 图标（代码里会合成 对/错）。

## 答案格式（本项目遵循）

| 题型 | 返回格式 | 例子 |
| --- | --- | --- |
| 单选 | OCS 传来的**选项原文**（不是字母） | `B. 北京` |
| 多选 | 选项原文用 `===` 连接 | `A. 苹果===C. 香蕉` |
| 判断 | `对` / `错`（或选项原文） | `对` |
| 填空（题干有 `____`/`（ ）`） | 各空答案用 `===` 连接，段数 = 空数 | `北京===上海` |
| 简答/论述/计算（题干无空） | 一整段文本（分点用换行，不加 `===`） | `负反馈降低增益……` |
| 不支持 | 返回 `undefined` | — |

## 本项目生成的配置（含图片题）

在 `http://127.0.0.1:8787/` 点「复制 OCS 题库配置」得到的就是下面这段（注意重新复制，旧配置没有 `suggestion_*`/`images`）：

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

## 已知的平台侧问题（不是题库格式问题）

OCS 5.8.0 / 5.12.1 的雨课堂「自动考试」页面（`examination.xuetangx.com/exam/` 或 `changjiang-exam.yuketang.cn/exam`）在 `packages/scripts/src/projects/yuketang.ts` 的 `examination()` 里：

1. 自定义 `work` 是函数，OCSWorker 不会解析 `ctx.type` → 发给题库的 `env.type` 永远为 `unknown`；
2. `work` 里的题型判断只认 单选/多选/判断/填空，主观题/简答题没有 resolver；
3. 题干选择器只有 `h3..h6.clearfix.exam-font`，填空题题干不在其中 → OCS 自己抛「题目为空」，不会请求题库。

这些问题无法靠题库格式修好，需要给 OCS 打补丁。修复脚本、说明与已打补丁的用户脚本见 [OCS雨课堂考试修复说明.md](OCS雨课堂考试修复说明.md)。

## 参考链接

- OCS 开发文档：<https://docs.ocsjs.com/docs/other/api>
- OCS 源码：<https://github.com/ocsjs/ocsjs>
- OCS 发布页（用户脚本下载）：<https://github.com/ocsjs/ocsjs/releases>
- 官方用户脚本直链：<https://cdn.ocsjs.com/ocs.user.js>
