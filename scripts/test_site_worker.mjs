// node scripts/test_site_worker.mjs
// Unit checks for the sfsc site Worker (site-worker/index.js) with a stub
// ASSETS binding, plus the wrangler.toml settings the gate depends on.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { handleSite, isGated, GATED_PATHS, HOME_PATHS, documentKey, OPEN_PATHS, isOpenPath } from "../site-worker/index.js";
import { checkGate } from "../worker/gate.contract.mjs";
import { makeSession, memoryCounters, memoryStorage } from "../site-worker/gate.js";
import { handleGateway } from "../worker/release.js";
import { recordViewerCrawl } from "../worker/viewer-crawl.js";

const SITE = "https://sfsc.amyc.us";
const HOME = "https://amyc.us";

function limiter(allow = true) {
  const keys = [];
  return { keys, limit: async ({ key }) => { keys.push(key); return { success: allow }; } };
}

// A stub of the static asset binding: path -> { body, type }; records requests.
function assets(files) {
  const seen = [];
  return {
    seen,
    async fetch(request) {
      const req = request instanceof Request ? request : new Request(request);
      const path = new URL(req.url).pathname;
      seen.push({ path, headers: Object.fromEntries(req.headers) });
      const file = files[path];
      if (!file) return new Response("Not Found", { status: 404 });
      const etag = `"${path}"`;
      if (req.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
      return new Response(req.method === "HEAD" ? null : file.body, {
        headers: { "Content-Type": file.type || "application/json", ETag: etag, "Cache-Control": "public, max-age=0, must-revalidate" },
      });
    },
  };
}

const PARTIES = JSON.stringify({ parties: ["A", "B"] });
const FILES = {
  "/index.html": { body: "<!doctype html>", type: "text/html" },
  "/data/manifest.json": { body: '{"departments":[]}' },
  "/archive/ocr-index.json": { body: '{"documents":[]}' },
  "/judges.json": { body: "[]" },
  "/data/case-table-stats.json": { body: '{"case_documents":1}' },
  "/LIVE.md": { body: "## LIVE\n", type: "text/markdown" },
  "/data/parties-facet.json.gz": { body: gzipSync(PARTIES), type: "application/gzip" },
};

function env(extra = {}) {
  return { ALLOWED_ORIGINS: SITE, HOME_ORIGINS: HOME, RATE_LIMITER: limiter(), ASSETS: assets(FILES), ...extra };
}

async function site(path, { method = "GET", headers = {}, e = env() } = {}) {
  const res = await handleSite(new Request(`${SITE}${path}`, { method, headers }), e, { log: () => {} });
  return { res, e };
}

// Which paths are gated.
{
  for (const p of ["/data/manifest.json", "/data/ocr/ab.json", "/archive/ocr-index.json", "/judges.json"]) assert.equal(isGated(p), true, p);
  for (const p of ["/", "/index.html", "/assets/js/case-data.js", "/assets/data/criminal-charge-titles.json", "/README.md", "/terms.html", "/datafile", "/judges.json.bak"]) {
    assert.equal(isGated(p), false, p);
  }
}

// No caller evidence, or another site: 403 before any asset is read; noindex.
{
  for (const headers of [{}, { Origin: "https://evil.example" }, { Origin: "null" }, { Referer: "https://evil.example/" },
    { "Sec-Fetch-Site": "cross-site", Referer: "https://evil.example/" }, { "Sec-Fetch-Site": "same-site" }, { "Sec-Fetch-Site": "none" },
    { Origin: "https://evil.example", "Sec-Fetch-Site": "same-origin" }, { Origin: "https://aimesy.github.io", Referer: `${SITE}/` }]) {
    const { res, e } = await site("/data/manifest.json", { headers });
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.equal(e.ASSETS.seen.length, 0);
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
    assert.equal(res.headers.get("Cache-Control"), "no-store");
  }
}

// The site itself: by Origin, by Sec-Fetch-Site same-origin, or by Referer.
{
  for (const headers of [{ Origin: SITE }, { "Sec-Fetch-Site": "same-origin" }, { Referer: `${SITE}/#/case/CGC24617294` }]) {
    const { res } = await site("/data/manifest.json", { headers });
    assert.equal(res.status, 200, JSON.stringify(headers));
    assert.equal(await res.text(), '{"departments":[]}');
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(res.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
    assert.equal(res.headers.get("Content-Type"), "application/json");
  }
  // Sec-Fetch-Site same-origin vouches only for the Worker's own host.
  const elsewhere = await handleSite(new Request("https://sfsc-preview.example/data/manifest.json", { headers: { "Sec-Fetch-Site": "same-origin" } }), env());
  assert.equal(elsewhere.status, 403);
  assert.equal((await site("/archive/ocr-index.json", { headers: { Referer: `${SITE}/` } })).res.status, 404);
  assert.equal((await site("/judges.json", { headers: { Referer: `${SITE}/` } })).res.status, 200);
}

// Older OCR assets stay inaccessible, including compressed copies and HEAD.
{
  for (const path of ["/data/ocr/a.json", "/data/ocr-curated/a.json", "/archive/ocr-index.json", "/archive/ocr-index.json.gz", "/archive/ocr-text-shards/ab.ndjson"]) {
    for (const method of ["GET", "HEAD"]) {
      const e = env({ ASSETS: assets({ [path]: { body: '{"text":"old OCR"}' } }) });
      const { res } = await site(path, { method, headers: { Referer: `${SITE}/` }, e });
      assert.equal(res.status, 404, path);
      assert.equal(e.ASSETS.seen.length, 0, "never reads the old upload");
    }
  }
}

// The amyc.us home page: its fetch() of HOME_PATHS is allowed with CORS, and nothing else.
{
  assert.deepEqual(HOME_PATHS, ["/data/manifest.json", "/data/case-table-stats.json", "/LIVE.md"]);
  for (const path of ["/data/manifest.json", "/data/case-table-stats.json"]) {
    const { res, e } = await site(`${path}?v=1759500000000`, { headers: { Origin: HOME, "CF-Connecting-IP": "198.51.100.4" } });
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), HOME);
    assert.match(res.headers.get("Vary"), /Origin/);
    assert.equal(res.headers.get("Cross-Origin-Resource-Policy"), "same-site");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
    assert.deepEqual(e.RATE_LIMITER.keys, ["198.51.100.4"], "the home page is rate limited too");
  }
  for (const path of ["/data/parties-facet.json", "/archive/ocr-index.json", "/judges.json"]) {
    const { res, e } = await site(path, { headers: { Origin: HOME } });
    assert.equal(res.status, 403, path);
    assert.equal(e.ASSETS.seen.length, 0);
  }
  // A Referer from the home page is not a fetch() with Origin: refused.
  assert.equal((await site("/data/manifest.json", { headers: { Referer: `${HOME}/` } })).res.status, 403);
  // The site's own answers carry no CORS header.
  assert.equal((await site("/data/manifest.json", { headers: { Referer: `${SITE}/` } })).res.headers.get("Access-Control-Allow-Origin"), null);

  // LIVE.md is public: anyone gets it, the home page with CORS.
  const live = await site("/LIVE.md?v=1", { headers: { Origin: HOME } });
  assert.equal(live.res.status, 200);
  assert.equal(await live.res.text(), "## LIVE\n");
  assert.equal(live.res.headers.get("Access-Control-Allow-Origin"), HOME);
  assert.match(live.res.headers.get("Vary"), /Origin/);
  assert.equal(live.e.RATE_LIMITER.keys.length, 0);
  const plainLive = await site("/LIVE.md");
  assert.equal(plainLive.res.status, 200);
  assert.equal(plainLive.res.headers.get("Access-Control-Allow-Origin"), null);
  const otherLive = await site("/LIVE.md", { headers: { Origin: "https://evil.example" } });
  assert.equal(otherLive.res.status, 200);
  assert.equal(otherLive.res.headers.get("Access-Control-Allow-Origin"), null);
}

