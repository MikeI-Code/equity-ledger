// @ts-check
// The lint rule that keeps every new file type-checked: what it accepts, what it reports, and that the
// shared config applies it to new files and not to the legacy ones.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import rule from '../eslint-rules/require-ts-check.js';

const linter = new Linter();
/** @type {(code: string) => number} */
const reports = (code) =>
  linter.verify(code, {
    plugins: { local: { rules: { 'require-ts-check': rule } } },
    rules: { 'local/require-ts-check': 'error' },
  }).length;

assert.equal(reports('// @ts-check\nexport const a = 1;\n'), 0);
assert.equal(reports('#!/usr/bin/env node\n// @ts-check\nexport const a = 1;\n'), 0);
assert.equal(reports('//@ts-check\n// about\nexport const a = 1;\n'), 0);
assert.equal(reports('export const a = 1;\n'), 1);
assert.equal(reports('// about this file\n// @ts-check\nexport const a = 1;\n'), 1);
assert.equal(reports('/* @ts-check */\nexport const a = 1;\n'), 1);
assert.equal(reports('// @ts-nocheck\nexport const a = 1;\n'), 1);

const eslint = new ESLint({ cwd: fileURLToPath(new URL('../', import.meta.url)) });
/** @type {(filePath: string) => Promise<boolean>} */
const applies = async (filePath) => {
  const [result] = await eslint.lintText('export const a = 1;\n', { filePath });
  return result.messages.some((message) => message.ruleId === 'local/require-ts-check');
};
assert.equal(await applies('src/someNewModule.js'), true);
assert.equal(await applies('src/model.js'), false);
console.log('require-ts-check: ok');
