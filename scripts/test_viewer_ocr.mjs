// visibility: public
// Test the actual viewer OCR functions with a bounded, synthetic GitHub corpus.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
const start = html.indexOf('  function ocrReleaseAssetUrl(value) {');
const end = html.indexOf('  window.__sfscFetchOcrArchiveMeta = fetchOcrArchiveMeta;', start)
  + '  window.__sfscFetchOcrArchiveMeta = fetchOcrArchiveMeta;'.length;
assert.ok(start > 0 && end > start, 'test must exercise the actual viewer functions');
const source = html.slice(start, end);
const ROOT = 'https://sfsc-data.amyc.us/';
const BASE = `${ROOT}master/`;
const sha = 'a'.repeat(64);
const second = 'b'.repeat(64);
const direct = `https://github.com/aimesy/sfsc/releases/download/ocr-2026-07-04/${sha}.json`;
const released = 'https://github.com/aimesy/sfsc/releases/download/ocr-complaints-2026-08-08-batch-001/ocr-text-00.ndjson';

function viewer(fetchImpl) {
  const calls = [];
  const fetch = async (url, options) => {
    assert.ok(String(url).startsWith(ROOT), `OCR fetch must use the data gateway: ${url}`);
    calls.push({ url, options });
    return fetchImpl(url, options);
  };
  const functions = new Function('fetch', 'crypto', 'TextDecoder', 'window', 'DATA_WORKER_ROOT', 'DATA_RAW_BASE', 'DATA_RAW_BASES',
    `const ocrSidecarCache = new Map();\n${source}\nreturn {
      fetchOcrSidecar, fetchOcrArchiveMeta,
      ocrReleaseAssetUrl, ocrIndexUrls, validateOcrSidecar,
    };`)(fetch, webcrypto, TextDecoder, {}, ROOT, BASE, [BASE]);
  return { ...functions, calls };
}

const missing = () => new Response('missing', { status: 404 });
const json = (body) => Response.json(body);
const bodyHash = (body) => createHash('sha256').update(body).digest('hex');
const sidecar = (sha256 = sha, text = 'Full OCR 😀') => ({ sha256, text, stored_char_count: [...text].length, truncated: false });

// Only canonical SFSC OCR release locations may become gateway URLs.
{
  const app = viewer(missing);
  assert.deepEqual(app.ocrIndexUrls(), [`${BASE}archive/ocr-index.json`]);
  assert.equal(app.ocrReleaseAssetUrl(released), '', 'bulk release text is never fetched');
  assert.equal(app.ocrReleaseAssetUrl(direct), `${ROOT}${direct.slice('https://github.com/'.length).replace('aimesy/sfsc/', 'aimesy/sfsc-data/')}`);
  for (const url of [
    direct.replace('github.com', 'evil.example'), direct.replace('github.com', 'github.com.evil.example'),
    direct.replace('github.com/', 'github.com@evil.example/'), direct.replace('aimesy/sfsc/', 'aimesy/other/'),
    direct.replace('ocr-2026-07-04', 'documents'), direct.replace(`${sha}.json`, 'settings.json'),
    `${direct}?token=x`, `${direct}#fragment`, direct.replace('/ocr-', '/..%2focr-'),
    released.replace('ocr-text-00', 'ocr-text-zz'), released.replace('ocr-text-00', 'ocr-text-000'),
  ]) assert.equal(app.ocrReleaseAssetUrl(url), '', url);
  assert.equal(app.calls.length, 0);
}

// Curated and ordinary sidecars are read from GitHub, with strict SHA identity.
{
  const app = viewer((url) => {
    if (url.endsWith('archive/ocr-index.json')) return json({ documents: [] });
    if (url.includes('ocr-curated')) return json(sidecar());
    return missing();
  });
  const [one, two] = await Promise.all([app.fetchOcrSidecar(sha), app.fetchOcrSidecar(sha)]);
  assert.equal(one.text, 'Full OCR 😀');
  assert.equal(one, two);
  assert.equal(app.calls.filter(({ url }) => url.includes('ocr-curated')).length, 1);
  assert.equal(one._source_path, `${BASE}data/ocr-curated/${sha}.json`);
  assert.throws(() => app.validateOcrSidecar({ text: 'unidentified' }, sha), /sha256 mismatch/);
  assert.throws(() => app.validateOcrSidecar(sidecar(second), sha), /sha256 mismatch/);
  assert.throws(() => app.validateOcrSidecar({ ...sidecar(), truncated: true }, sha), /truncated/);
  assert.throws(() => app.validateOcrSidecar({ ...sidecar(), stored_char_count: 1 }, sha), /stored_char_count mismatch/);
  assert.throws(() => app.validateOcrSidecar(sidecar(sha, '   '), sha), /has no text/);
  await assert.rejects(app.fetchOcrSidecar('not-a-sha'), /invalid sha256/);
}

