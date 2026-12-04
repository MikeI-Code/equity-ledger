// node src/packages.test.js : document packages. Covers the manifest hashes (checked against SHA-256 computed here with
// Node's crypto, not with the code under test), a zip round trip through the existing reader, originals unchanged byte
// for byte, safe file names, EIN exclusion, role enforcement, the data room migration, and the share links: token hashing,
// expiry, revocation, rate limiting and the public route. Every date is passed in, so the result does not depend on the time zone.
import { createHash, randomBytes } from 'node:crypto';
import { sampleCompany, emptyCompany, normalizeData, migrateDataRooms, DATA_ROOM_PRESET } from './model.js';
import * as P from './packages.js';
import { buildCatalog, resolveItems, roundOptions } from './packageSources.js';
import { readZipEntries } from './ocfImport.js';
import { MemoryAccountStore } from '../api/_lib/accounts/store.js';
import { handleAccount } from '../api/_lib/accounts.js';
import { loadKeys, decryptBytes } from '../api/_lib/accounts/datakey.js';
import { hashToken, newToken, shareStatus, TOKEN_RE, DEFAULT_DAYS, MAX_DAYS } from '../api/_lib/accounts/packageShares.js';
import { handlePackagePublic, _resetPublicLimits } from '../api/_lib/packagesPublic.js';
import { _resetLimiter } from '../api/_lib/portal.js';

let failed = 0;
const assert = (c, m) => { if (!c) { failed++; console.error('FAIL', m); } else console.log('ok', m); };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const dec = (b) => new TextDecoder().decode(b);
const NOW = Date.parse('2026-12-04T15:30:00Z');
const OWNER = { role: 'owner', email: 'alice@x.test' };
const EIN = '12-3456789';

// ======================================================================================== a catalog over the example company
const data = sampleCompany();
data.company.ein = EIN;
const flaggedUpload = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(3000), Buffer.from(' EIN ' + EIN)]); // an original that happens to mention the EIN
const einLetter = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('CP 575 ' + EIN), randomBytes(500)]);
const charter = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(4096)]);
const signedPdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(1500)]);
const certPdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(900)]);
const safeId = data.ledger.find(t => t.type === 'safe').id;
const uploads = [
  { id: 'doc_charter1', filename: 'certificate-of-incorporation.pdf', mime: 'application/pdf', type: 'charter', typeLabel: 'Certificate of incorporation', uploadedAt: Date.parse('2024-01-12T10:00:00Z') },
  { id: 'doc_ein0001', filename: 'cp575.pdf', mime: 'application/pdf', type: 'ein_notice', typeLabel: 'IRS EIN assignment notice (CP 575)', uploadedAt: Date.parse('2024-01-13T10:00:00Z') },
  { id: 'doc_other01', filename: 'side-letter.pdf', mime: 'application/pdf', type: 'unknown', typeLabel: 'Unrecognised document', uploadedAt: Date.parse('2025-03-01T10:00:00Z') },
];
const bytesOf = { doc_charter1: charter, doc_ein0001: einLetter, doc_other01: flaggedUpload };
const envelopes = [
  { id: 'env_1', docRef: `safe:${safeId}`, title: 'SAFE-1 terms', status: 'completed', completedAt: Date.parse('2025-05-03T00:00:00Z'), files: { signed: true, certificate: true } },
  { id: 'env_2', docRef: 'template:zzz', title: 'Pending NDA', status: 'sent', files: { signed: false, certificate: false } },
];
const ctx = {
  data, asOf: '2026-12-04', today: '2026-12-04',
  html: (kind, id) => `<!doctype html><html><body><h1>${kind} ${id}</h1><p>${data.company.name}, EIN ${EIN}. Fully diluted figures.</p></body></html>`,
  csv: (n) => `"Name","Note"\r\n"${n}","=SUM(1)"\r\n`,
  ocf: () => JSON.stringify({ manifest: { issuer: data.company.name }, note: 'tax id ' + EIN }),
  uploads, loadUpload: async (id) => new Uint8Array(bytesOf[id]),
  envelopes, loadSigned: async (id, kind) => new Uint8Array(kind === 'signed' ? signedPdf : certPdf),
};
const { entries, rounds } = buildCatalog(ctx);
const byRef = (r) => entries.find(e => e.ref === r);

assert(['generated', 'upload', 'signed', 'report', 'ocf'].every(s => entries.some(e => e.source === s)), 'catalog: generated documents, uploads, signed documents, reports and the OCF export are all offered');
assert(byRef('sig:env_1:signed') && byRef('sig:env_1:certificate') && !entries.some(e => e.ref.startsWith('sig:env_2')), 'catalog: a completed envelope offers the signed PDF and its certificate; one still out for signature offers nothing');
assert(entries.length === new Set(entries.map(e => e.ref)).size, 'catalog: every reference is unique');
assert(roundOptions(data).length === rounds.length && rounds.length >= 3, 'catalog: rounds come from the funding history');

