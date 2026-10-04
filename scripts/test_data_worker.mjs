// node scripts/test_data_worker.mjs
// Unit checks for the sfsc-data Worker (worker/release.js) with a mocked env,
// a stub for the cached Release entrypoint and a mocked fetch.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleGateway, handleRelease, route, RELEASE_REPOS, REPO, BRANCH, HOME_PATHS, documentKey, OPEN_PATHS } from "../worker/release.js";
import { checkGate } from "../worker/gate.contract.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const SITE = "https://sfsc.amyc.us";
const HOME = "https://amyc.us";
const BASE = "https://sfsc-data.amyc.us";
const CASE = "archive/cases/CGC/24/CGC24617294.json";

function limiter(allow = true) {
  const keys = [];
  return { keys, limit: async ({ key }) => { keys.push(key); return { success: allow }; } };
}

function env(extra = {}) {
  return { ALLOWED_ORIGINS: SITE, HOME_ORIGINS: HOME, RATE_LIMITER: limiter(), ...extra };
}

// Gateway with a stub Release entrypoint that records what it was sent.
async function gateway(path, { method = "GET", headers = {}, e = env(), reply } = {}) {
  const sent = [];
  const release = async (req) => {
    sent.push(req);
    return reply ? reply(req) : new Response("body", { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" } });
  };
  const res = await handleGateway(new Request(`${BASE}${path}`, { method, headers }), e, { release, log: () => {} });
  return { res, sent };
}

// Release entrypoint with a mocked GitHub.
async function release(path, { headers = {}, method = "GET", e = {}, upstream, lookup } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return upstream ? upstream(url, init) : new Response("{}", { status: 200, headers: { "Content-Length": "2", ETag: '"abc"' } });
  };
  const res = await handleRelease(new Request(`${BASE}${path}`, { method, headers }), e, fetchImpl, lookup);
  return { res, calls };
}

// The repository and branch the viewer reads.
assert.equal(REPO, "aimesy/sfsc-data");
assert.equal(BRANCH, "master");
assert.deepEqual(RELEASE_REPOS, ["aimesy/sfsc-data", "aimesy/sfsc"]);

// Path allowlist: what the viewer asks for, at master or a commit.
{
  assert.deepEqual(route(`/master/${CASE}`), { kind: "file", ref: "master", path: CASE });
  assert.deepEqual(route(`/${SHA}/archive/case-directory/manifest.json`), { kind: "file", ref: SHA, path: "archive/case-directory/manifest.json" });
  assert.deepEqual(route("/master/archive/cases-index.ndjson"), { kind: "file", ref: "master", path: "archive/cases-index.ndjson" });
  assert.deepEqual(route("/master/archive/ocr-text-shards/ab.ndjson"), { kind: "file", ref: "master", path: "archive/ocr-text-shards/ab.ndjson" });
  assert.deepEqual(route("/master/data/judgment-rankings/shard-001.json"), { kind: "file", ref: "master", path: "data/judgment-rankings/shard-001.json" });
  assert.deepEqual(route("/master/data/judgments/shards/0a.json"), { kind: "file", ref: "master", path: "data/judgments/shards/0a.json" });
  assert.deepEqual(route(`/history/${CASE}`), { kind: "history", path: CASE });
  assert.deepEqual(route("/ref"), { kind: "ref" });
  for (const bad of [
    `/master/.github/workflows/x.yml`, "/master/raw/x.json", "/master/scripts/ingest.py", "/master/README.md", "/master/judges.json",
    `/master/archive/../README.md`, "/master/archive/a b.json", "/master/archive/a%2e%2e/b.json", `/${SHA.toUpperCase()}/data/x.json`,
    "/main/data/x.json", `/${SHA.slice(1)}/data/x.json`, "/", "/data/x.json", "/master/", "/master/archive", "/master//archive/x.json",
    "/history/data/x.json", "/history/archive/cases/x.ndjson", "/history/../x.json",
  ]) assert.equal(route(bad), null, `${bad} must be refused`);
}

// Unknown or missing origin: 403, and the Release entrypoint is never called.
{
  for (const headers of [{}, { Origin: "https://evil.example" }, { Origin: "null" }, { Referer: "https://evil.example/sfsc/" },
    { Origin: "https://evil.example", Referer: `${SITE}/` }, { Origin: "https://aimesy.github.io" }, { "Sec-Fetch-Site": "same-site" }]) {
    const { res, sent } = await gateway(`/master/${CASE}`, { headers });
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.equal(sent.length, 0);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
  }
}

// Allowed by Origin (fetch) or by Referer (a PDF opened in a new tab); CORS on the answer.
{
  const { res, sent } = await gateway(`/master/${CASE}`, { headers: { Origin: SITE } });
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), SITE);
  assert.match(res.headers.get("Vary"), /Origin/);
  assert.equal(res.headers.get("Access-Control-Expose-Headers"), "Content-Range, Content-Length, Accept-Ranges, Retry-After, X-Check, X-Limit, X-SFSC-Data-Session, X-Trusted-Key");
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
  assert.equal(await res.text(), "body");

  const viaReferer = await gateway("/aimesy/sfsc/releases/download/docs-2026-08-08/x.pdf", { headers: { Referer: `${SITE}/` } });
  assert.equal(viaReferer.res.status, 200);
  assert.equal(viaReferer.res.headers.get("Access-Control-Allow-Origin"), SITE);

  const kept = await gateway("/master/data/x.json", { headers: { Origin: SITE }, reply: () => new Response("x", { headers: { Vary: "Accept-Encoding" } }) });
  assert.equal(kept.res.headers.get("Vary"), "Accept-Encoding, Origin");
}

