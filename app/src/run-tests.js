// @ts-check
// Runs every *.test.js file in this folder under several time zones, since date bugs only show up away from UTC.
// Files are found by name, so a new test cannot be left out. Usage: node src/run-tests.js [name ...]
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ZONES = ['UTC', 'America/New_York', 'America/Los_Angeles', 'Pacific/Auckland'];
const PARALLEL = Math.max(1, Number(process.env.TEST_JOBS) || 4);
const only = process.argv.slice(2);
const files = readdirSync(new URL('./', import.meta.url))
  .filter((f) => f.endsWith('.test.js') && (!only.length || only.includes(basename(f, '.test.js'))))
  .sort();
if (!files.length || only.some((n) => !files.includes(`${n}.test.js`))) {
  console.error('No test file matches: ' + only.join(', '));
  process.exit(1);
}

/**
 * Runs one test file in one time zone and prints its result.
 * @param {{ tz: string, file: string }} job
 * @returns {Promise<void>}
 */
function run({ tz, file }) {
  return new Promise((/** @type {() => void} */ resolve) => {
    const path = fileURLToPath(new URL(`./${file}`, import.meta.url));
    const child = spawn(process.execPath, [path], { env: { ...process.env, TZ: tz } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => {
      const fails = out.split('\n').filter((l) => l.startsWith('FAIL') || /Error/.test(l));
      const detail = fails.length ? '\n  ' + fails.join('\n  ') : '';
      console.log(`${code === 0 ? 'pass' : 'FAIL'}  ${tz.padEnd(20)} ${file}${detail}`);
      if (code !== 0) process.exitCode = 1;
      resolve();
    });
  });
}

const queue = ZONES.flatMap((tz) => files.map((file) => ({ tz, file })));
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  for (let job = queue.shift(); job; job = queue.shift()) await run(job);
}));
