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
  helper('  async function filterCaseDirectory(opts = {}) {', '\n  async function searchCaseDirectory('),
  helper('  async function hydrateCaseDirectoryYear(yearDetails, yearEntry) {', '\n  function caseDirectoryPrefixCounts'),
  helper('  function renderBrowse() {', '\n  function renderCaseResults'),
].join('\n');

// Only the DOM operations used by these inline collapsibles are needed here.
class Element {
  constructor(tag, className = '', text = '') {
    this.tag = tag;
    this.className = className;
    this.textContent = text;
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.handlers = {};
  }
  set innerHTML(value) { this.html = value; this.children.length = 0; }
  get innerHTML() { return this.html || ''; }
  get firstChild() { return this.children[0] || null; }
  setAttribute(name, value) { this.attributes[name] = value; }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  insertBefore(child, before) {
    child.parent = this;
    const index = this.children.indexOf(before);
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  addEventListener(name, callback) { this.handlers[name] = callback; }
  querySelector(selector) {
    const attribute = /^\[([^\]]+)\]$/.exec(selector)?.[1];
    for (const child of this.children) {
      if (attribute && Object.hasOwn(child.attributes, attribute)) return child;
      const match = child.querySelector(selector);
      if (match) return match;
    }
    return null;
  }
}

function harness(fetch) {
  return new Function('fetch', 'elementFactory', String.raw`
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
    const CASE_SEARCH_RESULT_LIMIT = 300;
    const looksLikeCaseNumberQuery = () => false, normalizeCaseNumberInput = value => value;
    const caseDirectoryPrefixFromCase = () => '', caseDirectoryYearFromCase = () => '';
    const caseIndexMatches = () => true, caseDirectoryClausesMatch = () => true;
    const csCaseNumericSort = row => Number(String(row.case_number).replace(/\D/g, ''));
    const caseDirectoryBrowseIsCurrent = () => true;
    const caseDirectoryCapturedCount = () => 1, caseDirectoryDiscoveredCount = () => 0;
    const caseDirectoryNotFoundCount = () => 0, caseDirectoryRestrictedCount = () => 0;
    const caseDiscoveryPlural = () => '', setCaseChrome = () => {};
    const renderCaseDirectoryBrowse = () => { screen = 'directory'; };
    const showError = message => { screen = message; bodyEl.children.length = 0; };
    const showHint = message => { screen = message; bodyEl.children.length = 0; };
    const el = elementFactory;
    const esc = value => value, csUpdateSelectionUi = () => {};
    const makeCaseIndexRow = row => el('li', '', row.case_number);
    const selectableCaseNumbers = rows => rows.map(row => row.case_number);
    const makeGroupPick = () => el('input');
    const bodyEl = { children: [], appendChild(node) { this.children.push(node); } };
    const loadBrowseIndex = () => loadCaseDirectory();
    ${source}
    return { loadCaseDirectory, loadCaseDirectoryPrefix, loadCaseDirectoryShard, loadCaseDirectoryLookup,
      filterCaseDirectory, hydrateCaseDirectoryYear, hydrateCaseDirectoryPrefix,
      loadCase, renderBrowse, bodyEl, state: () => ({ caseDirectory, caseDirectoryError, screen }) };
  `)(fetch, (tag, className, text) => new Element(tag, className, text));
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
  const retry = state.bodyEl.children.find(node => node.textContent === 'Retry');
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

{
  let calls = 0;
  const state = harness(async () => {
    calls += 1;
    if (calls === 1) throw new Error('temporary year failure');
    return new Response(JSON.stringify({ case_number: 'CGC26111' }));
  });
  const year = new Element('details');
  await state.hydrateCaseDirectoryYear(year, { path: 'CGC/2026.ndjson' });
  assert.equal(year.dataset.yearHydrated, undefined, 'a failed year must remain eligible to reopen');
  assert.equal(year.children.length, 1);
  assert.match(year.children[0].textContent, /temporary year failure/);
  assert.equal(calls, 1, 'a failed year must wait for a new user request');
  await state.hydrateCaseDirectoryYear(year, { path: 'CGC/2026.ndjson' });
  assert.equal(year.dataset.yearHydrated, '1');
  assert.equal(year.children.length, 1, 'successful reopening must remove the previous error row');
  assert.equal(year.children[0].tag, 'ul');
  assert.equal(year.children[0].children[0].textContent, 'CGC26111');
}

{
  let calls = 0;
  const state = harness(async () => {
    calls += 1;
    if (calls === 1) throw new Error('temporary prefix failure');
    return Response.json({ years: [{ year: 2026, path: 'CGC/2026.ndjson' }] });
  });
  const prefix = new Element('details');
  const body = prefix.appendChild(new Element('div'));
  body.setAttribute('data-case-directory-prefix-body', '1');
  await state.hydrateCaseDirectoryPrefix(prefix, { manifest: 'CGC/manifest.json' });
  assert.equal(prefix.dataset.prefixHydrated, undefined, 'a failed prefix must remain eligible to reopen');
  assert.match(body.innerHTML, /temporary prefix failure/);
  assert.equal(calls, 1);
  await state.hydrateCaseDirectoryPrefix(prefix, { manifest: 'CGC/manifest.json' });
  assert.equal(prefix.dataset.prefixHydrated, '1');
  assert.equal(body.innerHTML, '', 'successful reopening must remove the previous prefix error');
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].tag, 'details');
}

for (const failedPath of ['manifest.json', 'CGC/manifest.json', 'CGC/2026.ndjson']) {
  let fail = true;
  const state = harness(async url => {
    const path = url.replace('https://example.test/directory/', '');
    if (fail && path === failedPath) throw new Error(`temporary outage: ${path}`);
    if (path === 'manifest.json') return Response.json({
      prefixes: [{ prefix: 'CGC', manifest: 'CGC/manifest.json' }], source_commit: 'current-source',
    });
    if (path === 'CGC/manifest.json') return Response.json({ years: [
      { year: 2025, path: 'CGC/2025.ndjson' }, { year: 2026, path: 'CGC/2026.ndjson' },
    ] });
    return new Response(JSON.stringify({ case_number: path.includes('2026') ? 'CGC26222' : 'CGC25111' }));
  });
  await assert.rejects(state.filterCaseDirectory({}), /temporary outage/,
    'an unavailable directory part must not become a zero-match or complete partial result');
  fail = false;
  const result = await state.filterCaseDirectory({});
  assert.deepEqual(result.rows.map(row => row.case_number), ['CGC26222', 'CGC25111']);
  assert.equal(result.capped, false);
}

console.log('case load recovery checks passed');