// Conditional and ranged requests reach the assets with their headers.
{
  const { res, e } = await site("/data/manifest.json", { headers: { Referer: `${SITE}/`, "If-None-Match": '"/data/manifest.json"', Range: "bytes=0-3" } });
  assert.equal(res.status, 304);
  assert.equal(e.ASSETS.seen[0].headers["if-none-match"], '"/data/manifest.json"');
  assert.equal(e.ASSETS.seen[0].headers.range, "bytes=0-3");
}

// A file stored gzipped by the build is served under its own name with Content-Encoding: gzip.
{
  const { res, e } = await site("/data/parties-facet.json", { headers: { Referer: `${SITE}/`, Range: "bytes=0-9" } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Encoding"), "gzip");
  assert.equal(res.headers.get("Content-Type"), "application/json");
  assert.equal(res.headers.get("Vary"), "Accept-Encoding, Origin");
  assert.equal(res.headers.get("ETag"), '"/data/parties-facet.json.gz"');
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
  assert.equal(res.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(gunzipSync(Buffer.from(await res.arrayBuffer())).toString(), PARTIES);
  assert.deepEqual(e.ASSETS.seen.map((s) => s.path), ["/data/parties-facet.json", "/data/parties-facet.json.gz"]);
  assert.equal(e.ASSETS.seen[1].headers.range, undefined, "no byte range of the compressed copy");

  const again = await site("/data/parties-facet.json", { headers: { Referer: `${SITE}/`, "If-None-Match": '"/data/parties-facet.json.gz"' } });
  assert.equal(again.res.status, 304);
  assert.equal(again.res.headers.get("Content-Encoding"), null);

  const head = await site("/data/parties-facet.json", { method: "HEAD", headers: { Referer: `${SITE}/` } });
  assert.equal(head.res.status, 200);
  assert.equal(head.res.body, null);
}

// A missing data file is a 404 that is still noindex.
{
  const { res, e } = await site("/data/nothing.json", { headers: { Referer: `${SITE}/` } });
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
  assert.deepEqual(e.ASSETS.seen.map((s) => s.path), ["/data/nothing.json", "/data/nothing.json.gz"]);
}

// Rate limit per CF-Connecting-IP, after the gate and before the assets.
{
  const e = env({ RATE_LIMITER: limiter(false) });
  const { res } = await site("/data/manifest.json", { headers: { Referer: `${SITE}/`, "CF-Connecting-IP": "203.0.113.9" }, e });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("Retry-After"), "60");
  assert.equal(e.ASSETS.seen.length, 0);
  assert.deepEqual(e.RATE_LIMITER.keys, ["203.0.113.9"]);
}

// Other methods on data paths are refused.
{
  const { res, e } = await site("/data/manifest.json", { method: "POST", headers: { Origin: SITE } });
  assert.equal(res.status, 405);
  assert.equal(e.ASSETS.seen.length, 0);
}

// robots.txt is the approved site-wide policy, published from the repository
// root as a static asset (root_files in the workflow), not made up by the Worker.
{
  const robots = readFileSync(new URL("../robots.txt", import.meta.url), "utf8").replace(/\r\n?/g, "\n");
  assert.match(robots, /^# Search engines welcome; AI training is not\.\nUser-agent: \*\nContent-Signal: search=yes, ai-train=no\nAllow: \/\n/);
  assert.match(robots, /\nUser-agent: GPTBot\n[\s\S]*\nDisallow: \/\n$/);
  const workflow = readFileSync(new URL("../.github/workflows/pages.yml", import.meta.url), "utf8");
  assert.match(workflow, /root_files = \[[^\]\n]*"robots\.txt"/, "the build must publish robots.txt");
}

// Paths that are not data go to the assets untouched, with no gate (they reach
// the Worker only when no asset matched).
{
  const { res, e } = await site("/missing-page");
  assert.equal(res.status, 404);
  assert.deepEqual(e.ASSETS.seen.map((s) => s.path), ["/missing-page"]);
  assert.equal(e.RATE_LIMITER.keys.length, 0);
}

// wrangler.toml: run_worker_first covers exactly the gated paths plus robots.txt,
// the site is the only allowed origin, no Workers Caching, and the custom domain.
{
  const toml = readFileSync(new URL("../site-worker/wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /^run_worker_first = true$/m, 'every static path must reach the Worker, including escaped private asset aliases');
  assert.deepEqual(GATED_PATHS, ['/data/*', '/archive/*', '/judges.json']);
  assert.match(toml, /^main = "worker\.js"$/m, "worker.js adds the DailyQuota class to index.js");
  for (const p of GATED_PATHS) assert.equal(isGated(p.replace("*", "x.json")), true, p);
  assert.match(toml, /^directory = "\.\.\/_site"$/m);
  assert.match(toml, /^binding = "ASSETS"$/m);
  assert.match(toml, /^name = "sfsc"$/m);
  assert.match(toml, /^ALLOWED_ORIGINS = "https:\/\/sfsc\.amyc\.us"$/m);
  assert.match(toml, /^HOME_ORIGINS = "https:\/\/amyc\.us"$/m);
  assert.match(toml, /pattern = "sfsc\.amyc\.us", custom_domain = true/);
  assert.doesNotMatch(toml, /^\[cache\]/m);
  assert.match(toml, /period = 60/);
  const dataToml = readFileSync(new URL("../worker/wrangler.toml", import.meta.url), "utf8");
  const ns = (src) => /namespace_id = "(\d+)"/.exec(src)?.[1];
  assert.notEqual(ns(toml), ns(dataToml), "the two Workers need separate rate limit namespaces");
  assert.match(dataToml, /^REQUIRE_SESSION = "true"$/m);
  assert.match(toml, /^REQUIRE_SESSION = "true"$/m);
}

// Documents: each case's docket and its parties and counsel file, one key per
// case; everything else is an index file.
{
  assert.equal(documentKey("/archive/cases/CGC/24/CGC24617294.json"), "case:CGC24617294");
  assert.equal(documentKey("/data/case-representation/CGC/CGC24617294.json"), "case:CGC24617294");
  for (const index of ["/data/manifest.json", "/judges.json", "/data/litigants.json", "/archive/case-directory/manifest.json"]) {
    assert.equal(documentKey(index), null, `${index} is an index file`);
  }
  // Only aggregate files are open, by exact path: the home page's files, the
  // judge, location, status and outcome facets, and the profile metrics manifest.
  assert.deepEqual(OPEN_PATHS, [
    ...HOME_PATHS,
    "/data/judge-facet.json", "/data/location-facet.json", "/data/status-facet.json", "/data/outcome-facet.json",
    "/data/profile-metrics-manifest.json",
  ]);
  for (const p of OPEN_PATHS) assert.equal(isOpenPath(p), true, p);
  // Files with records about a named or identifiable person, and anything
  // under a prefix or with another shape, need a session.
  for (const p of [
    "/judges.json", "/data/case-category-statistics.json", "/data/clerk-categories.json",
    "/data/attorney-practice-rankings.json", "/data/profile-metrics-judicial_officers-000.json",
    "/data/profile-metrics-attorneys-000.json", "/data/profile-metrics-litigants-003.json",
    "/data/attorney-practice-rankings/all_matters.json", "/data/attorney-practice-rankings/family_child_custody_support_parentage.json",
    "/data/judge-facet.json.gz", "/judges.json/x", "/data/judge-facet", "/data/judge-cases.json",
    "/data/location-cases.json", "/data/profile-metrics.json", "/data/profile-metrics-manifest.json/x",
    "/data/litigants.json", "/data/case-representation/CGC/CGC24617294.json", "/archive/cases/CGC24617294.json",
    "/data/entity-profiles-manifest.json",
  ]) assert.equal(isOpenPath(p), false, p);
}

// With REQUIRE_SESSION "true", the open aggregate files answer without a
// session; person records, a docket and other data files need one.
{
  const strict = env({ REQUIRE_SESSION: "true", SESSION_KEY: "k", TURNSTILE_SECRET_KEY: "t" });
  for (const p of ["/data/manifest.json", "/data/case-table-stats.json"]) {
    const res = await handleSite(new Request(`${SITE}${p}`, { headers: { Origin: SITE } }), strict, { log: () => {} });
    assert.equal(res.status, 200, `${p} is open`);
  }
  for (const p of ["/data/judge-facet.json", "/data/profile-metrics-manifest.json"]) {
    const res = await handleSite(new Request(`${SITE}${p}`, { headers: { Origin: SITE } }), strict, { log: () => {} });
    assert.notEqual(res.status, 401, `${p} skips the session check`);
  }
  for (const p of [
    "/judges.json", "/data/case-category-statistics.json", "/data/clerk-categories.json",
    "/data/attorney-practice-rankings.json", "/data/attorney-practice-rankings/eviction.json",
    "/data/profile-metrics-judicial_officers-000.json", "/data/profile-metrics-attorneys-000.json",
    "/data/profile-metrics-litigants-000.json", "/archive/cases/CGC24617294.json", "/data/litigants.json",
  ]) {
    const res = await handleSite(new Request(`${SITE}${p}`, { headers: { Origin: SITE } }), strict, { log: () => {} });
    assert.equal(res.status, 401, `${p} needs a session`);
  }
}

// Statistics files behind the session are index files: with a session they
// are served without touching the document counters, so they never count
// toward the per check, daily or weekly document limits.
{
  const strict = env({ REQUIRE_SESSION: "true", SESSION_KEY: "k", TURNSTILE_SECRET_KEY: "t" });
  for (const p of [
    "/judges.json", "/data/case-category-statistics.json", "/data/clerk-categories.json",
    "/data/attorney-practice-rankings.json", "/data/attorney-practice-rankings/eviction.json",
    "/data/profile-metrics-judicial_officers-000.json", "/data/profile-metrics-attorneys-000.json",
    "/data/profile-metrics-litigants-000.json",
  ]) assert.equal(documentKey(p), null, `${p} is an index file`);
  // Through a real session with a per check allowance of 2: eight statistics
  // files leave the whole allowance for documents.
  const everything = { async fetch() { return new Response("{}", { headers: { "Content-Type": "application/json" } }); } };
  const e = { ...strict, ASSETS: everything, DOCUMENTS_PER_CHECK: "2" };
  const counters = memoryCounters();
  const ip = "198.51.100.9";
  const turnstile = async () => Response.json({ success: true, hostname: "sfsc.amyc.us", action: "" });
  const started = await handleSite(new Request(`${SITE}/session`, { method: "POST", headers: { Origin: SITE, "CF-Connecting-IP": ip }, body: "tok" }), e, { counters, fetchImpl: turnstile, log: () => {} });
  assert.equal(started.status, 204);
  const cookie = started.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
  const get = (p) => handleSite(new Request(`${SITE}${p}`, { headers: { Origin: SITE, "CF-Connecting-IP": ip, Cookie: cookie } }), e, { counters, log: () => {} });
  for (const p of [
    "/judges.json", "/data/case-category-statistics.json", "/data/clerk-categories.json",
    "/data/attorney-practice-rankings.json", "/data/attorney-practice-rankings/eviction.json",
    "/data/profile-metrics-judicial_officers-000.json", "/data/profile-metrics-attorneys-000.json",
    "/data/profile-metrics-litigants-000.json",
  ]) {
    const res = await get(p);
    assert.equal(res.status, 200, `${p} with a session`);
    assert.equal(res.headers.get("X-SFSC-Session"), "ok");
  }
  for (const n of [1, 2]) assert.equal((await get(`/archive/cases/CGC2400000${n}.json`)).status, 200, `document ${n}`);
  const third = await get("/archive/cases/CGC24000003.json");
  assert.equal(third.status, 401, "the third document needs the next check");
  assert.equal(third.headers.get("X-Check"), "visible");
}

// A docket the build does not hold is a 404 and never counts.
{
  const lines = [];
  const counters = { browser: () => { throw new Error("must not count"); }, address: () => { throw new Error("must not count"); } };
  const res = await handleSite(new Request(`${SITE}/archive/cases/CGC24617294.json`, { headers: { Origin: SITE } }), env(), { counters, log: (l) => lines.push(l) });
  assert.equal(res.status, 404);
}

// The browser check and the document limits (site-worker/gate.js), through
// this Worker, with every data path present as an asset.
{
  const everything = {
    seen: [],
    async fetch(request) {
      const req = request instanceof Request ? request : new Request(request);
      return new Response(req.method === "HEAD" ? null : "{}", { headers: { "Content-Type": "application/json" } });
    },
  };
  await checkGate({
    handle: (path, { method = "GET", headers = {}, body, env: e, counters, fetchImpl, now, log = () => {} }) =>
      handleSite(new Request(`${SITE}${path}`, { method, headers, body }), e, { counters, fetchImpl, now, log }),
    env: (extra = {}) => env({ ASSETS: everything, SESSION_KEY: "test-session-key", TURNSTILE_SECRET_KEY: "test-turnstile-secret", ...extra }),
    site: SITE,
    document: (i) => `/data/case-representation/CGC/CGC24${String(i).padStart(6, "0")}.json`,
    slices: false,
    index: "/data/litigants.json",
    open: "/data/manifest.json",
    cookiePrefix: "sfsc",
    sessionHeader: "X-SFSC-Session",
    cors: false,
  });
}

console.log("site worker tests passed");

// Both Worker routes share one address window. Reopening a case or requesting
// another representation of it does not count toward the 1,000-record trip.
{
  const addressStorage = new Map();
  const config = {
    REQUIRE_SESSION: 'true', ALLOWED_ORIGINS: SITE, SESSION_KEY: 'test-key',
    VIEWER_CRAWL_THRESHOLD: '1000', VIEWER_CRAWL_WINDOW_SECONDS: '600',
    VIEWER_CRAWL: {
      idFromName: key => key,
      get(key) {
        if (!addressStorage.has(key)) addressStorage.set(key, memoryStorage());
        return { record: args => recordViewerCrawl(addressStorage.get(key), args) };
      },
    },
    ASSETS: {fetch: async () => Response.json({})},
  };
  let now = Date.UTC(2026, 11, 1);
  const ip = '198.51.100.10';
  const headers = {Origin: SITE, 'CF-Connecting-IP': ip};
  const getData = (id, extra = {}) => handleGateway(
    new Request(`https://sfsc-data.amyc.us/master/archive/cases/CGC/24/${id}.json`, {headers: {...headers, ...extra}}),
    config, {release: async () => Response.json({}), now, log() {}},
  );
  const getSite = path => handleSite(new Request(SITE + path, {headers}), config, {now, log() {}});
  for (let n = 1; n < 1000; n++) {
    if (n % 100 === 0) now += 45_000;
    const id = `CGC24${String(n).padStart(6, '0')}`;
    assert.equal((await getData(id)).status, 200);
  }
  assert.equal((await getSite('/data/case-representation/CGC/CGC24000999.json')).status, 200, 'representation shares the docket key');
  assert.equal((await getSite('/data/manifest.json')).status, 200, 'an aggregate does not count');
  const refusal = await getSite('/judges.json');
  assert.equal(refusal.status, 401);
  assert.equal(refusal.headers.get('X-Check'), 'visible');
  assert.equal((await getData('CGC24001001')).status, 401, 'the crawl state is shared across both hosts');
  assert.equal((await getData('CGC24001001', {Origin: 'https://other.example'})).status, 403, 'other origins are still denied');
  assert.equal((await getData('CGC24001001', {'CF-Connecting-IP': '198.51.100.11'})).status, 200);
  const cookie = await makeSession(config.SESSION_KEY, {exp: Math.floor(now / 1000) + 600, sid: 'test-session-0001', bid: 'test-browser-0001', trusted: false}, ip);
  assert.equal((await getData('CGC24001001', {Cookie: `sfscdata_session=${cookie}`})).status, 200, 'a valid check admits this browser');
  now += 600_000;
  assert.equal((await getData('CGC24001002')).status, 200, 'the challenge expires when the browsing window ends');
  const expired = memoryStorage();
  assert.equal(await recordViewerCrawl(expired, {key: 'first', now, threshold: 2, windowMs: 600_000}), false);
  assert.equal(await recordViewerCrawl(expired, {key: 'later', now: now + 600_000, threshold: 2, windowMs: 600_000}), false);
}
