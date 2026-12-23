// @ts-check
// node src/noticeDue.test.js : no mail about offers that ran out long ago, and none that says equity vested when
// nothing did.
import assert from 'node:assert/strict';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { queueEvent } from '../api/_lib/notices/job.js';
import { noticeStore } from '../api/_lib/notices/store.js';
import { dueItems } from '../api/_lib/notices/due.js';
import { normalizeSettings } from '../api/_lib/notices/kinds.js';
import { normalizeData } from './model.js';
import { company, tx } from './testCompany.js';

// PG-1: the event of an expiry is held to the same age rule as the daily check
{
  const accounts = new MemoryAccountStore();
  accounts.getCompany = async () => /** @type {any} */ ({ id: 'co' });
  await noticeStore(accounts).put('co', 'settings', 'company', { on: { offer: true }, since: { offer: '2026-03-01' } });
  const now = new Date('2026-06-10T12:00:00').getTime();
  const expired = (/** @type {string} */ expiresOn) => queueEvent({ accounts, now },
    { kind: 'offer.expired', companyId: 'co', holderId: 'ada', subject: 'g1', data: { expiresOn } });
  assert.equal(await expired('2024-05-01'), false, 'before notices were on');
  assert.equal(await expired('2026-04-01'), false, 'long past');
  assert.equal(await expired('2026-06-09'), true, 'yesterday');
}

// PG-2: vesting mail only when the vested figure goes up
{
  const grant = (/** @type {object[]} */ ...more) => normalizeData(/** @type {any} */ (company({
    stakeholders: [{ id: 'ada', name: 'Ada Example', relationship: 'employee' }],
    pools: [{ id: 'plan', name: 'Plan', classId: 'common' }],
    ledger: [
      tx('p', 'pool', '2025-01-01', { poolId: 'plan', shares: 500000 }),
      tx('g1', 'grant', '2026-01-01', {
        label: 'g1', holderId: 'ada', poolId: 'plan', awardType: 'NSO', optionType: 'NSO', shares: 4800, strike: 1,
        vestStart: '2026-01-01', months: 48, cliffMonths: 0, every: 1,
      }),
      ...more,
    ],
  })));
  const settings = normalizeSettings({ on: { vesting: true }, since: { vesting: '2026-01-01' } });
  const mails = (/** @type {any} */ data, /** @type {string} */ day) => (
    dueItems(data, day, settings).filter((i) => i.mail === 'vesting').map((i) => i.stage));
  const forfeit = (/** @type {number} */ shares) => tx('f', 'forfeit', '2026-03-15', { grantId: 'g1', shares });
  assert.deepEqual(mails(grant(), '2026-05-01'), ['2026-05-01'], 'nothing given up');
  assert.deepEqual(mails(grant(forfeit(4800)), '2026-05-01'), [], 'all given up');
  assert.deepEqual(mails(grant(forfeit(4600)), '2026-05-01'), [], 'only what had vested is left');
  assert.deepEqual(mails(grant(forfeit(1000)), '2026-05-01'), ['2026-05-01'], 'some still to vest');
}
console.log('noticeDue: ok');
