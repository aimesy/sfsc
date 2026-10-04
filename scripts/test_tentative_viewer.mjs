// visibility: non-public:private
// Verify that browsing metadata fetches text only on demand and never accepts
// a response for another ruling. Test the actual viewer helper, with a browser
// database stub; no DOM or full archive is needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf("const TENTATIVE_META_PREFIX = '__SFSC_METADATA__';");
const end = html.indexOf('const CIVIL_LAW_MOTION_RULES = [', start);
assert(start > 0 && end > start);
const requests = [], queries = [];
let respond;
const context = vm.createContext({
  fetch: async (url) => { requests.push(url); return respond(url); },
  conn: { query: async (sql) => { queries.push(sql); } },
  loadedDepts: new Map([['501', {}]]),
  _extrasCache: new Map(),
  tableNameFor: (dept) => `dept${dept}`,
});
vm.runInContext(html.substring(start, end) + '\nthis.helpers = { loadTentativeText, tentativeDisplayText, tentativeMotionCaption, tentativeExtrasByDept };', context);
const helpers = context.helpers;
const hash = 'ab' + '1'.repeat(38);
const row = () => ({ department: '501', row_hash: hash, ruling: '__SFSC_METADATA__' + JSON.stringify({ outcome: { outcome: 'Granted / Sustained' }, words: 5 }) });
const record = { department: '501', row_hash: hash, ruling: "Complete ruling: 中文 🙂\nAmy's motion.", case_title: 'Complete title', calendar_matter: 'Complete caption', ruling_admin: 'Complete administrative notes.', ruling_courtcall: 'Complete CourtCall instructions.' };
assert.equal(helpers.tentativeDisplayText(row()), 'Open this ruling to read its text.');
assert.equal(requests.length, 0, 'metadata display must not fetch source text');
let finish;
respond = () => new Promise(resolve => { finish = resolve; });
const first = row(), second = row();
const pending = Promise.all([helpers.loadTentativeText(first), helpers.loadTentativeText(second)]);
assert.equal(requests.length, 1, 'simultaneous detail opens should share one request');
finish({ ok: true, json: async () => record });
await pending;
assert.equal(first.ruling, record.ruling);
assert.equal(second.ruling, record.ruling);
assert.equal(helpers.tentativeExtrasByDept.get('501').get(hash).admin, record.ruling_admin);
assert.equal(helpers.tentativeExtrasByDept.get('501').get(hash).courtcall, record.ruling_courtcall);
assert.match(queries[0], /Amy''s motion/, 'opened text must be SQL quoted');
await helpers.loadTentativeText(row());
assert.equal(requests.length, 1, 'opening the same ruling again should use its verified record');
const mismatch = { ...row(), row_hash: 'ab' + '2'.repeat(38) };
respond = async () => ({ ok: true, json: async () => record });
await assert.rejects(helpers.loadTentativeText(mismatch), /does not match/);
assert.match(mismatch.ruling, /^__SFSC_METADATA__/, 'a different ruling must not replace this row');
respond = async () => ({ ok: false, status: 429, text: async () => 'Daily document limit reached.' });
await assert.rejects(helpers.loadTentativeText(mismatch), /Daily document limit/);
respond = async () => ({ ok: true, json: async () => ({ ...record, row_hash: mismatch.row_hash }) });
await helpers.loadTentativeText(mismatch);
assert.equal(mismatch.ruling, record.ruling, 'a refused request must be retryable');
assert.equal(mismatch._contentError, '');
console.log('Tentative viewer on-demand text checks passed.');
