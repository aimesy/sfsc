// Transient network and browser-check failures must be visible and must not
// poison the successful-data caches for the rest of the page's lifetime.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function helper(startText, endText) {
  const start = html.indexOf(startText);
  const end = html.indexOf(endText, start);
  assert.ok(start >= 0 && end > start, `helper must be present: ${startText}`);
  return html.slice(start, end);
}
const source = [
  helper('  async function loadCaseDirectory() {', '\n  function caseDirectoryBrowseIsCurrent'),
  helper('  async function loadCaseDirectoryPrefix(entry) {', '\n  async function loadCaseDirectoryShard'),
  helper('  async function loadCaseDirectoryShard(path) {', '\n  function caseDirectoryPrefixFromCase'),
  helper('  async function loadCaseDirectoryLookup(path) {', '\n  async function verifiedDirectoryRowForCase'),
  helper('  async function loadCase(caseNumber) {', '\n  async function directoryRowForCaseNumber'),
  helper('  function renderBrowse() {', '\n  function renderCaseResults'),
].join('\n');

function harness(fetch) {
  return new Function('fetch', String.raw`
    let caseDirectory = null, caseDirectoryError = null, caseDirectoryLoadPromise = null;
    let caseDirectoryBase = '', casesIndex = null, indexError = null, screen = '';
    let currentCaseRecord, currentLitigantRecord, currentAttorneyRecord, currentFirmRecord, currentJudgeRecord;
    const caseDirectoryPrefixCache = new Map(), caseDirectoryShardCache = new Map();
    const caseDirectoryLookupCache = new Map(), caseCache = new Map();
    const CASE_DIRECTORY_RAW_BASES = ['https://example.test/directory/'];
    const caseDirectoryUrlForBase = (base, path) => base + path;
    const caseDirectoryUrl = path => 'https://example.test/directory/' + path;
    const caseJsonUrls = safe => ['https://example.test/cases/' + safe + '.json'];
    const csSafeName = value => value;
    const mergeVerifiedDirectoryIdentity = async record => record;
    const directoryRestrictedFallbackRecord = async () => null;
    const parseNdjsonRows = text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const caseDirectoryBrowseIsCurrent = () => true;
    const caseDirectoryCapturedCount = () => 1, caseDirectoryDiscoveredCount = () => 0;
    const caseDirectoryNotFoundCount = () => 0, caseDirectoryRestrictedCount = () => 0;
    const caseDiscoveryPlural = () => '', setCaseChrome = () => {};
    const renderCaseDirectoryBrowse = () => { screen = 'directory'; };
    const showError = message => { screen = message; bodyEl.children.length = 0; };
    const showHint = message => { screen = message; bodyEl.children.length = 0; };
    const el = (tag, className, text) => ({ tag, text, handlers: {}, addEventListener(name, fn) { this.handlers[name] = fn; } });
    const bodyEl = { children: [], appendChild(node) { this.children.push(node); } };
    const loadBrowseIndex = () => loadCaseDirectory();
    ${source}
    return { loadCaseDirectory, loadCaseDirectoryPrefix, loadCaseDirectoryShard, loadCaseDirectoryLookup,
      loadCase, renderBrowse, bodyEl, state: () => ({ caseDirectory, caseDirectoryError, screen }) };
  `)(fetch);
}

{
  let calls = 0;
  const state = harness(async () => {
    calls += 1;
    if (calls === 1) throw new Error('temporary browser-check failure');
    return Response.json({ prefixes: [], source_commit: 'current-source' });
  });
  await Promise.all([state.loadCaseDirectory(), state.loadCaseDirectory()]);
  assert.equal(calls, 1, 'concurrent manifest requests must share one attempt');
  state.renderBrowse();
  assert.match(state.state().screen, /Could not load the archived case directory: temporary browser-check failure/,
    'the browser-check failure must replace the indefinite loading message');
  const retry = state.bodyEl.children.find(node => node.text === 'Retry');
  assert.ok(retry, 'a failed directory must offer an explicit retry');
  assert.equal(calls, 1, 'rendering a failure must not automatically retry');
  await retry.handlers.click();
  assert.equal(calls, 2, 'an explicit retry must make one new attempt');
  assert.equal(state.state().screen, 'directory');
  assert.equal(state.state().caseDirectoryError, null);
  await state.loadCaseDirectory();
  assert.equal(calls, 2, 'a successful manifest must remain cached');
}

for (const [method, argument, payload, expected] of [
  ['loadCaseDirectoryPrefix', { manifest: 'CGC/manifest.json' }, { years: [{ year: 2026 }] }, { years: [{ year: 2026 }] }],
  ['loadCaseDirectoryShard', 'CGC/2026.ndjson', [{ case_number: 'CGC26111' }], [{ case_number: 'CGC26111' }]],
  ['loadCaseDirectoryLookup', 'CGC/lookup/26.json', { cases: { CGC26111: '2026' } }, { cases: { CGC26111: '2026' } }],
  ['loadCase', 'CGC26111', { case_number: 'CGC26111' }, { case_number: 'CGC26111' }],
]) {
  let calls = 0;
  const state = harness(async () => {
    calls += 1;
    if (calls === 1) throw new Error('temporary network failure');
    return method === 'loadCaseDirectoryShard'
      ? new Response(payload.map(row => JSON.stringify(row)).join('\n'))
      : Response.json(payload);
  });
  await assert.rejects(state[method](argument), /temporary network failure/, `${method}: the current failure must be reported`);
  assert.equal(calls, 1, `${method}: no automatic retry`);
  assert.deepEqual(await state[method](argument), expected, `${method}: a later request must recover`);
  assert.equal(calls, 2, `${method}: one new request after failure`);
  assert.deepEqual(await state[method](argument), expected);
  assert.equal(calls, 2, `${method}: successful data must remain cached`);
}

console.log('case load recovery checks passed');