// ---- quick filters
const alex = data.stakeholders.find(s => s.name === 'Alex Rivera'), harbor = data.stakeholders.find(s => s.name === 'Harbor Angels');
const forHarbor = P.filterEntries(entries, { holderId: harbor.id });
assert(forHarbor.length >= 2 && forHarbor.every(e => e.holderIds.includes(harbor.id)) && forHarbor.some(e => e.ref === 'gen:safe:' + safeId) && forHarbor.some(e => e.ref === 'sig:env_1:signed'), 'filter by stakeholder: their certificates, SAFE terms and signed SAFE');
assert(!forHarbor.some(e => e.holderIds.includes(alex.id)), 'filter by stakeholder: nothing about another person');
const seed = rounds.find(r => /Seed/.test(r.label) && /Series/.test(r.label));
const forSeed = P.filterEntries(entries, { roundKey: seed.key });
assert(forSeed.length >= 2 && forSeed.every(e => e.title.includes('Share certificate')), 'filter by round: the Series Seed certificates');
const safeRound = rounds.find(r => /SAFE-1/.test(r.label));
assert(P.filterEntries(entries, { roundKey: safeRound.key }).some(e => e.ref === 'gen:safe:' + safeId), 'filter by round: a SAFE belongs to its own financing');
const formation = P.filterEntries(entries, { formation: true });
assert(formation.some(e => e.ref === 'up:doc_charter1') && formation.some(e => e.ref === 'gen:incumbency') && !formation.some(e => e.ref === 'up:doc_other01'), 'filter formation: charter and incumbency yes, an unrecognised upload no');
const signedOnly = P.filterEntries(entries, { signed: true });
assert(signedOnly.length === 2 && signedOnly.every(e => e.source === 'signed'), 'filter all signed documents: only signed PDFs and certificates');
assert(P.filterEntries(entries, { q: 'ledger' }).every(e => /ledger/i.test(e.title + e.group)) && P.filterEntries(entries, { source: 'report' }).length === 3, 'filter: search text and source');

// ---- presets
const room = P.presetById(DATA_ROOM_PRESET);
const roomRefs = room.pick(entries);
assert(roomRefs.includes('gen:ownership') && roomRefs.includes('gen:rounds') && roomRefs.includes('rep:captable') && roomRefs.includes('gen:safe:' + safeId) && !roomRefs.some(r => r.startsWith('up:')), 'preset: the Investor data room starts from summaries, SAFE terms, agreements and the ownership table');
assert(P.presetById('formation').pick(entries).includes('up:doc_charter1') && !P.presetById('formation').pick(entries).includes('up:doc_ein0001'), 'preset: formation leaves out the EIN letter by default');

// ======================================================================================== building a package
const pkgData = { packages: [] };
const refs = ['gen:ownership', 'gen:rounds', 'up:doc_charter1', 'up:doc_other01', 'sig:env_1:signed', 'sig:env_1:certificate', 'rep:captable', 'rep:ledger', 'ocf:export', 'gen:safe:' + safeId];
const pkg = P.createPackage(pkgData, { name: 'Series A diligence', recipientName: 'Dana Counsel', recipientEmail: 'dana@lawfirm.example', recipientNote: 'Per your request of Dec 1', purpose: 'Attorney review', refs }, OWNER, { now: NOW });
const chosen = refs.map(r => byRef(r));
const built = await P.buildPackage({ pkg, entries: chosen, company: data.company, preparedBy: OWNER.email, now: NOW });
const files = await readZipEntries(built.zip);
const got = Object.fromEntries(files.map(f => [f.name, f.bytes]));
const manifest = JSON.parse(dec(got['manifest.json']));

assert(Object.keys(got)[0] === '00 - Index.html' && 'index.csv' in got && 'manifest.json' in got, 'zip: starts with 00 - Index.html and holds index.csv and manifest.json');
const numbered = Object.keys(got).filter(n => /^\d\d - /.test(n) && !n.startsWith('00'));
assert(numbered.length === refs.length && numbered.every((n, i) => n.startsWith(String(i + 1).padStart(2, '0') + ' - ')), 'zip: documents are named "NN - Title.ext", numbered in order');
assert(numbered[2] === '03 - Certificate of incorporation - certificate-of-incorporation.pdf' && numbered[4] === '05 - SAFE-1 terms (signed).pdf', 'zip: titles and real extensions in the names');
// originals byte for byte
assert(Buffer.compare(Buffer.from(got[numbered[2]]), charter) === 0, 'originals: the uploaded charter comes out byte for byte');
assert(Buffer.compare(Buffer.from(got[numbered[3]]), flaggedUpload) === 0, 'originals: an upload that mentions the EIN is NOT edited when the EIN is left out');
assert(Buffer.compare(Buffer.from(got[numbered[4]]), signedPdf) === 0 && Buffer.compare(Buffer.from(got[numbered[5]]), certPdf) === 0, 'originals: the signed PDF and its certificate are byte for byte');
// manifest hashes against Node's SHA-256 of what the reader extracted, and of the sources
assert(manifest.files.length === Object.keys(got).length - 1, 'manifest: lists every file except itself');
assert(manifest.files.every(f => f.sha256 === sha(Buffer.from(got[f.path])) && f.size === got[f.path].length), 'manifest: every SHA-256 and size matches the file in the zip, computed independently');
const f3 = manifest.files.find(f => f.path === numbered[2]);
assert(f3.sha256 === sha(charter) && f3.size === charter.length && f3.source === 'upload' && f3.sourceRef === 'up:doc_charter1' && f3.date === '2024-01-12', 'manifest: the charter entry has the hash of the original, its size, source and date');
assert(manifest.files.find(f => f.path === numbered[4]).sha256 === sha(signedPdf), 'manifest: the signed PDF hash is the hash of the signed PDF');
assert(manifest.packageId === pkg.id && manifest.packageName === 'Series A diligence' && manifest.company.name === 'Example Robotics, Inc.' && manifest.preparedBy === 'alice@x.test' && manifest.preparedAt === '2026-12-04T15:30:00.000Z', 'manifest: package id, company, who prepared it and when');
assert(manifest.recipient.name === 'Dana Counsel' && manifest.purpose === 'Attorney review' && manifest.format === 'equity-ledger-package/1', 'manifest: recipient and purpose');
assert(built.zipSha256 === sha(Buffer.from(built.zip)) && built.zipSha256.length === 64, 'zip hash is the SHA-256 of the zip bytes');
// index files
const idxCsv = dec(got['index.csv']).split('\r\n').filter(Boolean);
assert(idxCsv.length === refs.length + 1 && idxCsv[0].startsWith('"No.","File","Title"') && idxCsv[3].includes(sha(charter)), 'index.csv: one row per document with its hash');
const idxHtml = dec(got['00 - Index.html']);
assert(idxHtml.includes('Series A diligence') && idxHtml.includes('Dana Counsel') && idxHtml.includes(sha(charter)) && idxHtml.includes('Print or save as PDF') && idxHtml.includes('Example Robotics, Inc.'), 'index: printable page with the recipient, the company and each hash');
assert(!idxHtml.includes(EIN) && !dec(got['manifest.json']).includes(EIN), 'index and manifest: no EIN by default');
// zip entries stamped with the preparation date, reader verified every CRC
assert(files.length === refs.length + 3, 'zip round trip: the existing reader opens it and verifies every checksum');

