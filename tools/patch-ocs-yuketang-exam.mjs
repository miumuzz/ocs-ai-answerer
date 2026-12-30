#!/usr/bin/env node
/**
 * 给 OCS 官方用户脚本打「雨课堂 · 自动考试」补丁。
 *
 * 为什么需要：
 *   OCS 5.8.0 / 5.12.1 的 `examination()`（雨课堂考试页）有以下问题，导致任何题库都救不了：
 *   1. `work` 是函数（自定义答题器），OCSWorker 因此不会自动解析 ctx.type，题库收到的 `type` 永远是 unknown；
 *   2. `work` 里的题型判断只有 单选/多选/判断/填空，主观题/简答题/问答题没有 resolver → OCS 报「答案和选项不匹配」；
 *   3. 考试页题干选择器只有 `h3..h6.clearfix.exam-font`，填空题题干不在其中 → OCS 自己报「题目为空」，根本不会请求题库；
 *   4. 判断题选项是 √/× 图标，考试路径没有像作业路径那样合成「对/错」文本。
 *
 * 补丁做三件事（只改 examination 函数，不动其它平台/页面）：
 *   A. 给考试页的 createCommonAnswerer 增加 optionsTransform：用 .item-type 解析题型写入 ctx.type；
 *   B. 题干取不到时回退到 .problem-body / .item-body > div / .exam-font（排除 .item-type）；
 *   C. 主观题/简答题/问答题/名词解释/论述/计算 也按 completion 处理；判断题选项文本合成 对/错。
 *
 * 用法：
 *   node tools/patch-ocs-yuketang-exam.mjs                 # 从 cdn.ocsjs.com 下载官方脚本并打补丁
 *   node tools/patch-ocs-yuketang-exam.mjs --in ocs.user.js # 给本地下载的官方脚本打补丁
 *   node tools/patch-ocs-yuketang-exam.mjs --out x.user.js
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OFFICIAL_URL = 'https://cdn.ocsjs.com/ocs.user.js';
const MARK = '[ocs-ai-answerer patch]';

/** 官方 5.12.1 中 examination() 里 createCommonAnswerer 的调用 */
export const TARGET_ANSWERER_CALL = `      answerer: createCommonAnswerer({
        titleTransform: (elements2, ctx) => {
          if (elements2.titles) {
            return titleTransform(elements2.titles);
          }
          return "";
        },
        answererWrappers: opts.answererWrappers,
        period: opts.period
      }),`;

const PATCHED_ANSWERER_CALL = `      answerer: createCommonAnswerer({
        titleTransform: (elements2, ctx) => {
          const t0 = elements2.titles ? titleTransform(elements2.titles) : "";
          if (t0) return t0;
          // ${MARK} 雨课堂考试：填空题题干不在 h3..h6，回退到题目正文容器
          const root3 = ctx && ctx.root;
          if (root3) {
            const pb = lib.$qsa(root3, selectors.question.titleBody);
            const fb0 = pb.length ? pb : lib.$qsa(root3, selectors.question.titleBodyFallback).slice(0, 1);
            let fb = fb0;
            if (!fb.length) {
              const ef = lib.$qsa(root3, ".exam-font").filter((el) => !el.closest(selectors.question.type));
              fb = ef.slice(0, 1);
            }
            const t1 = fb.length ? titleTransform(fb) : "";
            if (t1) return t1;
          }
          return "";
        },
        optionsTransform: (elements2, ctx) => {
          // ${MARK} 自定义 work 时 OCS 不会解析 ctx.type，题库只会收到 unknown
          const cl = ((ctx && ctx.root && ctx.root.querySelector(selectors.question.type)) || {}).textContent || "";
          const trimmed = cl.trim();
          const t = trimmed.includes("单选题") ? "single" : trimmed.includes("多选题") ? "multiple" : trimmed.includes("判断题") ? "judgement" : (trimmed.includes("填空题") || trimmed.includes("简答题") || trimmed.includes("主观题") || trimmed.includes("问答题") || trimmed.includes("名词解释") || trimmed.includes("论述") || trimmed.includes("计算")) ? "completion" : void 0;
          ctx.type = t;
          if (t === "completion") return "";
          if (t === "judgement") return "对\\n错";
          // 与 OCS 自己的 resolver 使用同一份选项文本，保证题库回传的选项原文能对上
          return (elements2.options || []).filter(Boolean).map((o) => extractTextWithImages(o).text).join("\\n");
        },
        answererWrappers: opts.answererWrappers,
        period: opts.period
      }),`;

/** examination() 里 work 的题型判断 */
export const TARGET_WORK_TYPE = `          return cl.includes("单选题") ? "single" : cl.includes("多选题") ? "multiple" : cl.includes("判断题") ? "judgement" : cl.includes("填空题") ? "completion" : void 0;`;

