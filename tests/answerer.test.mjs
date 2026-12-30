import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG, mergeDeep } from '../src/config.js';
import { ApiError } from '../src/ai/client.js';
import {
  AiAnswerer,
  countBlanks,
  normalizeType,
  parseOcsImages,
  splitOcsOptions,
  toOcsAnswer,
} from '../src/answerer.js';
import { ANSWER_SEPARATOR } from '../src/constants.js';

const OCS_OPTIONS = 'A. 上海\nB. 北京\nC. 广州';

function makeConfig(patch = {}) {
  return mergeDeep(DEFAULT_CONFIG, { bank: { cache: false }, ...patch });
}

test('splitOcsOptions：按换行拆选项并去空行', () => {
  assert.deepEqual(splitOcsOptions(OCS_OPTIONS), ['A. 上海', 'B. 北京', 'C. 广州']);
  assert.deepEqual(splitOcsOptions('对\n错'), ['对', '错']);
  assert.deepEqual(splitOcsOptions(''), []);
  assert.deepEqual(splitOcsOptions(undefined), []);
});

test('countBlanks：数题干里的空', () => {
  assert.equal(countBlanks('中国的首都是____，最大的城市是____。'), 2);
  assert.equal(countBlanks('1+1=（ ）'), 1);
  assert.equal(countBlanks('没有下划线的题'), 1);
});

test('normalizeType：OCS 传 unknown 时按题干关键字识别题型', () => {
  assert.equal(normalizeType('unknown', [], '1. 判断题：中断服务函数执行完后会回到程序的中断断点处'), 'judgement');
  assert.equal(normalizeType('unknown', [], '2. 多选题：下列关于中断的说法正确的是'), 'multiple');
  assert.equal(normalizeType('unknown', [], '3. 单选题：下列哪项正确'), 'single');
  assert.equal(normalizeType('unknown', [], '4. 简答题：简述负反馈对放大电路性能的影响'), 'completion');
  assert.equal(normalizeType('', ['A. 1', 'B. 2'], '1. 判断题：……'), 'judgement');
});

test('normalizeType：OCS 题型映射与推断', () => {
  assert.equal(normalizeType('single', ['a', 'b']), 'single');
  assert.equal(normalizeType('multiple', ['a', 'b']), 'multiple');
  assert.equal(normalizeType('judgement', ['对', '错']), 'judgement');
  assert.equal(normalizeType('completion', []), 'completion');
  assert.equal(normalizeType('line', ['a']), 'unsupported');
  assert.equal(normalizeType('unknown', ['对', '错']), 'judgement');
  assert.equal(normalizeType('unknown', []), 'completion');
  assert.equal(normalizeType('unknown', ['甲', '乙', '丙']), 'single');
});

test('toOcsAnswer：单选返回原样选项文本（不是字母）', () => {
  const r = toOcsAnswer({ type: 'single', aiAnswer: 'B', options: splitOcsOptions(OCS_OPTIONS) });
  assert.equal(r.ok, true);
  assert.equal(r.answer, 'B. 北京');
});

test('toOcsAnswer：多选用 === 连接选项原文', () => {
  const r = toOcsAnswer({ type: 'multiple', aiAnswer: ['A', 'C'], options: splitOcsOptions(OCS_OPTIONS) });
  assert.equal(r.ok, true);
  assert.equal(r.answer, `A. 上海${ANSWER_SEPARATOR}C. 广州`);
});

test('toOcsAnswer：判断题命中选项原文', () => {
  assert.equal(toOcsAnswer({ type: 'judgement', aiAnswer: '正确', options: ['错', '对'] }).answer, '对');
  assert.equal(toOcsAnswer({ type: 'judgement', aiAnswer: '×', options: ['√', '×'] }).answer, '×');
  // 选项不是对/错字样时退回文字
  assert.equal(toOcsAnswer({ type: 'judgement', aiAnswer: '对', options: ['甲', '乙'] }).answer, '对');
});

test('toOcsAnswer：填空按空连接', () => {
  const r = toOcsAnswer({ type: 'completion', aiAnswer: ['北京', '上海'], options: [] });
  assert.equal(r.ok, true);
  assert.equal(r.answer, ['北京', '上海'].join(ANSWER_SEPARATOR));
});

