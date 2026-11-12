// A request for a previous case must not replace the current route after it
// finishes. Exercise the viewer's actual case-opening function with controlled
// request completion rather than depending on network timing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('  async function openCase(caseNumber, opts = {}) {');
const end = html.indexOf('\n  function plainPrimaryClick', start);
assert.ok(start >= 0 && end > start, 'case-opening helper must be present');
const source = html.slice(start, end);

function harness() {
  let screen = '';
  let finish;
  const request = new Promise((resolve, reject) => { finish = { resolve, reject }; });
  const writes = [];
  const helpers = new Function(
    'loadCase', 'showHint', 'showError', 'renderCaseDetail', 'csSafeName', 'csWrite',
    `let csRouteApplySeq = 1;
     let csOpenDocKey = 'previous-document';
     const bodyEl = { scrollTo() {} };
     const csCaseRoute = number => '#/case/' + number;
     ${source}
     return { openCase, navigate() { csRouteApplySeq += 1; } };`,
  )(
    () => request,
    message => { screen = message; },
    message => { screen = message; },
    record => { screen = `Case ${record.case_number}`; },
    number => number,
    route => writes.push(route),
  );
  return {
    ...helpers,
    finish,
    writes,
    get screen() { return screen; },
    set screen(value) { screen = value; },
  };
}

{
  const state = harness();
  const opening = state.openCase('CGC111', { routeSeq: 1 });
  state.navigate();
  state.screen = 'Current result for CGC222';
  state.finish.reject(new Error('network failure for previous case'));
  assert.equal(await opening, null);
  assert.equal(state.screen, 'Current result for CGC222', 'a previous route failure must not replace the current view');
  assert.deepEqual(state.writes, []);
}

{
  const state = harness();
  const opening = state.openCase('CGC111', { routeSeq: 1 });
  state.finish.reject(new Error('network failure for current case'));
  assert.equal(await opening, null);
  assert.match(state.screen, /Could not load case CGC111.*network failure for current case/,
    'a current route failure must remain visible');
}

{
  const state = harness();
  const opening = state.openCase('CGC111', { routeSeq: 1 });
  state.navigate();
  state.screen = 'Current result for CGC222';
  state.finish.resolve({ case_number: 'CGC111' });
  assert.equal(await opening, null);
  assert.equal(state.screen, 'Current result for CGC222', 'a previous route success must not replace the current view');
  assert.deepEqual(state.writes, []);
}

const searchStart = html.indexOf('  async function runSearch() {');
const searchEnd = html.indexOf('\n  // Debounced input.', searchStart);
assert.ok(searchStart >= 0 && searchEnd > searchStart, 'search helper must be present');
function searchHarness() {
  return new Function(`
    let activeSearchSeq = 0, caseSearchSeq = 0, scope = 'cases';
    let screen = '', rejectSearch;
    const searchEl = { value: 'CGC26111' }, csWrite = () => {}, csEnc = encodeURIComponent;
    const parseCaseQuery = q => ({ q, clauses: [] }), activeCaseSearchFilters = () => [];
    const runCaseSearch = () => new Promise((resolve, reject) => { rejectSearch = reject; });
    const scheduleCaseSearchHistoryCapture = () => {};
    const showError = message => { screen = message; };
    ${html.slice(searchStart, searchEnd)}
    return { runSearch, fail: () => rejectSearch(new Error('directory outage')),
      navigate: () => { scope = 'attorneys'; screen = 'Current attorney results'; },
      screen: () => screen };
  `)();
}
{
  const state = searchHarness();
  const searching = state.runSearch();
  state.fail();
  await searching;
  assert.match(state.screen(), /Could not search archived cases: directory outage/,
    'a current directory failure must be shown instead of zero matches');
}
{
  const state = searchHarness();
  const searching = state.runSearch();
  state.navigate();
  state.fail();
  await searching;
  assert.equal(state.screen(), 'Current attorney results', 'a stale search failure must not overwrite the current scope');
}

console.log('case route race checks passed');
