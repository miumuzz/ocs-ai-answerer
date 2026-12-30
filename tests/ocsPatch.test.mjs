import test from 'node:test';
import assert from 'node:assert/strict';

import { patchOcsUserscript, TARGET_ANSWERER_CALL, TARGET_WORK_TYPE } from '../tools/patch-ocs-yuketang-exam.mjs';

test('OCS 补丁：只改 examination() 内的雨课堂代码块并升版本', () => {
  const src = [
    '// @version 5.12.1',
    'function other() {',
    TARGET_ANSWERER_CALL,
    '}',
    'function examination(opts) {',
    TARGET_ANSWERER_CALL,
    TARGET_WORK_TYPE,
    '}',
    '// ──',
    '',
  ].join('\n');

  const { code, version } = patchOcsUserscript(src);
  assert.equal(version, '5.12.1');
  assert.match(code, /\/\/ @version\s+5\.12\.1\.1/);
  // 只替换 examination 里的那一份；other() 里的同一段保持原样
  assert.equal((code.match(/optionsTransform: \(elements2, ctx\)/g) || []).length, 1);
  assert.equal(code.includes('titleBodyFallback'), true);
  assert.match(code, /主观题/);
  assert.equal(code.includes('function other() {\n' + TARGET_ANSWERER_CALL), true);
});

test('OCS 补丁：找不到目标代码块时报错，不生成坏文件', () => {
  assert.throws(() => patchOcsUserscript('// @version 5.12.1\nfunction x() {}\n'), /examination|代码块/);
  assert.throws(() => patchOcsUserscript(''), /源码为空/);
});
