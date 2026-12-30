/** 提示词：把「一道题」变成模型一次就能答对的请求。 */

export const SYSTEM_PROMPT = [
  '你是一个严谨的中国高校课程答题引擎，题目来自网课、作业与专业课习题。你的唯一任务：根据题干、选项与随附图片，给出标准答案。',
  '',
  '答题原则（必须遵守）：',
  '1. 先完整审题再作答。专业题按学科方法推理：计算题列式并验算，判断题找依据或反例，多选题逐项核对每个选项，不要凭印象抢答。',
  '2. 在填写 answer 之前，先在 analysis 字段写出关键推理（计算步骤、排除依据、知识点定位等），不超过 200 字。',
  '3. 选择题：answer 必须是选项字母（单选如 "B"；多选为数组如 ["A","C"]）。字母必须与题目给出的选项一致，不得改变选项顺序或自行重排。',
  '4. 判断题：answer 只能是 "对" 或 "错"。',
  '5. 填空题（题干有 ____ 或 （ ） 等空）：answer 必须是与空数一致的字符串数组，按空从前到后排列；每个元素只写该空应填的内容，不要带题号、引号或解释。',
  '6. 简答/名词解释/论述/计算题（题干没有空）：answer 是一段可直接提交的完整答案字符串（可分点，用换行分隔要点），不要用 === 拆分，也不要为了凑数组把答案拆成多段；控制在 250 字以内，关键公式与数值要准确。',
  '7. 题目随附图片时，图片按 图片1、图片2… 的顺序给出；题干/选项中的「[图片N]」对应第 N 张图。必须先看清图片里的公式、图表、代码或图形再作答，不得忽略图片信息。',
  '8. 必须给出最可能的答案，但 confidence 必须如实反映真实把握（0~1）；没有把握就写低置信度，禁止编造依据。',
  '9. 只输出一个 JSON 对象，不要 markdown 代码块、不要 ```json、不要任何解释性前后缀。字段固定为 analysis、answer、confidence、reason（reason 不超过 60 字，便于人工复核）。',
].join('\n');

const TYPE_LABEL = {
  single: '单选题',
  multiple: '多选题',
  judgement: '判断题',
  completion: '填空题',
  short: '简答题',
  unknown: '未知题型',
};

function schemaHint(type, blanks = 0) {
  switch (type) {
    case 'multiple':
      return '{"analysis":"逐项核对：A… B… C…","answer":["A","C"],"confidence":0.9,"reason":"判断依据"}';
    case 'judgement':
      return '{"analysis":"命题判断：…","answer":"对","confidence":0.95,"reason":"判断依据"}';
    case 'completion':
      // OCS 把简答/论述/计算也一并算作 completion，按题干有没有空来区分输出形态
      return Number(blanks) > 0
        ? '{"analysis":"逐空推导：…","answer":["第一空","第二空"],"confidence":0.85,"reason":"判断依据"}'
        : '{"analysis":"要点：…","answer":"完整答案（可分点，用换行分隔）","confidence":0.85,"reason":"判断依据"}';
    case 'short':
      return '{"analysis":"要点：…","answer":"完整答案（可分点，用换行分隔）","confidence":0.8,"reason":"判断依据"}';
    case 'single':
    default:
      return '{"analysis":"关键推理：…","answer":"B","confidence":0.9,"reason":"判断依据"}';
  }
}

/** 选项文本是否已自带字母前缀（OCS 的 options 通常已经带 "A. "） */
function hasOwnLabel(text, label) {
  const s = String(text ?? '').trim();
  if (!s) return false;
  return (
    new RegExp(`^[（(]?\\s*${label}\\s*[)）.．、:：]\\s*`).test(s) ||
    new RegExp(`^\\s*${label}\\s+`).test(s) ||
    /^[①-⑳]\s*/.test(s)
  );
}

function formatOptions(options = []) {
  return options
    .map((opt, i) => {
      const label = opt.label || String.fromCharCode(65 + i);
      const text = String(opt.text || '').replace(/\s+/g, ' ').trim();
      // OCS 传过来的选项本身可能已经是 "A. xxx"，再拼一次会变成 "A. A. xxx"，会干扰模型
      return hasOwnLabel(text, label) ? text : `${label}. ${text}`;
    })
    .join('\n');
}

/**
 * @param {{type:string, stem:string, options?:{label?:string,text:string}[], blanks?:number, images?:string[]}} q
 * @param {{subject?:string}} opts
 */
export function buildQuestionPrompt(q, opts = {}) {
  const type = q.type || 'unknown';
  const blanks = Number(q.blanks || 0);
  const images = Array.isArray(q.images) ? q.images : [];
  const typeLabel =
    type === 'completion' && blanks <= 0 ? '简答/论述/计算题（题干没有空）' : TYPE_LABEL[type] || '未知题型';
  const lines = [];
  if (opts.subject) lines.push(`【课程/科目】${opts.subject}`);
  lines.push(`【题型】${typeLabel}`);
  lines.push(`【题干】${String(q.stem || '').trim()}`);
  if (q.options && q.options.length) {
    lines.push('【选项】');
    lines.push(formatOptions(q.options));
  }
  if (images.length) {
    lines.push(
      `【图片】本题随附 ${images.length} 张图片，按顺序依次为 图片1…图片${images.length}；题干/选项中的「[图片N]」指第 N 张图片。请先看清图片中的内容再作答。`
    );
  }
  if (type === 'completion') {
    if (blanks > 0) {
      lines.push(`【填空】题干有 ${blanks} 个空，请按顺序返回 ${blanks} 个答案组成的字符串数组，一个空一个元素。`);
    } else {
      lines.push('【形式】题干没有明确的空格标记：这是简答/名词解释/论述/计算题，answer 直接返回一段完整答案字符串（可分点，用换行分隔），不要拆成多个答案，也不要用 === 连接。');
    }
  }
  if (type === 'multiple') lines.push('【提示】本题为多选题，通常有 2~4 个正确选项，请逐项判断后给出全部正确选项，不要只给一个。');
  lines.push('');
  lines.push('请严格按此 JSON 结构输出（字段顺序保持不变）：');
  lines.push(schemaHint(type, blanks));
  return lines.join('\n');
}

/**
 * 构造请求消息。题目含图片时，user 消息使用 OpenAI 兼容的多模态 content 数组：
 * 文本在前、图片块按 图片1…图片N 的顺序在后。
 */
export function buildMessages(question, opts = {}) {
  const text = buildQuestionPrompt(question, opts);
  const images = Array.isArray(question.images) ? question.images.filter(Boolean) : [];
  const userContent = images.length
    ? [
        { type: 'text', text },
        ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
      ]
    : text;
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userContent },
  ];
}

/** 模型没按 JSON 输出时，追加一轮「纠正」对话，比整题重问更省 token */
export function buildRepairMessages(messages, rawOutput, errorMessage) {
  return [
    ...messages,
    { role: 'assistant', content: String(rawOutput || '').slice(0, 1200) },
    {
      role: 'user',
      content: [
        `你上面的输出无法被解析（${errorMessage}）。`,
        '现在只输出一个合法 JSON 对象，不要任何其它字符：',
        '{"analysis":"...","answer":...,"confidence":0~1,"reason":"..."}',
      ].join('\n'),
    },
  ];
}
