// visibility: public
// Exercise the actual browser module with two protected origins and a
// Turnstile stub that refuses to render over an existing widget.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('../assets/js/data-session.js', import.meta.url), 'utf8');
const site = 'https://sfsc.amyc.us/';
const data = 'https://sfsc-data.amyc.us/';
let scenario = 0;

async function browser({refuseRender = false, allowAnonymous = false} = {}) {
  let renderRefused = refuseRender;
  const slots = new Map();
  const events = [];
  const sessions = new Map();
  const stale = new Set();
  let serial = 0;
  const element = () => ({style: {}, children: [], setAttribute() {}, append(child) { this.children.push(child); }});
  globalThis.location = {hash: '', pathname: '/', search: ''};
  globalThis.document = {createElement: element, body: element(), head: element(), querySelector() { return null; }};
  globalThis.window = {
    fetch: async (url, options = {}) => {
      const origin = new URL(url).origin + '/';
      assert.equal(options.credentials, 'include');
      if (url === origin + 'session') {
        assert.match(options.body, /^synthetic-token-\d+$/);
        events.push(['session', origin, options.body]);
        sessions.set(origin, options.body);
        return new Response('ok');
      }
      events.push(['read', origin]);
      if (stale.delete(origin)) return new Response('check', {status: 401, headers: {'X-Check': 'visible'}});
      if (!allowAnonymous && !sessions.has(origin)) return new Response('expired', {status: 401});
      return new Response('selected record');
    },
    turnstile: {
      render(slot, options) {
        assert.equal(slots.has(slot), false, 'an occupied Turnstile slot must be removed before another check');
        if (renderRefused) return undefined;
        const id = `widget-${++serial}`;
        slots.set(slot, id);
        events.push(['render', id, options.action]);
        queueMicrotask(() => options.callback(`synthetic-token-${serial}`));
        return id;
      },
      remove(id) {
        const entry = [...slots.entries()].find(([, active]) => active === id);
        assert.ok(entry, 'remove must target the active shared widget');
        slots.delete(entry[0]);
        events.push(['remove', id]);
      },
    },
  };
  const module = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#scenario-${++scenario}`);
  return {module, events, sessions, stale, allowRender() { renderRefused = false; }};
}

{
  const app = await browser();
  const siteSession = app.module.createDataSession({root: site});
  const dataSession = app.module.createDataSession({root: data});
  // Concurrent first requests share the slot but need separate tokens and cookies.
  const responses = await Promise.all([siteSession.fetch(site + 'data/index.json'), dataSession.fetch(data + 'master/data/judgments/cases/CGC21276944.json')]);
  assert.deepEqual(await Promise.all(responses.map(res => res.text())), ['selected record', 'selected record']);
  assert.equal(app.sessions.size, 2);
  assert.notEqual(app.sessions.get(site), app.sessions.get(data), 'tokens are not reused across Workers');
  // Return to each origin after its cookie expires. Each renewal replaces
  // whichever origin last occupied the shared slot.
  for (const [root, session] of [[site, siteSession], [data, dataSession]]) {
    app.stale.add(root);
    assert.equal(await (await session.fetch(root + 'data/selected.json')).text(), 'selected record');
  }
  assert.deepEqual(app.events.filter(([event]) => event === 'render' || event === 'remove').map(([event]) => event),
    ['render', 'remove', 'render', 'remove', 'render', 'remove', 'render']);
  assert.equal(app.events.filter(([event]) => event === 'session').length, 4);
}

{
  const app = await browser({refuseRender: true});
  const session = app.module.createDataSession({root: data});
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    const bounded = Promise.race([
      session.ensure(),
      new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('check stalled')), 250); timer.unref(); }),
    ]);
    await assert.rejects(bounded, /could not start/);
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0][1].message, /could not start/);
  assert.equal(app.events.length, 0, 'a refused widget never sends an unverified session request');
  app.allowRender();
  await session.ensure();
  assert.equal(app.sessions.size, 1, 'a later valid check can recover from a refused render');
  assert.deepEqual(app.events.map(([event]) => event), ['render', 'session']);
}

{
  const app = await browser({allowAnonymous: true});
  const session = app.module.createDataSession({root: data, challengeOnDemand: true});
  const url = data + 'master/archive/cases/CGC/24/CGC24619712.json';
  await session.fetch(url);
  assert.deepEqual(app.events, [['read', data]], 'the first case opens without loading Turnstile');
  app.stale.add(data);
  await session.fetch(url);
  const check = app.events.find(([event]) => event === 'render');
  assert.equal(check[2], 'visible', 'a crawl refusal displays the check before retrying');
  assert.equal(app.events.filter(([event]) => event === 'session').length, 1);
}

console.log('browser data session lifecycle tests passed');
