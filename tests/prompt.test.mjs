import test from 'node:test';
import assert from 'node:assert/strict';

import { SYSTEM_PROMPT, buildMessages, buildQuestionPrompt } from '../src/ai/prompt.js';

test('提示词：要求先写 analysis 再给 answer，且包含 JSON 字样', () => {
  assert.match(SYSTEM_PROMPT, /JSON/);
  assert.match(SYSTEM_PROMPT, /analysis/);
  assert.match(SYSTEM_PROMPT, /confidence/);
  assert.match(SYSTEM_PROMPT, /图片1/);
});

test('提示词：选项已带字母前缀时不重复加', () => {
  const q = {
    type: 'single',
    stem: '1+1=?',
    options: [
      { label: 'A', text: 'A. 1' },
      { label: 'B', text: 'B. 2' },
    ],
  };
  const text = buildQuestionPrompt(q, {});
  assert.match(text, /^A\. 1$/m);
  assert.match(text, /^B\. 2$/m);
  assert.equal(/A\. A\. 1/.test(text), false);
  assert.equal(/B\. B\. 2/.test(text), false);
});

test('提示词：选项没带前缀时补上字母', () => {
  const text = buildQuestionPrompt({ type: 'single', stem: 'x', options: [{ label: 'A', text: '1' }] }, {});
  assert.match(text, /^A\. 1$/m);
});

test('提示词：图片题按 图片1..N 说明并构造多模态消息', () => {
  const q = {
    type: 'single',
    stem: '看图回答 图片1',
    options: [{ label: 'A', text: 'A. 1' }],
    images: ['data:image/png;base64,AAA'],
  };
  const msgs = buildMessages(q, { subject: '电路' });
  assert.equal(msgs[0].role, 'system');
  assert.ok(Array.isArray(msgs[1].content));
  assert.equal(msgs[1].content[0].type, 'text');
  assert.match(msgs[1].content[0].text, /图片1/);
  assert.match(msgs[1].content[0].text, /电路/);
  assert.deepEqual(msgs[1].content[1], {
    type: 'image_url',
    image_url: { url: 'data:image/png;base64,AAA' },
  });
});

test('提示词：completion 无空按简答处理，有空按填空处理', () => {
  const shortText = buildQuestionPrompt(
    { type: 'completion', stem: '简述负反馈对放大电路性能的影响。', options: [], blanks: 0 },
    {}
  );
  assert.match(shortText, /简答/);
  assert.match(shortText, /完整答案/);
  assert.equal(/\["第一空","第二空"\]/.test(shortText), false);

  const fillText = buildQuestionPrompt(
    { type: 'completion', stem: '引入负反馈可以____稳定性，____失真。', options: [], blanks: 2 },
    {}
  );
  assert.match(fillText, /2 个空/);
  assert.match(fillText, /\["第一空","第二空"\]/);
});

test('提示词：无图片时 content 仍是字符串（兼容所有服务商）', () => {
  const msgs = buildMessages({ type: 'single', stem: '1', options: [{ label: 'A', text: 'A. 1' }] }, {});
  assert.equal(typeof msgs[1].content, 'string');
});
