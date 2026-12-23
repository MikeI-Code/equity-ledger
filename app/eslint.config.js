// @ts-check
// Two levels. Every file: real mistakes only (undefined names, unreachable code and so on).
// Files written since December 2026 (everything not in LEGACY): also style, size and JSDoc rules.
import js from '@eslint/js';
import globals from 'globals';
import jsdoc from 'eslint-plugin-jsdoc';
import { readFileSync } from 'node:fs';
import requireTsCheck from './eslint-rules/require-ts-check.js';

const LEGACY = readFileSync(new URL('./eslint-legacy.txt', import.meta.url), 'utf8').split('\n').filter(Boolean);
const env = { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.browser, ...globals.node } };

export default [
  { ignores: ['dist/**', 'node_modules/**', 'public/**'] },
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: env,
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { 'no-undef': 'error', 'no-dupe-keys': 'error', 'no-unreachable': 'error', 'no-const-assign': 'error',
      'no-dupe-else-if': 'error', 'no-duplicate-case': 'error', 'no-import-assign': 'error', 'no-redeclare': 'error' },
  },
  {
    files: ['**/*.{js,mjs}'],
    ignores: LEGACY,
    plugins: { jsdoc, local: { rules: { 'require-ts-check': requireTsCheck } } },
    rules: {
      ...js.configs.recommended.rules,
      'max-len': ['error', { code: 120, ignoreUrls: true, ignoreRegExpLiterals: true }],
      'max-lines': ['error', 1000],
      complexity: ['error', 20],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
      'one-var': ['error', 'never'],
      'max-statements-per-line': ['error', { max: 2 }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      'jsdoc/require-jsdoc': ['error', { publicOnly: true }],
      'local/require-ts-check': 'error',
    },
  },
];