// The amyc.us home page may fetch the case directory manifest, and nothing else.
{
  assert.deepEqual(HOME_PATHS, ["/master/archive/case-directory/manifest.json"]);
  const { res, sent } = await gateway("/master/archive/case-directory/manifest.json?v=1759500000000", { headers: { Origin: HOME } });
  assert.equal(res.status, 200);
  assert.equal(sent[0].url, `${BASE}/master/archive/case-directory/manifest.json`);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), HOME);
  assert.match(res.headers.get("Vary"), /Origin/);
  for (const path of [`/master/${CASE}`, "/master/archive/case-directory/CGC/2024.ndjson", `/${SHA}/archive/case-directory/manifest.json`, "/ref"]) {
    const other = await gateway(path, { headers: { Origin: HOME } });
    assert.equal(other.res.status, 403, path);
    assert.equal(other.sent.length, 0);
  }
  const byReferer = await gateway("/master/archive/case-directory/manifest.json", { headers: { Referer: `${HOME}/` } });
  assert.equal(byReferer.res.status, 403, "the home page is allowed by Origin only");
  const preflight = await gateway("/master/archive/case-directory/manifest.json", { method: "OPTIONS", headers: { Origin: HOME } });
  assert.equal(preflight.res.status, 204);
}

// Query stripping and Range forwarding: the inner request carries the path and Range only.
{
  const pdf = "/aimesy/sfsc-data/releases/download/docs-2026-09-28/a.pdf";
  const { sent } = await gateway(`${pdf}?cachebust=1&token=x`, {
    headers: { Origin: SITE, Range: "bytes=0-65535", Cookie: "a=b", Authorization: "Bearer nope", "Cache-Control": "no-cache" },
  });
  const inner = sent[0];
  assert.equal(inner.url, `${BASE}${pdf}`);
  assert.deepEqual([...inner.headers.keys()], ["range"]);
  assert.equal(inner.headers.get("Range"), "bytes=0-65535");
  assert.equal(inner.method, "GET");

  const plain = await gateway(`/master/${CASE}`, { headers: { Origin: SITE, Accept: "application/vnd.github+json" } });
  assert.deepEqual([...plain.sent[0].headers.keys()], []);
  const history = await gateway(`/history/${CASE}?per_page=100`, { headers: { Origin: SITE, Range: "bytes=0-9" } });
  assert.equal(history.sent[0].url, `${BASE}/history/${CASE}`);
  assert.deepEqual([...history.sent[0].headers.keys()], []);
}