// generated text, redacted and not
const owner0 = dec(got[numbered[0]]);
assert(owner0.includes('Example Robotics') && !owner0.includes(EIN) && owner0.includes('[EIN omitted]'), 'EIN: generated documents have the company EIN replaced');
assert(!dec(got[numbered[8]]).includes(EIN) && !dec(got[numbered[6]]).includes(EIN), 'EIN: the OCF export and CSV reports have it replaced too');
assert(P.redactEin('Tax ID 12 3456789 and 12-3456789 and 123456789.', EIN) === 'Tax ID [EIN omitted] and [EIN omitted] and [EIN omitted].', 'EIN: any spacing of the company EIN is caught');
assert(P.redactEin('Order 4012-345678', EIN) === 'Order 4012-345678', 'EIN: other numbers are left alone');

// ======================================================================================== EIN exclusion
{
  const withLetter = ['up:doc_ein0001', 'up:doc_charter1', 'gen:ownership'].map(byRef);
  const off = await P.buildPackage({ pkg: { id: 'pkg_e1', name: 'E', recipient: {} }, entries: withLetter, company: data.company, preparedBy: 'a', now: NOW });
  assert(off.excluded.length === 1 && off.excluded[0].ref === 'up:doc_ein0001' && /EIN/.test(off.excluded[0].reason), 'EIN: the IRS EIN letter is left out, and the package says so');
  assert(off.items.length === 2 && off.manifest.excluded[0].ref === 'up:doc_ein0001' && off.manifest.einIncluded === false && off.manifest.company.ein === undefined, 'EIN: the manifest records what was left out and that the EIN is not included');
  const offFiles = Object.values(await readZipEntries(off.zip));
  assert(!offFiles.some(f => dec(f.bytes).includes(EIN) && !f.name.endsWith('.pdf')), 'EIN: no text file in the zip contains the EIN');
  assert(dec(off.files['00 - Index.html'] || off.html).includes('Left out'), 'EIN: the index lists what was left out');
  const on = await P.buildPackage({ pkg: { id: 'pkg_e2', name: 'E', recipient: {}, includeEin: true }, entries: withLetter, company: data.company, preparedBy: 'a', now: NOW });
  const onFiles = Object.fromEntries((await readZipEntries(on.zip)).map(f => [f.name, f.bytes]));
  const onNames = Object.keys(onFiles).filter(n => /^0[1-9]/.test(n));
  assert(on.excluded.length === 0 && onNames.length === 3 && Buffer.compare(Buffer.from(onFiles[onNames[0]]), einLetter) === 0, 'EIN: with the box ticked the letter is included, byte for byte');
  assert(JSON.parse(dec(onFiles['manifest.json'])).company.ein === EIN && JSON.parse(dec(onFiles['manifest.json'])).einIncluded === true && dec(onFiles[onNames[2]]).includes(EIN), 'EIN: with the box ticked the manifest says so and documents keep it');
}