test('toOcsAnswer：简答题（completion 无空）整段返回，不出现 ===', () => {
  const r = toOcsAnswer({
    type: 'completion',
    aiAnswer: ['要点一', '要点二；要点三'],
    options: [],
    stem: '简述负反馈对放大电路性能的影响。',
  });
  assert.equal(r.ok, true);
  assert.equal(r.answer.includes('==='), false);
  assert.match(r.answer, /要点一\n要点二，要点三/);
});

test('toOcsAnswer：多空填空答案数量与空数一致，内部的分隔符被换成安全字符', () => {
  const r = toOcsAnswer({
    type: 'completion',
    aiAnswer: ['提高；稳定性', '减小#失真', '额外'],
    options: [],
    stem: '引入负反馈可以____放大倍数的稳定性，____非线性失真。',
  });
  assert.equal(r.ok, true);
  assert.equal(r.answer.split('===').length, 2);
  assert.equal(r.answer, '提高，稳定性===减小＃失真，额外');
});

test('toOcsAnswer：多空填空只给了一个合写字符串时按分隔符拆开', () => {
  const r = toOcsAnswer({
    type: 'completion',
    aiAnswer: '提高；减小',
    options: [],
    stem: '引入负反馈可以____放大倍数的稳定性，____非线性失真。',
  });
  assert.equal(r.answer, '提高===减小');
});

test('toOcsAnswer：short 类型返回整段纯文本', () => {
  const r = toOcsAnswer({ type: 'short', aiAnswer: ['要点一', '要点二'], options: [] });
  assert.equal(r.ok, true);
  assert.equal(r.answer, '要点一\n要点二');
});

/** OCS 5.0 的 splitAnswer + resolveCompletion 简化复刻，用来验证返回格式能真正被 OCS 填进去 */
function ocsSplitAnswer(answer, separators = ['===', '#', '---', '###', '|', ';', '；']) {
  const s = String(answer ?? '').trim();
  if (!s) return [];
  for (const sep of separators) {
    if (s.split(sep).length > 1) {
      return s.split(sep).map((x) => x.trim()).filter(Boolean);
    }
  }
  return [s];
}
function ocsResolveCompletion(answerGroups, blankCount) {
  for (const answers of answerGroups) {
    let ans = answers.filter(Boolean);
    if (ans.length === 1) ans = ocsSplitAnswer(ans[0]);
    if (ans.length !== 0 && (ans.length === blankCount || blankCount === 1)) {
      if (ans.length === blankCount) return { finish: true, answers: ans };
      return { finish: true, answers: [ans.join(' ')] };
    }
  }
  return { finish: false };
}

test('兼容 OCS：简答/填空返回格式能被 OCS 的 completion 解析器接受', () => {
  const short = toOcsAnswer({
    type: 'completion',
    aiAnswer: ['负反馈降低增益；', '提高稳定性。'],
    options: [],
    stem: '简述负反馈对放大电路性能的影响。',
  });
  const simShort = ocsResolveCompletion([[short.answer]], 1);
  assert.equal(simShort.finish, true);
  assert.equal(simShort.answers.length, 1);
  assert.match(simShort.answers[0], /负反馈降低增益/);

  const fill = toOcsAnswer({
    type: 'completion',
    aiAnswer: ['提高', '减小'],
    options: [],
    stem: '引入负反馈可以____放大倍数的稳定性，____非线性失真。',
  });
  const simFill = ocsResolveCompletion([[fill.answer]], 2);
  assert.equal(simFill.finish, true);
  assert.deepEqual(simFill.answers, ['提高', '减小']);
});

test('AiAnswerer：填空/简答不套用置信度门槛', async () => {
  const ai = { chat: async () => ({ content: '{"answer":"北京===上海","confidence":0.05}' }) };
  const answerer = new AiAnswerer({
    config: makeConfig({ answer: { confidence: 0.35, guessWhenUnsure: false } }),
    ai,
    bank: fakeBank(),
  });
  const res = await answerer.answer({
    title: '中国的首都是____，最大的城市是____。',
    options: '',
    type: 'completion',
  });
  assert.equal(res.answer, '北京===上海');
});

test('toOcsAnswer：答案对不上选项时返回 not ok', () => {
  const r = toOcsAnswer({ type: 'single', aiAnswer: '秦始皇', options: splitOcsOptions(OCS_OPTIONS) });
  assert.equal(r.ok, false);
  const empty = toOcsAnswer({ type: 'single', aiAnswer: 'A', options: [] });
  assert.equal(empty.ok, false);
});