// Paths outside the allowlist: 404 without reaching GitHub.
{
  for (const path of ["/master/.git/config", "/aimesy/other/releases/download/t/x.pdf", "/aimesy/sfsc/releases/download/t/x.zip", "/_assets/aimesy/sfsc/docs-1"]) {
    const { res, sent } = await gateway(path, { headers: { Origin: SITE } });
    assert.equal(res.status, 404, path);
    assert.equal(sent.length, 0);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), SITE);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
  }
}

// Rate limit: per CF-Connecting-IP; over the limit, 429 with Retry-After and CORS so the viewer sees it.
{
  const e = env({ RATE_LIMITER: limiter(false) });
  const { res, sent } = await gateway(`/master/${CASE}`, { headers: { Origin: SITE, "CF-Connecting-IP": "203.0.113.9" }, e });
  assert.equal(res.status, 429);
  assert.equal(sent.length, 0);
  assert.equal(res.headers.get("Retry-After"), "60");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), SITE);
  assert.deepEqual(e.RATE_LIMITER.keys, ["203.0.113.9"]);
}

// OPTIONS preflight: allowed origin gets Range and Accept; unknown origin gets 403. Other methods are refused.
{
  const { res, sent } = await gateway(`/master/${CASE}`, {
    method: "OPTIONS", headers: { Origin: SITE, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "range" },
  });
  assert.equal(res.status, 204);
  assert.equal(sent.length, 0);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), SITE);
  assert.match(res.headers.get("Access-Control-Allow-Headers"), /Range/);
  assert.match(res.headers.get("Access-Control-Allow-Headers"), /Accept/);
  assert.equal((await gateway(`/master/${CASE}`, { method: "OPTIONS", headers: { Origin: "https://evil.example" } })).res.status, 403);
  const post = await gateway(`/master/${CASE}`, { method: "POST", headers: { Origin: SITE } });
  assert.equal(post.res.status, 405);
  assert.equal(post.sent.length, 0);
}

// robots.txt disallows everything, for anyone.
{
  const { res, sent } = await gateway("/robots.txt");
  assert.equal(res.status, 200);
  assert.equal(sent.length, 0);
  assert.equal(await res.text(), "User-agent: *\nDisallow: /\n");
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
}

// Upstream: Authorization only when the token is set, User-Agent always, Range passed through.
{
  const withToken = await release(`/master/${CASE}`, { e: { DATA_TOKEN: "t0ken" } });
  assert.equal(withToken.calls[0].url, `https://raw.githubusercontent.com/aimesy/sfsc-data/master/${CASE}`);
  assert.equal(withToken.calls[0].init.headers.Authorization, "Bearer t0ken");
  assert.match(withToken.calls[0].init.headers["User-Agent"], /sfsc-data-worker/);

  const without = await release(`/master/${CASE}`);
  assert.equal("Authorization" in without.calls[0].init.headers, false);

  const ranged = await release("/master/archive/documents/ab/x.pdf", {
    headers: { Range: "bytes=65536-131071" },
    upstream: () => new Response("part", { status: 206, headers: { "Content-Range": "bytes 65536-131071/9000000", "Content-Length": "65536" } }),
  });
  assert.equal(ranged.calls[0].init.headers.Range, "bytes=65536-131071");
  assert.equal(ranged.res.status, 206);
  assert.equal(ranged.res.headers.get("Content-Range"), "bytes 65536-131071/9000000");
  assert.equal(ranged.res.headers.get("Content-Type"), "application/pdf");
}

