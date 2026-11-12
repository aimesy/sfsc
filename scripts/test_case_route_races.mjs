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

console.log('case route race checks passed');