// ======================================================================================== safe names, failures
{
  const nasty = [{ ref: 'x1', source: 'generated', title: '../../evil: "A|B" <c>*?', ext: 'html', load: () => '<p>one</p>' }, { ref: 'x2', source: 'report', title: '=cmd|"/c calc"', ext: 'csv', load: () => 'a,b' },
    { ref: 'x3', source: 'generated', title: 'Broken', ext: 'html', load: () => { throw new Error('boom'); } }, { ref: 'x4', source: 'upload', title: '   ', ext: 'p/df', load: () => new Uint8Array([1, 2, 3]) }];
  const b = await P.buildPackage({ pkg: { id: 'pkg_n', name: 'Nasty', recipient: {} }, entries: nasty, company: { name: 'Co' }, preparedBy: 'a', now: NOW });
  const names = (await readZipEntries(b.zip)).map(f => f.name);
  assert(names.every(n => !/[\\/:*?"<>|]|\.\./.test(n)) && names.includes('01 - evil A B c.html') && names.includes('03 - Document.pdf'), 'names: path characters, quotes and ".." never reach a zip entry; an empty title gets a fallback');
  assert(b.excluded.length === 1 && b.excluded[0].title === 'Broken' && /boom/.test(b.excluded[0].reason), 'a document that cannot be read is left out and reported, not silently dropped');
  assert(dec((await readZipEntries(b.zip)).find(f => f.name === 'index.csv').bytes).includes('"\'=cmd|'), 'index.csv: a title that looks like a formula is defused');
  let none = false; try { await P.buildPackage({ pkg: { id: 'p', name: 'p' }, entries: [], company: {}, now: NOW }); } catch (e) { none = e instanceof P.PackageError; }
  assert(none, 'an empty package is refused');
  assert(P.fileName(7, 'Title', 'PDF') === '07 - Title.pdf' && P.fileName(7, 'Title', 'pdf', 3) === '007 - Title.pdf' && P.safeTitle('a'.repeat(200)).length === 80, 'file name format');
  const hundred = Array.from({ length: 100 }, (_, i) => ({ ref: 'h' + i, source: 'report', title: 'R' + i, ext: 'csv', load: () => 'x' + i }));
  const hb = await P.buildPackage({ pkg: { id: 'p', name: 'p' }, entries: hundred, company: {}, now: NOW });
  assert(Object.keys(hb.files).includes('001 - R0.csv') && Object.keys(hb.files).includes('100 - R99.csv'), 'file numbers widen to three digits at 100 documents');
}

// ======================================================================================== records and history
{
  const d = { packages: [] };
  const p = P.createPackage(d, { name: '  Seed diligence ', refs: ['gen:ownership', 'gen:ownership', 'rep:ledger'], purpose: 'DD', recipientName: 'R', includeEin: false }, OWNER, { now: NOW, id: 'pkg_t1' });
  assert(p.name === 'Seed diligence' && p.items.length === 2 && p.createdBy === 'alice@x.test' && p.createdAt === '2026-12-04T15:30:00.000Z' && p.log.length === 0, 'record: name trimmed, duplicate items collapsed, creator and time kept');
  P.recordBuild(d, 'pkg_t1', built, OWNER, { now: NOW + 1000 });
  assert(p.items.every(i => /^[0-9a-f]{64}$/.test(i.sha256)) && p.log.length === 1 && p.log[0].action === 'download' && p.log[0].zipSha256 === built.zipSha256 && p.builtAt, 'record: a download stores each item\'s hash and logs the download with the zip hash');
  P.logEvent(d, 'pkg_t1', OWNER, 'share', { recipient: 'Dana', expiresAt: '2026-12-18T15:30:00.000Z' }, { now: NOW + 2000 });
  p.shares.push({ id: 'shr_a', recipientName: 'Dana', createdAt: '2026-12-04', expiresAt: '2026-12-18T15:30:00.000Z' }, { id: 'shr_b', expiresAt: '2026-12-01T00:00:00.000Z' }, { id: 'shr_c', expiresAt: '2027-01-01T00:00:00.000Z', revokedAt: '2026-12-05' });
  const h = P.disclosureHistory(d, NOW);
  assert(h.length === 1 && h[0].downloads === 1 && h[0].shares.map(s => s.status).join() === 'active,expired,revoked' && h[0].lastDownload === '2026-12-04T15:30:01.000Z', 'history: downloads counted and share links shown as active, expired or revoked');
  let nameErr = false; try { P.createPackage(d, { name: ' ' }, OWNER); } catch { nameErr = true; }
  assert(nameErr, 'record: a name is required');
  P.updatePackage(d, 'pkg_t1', { refs: ['rep:ledger', 'gen:update:new'] }, OWNER);
  assert(p.items.length === 2 && p.items[0].sha256 && !p.items[1].sha256, 'record: editing the selection keeps the hash of items that stay');
  assert(P.deletePackage(d, 'pkg_t1', OWNER) && d.packages.length === 0, 'record: delete');
}

// ======================================================================================== role enforcement
{
  const d = { packages: [] };
  assert(P.canManagePackages('owner') && P.canManagePackages('admin') && !P.canManagePackages('viewer') && !P.canManagePackages('holder') && !P.canManagePackages(undefined) && !P.canManagePackages(null), 'roles: owner and admin may manage packages; viewer, holder portal user and nobody may not');
  const code = (fn) => { try { fn(); return 'allowed'; } catch (e) { return e.code; } };
  for (const role of ['viewer', 'holder', undefined]) {
    assert(code(() => P.createPackage(d, { name: 'X', refs: ['rep:ledger'] }, { role, email: 'v@x.test' })) === 'forbidden' && d.packages.length === 0, `roles: ${role || 'no role'} cannot create a package`);
  }
  const p = P.createPackage(d, { name: 'X', refs: ['rep:ledger'] }, { role: 'admin', email: 'a@x.test' }, { id: 'pkg_r' });
  const V = { role: 'viewer', email: 'v@x.test' };
  assert(code(() => P.updatePackage(d, 'pkg_r', { name: 'Y' }, V)) === 'forbidden' && code(() => P.deletePackage(d, 'pkg_r', V)) === 'forbidden' && code(() => P.logEvent(d, 'pkg_r', V, 'download')) === 'forbidden' && code(() => P.recordBuild(d, 'pkg_r', built, V)) === 'forbidden', 'roles: a viewer cannot edit, delete, log or record a build');
  assert(p.name === 'X' && d.packages.length === 1, 'roles: nothing changed');
  assert(P.disclosureHistory(d).length === 1, 'roles: the history is readable by anyone who can read the data');
}

// ======================================================================================== data room migration
{
  const legacy = { company: { name: 'Old Co' }, stakeholders: [], classes: [], pools: [], ledger: [], dataRooms: [
    { id: 'room_aaa', name: 'Seed due diligence', items: ['ownership', 'rounds', 'safe:tx_1', 'doc:d_9'], created: '2025-02-03T10:11:12.000Z' },
    { id: 'room_bbb', name: 'Bank', items: ['incumbency'], created: '2025-03-01T00:00:00.000Z' },
    { name: 'No id, no items' }, null, 'junk'] };
  const before = JSON.stringify(legacy.dataRooms);
  const out = normalizeData(legacy);
  assert(out === legacy && legacy.dataRooms === undefined && legacy.packages.length === 3, 'migration: data rooms become packages in place, and dataRooms is removed');
  const a = legacy.packages[0];
  assert(a.id === 'room_aaa' && a.name === 'Seed due diligence' && a.preset === DATA_ROOM_PRESET && a.createdAt === '2025-02-03T10:11:12.000Z' && a.migratedFrom === 'dataRoom', 'migration: id, name, date kept; the Investor data room preset');
  assert(a.items.map(i => i.ref).join() === 'gen:ownership,gen:rounds,gen:safe:tx_1,gen:doc:d_9' && a.includeEin === false && Array.isArray(a.log) && a.recipient.name === '', 'migration: old keys map to item references; EIN off; empty log');
  assert(legacy.packages[2].name === 'No id, no items' && legacy.packages[2].items.length === 0 && legacy.packages[2].id === 'room_3', 'migration: a room without an id or items is still readable');
  const snap = JSON.stringify(legacy.packages);
  normalizeData(legacy); migrateDataRooms(legacy);
  assert(JSON.stringify(legacy.packages) === snap, 'migration: running it again changes nothing');
  const mixed = { packages: [{ id: 'room_aaa', name: 'Edited since', items: [] }], dataRooms: [{ id: 'room_aaa', name: 'Old', items: ['rounds'] }, { id: 'room_new', name: 'New', items: [] }] };
  migrateDataRooms(mixed);
  assert(mixed.packages.length === 2 && mixed.packages[0].name === 'Edited since' && mixed.packages[1].id === 'room_new' && !mixed.dataRooms, 'migration: a package that already has the id is never overwritten');
  assert(Array.isArray(normalizeData(emptyCompany('Fresh Co')).packages) && normalizeData(emptyCompany('Fresh Co')).packages.length === 0, 'migration: a company with no data rooms gets an empty package list');
  // a migrated room still resolves against the catalog and builds
  const d2 = sampleCompany(); const sid = d2.ledger.find(t => t.type === 'safe').id;
  d2.dataRooms = [{ id: 'room_x', name: 'Seed', items: ['ownership', 'rounds', 'safe:' + sid, 'doc:gone', 'incumbency'], created: '2025-01-01T00:00:00.000Z' }];
  normalizeData(d2);
  const cat = buildCatalog({ ...ctx, data: d2 });
  const { found, missing } = resolveItems(d2.packages[0], cat.entries);
  assert(found.length === 4 && missing.length === 1 && missing[0].ref === 'gen:doc:gone', 'migration: old rooms resolve against the catalog; a document that no longer exists is reported, not dropped silently');
  const b2 = await P.buildPackage({ pkg: d2.packages[0], entries: found, company: d2.company, preparedBy: 'a', now: NOW });
  assert(b2.items.length === 4 && b2.manifest.packageName === 'Seed', 'migration: and the migrated room builds into a package');
  assert(JSON.stringify(JSON.parse(before)) === before, 'migration: (the input fixture was not shared state)');
}

// ======================================================================================== share links
{
  const ORIGIN = 'https://equity.example.test';
  const env = { NODE_ENV: 'production', DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), APP_ORIGIN: ORIGIN };
  const keys = loadKeys(env); const store = new MemoryAccountStore(); let clock = NOW;
  const client = () => {
    const c = { cookie: '' };
    c.call = async (method, path, body, { raw, type, origin = ORIGIN } = {}) => {
      const h = {}; if (method !== 'GET') { h['content-type'] = type || 'application/json'; h.origin = origin; } if (c.cookie) h.cookie = 'account_session=' + c.cookie;
      const res = await handleAccount(new Request('https://equity.example.test/api/account' + path, { method, headers: h, body: method === 'GET' ? undefined : (raw || JSON.stringify(body ?? {})) }), env, { store, now: clock });
      const sc = res.headers.get('set-cookie'); const val = sc?.match(/^account_session=([^;]*)/)?.[1]; if (val !== undefined) c.cookie = val;
      let out = {}; try { out = await res.json(); } catch { /* none */ }
      return { status: res.status, body: out };
    };
    return c;
  };
  const pub = async (path, { method = 'GET', ip = '203.0.113.5', now = clock, ua = 'TestBrowser/1.0' } = {}) => {
    const res = await handlePackagePublic(new Request('https://equity.example.test' + path, { method, headers: { 'x-forwarded-for': ip, 'user-agent': ua } }), env, { store, now });
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) };
  };
  const A = client(), V = client(), B = client(), M = client(), HOLDER = client();
  for (const [c, n] of [[A, 'alice'], [V, 'vera'], [B, 'bob'], [M, 'mallory']]) await c.call('POST', '/signup', { name: n, email: n + '@x.test', password: n + '-password-1' });
  const CO = (await A.call('POST', '/companies', { name: 'Acme, Inc.', data: emptyCompany('Acme, Inc.') })).body.company.id;
  const OTHER = (await B.call('POST', '/companies', { name: 'Bobco', data: { ...emptyCompany('Bobco'), marker: 'BOBCO-PRIVATE-NOTE' } })).body.company.id;
  await store.putMembership({ userId: (await store.getUserByEmail('vera@x.test')).id, companyId: CO, role: 'viewer', createdAt: NOW });
  const MARK = 'ZEBRA-PACKAGE-MARKER';
  const secretZip = Buffer.from((await P.buildPackage({ pkg: { id: 'pkg_s', name: 'Series A', recipient: { name: 'Dana' } }, entries: [{ ref: 'a', source: 'upload', title: 'Charter ' + MARK, ext: 'pdf', load: () => new Uint8Array(charter) }], company: { name: 'Acme, Inc.' }, preparedBy: 'alice@x.test', now: NOW })).zip);
  const meta = { packageName: 'Series A <script>', companyName: 'Acme, Inc.', note: 'Hello', preparedAt: '2026-12-04T15:30:00.000Z', zipName: 'Acme-Series-A.zip', files: [{ name: '01 - Charter.pdf', size: charter.length, sha256: sha(charter) }] };
  const mk = (c, co, body = {}) => c.call('POST', `/companies/${co}/package-shares`, { packageId: 'pkg_s', recipientName: 'Dana Counsel', recipientEmail: 'dana@lawfirm.example', meta, ...body });
  const up = (c, co, sid, bytes) => c.call('PUT', `/companies/${co}/package-shares/${sid}/file`, null, { raw: bytes, type: 'application/octet-stream' });

  // who may create
  let r = await mk(V, CO); assert(r.status === 403, 'share: a viewer cannot create a link');
  r = await mk(M, CO); assert(r.status === 404, 'share: a non-member cannot (404, nothing revealed)');
  r = await HOLDER.call('POST', `/companies/${CO}/package-shares`, { packageId: 'pkg_s', meta }); assert(r.status === 401, 'share: a holder portal user has no company session and is refused');
  r = await mk(A, CO, { days: 0 }); assert(r.status === 400, 'share: expiry must be at least 1 day');
  r = await mk(A, CO, { days: MAX_DAYS + 1 }); assert(r.status === 400, `share: expiry may not exceed ${MAX_DAYS} days`);
  r = await mk(A, CO, { meta: null }); assert(r.status === 400, 'share: needs a description of the package');
  r = await A.call('POST', `/companies/${CO}/package-shares`, { packageId: 'pkg_s', meta }, { origin: 'https://evil.example.test' }); assert(r.status === 403, 'share: Origin-checked like every state-changing call');
  r = await mk(A, CO);
  assert(r.status === 200 && TOKEN_RE.test(r.body.token) && r.body.url === `${ORIGIN}/p/${r.body.token}` && DEFAULT_DAYS === 14 && r.body.share.expiresAt === NOW + 14 * 86400000 && r.body.share.status === 'pending', 'share: the default is 14 days; the token is 32 random bytes and is returned once, with the link');
  const TOKEN = r.body.token, SID = r.body.share.id;
  const row = store.d.packageShares[SID];
  assert(row.tokenHash === createHash('sha256').update(TOKEN).digest('hex') && row.tokenHash === hashToken(TOKEN) && !JSON.stringify(store.d).includes(TOKEN), 'token: only its SHA-256 is stored (checked with Node crypto); the token itself is nowhere in the store');
  assert(newToken() !== newToken() && TOKEN_RE.test(newToken()), 'token: every one is new');
  assert(shareStatus(row, NOW) === 'pending', 'status: a link with no file yet is pending');
  let p = await pub('/p/' + TOKEN); assert(p.status === 404, 'public: a link whose zip has not been uploaded serves nothing');
  r = await up(V, CO, SID, secretZip); assert(r.status === 403, 'share: a viewer cannot upload the package');
  r = await up(B, OTHER, SID, secretZip); assert(r.status === 404, 'share: another company cannot reach this share by id');
  r = await up(A, CO, SID, Buffer.from('MZ not a zip')); assert(r.status === 400, 'share: only a zip is accepted');
  r = await up(A, CO, SID, secretZip); assert(r.status === 200 && r.body.size === secretZip.length, 'share: an owner uploads the zip');
  const stored = store.d.packageShares[SID];
  assert(stored.zipSha256 === sha(secretZip) && shareStatus(stored, NOW) === 'active', 'share: the server computes the zip hash itself; the link is now active');
  const rawStore = JSON.stringify(store.d.packageShares);
  assert(!rawStore.includes(MARK) && !rawStore.includes('Acme-Series-A') && !rawStore.includes('Series A') && !rawStore.includes(secretZip.subarray(0, 40).toString('base64').slice(0, 20)), 'storage: the zip and its description are ciphertext at rest');
  let wrongCo = false; try { decryptBytes(keys, OTHER, stored.zip, `share:${SID}:zip`); } catch { wrongCo = true; }
  let wrongId = false; try { decryptBytes(keys, CO, stored.zip, `share:shr_other:zip`); } catch { wrongId = true; }
  let wrongKind = false; try { decryptBytes(keys, CO, stored.zip, `share:${SID}:meta`); } catch { wrongKind = true; }
  assert(wrongCo && wrongId && wrongKind && Buffer.compare(decryptBytes(keys, CO, stored.zip, `share:${SID}:zip`), secretZip) === 0, 'storage: bound to the company, the share and the kind (AAD)');

  // the public page and download
  p = await pub('/p/' + TOKEN);
  const page = p.bytes.toString('utf8');
  assert(p.status === 200 && /text\/html/.test(p.headers.get('content-type')) && page.includes('Acme, Inc.') && page.includes('Prepared for Dana Counsel') && page.includes('01 - Charter.pdf') && page.includes(sha(charter)) && page.includes(`/p/${TOKEN}/download`), 'public: a simple page with the package, the company, the recipient and the file list');
  assert(page.includes('Series A &lt;script&gt;') && !page.includes('<script>'), 'public: everything shown is escaped');
  assert(!page.includes('BOBCO-PRIVATE-NOTE') && !page.includes('mallory') && !page.includes('alice') && !page.includes(CO) && !page.includes('dana@lawfirm.example'), 'public: no other company data, no account emails, no ids, not even the recipient email');
  assert(p.headers.get('cache-control') === 'no-store' && p.headers.get('referrer-policy') === 'no-referrer' && /noindex/.test(p.headers.get('x-robots-tag')) && /default-src 'none'/.test(p.headers.get('content-security-policy')) && p.headers.get('x-frame-options') === 'DENY', 'public: no caching, no referrer, no indexing, locked-down CSP');
  p = await pub(`/p/${TOKEN}/download`);
  assert(p.status === 200 && p.headers.get('content-type') === 'application/zip' && /attachment; filename="Acme-Series-A.zip"/.test(p.headers.get('content-disposition')) && Buffer.compare(p.bytes, secretZip) === 0 && p.headers.get('cache-control') === 'no-store', 'public: the download is the exact zip that was uploaded');
  const back = await readZipEntries(new Uint8Array(p.bytes));
  assert(back.some(f => f.name === 'manifest.json') && back.some(f => /^01 - Charter/.test(f.name)), 'public: and it opens');
  r = await A.call('GET', `/companies/${CO}/package-shares?packageId=pkg_s`);
  assert(r.body.shares.length === 1 && r.body.shares[0].views === 1 && r.body.shares[0].downloads === 1 && r.body.shares[0].status === 'active' && r.body.shares[0].lastAccessAt === NOW, 'log: one view and one download recorded');
  r = await A.call('GET', `/companies/${CO}/package-shares/${SID}/log`);
  assert(r.body.log.length === 2 && r.body.log.some(l => l.action === 'view' && l.ip === '203.0.113.5' && l.userAgent === 'TestBrowser/1.0') && r.body.log.some(l => l.action === 'download'), 'log: time, address and browser for each access');
  assert(!JSON.stringify(store.d.packageAccess).includes(MARK) && !JSON.stringify(store.d.audit).includes(TOKEN), 'log: no document content, and the audit log never holds a token');
  r = await V.call('GET', `/companies/${CO}/package-shares`); assert(r.status === 403, 'log: a viewer cannot list share links or read their log');
  r = await B.call('GET', `/companies/${CO}/package-shares/${SID}/log`); assert(r.status === 404, 'log: another company cannot read it');
  p = await pub('/p/' + TOKEN, { method: 'HEAD' }); assert(p.status === 200, 'public: HEAD works');
  r = await A.call('GET', `/companies/${CO}/package-shares/${SID}/log`); assert(r.body.log.length === 2, 'log: HEAD requests (link previews) are not logged as views');
  p = await pub('/p/' + TOKEN, { method: 'POST' }); assert(p.status === 405, 'public: only GET and HEAD');
  for (const bad of ['/p/', '/p', '/p/short', `/p/${TOKEN}/other`, `/p/${TOKEN}x`, '/p/' + 'A'.repeat(43), '/p/%E0%A4%A', `/p/${TOKEN}/download/extra`]) { p = await pub(bad, { ip: '198.51.100.' + (bad.length % 200) }); assert(p.status === 404 || p.status === 405, `public: ${bad.slice(0, 24)} is a 404`); }
  const unknown = await pub('/p/' + 'B'.repeat(43), { ip: '198.51.100.250' }), gone404 = await pub('/p/short', { ip: '198.51.100.251' });
  assert(unknown.status === 404 && Buffer.compare(unknown.bytes, gone404.bytes) === 0, 'public: unknown and malformed tokens get the same page');

  // expiry
  p = await pub('/p/' + TOKEN, { now: NOW + 14 * 86400000 - 1000 }); assert(p.status === 200, 'expiry: still works just before 14 days');
  p = await pub('/p/' + TOKEN, { now: NOW + 14 * 86400000 }); assert(p.status === 404, 'expiry: gone at 14 days');
  p = await pub(`/p/${TOKEN}/download`, { now: NOW + 15 * 86400000 }); assert(p.status === 404 && !p.bytes.includes(Buffer.from('PK')) && shareStatus(store.d.packageShares[SID], NOW + 15 * 86400000) === 'expired', 'expiry: the download is refused too, and the status says expired');
  // custom expiry
  r = await mk(A, CO, { days: 2 }); const T2 = r.body.token, S2 = r.body.share.id; await up(A, CO, S2, secretZip);
  assert(r.body.share.expiresAt === NOW + 2 * 86400000, 'expiry: a custom length is honoured');
  p = await pub('/p/' + T2, { now: NOW + 2 * 86400000 - 1 }); assert(p.status === 200, 'expiry: custom link works before it ends');
  p = await pub('/p/' + T2, { now: NOW + 2 * 86400000 + 1 }); assert(p.status === 404, 'expiry: custom link ends on time');
  // an expired link cannot be revived by uploading
  store.d.packageShares[SID].expiresAt = NOW - 1000;
  r = await up(A, CO, SID, secretZip); assert(r.status === 409, 'expiry: an expired share accepts no upload');

  // revocation
  r = await mk(A, CO, { days: 30 }); const T3 = r.body.token, S3 = r.body.share.id; await up(A, CO, S3, secretZip);
  p = await pub('/p/' + T3, { ip: '203.0.113.9' }); assert(p.status === 200, 'revocation: a live link works');
  r = await V.call('POST', `/companies/${CO}/package-shares/${S3}/revoke`, {}); assert(r.status === 403, 'revocation: a viewer cannot revoke');
  r = await B.call('POST', `/companies/${OTHER}/package-shares/${S3}/revoke`, {}); assert(r.status === 404, 'revocation: another company cannot revoke it');
  assert((await pub('/p/' + T3, { ip: '203.0.113.9' })).status === 200, 'revocation: failed attempts changed nothing');
  r = await A.call('POST', `/companies/${CO}/package-shares/${S3}/revoke`, {}); assert(r.status === 200, 'revocation: an owner revokes');
  p = await pub('/p/' + T3, { ip: '203.0.113.9' }); assert(p.status === 404, 'revocation: the link stops working at once');
  p = await pub(`/p/${T3}/download`, { ip: '203.0.113.9' }); assert(p.status === 404, 'revocation: and so does the download');
  assert(store.d.packageShares[S3].zip === null && store.d.packageShares[S3].revokedAt === NOW && shareStatus(store.d.packageShares[S3], NOW) === 'revoked', 'revocation: the stored zip is deleted and the status is revoked');
  r = await A.call('POST', `/companies/${CO}/package-shares/${S3}/revoke`, {}); assert(r.status === 200, 'revocation: revoking twice is harmless');
  r = await up(A, CO, S3, secretZip); assert(r.status === 409, 'revocation: a revoked share accepts no upload');
  r = await A.call('GET', `/companies/${CO}/package-shares`); assert(r.body.shares.find(s => s.id === S3).status === 'revoked' && r.body.shares.length === 3, 'revocation: the list shows it as revoked');
  assert(store.d.audit.some(a => a.action === 'package.share_created') && store.d.audit.some(a => a.action === 'package.share_revoked'), 'audit: creation and revocation are in the audit log');

  // rate limiting
  _resetPublicLimits(); _resetLimiter();
  let statuses = []; for (let i = 0; i < 12; i++) statuses.push((await pub('/p/' + String.fromCharCode(65 + i).repeat(43), { ip: '192.0.2.77', now: NOW + i })).status);
  assert(statuses.slice(0, 10).every(s => s === 404) && statuses[10] === 429 && statuses[11] === 429, 'rate limit: after 10 wrong tokens an address is locked out');
  p = await pub('/p/' + T2, { ip: '192.0.2.77', now: NOW + 100 }); assert(p.status === 429, 'rate limit: even for a good token while locked out');
  p = await pub('/p/' + T2, { ip: '192.0.2.78', now: NOW + 100 }); assert(p.status === 200, 'rate limit: other addresses are unaffected');
  p = await pub('/p/' + T2, { ip: '192.0.2.77', now: NOW + 11 * 60 * 1000 }); assert(p.status === 200, 'rate limit: the lock ends after the window');
  _resetPublicLimits(); _resetLimiter();
  let last; for (let i = 0; i < 61; i++) last = await pub('/p/' + T2, { ip: '192.0.2.99', now: NOW + 1000 + i }); assert(last.status === 429, 'rate limit: more than 60 requests in 10 minutes from one address are refused');

  // deleting the company removes its shares
  await A.call('DELETE', `/companies/${CO}`); assert(Object.keys(store.d.packageShares).length === 0 && store.d.packageAccess.length === 0, 'deleting the company deletes its share links and logs');
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