// Cache headers: a commit is immutable, master five minutes; errors are never stored.
{
  const pinned = await release(`/${SHA}/${CASE}`);
  assert.equal(pinned.res.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(pinned.res.headers.get("Content-Type"), "application/json");
  assert.equal(pinned.res.headers.get("ETag"), '"abc"');
  assert.equal(pinned.res.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");

  const head = await release("/master/archive/cases-index.ndjson");
  assert.equal(head.res.headers.get("Cache-Control"), "public, max-age=300");
  assert.equal(head.res.headers.get("Content-Type"), "application/x-ndjson");
  assert.equal((await release("/master/data/tags.parquet")).res.headers.get("Content-Type"), "application/vnd.apache.parquet");

  const missing = await release(`/master/${CASE}`, { upstream: () => new Response("404: Not Found", { status: 404 }) });
  assert.equal(missing.res.status, 404);
  assert.equal(missing.res.headers.get("Cache-Control"), "no-store");
  const broken = await release(`/master/${CASE}`, { upstream: () => new Response("", { status: 500 }) });
  assert.equal(broken.res.status, 502);
  assert.equal(broken.res.headers.get("Cache-Control"), "no-store");
  const down = await release(`/master/${CASE}`, { upstream: () => { throw new Error("connect failed"); } });
  assert.equal(down.res.status, 502);
  assert.equal(down.res.headers.get("Cache-Control"), "no-store");
}

// /ref: the commit at master from the API, cached for 60 s.
{
  const { res, calls } = await release("/ref", { e: { DATA_TOKEN: "t0ken" }, upstream: () => new Response(`${SHA}\n`, { status: 200 }) });
  assert.equal(calls[0].url, "https://api.github.com/repos/aimesy/sfsc-data/commits/master");
  assert.equal(calls[0].init.headers.Authorization, "Bearer t0ken");
  assert.equal(await res.text(), SHA);
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=60");
  assert.equal((await release("/ref", { upstream: () => new Response("{}", { status: 404 }) })).res.status, 502);
}

// /history/<case json>: the commits for that path, reduced to what the viewer shows.
{
  const commits = [
    {
      sha: SHA,
      html_url: "https://github.com/aimesy/sfsc-data/commit/x",
      commit: {
        message: "Archive 250 scanner case(s)\n\n- CGC24617294",
        author: { name: "aimesy", email: "a@example.com", date: "2026-09-28T08:00:00Z" },
        committer: { name: "GitHub", email: "noreply@github.com", date: "2026-09-28T08:01:00Z" },
      },
      author: { login: "aimesy" },
    },
  ];
  const { res, calls } = await release(`/history/${CASE}`, { e: { DATA_TOKEN: "t0ken" }, upstream: () => Response.json(commits) });
  assert.equal(calls[0].url, `https://api.github.com/repos/aimesy/sfsc-data/commits?sha=master&path=${encodeURIComponent(CASE)}&per_page=20`);
  assert.equal(calls[0].init.headers.Authorization, "Bearer t0ken");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=3600");
  const body = await res.json();
  assert.deepEqual(body, [{
    sha: SHA,
    commit: {
      message: "Archive 250 scanner case(s)\n\n- CGC24617294",
      author: { name: "aimesy", date: "2026-09-28T08:00:00Z" },
      committer: { name: "GitHub", date: "2026-09-28T08:01:00Z" },
    },
  }]);
  assert.doesNotMatch(JSON.stringify(body), /@|html_url/, "no e-mail addresses or links into the private repository");
  const failed = await release(`/history/${CASE}`, { upstream: () => new Response("{}", { status: 403 }) });
  assert.equal(failed.res.status, 502);
  assert.equal(failed.res.headers.get("Cache-Control"), "no-store");
}

// The Release entrypoint refuses paths outside the allowlist on its own too.
{
  const { res, calls } = await release("/master/.github/x.yml");
  assert.equal(res.status, 404);
  assert.equal(calls.length, 0);
}

// Release assets in either repository: paths mirror github.com's download URLs.
const NAME = "12ff77f31e066b60f6d1a212e4db19f156e17685930f4718f9dd96dd5d89dd16.pdf";
const TAGGED = `/aimesy/sfsc/releases/download/docs-2026-08-08/${NAME}`;
{
  assert.deepEqual(route(TAGGED), { kind: "asset", repo: REPO, tag: "docs-2026-08-08", name: NAME });
  assert.deepEqual(route(`/releases/download/docs-2026-08-08/${NAME}`), { kind: "asset", repo: REPO, tag: "docs-2026-08-08", name: NAME });
  assert.deepEqual(route(`/aimesy/sfsc-data/releases/download/docs-2026-09-28/${NAME}`), { kind: "asset", repo: "aimesy/sfsc-data", tag: "docs-2026-09-28", name: NAME });
  for (const bad of [
    "/aimesy/sfsc/releases/download/docs-1/x.tar.zst", "/aimesy/sfsc/releases/download/docs-1/a/b.pdf", "/aimesy/sfsc/releases/download/docs-1/..pdf",
    "/aimesy/sfsc/releases/download/docs 1/x.pdf", "/aimesy/sfsc/releases/latest", "/aimesy/sfsc/releases/download//x.pdf",
    "/aimesy/mfa-data/releases/download/t/x.pdf", "/aimesy/sfsc-ops/releases/download/t/x.pdf",
  ]) assert.equal(route(bad), null, `${bad} must be refused`);

  const { res, sent } = await gateway(`${TAGGED}?x=1`, { headers: { Origin: SITE, Range: "bytes=0-9" } });
  assert.equal(res.status, 200);
  assert.equal(sent[0].url, `${BASE}${TAGGED}`);
  assert.deepEqual([...sent[0].headers.keys()], ["range"]);
}

// The internal name -> id map walks every page of the release's assets with the token, for listed repositories only.
// OCR release assets use the same origin gate and private upstream fetch,
// limited to established sidecar/shard names under OCR release tags.
{
  const jsonName = `${"a".repeat(64)}.json`;
  const shardName = "ocr-text-00.ndjson";
  for (const repo of RELEASE_REPOS) {
    for (const name of [jsonName, shardName]) {
      const path = `/${repo}/releases/download/ocr-2026-07-04/${name}`;
      assert.deepEqual(route(path), { kind: "asset", repo: REPO, tag: "ocr-2026-07-04", name });
      assert.equal((await gateway(path)).res.status, 403, "OCR requires an approved viewer origin");
      const allowed = await gateway(path, { headers: { Origin: SITE } });
      assert.equal(allowed.res.status, 200);
      assert.equal(allowed.res.headers.get("Access-Control-Allow-Origin"), SITE);
      assert.equal((await gateway(path, { headers: { Origin: HOME } })).res.status, 403);
      const { res, calls } = await release(path, {
        e: { DATA_TOKEN: "t0ken" },
        lookup: async () => ({ [name]: 42 }),
        upstream: (url) => url.includes("api.github.com")
          ? new Response(null, { status: 302, headers: { Location: "https://release-assets.githubusercontent.com/signed-ocr?sig=test" } })
          : new Response(name.endsWith(".json") ? '{"text":"OCR"}' : '{"text":"OCR"}\n'),
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("Content-Type"), name.endsWith(".json") ? "application/json" : "application/x-ndjson");
      assert.equal(res.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
      assert.equal(res.headers.get("Cache-Control"), "public, max-age=86400", "an OCR filename identifies its PDF, not immutable OCR payload bytes");
      assert.equal(calls[0].init.headers.Authorization, "Bearer t0ken");
      assert.equal("Authorization" in calls[1].init.headers, false, "OCR asset redirects must strip the token too");
    }
  }
  for (const bad of [
    `/aimesy/sfsc/releases/download/docs-1/${jsonName}`,
    "/aimesy/sfsc/releases/download/ocr-test/settings.json",
    "/aimesy/sfsc/releases/download/ocr-test/ocr-text-zz.ndjson",
    "/aimesy/sfsc/releases/download/ocr-test/ocr-text-000.ndjson",
    "/aimesy/sfsc/releases/download/ocr-test/ocr-text-00.json",
    "/aimesy/sfsc/releases/download/ocr-test/ocr-text-00.ndjson.gz",
    "/aimesy/sfsc/releases/download/ocr-test/%6fcr-text-00.ndjson",
    "/aimesy/other/releases/download/ocr-test/ocr-text-00.ndjson",
    "/aimesy/sfsc/releases/download/ocr-../ocr-text-00.ndjson",
  ]) {
    assert.equal(route(bad), null, `${bad} must be refused`);
    const denied = await gateway(bad, { headers: { Origin: SITE } });
    assert.equal(denied.res.status, 404);
    assert.equal(denied.sent.length, 0);
  }
}

// The internal name -> id map walks every page of the release's assets with the token, for listed repositories only.
{
  const page = (n, from) => Array.from({ length: n }, (_, i) => ({ name: `f${from + i}.pdf`, id: 1000 + from + i }));
  const { res, calls } = await release("/_assets/aimesy/sfsc/docs-2026-08-08", {
    e: { DATA_TOKEN: "t0ken" },
    upstream: (url) => {
      if (url.endsWith("/repos/aimesy/sfsc-data/releases/tags/docs-2026-08-08")) return Response.json({ id: 77 });
      if (url.includes("/repos/aimesy/sfsc-data/releases/77/assets?per_page=100&page=1")) return Response.json(page(100, 0));
      if (url.includes("/repos/aimesy/sfsc-data/releases/77/assets?per_page=100&page=2")) return Response.json(page(3, 100));
      return new Response("unexpected", { status: 500 });
    },
  });
  assert.equal(res.status, 200);
  const ids = await res.json();
  assert.equal(Object.keys(ids).length, 103);
  assert.equal(ids["f102.pdf"], 1102);
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=86400");
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.init.headers.Authorization === "Bearer t0ken"));

  const other = await release("/_assets/aimesy/mfa-data/pdf-napa-001");
  assert.equal(other.res.status, 404);
  assert.equal(other.calls.length, 0);
  const none = await release("/_assets/aimesy/sfsc-data/docs-nowhere", { upstream: () => new Response("{}", { status: 404 }) });
  assert.equal(none.res.status, 404);
  assert.equal(none.res.headers.get("Cache-Control"), "no-store");
  const failed = await release("/_assets/aimesy/sfsc-data/docs-2026-09-28", { upstream: () => new Response("{}", { status: 403 }) });
  assert.equal(failed.res.status, 502);
}

// An asset: the API with the token, then the signed URL without it.
{
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === "https://api.github.com/repos/aimesy/sfsc-data/releases/assets/4242") {
      return new Response(null, { status: 302, headers: { Location: "https://release-assets.githubusercontent.com/github-production-release-asset/1/x?sig=abc" } });
    }
    return new Response("%PDF-1.7", { status: 200, headers: { "Content-Length": "8", "Content-Type": "application/octet-stream", ETag: '"e1"' } });
  };
  const looked = [];
  const lookup = async (repo, tag, fresh) => { looked.push([repo, tag, fresh]); return repo === "aimesy/sfsc-data" && tag === "docs-2026-08-08" ? { [NAME]: 4242 } : null; };
  const res = await handleRelease(new Request(`${BASE}${TAGGED}`), { DATA_TOKEN: "t0ken" }, fetchImpl, lookup);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "%PDF-1.7");
  assert.deepEqual(looked, [["aimesy/sfsc-data", "docs-2026-08-08", false]], "a name in the cached map needs no second lookup");
  assert.equal(calls[0].init.headers.Authorization, "Bearer t0ken");
  assert.equal(calls[0].init.redirect, "manual");
  assert.equal("Authorization" in calls[1].init.headers, false, "the token never follows the redirect");
  assert.equal(res.headers.get("Content-Type"), "application/pdf");
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=2592000", "a content-addressed asset is kept 30 days");
  assert.equal(res.headers.get("Content-Security-Policy"), null, "PDFs open in the browser's viewer");

  const named = await handleRelease(new Request(`${BASE}/aimesy/sfsc/releases/download/criminal-statute-originals-2026-06-22/73Vol1_Chapters.pdf`), {}, fetchImpl, async () => ({ "73Vol1_Chapters.pdf": 4242 }));
  assert.equal(named.headers.get("Cache-Control"), "public, max-age=86400", "any other name is kept a day");

  // A name missing from the cached map is looked up once more under the ten minute key.
  const asked = [];
  const late = await handleRelease(new Request(`${BASE}${TAGGED}`), {}, fetchImpl, async (repo, tag, fresh) => { asked.push(fresh); return fresh ? { [NAME]: 4242 } : { "older.pdf": 1 }; });
  assert.equal(late.status, 200);
  assert.deepEqual(asked, [false, true]);
  const absent = [];
  const gone = await handleRelease(new Request(`${BASE}${TAGGED}`), {}, fetchImpl, async (repo, tag, fresh) => { absent.push(fresh); return { "older.pdf": 1 }; });
  assert.equal(gone.status, 404);
  assert.deepEqual(absent, [false, true]);

  assert.equal((await handleRelease(new Request(`${BASE}/aimesy/sfsc/releases/download/docs-2026-08-08/other.pdf`), {}, fetchImpl, async () => ({ [NAME]: 4242 }))).status, 404);
  assert.equal((await handleRelease(new Request(`${BASE}${TAGGED}`), {}, fetchImpl, async () => null)).status, 404);
  const noMap = await handleRelease(new Request(`${BASE}${TAGGED}`), {}, fetchImpl, async () => undefined);
  assert.equal(noMap.status, 502);
  assert.equal(noMap.headers.get("Cache-Control"), "no-store");
  const elsewhere = await handleRelease(new Request(`${BASE}${TAGGED}`), {}, async () => new Response(null, { status: 302, headers: { Location: "https://evil.example/x.pdf" } }), async () => ({ [NAME]: 1 }));
  assert.equal(elsewhere.status, 502);
}

