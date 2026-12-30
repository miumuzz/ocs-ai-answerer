/**
 * AI 题库的「答题内核」。
 *
 * OCS 发来的是一段 {title, options, type, images, suggestion_title, suggestion_options}：
 *   title   —— 题干（超星可能带题号/分值，OCS 已做过清洗）
 *   options —— 选项，用换行拼接（没有选项时为空字符串，比如填空题）
 *   type    —— OCS 判定的题型：single / multiple / judgement / completion / line / fill / reader / unknown
 *   images  —— 图片题优化开启时 OCS 传来的 base64 data URL 数组（顺序对应 图片1、图片2…）
 *   suggestion_* —— 把图片 URL 换成「图片N」占位符后的题干/选项（OCS 5.x）
 *
 * 我们要回的是「能直接命中 OCS 选项的答案」：
 *   选择题 → 原样返回选项文本（不是字母！OCS 的匹配器按选项文本比对最稳）
 *   多选   → 选中的选项文本用 '===' 连接
 *   判断题 → 返回选项里的「对/错」原文，找不到就返回 对 / 错
 *   填空   → 各空答案用 '===' 连接
 * 答不出来就返回 ok:false，让 OCS 认为「这个题库没搜到」，继续走其它题库或标记未答。
 */

import { AIClient } from './ai/client.js';
import { buildMessages, buildRepairMessages } from './ai/prompt.js';
import { parseModelOutput } from './ai/parse.js';
import { matchChoice } from './match.js';
import { AnswerBank } from './bank.js';
import { mergeDeep } from './config.js';
import { parseJudgement, questionFingerprint, splitFillAnswer } from './util/text.js';
import { truncate } from './util/misc.js';
import { ANSWER_SEPARATOR } from './constants.js';

const TYPE_MAP = {
  single: 'single',
  multiple: 'multiple',
  judgement: 'judgement',
  completion: 'completion',
  short: 'short',
};

const UNSUPPORTED = new Set(['line', 'fill', 'reader']);

/** 单题最多带几张图（OCS 可能把题干和每个选项的图都传上来） */
export const MAX_IMAGES = 12;

/**
 * 调用模型；如果输出被 max_tokens 截断（finish_reason=length），自动把预算翻倍重试，
 * 最多 3 次、封顶 32768。设置页的 max_tokens 只是初始预算。
 */
async function chatWithBudget(client, messages, maxTokens, log = () => {}) {
  let budget = Math.max(256, Number(maxTokens) || 8192);
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.chat(messages, { maxTokens: budget });
    } catch (err) {
      if (err && err.truncated && budget < 32768 && attempt < 2) {
        const next = Math.min(32768, budget * 2);
        log('warn', `模型输出被截断（max_tokens=${budget}），提高到 ${next} 重试`);
        budget = next;
        continue;
      }
      throw err;
    }
  }
}
/** 单张图片 data URL 的长度上限（约 6MB 二进制），超过就丢弃，避免请求体过大 */
const MAX_IMAGE_CHARS = 8 * 1024 * 1024;

/** 把 OCS 的 options 字符串（换行拼接）拆成数组 */
export function splitOcsOptions(options) {
  if (Array.isArray(options)) return options.map((o) => String(o ?? '').trim()).filter(Boolean);
  return String(options ?? '')
    .split(/\r?\n/)
    .map((o) => o.trim())
    .filter(Boolean);
}

/**
 * 解析 OCS 传过来的 images。
 * 兼容：数组 / JSON 字符串数组 / 单个 data URL；也接受纯 base64（自动补 data:image/png 前缀）。
 */
export function parseOcsImages(raw) {
  let value = raw;
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s || s === 'undefined' || s === 'null' || /^\$\{[^}]+\}$/.test(s)) return [];
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        value = Array.isArray(parsed) ? parsed : [];
      } catch {
        value = [];
      }
    } else {
      value = [s];
    }
  }
  if (!Array.isArray(value)) return [];

  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    let s = item.trim();
    if (!s) continue;
    if (s.startsWith('data:image/')) {
      /* data URL，直接用 */
    } else if (/^https?:\/\//i.test(s)) {
      /* 外链图片，交给模型下载 */
    } else if (/^[A-Za-z0-9+/=\s]+$/.test(s) && s.length > 64) {
      s = 'data:image/png;base64,' + s.replace(/\s+/g, '');
    } else {
      continue;
    }
    if (s.length > MAX_IMAGE_CHARS) continue;
    out.push(s);
    if (out.length >= MAX_IMAGES) break;
  }
  return out;
}