test('AiAnswerer：完整链路（假 AI）返回 OCS 可用的答案', async () => {
  const ai = { chat: async () => ({ content: '{"answer":"B","confidence":0.92}', usage: {} }) };
  const answerer = new AiAnswerer({ config: makeConfig(), ai, bank: fakeBank() });
  const res = await answerer.answer({ title: '中国的首都是哪座城市？', options: OCS_OPTIONS, type: 'single' });
  assert.equal(res.answer, 'B. 北京');
  assert.equal(res.source, 'AI');
  assert.equal(res.question, '中国的首都是哪座城市？');
});

test('AiAnswerer：多媒体（多选）', async () => {
  const ai = { chat: async () => ({ content: '{"answer":["A","C"],"confidence":0.8}', usage: {} }) };
  const answerer = new AiAnswerer({ config: makeConfig(), ai, bank: fakeBank() });
  const res = await answerer.answer({ title: '下列属于水果的有？', options: 'A. 苹果\nB. 白菜\nC. 香蕉', type: 'multiple' });
  assert.equal(res.answer, `A. 苹果${ANSWER_SEPARATOR}C. 香蕉`);
});

test('AiAnswerer：不支持的题型直接返回 error（不调用 AI）', async () => {
  let calls = 0;
  const ai = {
    chat: async () => {
      calls++;
      return { content: '{"answer":"A"}' };
    },
  };
  const answerer = new AiAnswerer({ config: makeConfig(), ai, bank: fakeBank() });
  const res = await answerer.answer({ title: '连线题', options: 'A\nB', type: 'line' });
  assert.match(res.error, /不支持/);
  assert.equal(calls, 0);
});

test('AiAnswerer：AI 报错时返回 error，不抛异常', async () => {
  const ai = {
    chat: async () => {
      throw new Error('401 鉴权失败');
    },
  };
  const answerer = new AiAnswerer({ config: makeConfig(), ai, bank: fakeBank() });
  const res = await answerer.answer({ title: '1+1=?', options: 'A. 1\nB. 2', type: 'single' });
  assert.match(res.error, /401/);
});

test('AiAnswerer：题干为空时不用请求接口', async () => {
  let calls = 0;
  const ai = {
    chat: async () => {
      calls++;
      return { content: '{}' };
    },
  };
  const answerer = new AiAnswerer({ config: makeConfig(), ai, bank: fakeBank() });
  const res = await answerer.answer({ title: '', options: 'A\nB', type: 'single' });
  assert.match(res.error, /题干为空/);
  assert.equal(calls, 0);
});

test('AiAnswerer：缓存命中直接返回，不再调用 AI', async () => {
  let calls = 0;
  const ai = {
    chat: async () => {
      calls++;
      return { content: '{"answer":"B"}' };
    },
  };
  const bank = fakeBank({ get: () => ({ answer: 'B. 北京', source: 'AI' }) });
  const answerer = new AiAnswerer({ config: makeConfig({ bank: { cache: true } }), ai, bank });
  const res = await answerer.answer({ title: '中国的首都是哪座城市？', options: OCS_OPTIONS, type: 'single' });
  assert.equal(res.answer, 'B. 北京');
  assert.equal(res.source, '缓存');
  assert.equal(calls, 0);
});

test('parseOcsImages：数组 / JSON 字符串 / 纯 base64 / 占位符都能处理', () => {
  const data = 'data:image/png;base64,' + 'A'.repeat(80);
  assert.deepEqual(parseOcsImages([data]), [data]);
  assert.deepEqual(parseOcsImages(JSON.stringify([data])), [data]);
  assert.deepEqual(parseOcsImages('${images}'), []);
  assert.deepEqual(parseOcsImages(undefined), []);
  assert.deepEqual(parseOcsImages([]), []);
  const raw = 'A'.repeat(100);
  assert.equal(parseOcsImages(raw)[0].startsWith('data:image/png;base64,'), true);
});

