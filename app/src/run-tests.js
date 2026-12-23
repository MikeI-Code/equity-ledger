// Runs every test file under several time zones, since date bugs only show up away from UTC.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const FILES = ['model', 'extras', 'esign', 'portal', 'accounts', 'signing-server', 'signhelp', 'ocfImport', 'mcp', 'ocrText', 'connect-signudoc', 'docImport', 'valuation', 'packages', 'signedImport', 'formationImport', 'fmt', 'decisions', 'conflicts', 'aiExtract', 'publicPortal', 'portalUploads', 'promised', 'notify', 'emailCodes', 'dealRooms', 'reminders', 'signEdge', 'election83b'].map(n => fileURLToPath(new URL(`./${n}.test.js`, import.meta.url)));
for (const tz of ['UTC', 'America/New_York', 'America/Los_Angeles', 'Pacific/Auckland']) for (const file of FILES) {
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: tz }, encoding: 'utf8' });
  const fails = (r.stdout + r.stderr).split('\n').filter(l => l.startsWith('FAIL') || /Error/.test(l));
  console.log(`${r.status === 0 ? 'pass' : 'FAIL'}  ${tz.padEnd(20)} ${file.split(/[\\/]/).pop()}${fails.length ? '\n  ' + fails.join('\n  ') : ''}`);
  if (r.status !== 0) process.exitCode = 1;
}