// An empty or wrongly identified candidate cannot hide valid fallback text.
{
  const app = viewer((url) => url.endsWith('archive/ocr-index.json') ? json({ documents: [] })
    : url.includes('ocr-curated') ? json(sidecar(sha, '   '))
      : url.includes('/data/ocr/') ? json(sidecar()) : missing());
  assert.equal((await app.fetchOcrSidecar(sha)).text, 'Full OCR 😀');
  assert.ok(app.calls.some(({ url }) => url === `${BASE}data/ocr/${sha}.json`));
}

// Direct release JSON verifies both the PDF identity and the payload digest.
{
  const payload = JSON.stringify(sidecar());
  const metadata = { url: direct, browser_download_url: direct, bytes: Buffer.byteLength(payload), sha256: bodyHash(payload) };
  const app = viewer((url) => {
    if (url.endsWith('archive/ocr-index.json')) return json({ documents: [{ sha256: sha, ocr_json: metadata }] });
    if (url.includes('/releases/download/')) return new Response(payload);
    return missing();
  });
  assert.equal((await app.fetchOcrSidecar(sha)).text, 'Full OCR 😀');
  assert.equal(app.calls.filter(({ url }) => url.includes('/releases/download/')).length, 1);
  const corrupt = viewer((url) => {
    if (url.endsWith('archive/ocr-index.json')) return json({ documents: [{ sha256: sha, ocr_json: metadata }] });
    if (url.includes('/releases/download/')) return new Response(payload.replace('Full', 'Null'));
    return missing();
  });
  await assert.rejects(corrupt.fetchOcrSidecar(sha), /OCR asset sha256 mismatch/);
}

// Records sharing a prefix are separate metered requests, never a whole shard.
{
  const neighbor = 'a'.repeat(63) + 'b';
  const app = viewer((url) => url.endsWith('archive/ocr-index.json') ? json({ documents: [] })
    : url.endsWith(`ocr-records/${sha}.json`) ? json(sidecar())
      : url.endsWith(`ocr-records/${neighbor}.json`) ? json(sidecar(neighbor, 'Second complete OCR')) : missing());
  const rows = await Promise.all([app.fetchOcrSidecar(sha), app.fetchOcrSidecar(neighbor)]);
  assert.equal(rows[0].text, 'Full OCR 😀');
  assert.equal(rows[1].text, 'Second complete OCR');
  assert.equal(app.calls.filter(({url}) => url.includes('ocr-records/')).length, 2);
  assert.ok(app.calls.every(({url}) => !url.endsWith('.ndjson')));
  const invalid = viewer((url) => url.endsWith('archive/ocr-index.json') ? json({ documents: [] })
    : url.includes('ocr-records/') ? json(sidecar(second)) : missing());
  await assert.rejects(invalid.fetchOcrSidecar(sha), /sha256 mismatch/);
  const leakedIndex = viewer((url) => url.endsWith('archive/ocr-index.json') ? json({documents: [{sha256: sha, text: 'bulk text'}]}) : missing());
  await assert.rejects(leakedIndex.fetchOcrArchiveMeta(sha), /contains source text/);
}

// Unreadable OCR remains an error, and a failed request can be retried.
{
  let online = false;
  const app = viewer((url) => {
    if (!online) return missing();
    if (url.endsWith('archive/ocr-index.json')) return json({ documents: [] });
    if (url.includes('ocr-curated')) return json(sidecar());
    return missing();
  });
  await assert.rejects(app.fetchOcrSidecar(sha), /HTTP 404/);
  online = true;
  assert.equal((await app.fetchOcrSidecar(sha)).text, 'Full OCR 😀');
}

console.log('viewer OCR retrieval tests passed');