/** OCS 没提供 / 提供了未解析的占位符时回退到默认文本 */
function pickText(...values) {
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const s = v.trim();
    if (!s || s === 'undefined' || s === 'null' || /^\$\{[^}]+\}$/.test(s)) continue;
    return s;
  }
  return '';
}

const BLANK_MARKER_RE = /[_＿]{2,}|（\s*）|\(\s*\)/g;

/** 题干里是否有明确空格标记（____ / （ ）） */
export function hasBlankMarkers(title) {
  return Boolean(String(title ?? '').match(BLANK_MARKER_RE));
}

/** 数一数题干里有几个空 */
export function countBlanks(title) {
  const runs = String(title ?? '').match(BLANK_MARKER_RE);
  if (runs && runs.length) return runs.length;
  return 1;
}

/** OCS 的题型 + 兜底推断 */
export function normalizeType(type, options, title = '') {
  const t = String(type || '').toLowerCase();
  if (UNSUPPORTED.has(t)) return 'unsupported';
  if (TYPE_MAP[t]) return TYPE_MAP[t];

  // OCS 的 type 可能缺失/为 unknown（例如雨课堂考试页旧适配器）
  // 题干里若带题型字样，先按题干识别，避免把判断题/多选题当成单选或填空
  const stem = String(title ?? '');
  if (stem) {
    if (/多选题|多项选择/.test(stem)) return 'multiple';
    if (/判断题/.test(stem)) return 'judgement';
    if (/单选题|单项选择/.test(stem)) return 'single';
    if (/填空题|简答题|问答题|主观题|名词解释|论述题|计算题/.test(stem)) return 'completion';
  }

  if (!options.length) return 'completion';
  if (options.length === 2) {
    const verdicts = options.map((o) => parseJudgement(o));
    if (verdicts[0] !== null && verdicts[1] !== null && verdicts[0] !== verdicts[1]) return 'judgement';
  }
  return 'single';
}

/**
 * OCS 会把答案按分隔符（=== / # / --- / ### / | / ; / ；）再拆一次。
 * 单个空或整段简答的答案里如果含有这些字符，会被 OCS 误拆成多段，这里换成等义的
 * 安全字符（换行不是 OCS 的分隔符，所以多段/分点仍用换行保留）。
 */
