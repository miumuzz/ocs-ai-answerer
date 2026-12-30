# OCS 雨课堂「自动考试」填空/判断/主观题无法作答 — 修复说明

## 结论先说

截图里的三条报错都发生在 **OCS 自己**（v5.8.0，雨课堂「自动考试」页面），不是本地题库的答案格式问题：

| 截图/现象 | 直接原因 | 证据（OCS 源码，5.8.0 与 5.12.1 相同） |
| --- | --- | --- |
| 31 填空题：`Error: 题目为空，请查看题目是否为空，或者忽略此题`，结果「无」 | OCS 在请求题库**之前**就因题干为空抛错；填空题题干不在考试页标题选择器 `h3..h6.clearfix.exam-font` 里 | `yuketang.ts` 的 `examination()` 只用 `selectors.exam.title` 取题；`createCommonAnswerer` 里 `if (!title) throw new Error("题目为空…")` |
| 21/22 判断题：题库答案是一段文字，OCS 提示「答案和选项不匹配」且不点选 | OCS 发给题库的 `type` 是 `unknown`，判断题选项是 √/× 图标、`options` 文本为空；题库只能按「填空/简答」返回长文本，而 OCS 判断题解析器只认 `对/错` | `examination()` 的 `work` 是函数，OCSWorker 只对对象 `work` 做 `defaultWorkTypeResolver`，`ctx.type` 始终 undefined → `buildAnswererEnv({ type: ctx.type })` 传成 `unknown`；判断题选项不是文本 |
| 41 主观题：题库已经返回答案（结果面板可见），但不填入，提示「答案和选项不匹配」 | `examination()` 里 `work` 的题型判断只认 单选/多选/判断/填空，**主观题/简答题 → undefined**，OCS 没有对应 resolver，直接 `finish:false` | 同文件 `work` 中的 `cl.includes("单选题") … : cl.includes("填空题") ? "completion" : void 0`（没有 简答/主观/问答） |
| 18 多选题「共 0 个结果」 | 多数是 OCS「顺序答题」还没轮到该题（左侧显示“等待顺序答题中”）；题库请求超时/被拦截时也会是 0 个结果 | 看黑窗口的 ✓/✗ 日志可确认服务端是否收到题目 |

> 换句话说：**空的题干、`type=unknown`、空选项** 这些请求即使题库再完美也无从猜。先修 OCS 的雨课堂考试适配。

## 已做的修复

### 1. 给 OCS 打补丁（推荐，直接可用）

项目提供了补丁脚本，并已生成一份打好的用户脚本：

- `tools/patch-ocs-yuketang-exam.mjs`：下载官方 `https://cdn.ocsjs.com/ocs.user.js`（当前 5.12.1）并打补丁
- `vendor/ocs-5.12.1-yuketang-exam-fix.user.js`：打好补丁的整份用户脚本（版本号 `5.12.1.1`），可直接导入油猴 / 脚本猫

补丁只修改 `yuketang.ts` 的 `examination()`（雨课堂自动考试页），不动其它平台：

1. **把题型写进 `ctx.type`**：在考试页的 `createCommonAnswerer` 增加 `optionsTransform`，按 `.item-type` 文本识别
   `单选/多选/判断/填空/简答/问答/主观/名词解释/论述/计算` 并写入 `ctx.type`；题库从此能收到真实 `type`。
2. **填空题题干回退**：考试页标题 selector 取不到时，回退到 `.problem-body` → `.item-body > div` → `.exam-font`（排除 `.item-type` 本身）；提取时空白输入框替换为 `____`（沿用 OCS 的 `extractYktTitleText`）。
3. **主观题/简答题类型**：`work` 的题型判断补上 简答/主观/问答/名词解释/论述/计算 → `completion`；判断题选项文本合成 `对/错`。

### 2. 本地题库的兜底

- `normalizeType` 增加题干关键字兜底：当 OCS 传 `unknown`/空类型时，从题干识别
  “多选题/判断题/单选题/填空题/简答题/论述题/计算题…”（仅在 type 缺失时生效）。
- 注意：雨课堂考试页的题干里没有题型字样（题型在 `.item-type`），所以 **这一步不能替代 OCS 补丁**；补丁后的 OCS 会把真实 type 发过来。

## 怎么用（ScriptCat / 油猴）

1. 浏览器打开 `vendor/ocs-5.12.1-yuketang-exam-fix.user.js`（本地文件或用仓库 raw 链接），脚本管理器会弹出安装/更新。
2. 安装后确认脚本管理器里 **只保留一个 OCS**（旧的 5.8.0 要删除或禁用，否则两个 OCS 同时跑会抢页面）。
3. 刷新雨课堂考试页。
4. 题库配置沿用我们页面里「复制 OCS 题库配置」的那段（若升级后配置丢失，重新复制粘贴一次）。
5. 先做一题填空题/判断题/主观题验证；黑窗口应能打出带题型、带 `conf` 的 `✓` 日志。

> 补丁版基于官方 5.12.1；版本号故意写成 `5.12.1.1`，避免脚本管理器被官方 5.12.1 覆盖回退。以后官方若发布新版本并修复了这些问题，可以直接换回官方版再测。

## 如何重新生成补丁（官方更新后）

```bash
node tools/patch-ocs-yuketang-exam.mjs
# 或指定本地官方脚本：
node tools/patch-ocs-yuketang-exam.mjs --in ocs.user.js --out vendor/ocs-5.12.1-yuketang-exam-fix.user.js
```

**限制**：补丁按官方 5.12.1 的 `examination()` 代码块精确匹配；官方改了这段代码时需要同步调整 `tools/patch-ocs-yuketang-exam.mjs` 里的目标字符串（找不到唯一代码块会报错并停止，不会生成坏文件）。

## 相关截图对应关系

- 31.填空题 → 「题目为空」：OCS 标题选择器问题（补丁 2）。
- 21/22.判断题 → 「答案和选项不匹配」：OCS `type=unknown` + 选项为图标（补丁 1、3）。
- 41.主观题 → 答案已显示但不填：OCS `work` 缺少主观题 resolver（补丁 3）。
- 18.多选题 → 结果 0 条：看是否只是「等待顺序答题中」；若黑窗口有 `✗` 再贴日志排查。