const PATCHED_WORK_TYPE = `          return cl.includes("单选题") ? "single" : cl.includes("多选题") ? "multiple" : cl.includes("判断题") ? "judgement" : (cl.includes("填空题") || cl.includes("简答题") || cl.includes("主观题") || cl.includes("问答题") || cl.includes("名词解释") || cl.includes("论述") || cl.includes("计算")) ? "completion" : void 0;`;

function countOccurrences(haystack, needle) {
  let n = 0;
  let i = 0;
  while ((i = haystack.indexOf(needle, i)) !== -1) {
    n++;
    i += needle.length;
  }
  return n;
}

/** 纯函数：给 OCS 用户脚本源码打补丁；返回 { code, version, tasks } */
export function patchOcsUserscript(source) {
  if (typeof source !== 'string' || !source.length) throw new Error('OCS 脚本源码为空');
  // 官方发布文件是 CRLF；统一成 LF 再匹配
  source = source.replace(/\r\n?/g, '\n');
  const versionMatch = source.match(/\/\/ @version\s+([\d.]+)/);
  if (!versionMatch) throw new Error('没有找到 @version，可能不是 OCS 用户脚本');
  const version = versionMatch[1];

  // 同样的 answerer 调用在其它平台代码块里也会出现，必须只在 examination() 函数体内替换
  const examStart = source.indexOf('function examination(opts)');
  const examEnd = examStart === -1 ? -1 : source.indexOf('\n// ──', examStart);
  if (examStart === -1 || examEnd === -1) {
    throw new Error('没有找到雨课堂 examination() 函数边界，可能不是 OCS 5.12.1 的 ocs.user.js');
  }
  const examCode = source.slice(examStart, examEnd);
  const callCount = countOccurrences(examCode, TARGET_ANSWERER_CALL);
  const typeCount = countOccurrences(examCode, TARGET_WORK_TYPE);
  if (callCount !== 1 || typeCount !== 1) {
    throw new Error(
      `examination() 内未找到唯一的雨课堂考试代码块（answerer 调用 ${callCount} 次，类型判断 ${typeCount} 次）。` +
        `该补丁面向 OCS 5.12.1 的 ocs.user.js；其它版本的考试函数可能不同。`
    );
  }

  let patchedExam = examCode.replace(TARGET_ANSWERER_CALL, () => PATCHED_ANSWERER_CALL);
  patchedExam = patchedExam.replace(TARGET_WORK_TYPE, () => PATCHED_WORK_TYPE);
  let code = source.slice(0, examStart) + patchedExam + source.slice(examEnd);
  code = code.replace(versionMatch[0], () => `// @version    			${version}.1`);

  // 在 UserScript 头之后放一行说明，便于在脚本管理器里辨认
  const headerEnd = code.indexOf('// ==/UserScript==');
  if (headerEnd !== -1) {
    const insertAt = headerEnd + '// ==/UserScript=='.length;
    code = code.slice(0, insertAt) + `\n// ${MARK} 雨课堂自动考试兼容补丁（type/题干/主观题）；由 ocs-ai-answerer/tools 生成` + code.slice(insertAt);
  }

  return { code, version, tasks: ['试卷 type 写入 ctx.type', '填空题题干回退', '主观/简答题类型识别'] };
}

export async function loadOfficialUserscript(url = OFFICIAL_URL) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`下载 OCS 用户脚本失败：HTTP ${res.status}`);
  return await res.text();
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (name) => {
    const idx = args.indexOf(name);
    return idx !== -1 ? args[idx + 1] : undefined;
  };
  const inFile = getArg('--in');
  const outFile = getArg('--out');

  const source = inFile ? fs.readFileSync(inFile, 'utf8') : await loadOfficialUserscript();
  const { code, version } = patchOcsUserscript(source);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const defaultOut = path.join(here, '..', 'vendor', `ocs-${version}-yuketang-exam-fix.user.js`);
  const target = outFile ? path.resolve(outFile) : defaultOut;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, code, 'utf8');
  console.log(`已生成：${target}`);
  console.log(`源脚本版本：${version} → ${version}.1`);
  console.log('补丁：');
  console.log(' - 雨课堂考试页把 .item-type 解析出的题型写入 ctx.type（题库不再收到 unknown）');
  console.log(' - 填空题题干回退到 .problem-body / .item-body > div / .exam-font');
  console.log(' - 主观题/简答题/问答题/名词解释/论述/计算 按 completion 处理；判断题选项合成 对/错');
}

const isMain = (() => {
  try {
    return process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  main().catch((err) => {
    console.error('打补丁失败：' + err.message);
    process.exit(1);
  });
}