test('AiAnswerer：图片题走多模态消息并返回答案', async () => {
  const seen = [];
  const ai = {
    chat: async (messages) => {
      seen.push(messages);
      return { content: '{"answer":"B","confidence":0.9}' };
    },
  };
  const answerer = new AiAnswerer({ config: makeConfig(), ai, bank: fakeBank() });
  const image = 'data:image/png;base64,' + 'A'.repeat(80);
  const res = await answerer.answer({
    title: '看图回答 图片1',
    options: OCS_OPTIONS,
    type: 'single',
    images: [image],
  });
  assert.equal(res.answer, 'B. 北京');
  assert.ok(Array.isArray(seen[0][1].content));
  const imageBlock = seen[0][1].content.find((b) => b.type === 'image_url');
  assert.equal(imageBlock.image_url.url, image);
});

test('AiAnswerer：suggestion_title/suggestion_options 优先，选项前缀不重复', async () => {
  let promptText = '';
  const ai = {
    chat: async (messages) => {
      promptText = messages[1].content;
      return { content: '{"answer":"B","confidence":0.9}' };
    },
  };
  const answerer = new AiAnswerer({ config: makeConfig(), ai, bank: fakeBank() });
  const res = await answerer.answer({
    title: '原始题干',
    options: OCS_OPTIONS,
    type: 'single',
    suggestion_title: '原始题干 图片1',
    suggestion_options: OCS_OPTIONS,
  });
  assert.equal(res.question, '原始题干 图片1');
  assert.equal(/A\. A\. 上海/.test(promptText), false);
});

test('AiAnswerer：置信度低于阈值且不允许猜测时不提交', async () => {
  const ai = { chat: async () => ({ content: '{"answer":"B","confidence":0.1}' }) };
  const answerer = new AiAnswerer({
    config: makeConfig({ answer: { confidence: 0.35, guessWhenUnsure: false } }),
    ai,
    bank: fakeBank(),
  });
  const res = await answerer.answer({ title: '中国的首都是哪座城市？', options: OCS_OPTIONS, type: 'single' });
  assert.equal(res.answer, undefined);
  assert.match(res.error, /置信度/);
});

test('AiAnswerer：低置信度答案（低于缓存下限）不写缓存', async () => {
  let puts = 0;
  const ai = { chat: async () => ({ content: '{"answer":"B","confidence":0.5}' }) };
  const bank = fakeBank({
    put: () => {
      puts++;
    },
  });
  const answerer = new AiAnswerer({
    config: makeConfig({ bank: { cache: true }, answer: { confidence: 0.35, guessWhenUnsure: true } }),
    ai,
    bank,
  });
  const res = await answerer.answer({ title: '中国的首都是哪座城市？', options: OCS_OPTIONS, type: 'single' });
  assert.equal(res.answer, 'B. 北京');
  assert.equal(puts, 0);
});

test('AiAnswerer：输出被截断（finish_reason=length）时自动翻倍 max_tokens 重试', async () => {
  const budgets = [];
  let calls = 0;
  const ai = {
    chat: async (_messages, opts) => {
      budgets.push(opts.maxTokens);
      calls++;
      if (calls === 1) throw new ApiError('模型输出被截断', { truncated: true });
      return { content: '{"answer":"B","confidence":0.9}' };
    },
  };
  const answerer = new AiAnswerer({
    config: makeConfig({ api: { maxTokens: 512 } }),
    ai,
    bank: fakeBank(),
  });
  const res = await answerer.answer({ title: '中国的首都是哪座城市？', options: OCS_OPTIONS, type: 'single' });
  assert.equal(res.answer, 'B. 北京');
  assert.deepEqual(budgets, [512, 1024]);
});

test('AiAnswerer：连续截断超过重试次数时返回错误（不会吞掉结果）', async () => {
  let calls = 0;
  const ai = {
    chat: async () => {
      calls++;
      throw new ApiError('模型输出被截断', { truncated: true });
    },
  };
  const answerer = new AiAnswerer({
    config: makeConfig({ api: { maxTokens: 512 } }),
    ai,
    bank: fakeBank(),
  });
  const res = await answerer.answer({ title: '中国的首都是哪座城市？', options: OCS_OPTIONS, type: 'single' });
  assert.equal(calls, 3);
  assert.equal(res.answer, undefined);
  assert.match(res.error, /截断/);
});

function fakeBank(overrides = {}) {
  return {
    get: () => null,
    put: () => {},
    clear: () => {},
    queryRemote: async () => null,
    ...overrides,
  };
}