function sanitizeOcsSeparators(text) {
  return String(text ?? '')
    .replace(/={3,}/g, '＝')
    .replace(/###/g, '＃＃＃')
    .replace(/#/g, '＃')
    .replace(/-{3,}/g, '—')
    .replace(/\|/g, '｜')
    .replace(/[;；]/g, '，')
    .trim();
}

function ocsFreeText(answerRaw) {
  return sanitizeOcsSeparators(splitFillAnswer(answerRaw).filter(Boolean).join('\n'));
}

/**
 * AI 答案 → OCS 能用的答案字符串
 * @param {{type:string, aiAnswer:any, options?:string[], stem?:string}} args
 * @returns {{ok:boolean, answer?:string, detail?:string}}
 */
export function toOcsAnswer({ type, aiAnswer, options, stem = '' }) {
  if (type === 'short') {
    const text = ocsFreeText(aiAnswer);
    if (!text) return { ok: false, detail: '简答答案为空' };
    return { ok: true, answer: text };
  }

  if (type === 'completion') {
    let parts = splitFillAnswer(aiAnswer).filter(Boolean);
    // stem 为空时保持旧调用方语义（多段用 === 连接）
    const stemKnown = typeof stem === 'string' && stem.length > 0;
    const blanks = stemKnown ? (hasBlankMarkers(stem) ? countBlanks(stem) : 0) : parts.length;

    if (blanks <= 1) {
      // 简答/论述/计算，或只有一个空的填空：整段返回，绝不加 ===
      const text = sanitizeOcsSeparators(parts.join('\n'));
      if (!text) return { ok: false, detail: '答案为空' };
      return { ok: true, answer: text };
    }

    // 多空填空：答案段数必须等于空数，否则 OCS 会判定「答案无法填入」
    if (parts.length < blanks) {
      parts = parts.flatMap((p) =>
        String(p)
          .split(/={3,}|#{1,}|-{3,}|\|+|[;；]|\n+/)
          .map((x) => x.trim())
          .filter(Boolean)
      );
    }
    if (parts.length > blanks) {
      parts = [...parts.slice(0, blanks - 1), parts.slice(blanks - 1).join('，')];
    }
    const texts = parts.map(sanitizeOcsSeparators).filter(Boolean);
    if (!texts.length) return { ok: false, detail: '填空答案为空' };
    return { ok: true, answer: texts.join(ANSWER_SEPARATOR) };
  }

  if (type === 'judgement') {
    const target = parseJudgement(aiAnswer);
    if (target === null) return { ok: false, detail: '判断题答案无法识别' };
    const hit = options.find((opt) => parseJudgement(opt) === target);
    return { ok: true, answer: hit || (target ? '对' : '错') };
  }

  if (!options.length) return { ok: false, detail: '没有选项' };

  if (type === 'multiple') {
    const r = matchChoice(aiAnswer, options, { type: 'multiple', threshold: 0.6 });
    if (!r.ok || !r.indexes.length) return { ok: false, detail: '多选答案匹配不到选项' };
    const texts = r.indexes.map((i) => options[i]).filter(Boolean);
    return { ok: true, answer: texts.join(ANSWER_SEPARATOR) };
  }

  const r = matchChoice(aiAnswer, options, { type: 'single', threshold: 0.6 });
  if (!r.ok || !r.indexes.length) return { ok: false, detail: '单选答案匹配不到选项' };
  return { ok: true, answer: options[r.indexes[0]] };
}

export class AiAnswerer {
  constructor({ config, log = () => {}, ai = null, bank = null }) {
    this.config = config;
    this.log = log;
    this.ai = ai || new AIClient(config, log);
    this.visionAi = this.ai;
    const v = config.vision || {};
    const api = config.api || {};
    const vBase = String(v.baseUrl || api.baseUrl || '').trim();
    const vKey = String(v.apiKey || api.apiKey || '').trim();
    const vModel = String(v.model || api.model || '').trim();
    const sameAsMain =
      vBase === String(api.baseUrl || '').trim() &&
      vKey === String(api.apiKey || '').trim() &&
      vModel === String(api.model || '').trim();
    // 没注入假 ai、且识图配置与主配置不同时，单独建一个客户端
    if (!ai && !sameAsMain && vModel) {
      this.visionAi = new AIClient(mergeDeep(config, { api: { baseUrl: vBase, apiKey: vKey, model: vModel } }), log);
    }
    this.bank = bank || new AnswerBank(config, log);
    this.stats = { asked: 0, cache: 0, failed: 0, ok: 0 };
  }

  /**
   * @param {{title?:string, options?:string, type?:string, images?:string[]|string,
   *          suggestion_title?:string, suggestion_options?:string}} payload
   * @returns {Promise<{question:string, answer?:string, error?:string, source?:string}>}
   */
  async answer(payload) {
    const p = payload || {};
    const title = pickText(p.suggestion_title, p.title).trim();
    const options = splitOcsOptions(pickText(p.suggestion_options) || p.options);
    const images = parseOcsImages(p.images);
    if (Array.isArray(p.images) && p.images.length > images.length) {
      this.log(
        'warn',
        `题目带了 ${p.images.length} 张图片，只接收了 ${images.length} 张（上限 ${MAX_IMAGES} 张，或单张超过大小限制）`
      );
    }
    const type = normalizeType(p.type, options, title);
    const question = title;

    if (!title) return { question, error: '题干为空' };
    if (type === 'unsupported') {
      this.stats.failed++;
      return { question, error: `暂不支持的题型：${p.type || 'unknown'}` };
    }

    const fingerprint = questionFingerprint(title, options, [type, ...images]);
    if (this.config.bank.cache) {
      const cached = this.bank.get(fingerprint);
      if (cached && cached.answer) {
        this.stats.cache++;
        return { question, answer: cached.answer, source: '缓存' };
      }
    }

    const promptQuestion = {
      type,
      stem: title,
      options: options.map((text, i) => ({ label: String.fromCharCode(65 + i), text })),
      // 有明确空格标记才算填空；没有标记的是简答/论述/计算（OCS 同样发 completion）
      blanks: type === 'completion' && hasBlankMarkers(title) ? countBlanks(title) : 0,
      images,
    };

    const messages = buildMessages(promptQuestion, { subject: this.config.subject || '' });
    const client = images.length ? this.visionAi : this.ai;
    let parsed = null;
    let res = null;
    try {
      res = await chatWithBudget(
        client,
        messages,
        Math.max(256, Number(this.config.api.maxTokens) || 8192),
        this.log
      );
      this.stats.asked++;
      parsed = parseModelOutput(res.content, type);

      if (!parsed.ok) {
        const repaired = await chatWithBudget(
          client,
          buildRepairMessages(messages, res.content, parsed.error || 'JSON 不合法'),
          1024,
          this.log
        );
        this.stats.asked++;
        parsed = parseModelOutput(repaired.content, type);
      }
    } catch (err) {
      this.stats.failed++;
      const detail = [err && err.message, err && err.detail].filter(Boolean).join(' ');
      if (images.length && /image|vision|multimodal|visual|图片|图像|多模态/i.test(detail)) {
        this.log('warn', `题目含 ${images.length} 张图片，但当前模型不支持识图，请检查「识图模型」设置`);
        return { question, error: '题目含图片，当前模型不支持识图（请配置识图模型）' };
      }
      return { question, error: detail.slice(0, 200) || '调用大模型失败' };
    }

    if (!parsed || !parsed.ok) {
      this.stats.failed++;
      return { question, error: '模型没有返回可解析的答案' };
    }

    // 置信度门槛：默认「没把握就不提交」，留给其它题库 / 人工，避免把猜测当答案提交。
    // 但填空/简答没有选项可兜底，被门槛拦下等于整题空白，所以不套用该门槛。
    const minConfidence = Number(this.config.answer && this.config.answer.confidence);
    const guessWhenUnsure = this.config.answer ? this.config.answer.guessWhenUnsure !== false : true;
    const gateApplies = type !== 'completion' && type !== 'short';
    if (
      gateApplies &&
      !guessWhenUnsure &&
      typeof parsed.confidence === 'number' &&
      Number.isFinite(minConfidence) &&
      parsed.confidence < minConfidence
    ) {
      this.stats.failed++;
      this.log('warn', `置信度 ${parsed.confidence.toFixed(2)} 低于阈值 ${minConfidence}，本题不作答`);
      return { question, error: `置信度 ${parsed.confidence.toFixed(2)} 低于阈值 ${minConfidence}，未作答` };
    }

    const converted = toOcsAnswer({ type, aiAnswer: parsed.answer, options, stem: title });
    if (!converted.ok) {
      this.stats.failed++;
      this.log('warn', `答案无法落到选项：${converted.detail}（原始答案 ${truncate(String(parsed.answer), 40)}）`);
      return { question, error: converted.detail };
    }

    this.stats.ok++;
    // 低置信度答案不进缓存，避免同一道题反复返回同一个错误答案
    const cacheFloor = Math.max(0.6, Number.isFinite(minConfidence) ? minConfidence : 0);
    const cacheable = typeof parsed.confidence === 'number' && parsed.confidence >= cacheFloor;
    if (this.config.bank.cache && cacheable) {
      this.bank.put(fingerprint, {
        answer: converted.answer,
        type,
        stem: truncate(title, 120),
        confidence: parsed.confidence,
        images: images.length,
        source: 'AI',
      });
    }
    const confText = typeof parsed.confidence === 'number' ? ` conf=${parsed.confidence.toFixed(2)}` : '';
    const imgText = images.length ? ` ${images.length}图` : '';
    this.log('ok', `[${type}${imgText}${confText}] ${truncate(title, 30)} → ${truncate(converted.answer, 40)}`);
    return { question, answer: converted.answer, source: 'AI', confidence: parsed.confidence };
  }
}