// wrangler.toml: the site is the only allowed origin, the custom domain, and the gateway stays uncached.
{
  const toml = readFileSync(new URL("../worker/wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /^name = "sfsc-data"$/m);
  assert.match(toml, /^ALLOWED_ORIGINS = "https:\/\/sfsc\.amyc\.us"$/m);
  assert.match(toml, /^HOME_ORIGINS = "https:\/\/amyc\.us"$/m);
  assert.match(toml, /pattern = "sfsc-data\.amyc\.us", custom_domain = true/);
  assert.match(toml, /\[exports\.default\.cache\]\s+enabled = false/);
  assert.match(toml, /\[exports\.Release\.cache\]\s+enabled = true/);
  assert.match(toml, /period = 60/, "RETRY_AFTER_SECONDS assumes a 60 second period");
}

// Documents: dockets (by case number), each document's PDF and OCR text (by
// its SHA-256), other release PDFs and bulk OCR text shards; everything else
// is an index file.
{
  const sha = "a".repeat(64);
  assert.equal(documentKey(route("/master/archive/cases/CGC/24/CGC24617294.json")), "case:CGC24617294");
  assert.equal(documentKey(route("/master/archive/cases/CGC24617294.json")), "case:CGC24617294", "shard and flat paths are one docket");
  assert.equal(documentKey(route(`/aimesy/sfsc/releases/download/docs-2026-08-08/${sha}.pdf`)), `doc:${sha}`);
  assert.equal(documentKey(route(`/master/data/ocr/${sha}.json`)), `doc:${sha}`, "a document's OCR text is the same document");
  assert.equal(documentKey(route(`/master/data/ocr-curated/${sha}.json`)), `doc:${sha}`);
  for (const index of ["/master/archive/case-directory/manifest.json", "/master/data/manifest.json", "/master/archive/ocr-index.json", "/ref", "/master/LIVE.md"]) {
    assert.equal(documentKey(route(index)), null, `${index} is an index file`);
  }
  assert.deepEqual(route("/master/LIVE.md"), { kind: "file", ref: "master", path: "LIVE.md" });
  assert.deepEqual(OPEN_PATHS, ["/master/archive/case-directory/manifest.json", "/master/LIVE.md"]);
}

// The browser check and the document limits (worker/gate.js), through this gateway.
await checkGate({
  handle: (path, { method = "GET", headers = {}, body, env: e, counters, fetchImpl, now, log = () => {} }) =>
    handleGateway(new Request(`${BASE}${path}`, { method, headers, body }), e, {
      release: async () => new Response("{}", { headers: { "Content-Type": "application/json" } }),
      counters, fetchImpl, now, log,
    }),
  env: (extra = {}) => env({ SESSION_KEY: "test-session-key", TURNSTILE_SECRET_KEY: "test-turnstile-secret", ...extra }),
  site: SITE,
  document: (i) => `/master/archive/cases/CGC/24/CGC24${String(i).padStart(6, "0")}.json`,
  slices: false,
  index: "/master/archive/cases-index.ndjson",
  open: "/master/archive/case-directory/manifest.json",
  cookiePrefix: "sfscdata",
  sessionHeader: "X-SFSC-Data-Session",
});

console.log("data worker tests passed");
