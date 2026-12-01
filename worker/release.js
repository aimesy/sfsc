// Logic for the sfsc-data Worker, kept free of Workers-only imports so
// scripts/test_data_worker.mjs can run it under Node. index.js wires it up.
// Adapted from the mfa-data Worker in aimesy/mfa; gate.js (the same file in
// every data Worker) holds the browser check and the document limits.
//
// The data repository aimesy/sfsc-data is private, and so are this
// repository's document releases. The viewer reads both through this Worker at
// https://sfsc-data.amyc.us/, whose URLs mirror GitHub's:
//   /<ref>/<path>                                    a file in aimesy/sfsc-data (raw.githubusercontent.com)
//   /aimesy/<repo>/releases/download/<tag>/<name>    a document PDF or individual OCR JSON release asset
//   /history/<path>                                  the last 20 commits that changed one case JSON
//   /ref                                             the commit at master
//   /session                                         POST a Turnstile token; answers with a session cookie
//
// Two entrypoints:
//   gateway (default export, never cached): CORS preflight, the origin check,
//     the flood guard for each address, the session check and the document
//     limits (gate.js), then a clean request to the Release entrypoint.
//   release (the Release entrypoint, cached by Workers Caching): fetches the
//     file from GitHub with the read-only token and returns it with fresh headers.
// The cache sits in front of each entrypoint, so the gateway must stay
// uncached or a cache hit would skip the origin check and the rate limit.

import { archivedDocketCaseNumber, privateCaseStatusReviewSource, readCaseStatusReview } from "./case-status-review.js";
import { addressKey, chargeDocument, checkSessionAccess, hasSession, readSession, startSession } from "./gate.js";
import { checkViewerCrawl, viewerCrawlEnabled } from "./viewer-crawl.js";
import { privateJudgmentSource, serveJudgmentRecord } from "./judgment-record.js";
import { privateOcrSource, serveOcrRecord } from "./ocr-record.js";

export const REPO = "aimesy/sfsc-data";
export const BRANCH = "master";
// Repositories whose release assets the viewer links (a document without a
// release_repo is in aimesy/sfsc). check_viewer_static.mjs keeps the viewer's
// list equal to this one.
export const RELEASE_REPOS = ["aimesy/sfsc-data", "aimesy/sfsc"];
// Files the viewer reads from aimesy/sfsc-data: case JSON, the case directory,
// browse indexes, document objects, and selected source records.
export const DATA_PATH = /^archive\/(?:cases\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.json|case-directory\/[A-Za-z0-9._\/-]+\.(?:json|ndjson)|(?:cases|document)-index\.ndjson|(?:documents|objects)\/[A-Za-z0-9._\/-]+\.pdf)$|^data\/ocr(?:-curated)?\/[0-9a-f]{64}\.json$/;
const SUMMARY_FILES = new Set("manifest.json attorney-practice-rankings.json judgment-rankings.json case-table-stats.json case-category-statistics.json clerk-categories.json clerk-category-cases.json judge-cases.json judge-facet.json judgment-coverage-by-case-type-year.json litigants.json location-cases.json location-facet.json outcome-cases.json outcome-facet.json profile-metrics-manifest.json profile-metrics.json status-cases.json status-facet.json vexatious-cases.json vexatious-facet.json".split(" "));
function summaryPath(path) {
  return path.startsWith("data/") && (SUMMARY_FILES.has(path.slice(5))
    || /^data\/(?:entity-profiles-|profile-metrics-)[A-Za-z0-9._-]+\.json$/.test(path)
    || /^data\/(?:judgment-rankings|attorney-practice-rankings|profile-metrics|litigants|case-representation)\/[A-Za-z0-9._\/-]+\.json$/.test(path)
    || path === "data/judgments/manifest.json");
}
// Only SHA-named OCR JSON sidecars may be requested as release assets.
// NDJSON shards are private inputs to the individual OCR record handler.
export const ASSET_PATH = /^(aimesy\/(?:sfsc-data|sfsc))\/releases\/download\/([A-Za-z0-9._-]{1,100})\/([A-Za-z0-9._-]{1,200}\.(?:pdf|json|ndjson))$/;
const OCR_ASSET_NAME = /^[0-9a-f]{64}\.json$/;
const OCR_RELEASE_TAG = /^ocr-[A-Za-z0-9._-]{1,96}$/;
// Version history: only for case JSON.
export const HISTORY_PATH = /^history\/(archive\/cases\/[A-Za-z0-9._\/-]+\.json)$/;
// What the amyc.us home page (HOME_ORIGINS in wrangler.toml) may read.
export const HOME_PATHS = ["/master/archive/case-directory/manifest.json"];
const SHA = /^[0-9a-f]{40}$/;
const TAG = /^[A-Za-z0-9._-]{1,100}$/;
const USER_AGENT = "sfsc-data-worker (+https://sfsc.amyc.us/)";
const RETRY_AFTER_SECONDS = "60"; // the period of the RATE_LIMITER binding in wrangler.toml

// GitHub's REST limit (5,000 requests an hour, shared by every token on the account)
// is the scarce resource, so everything is cached as long as it can be.
const IMMUTABLE = "public, max-age=31536000, immutable";
// A file at master: new data shows up within five minutes.
const MASTER = "public, max-age=300";
const REF = "public, max-age=60";
// A document asset is named by the SHA-256 of its bytes, so its content
// cannot change; any other name could be replaced, so it is kept a day.
// OCR JSON uses the original PDF's SHA as its name, not the JSON payload's
// digest, so it retains the ordinary one-day release cache below.
const CONTENT_ADDRESSED = /^[0-9a-f]{64}\.pdf$/;
const ASSET_BY_HASH = "public, max-age=2592000";
const ASSET = "public, max-age=86400";
// The name to asset id map of one release, looked up on each asset miss. A
// name missing from it is looked up again under a key that changes every ten
// minutes (index.js), so a new asset appears within ten minutes.
const ASSET_MAP = "public, max-age=86400";
const HISTORY = "public, max-age=3600";
const API_VERSION = "2022-11-28";
const NO_STORE = "no-store";

const CONTENT_TYPES = {
  pdf: "application/pdf",
  json: "application/json",
  ndjson: "application/x-ndjson",
  csv: "text/csv; charset=utf-8",
  parquet: "application/vnd.apache.parquet",
  md: "text/plain; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};

const ROBOTS = "User-agent: *\nDisallow: /\n";

// What gate.js needs from this Worker. REQUIRE_SESSION "true" refuses data
// requests without a session from the Turnstile check; otherwise the state
// is only reported in X-SFSC-Data-Session. The site Worker on sfsc.amyc.us
// keeps its own sessions under the prefix "sfsc".
export const GATE = {
  cookiePrefix: "sfscdata",
  sessionHeader: "X-SFSC-Data-Session",
  viewer: "https://sfsc.amyc.us",
};

// Open summary files: exact paths that skip the session check (they still
// need an allowed Origin and pass the flood guard). The amyc.us home page
// (aimesy/me assets/projects.js SFSC_CASE_DIRECTORY_MANIFEST_URL) reads the
// case directory manifest at master; LIVE.md is sfsc-data's own metrics table.
export const OPEN_PATHS = ["/master/archive/case-directory/manifest.json", "/master/LIVE.md"];

// Documents count toward the limits in gate.js:
//   each case's docket, archive/cases/**/<CASE>.json (the shard path and the
//     flat path name the same case, so the key is the case number);
//   each document: its PDF release asset (named by its SHA-256) and its OCR
//     text, whether the JSON sidecar under data/ocr/ or data/ocr-curated/ or
//     the OCR release asset (named by the PDF's SHA-256), all one key;
//   any other release PDF, one document;
//   each judgment case, sharing its case key with the docket and representation.
// Browse metadata and summary files never count. Full source tables and text
// shards are denied; private range indexes are reachable only inside Release.
const SHA256_NAME = /^([0-9a-f]{64})\.(?:pdf|json)$/;
export function documentKey(target) {
  if (target?.kind === "judgment" || target?.kind === "case_status_review") return `case:${target.caseNumber}`;
  if (target?.kind === "ocr") return `doc:${target.sha}`;
  if (target?.kind === "asset") {
    const named = SHA256_NAME.exec(target.name);
    return named ? `doc:${named[1]}` : `asset:${target.repo}/${target.tag}/${target.name}`;
  }
  if (target?.kind !== "file") return null;
  const docket = /^archive\/cases\/(?:[A-Za-z0-9._-]+\/)*([A-Za-z0-9._-]+)\.json$/.exec(target.path);
  if (docket) return `case:${docket[1].toUpperCase()}`;
  const representation = /^data\/case-representation\/[A-Za-z0-9._-]+\/([A-Za-z0-9._-]+)\.json$/.exec(target.path);
  if (representation) return `case:${representation[1].toUpperCase()}`;
  const ocr = /^data\/ocr(?:-curated)?\/([0-9a-f]{64})\.json$/.exec(target.path);
  if (ocr) return `doc:${ocr[1]}`;
  const pdf = /(?:^|\/)([0-9a-f]{64})\.pdf$/.exec(target.path);
  if (pdf) return `doc:${pdf[1]}`;
  if (target.path.endsWith(".pdf")) return `file:${target.path}`;
  return null;
}

// Which file a path names: { kind: "robots" | "ref" }, { kind: "file", ref, path },
// { kind: "asset", repo, tag, name }, { kind: "history", path }, or null for
// anything the viewer would never ask for.
export function route(pathname) {
  if (pathname === "/robots.txt") return { kind: "robots" };
  if (pathname === "/ref") return { kind: "ref" };
  if (pathname === "/session") return { kind: "session" };
  if (pathname.includes("..") || pathname.includes("//")) return null;
  const rest = pathname.slice(1);
  if (rest.startsWith("aimesy/") || rest.startsWith("releases/download/")) {
    const a = ASSET_PATH.exec(rest.startsWith("releases/download/") ? `${REPO}/${rest}` : rest);
    return a && RELEASE_REPOS.includes(a[1]) && (
      a[3].endsWith(".pdf") || (OCR_RELEASE_TAG.test(a[2]) && OCR_ASSET_NAME.test(a[3]))
    ) ? { kind: "asset", repo: REPO, tag: a[2], name: a[3] } : null;
  }
  if (rest.startsWith("history/")) {
    const h = HISTORY_PATH.exec(rest);
    return h ? { kind: "history", path: h[1] } : null;
  }
  const m = /^([^/]+)\/(.+)$/.exec(rest);
  if (!m) return null;
  const [, ref, path] = m;
  if (!(SHA.test(ref) || ref === BRANCH)) return null;
  const review = /^data\/case-status-reviews\/cases\/([A-Z0-9]{3,64})\.json$/.exec(path);
  if (review) return {kind: "case_status_review", ref, caseNumber: review[1]};
  const judgment = /^data\/judgments\/cases\/([A-Z0-9]{1,64})\.json$/.exec(path);
  if (judgment) return {kind: "judgment", ref, caseNumber: judgment[1]};
  const ocr = /^data\/ocr-records\/([0-9a-f]{64})\.json$/.exec(path);
  if (ocr) return {kind: "ocr", ref, sha: ocr[1]};
  if (path === "archive/ocr-index.json") return {kind: "file", ref, path: "archive/ocr-browse-index.json"};
  if (!DATA_PATH.test(path) && !summaryPath(path) && path !== "LIVE.md") return null;
  return { kind: "file", ref, path };
}

function list(value) {
  return String(value || "").split(/[\s,]+/).filter(Boolean);
}

export function allowedOrigins(env) {
  return list(env?.ALLOWED_ORIGINS);
}

// The calling page's origin: Origin when the browser sent one (every
// cross-origin fetch()), else the origin of Referer (a PDF opened in a new
// tab). Null unless listed.
export function callerOrigin(request, origins) {
  const origin = request.headers.get("Origin");
  if (origin !== null) return origins.includes(origin) ? origin : null;
  const referer = request.headers.get("Referer");
  if (!referer) return null;
  try {
    const o = new URL(referer).origin;
    return origins.includes(o) ? o : null;
  } catch {
    return null;
  }
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges, Retry-After, X-Check, X-Limit, X-SFSC-Data-Session, X-Trusted-Key",
  };
}

function addVary(headers, name) {
  const vary = headers.get("Vary");
  if (!vary) headers.set("Vary", name);
  else if (!vary.split(",").some((v) => v.trim().toLowerCase() === name.toLowerCase())) headers.set("Vary", `${vary}, ${name}`);
}

function plain(status, text, headers = {}) {
  return new Response(text, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": NO_STORE,
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      ...headers,
    },
  });
}

// Default export. `release(request)` calls the cached Release entrypoint
// (ctx.exports.Release.fetch in index.js; a stub in the tests); a bare
// function is taken as `release`. `counters` answers the DailyQuota objects
// for a browser and an address (gate.js durableCounters in index.js;
// memoryCounters in the tests). `log` gets one line for each data request
// (Workers Logs): its kind, session state and limit outcome, never an address.
export async function handleGateway(request, env, deps = {}) {
  const { release, counters, fetchImpl = fetch, now = Date.now(), log = (line) => console.log(line) } = typeof deps === "function" ? { release: deps } : deps;
  const url = new URL(request.url);
  const method = request.method;

  if (url.pathname === "/robots.txt" && (method === "GET" || method === "HEAD")) {
    return new Response(method === "HEAD" ? null : ROBOTS, {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400", "X-Robots-Tag": "noindex" },
    });
  }

  const origins = allowedOrigins(env);
  // The home page may read HOME_PATHS by fetch(), with Origin, and nothing else.
  const origin = callerOrigin(request, origins)
    || (HOME_PATHS.includes(url.pathname) && request.headers.get("Origin") !== null ? callerOrigin(request, list(env?.HOME_ORIGINS)) : null);

  if (method === "OPTIONS") {
    if (!origin) return plain(403, "Forbidden\n");
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(origin),
        "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Range, Accept",
        "Access-Control-Max-Age": "86400",
        "Vary": "Origin",
        "X-Robots-Tag": "noindex",
      },
    });
  }

  if (!origin) return plain(403, "Forbidden\n");
  const target = route(url.pathname);
  const methods = target?.kind === "session" ? ["POST"] : ["GET", "HEAD"];
  if (!methods.includes(method)) {
    return plain(405, "Method not allowed\n", { ...corsHeaders(origin), Allow: [...methods, "OPTIONS"].join(", "), Vary: "Origin" });
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const address = addressKey(ip);
  if (env.RATE_LIMITER) {
    const { success } = await env.RATE_LIMITER.limit({ key: address });
    if (!success) {
      return plain(429, "Too many requests. Retry in 60 seconds.\n", {
        ...corsHeaders(origin),
        "Retry-After": RETRY_AFTER_SECONDS,
        Vary: "Origin",
      });
    }
  }

  if (!target || target.kind === "robots") return plain(404, "Not found\n", { ...corsHeaders(origin), Vary: "Origin" });

  // The browser check and the document limits (gate.js).
  const cors = { ...corsHeaders(origin), Vary: "Origin" };
  const cfg = { ...GATE, origins };
  const record = (fields) => log(JSON.stringify(fields));
  if (target.kind === "session") {
    return startSession(request, env, { ip, address, cors, cfg, counters, fetchImpl, now, log: record });
  }
  const open = OPEN_PATHS.includes(url.pathname);
  const docKey = open ? null : documentKey(target);
  const session = await readSession(request, env, address, now, cfg);
  const crawl = !open && viewerCrawlEnabled(env);
  if (crawl) {
    const refusal = await checkViewerCrawl(env, {
      namespace: env.VIEWER_CRAWL, address, key: docKey || `data:${target.kind}:${target.path || ""}`, session, cors, cfg, now,
    });
    if (refusal) {
      record({ kind: target.kind, document: Boolean(docKey), session: session.state, outcome: "rapid browsing" });
      return refusal;
    }
  } else if (!open && !hasSession(session) && env.REQUIRE_SESSION === "true") {
    record({ kind: target.kind, document: Boolean(docKey), session: session.state, outcome: "no session" });
    return plain(401, `Open the viewer at ${GATE.viewer}; it checks your browser first.\n`, { ...cors, [GATE.sessionHeader]: session.state });
  }
  if (!open && !crawl) {
    const refusal = await checkSessionAccess(env, {session, cors, cfg, counters, now});
    if (refusal) return refusal;
  }
  let outcome = open ? "open" : "index";
  if (!crawl && docKey && counters) {
    const charged = await chargeDocument(env, { session, address, key: docKey, cors, cfg, counters, now });
    outcome = charged.outcome;
    if (charged.refusal) {
      record({ kind: target.kind, document: true, session: session.state, outcome });
      return charged.refusal;
    }
  }
  record({ kind: target.kind, document: Boolean(docKey), session: session.state, outcome });

  // A fresh request from the path alone: no query string (the cache key is
  // path plus query) and no headers but Range (Authorization or cookies would
  // make the cache bypass).
  const headers = {};
  const range = request.headers.get("Range");
  if (range && target.kind !== "history" && target.kind !== "ref") headers.Range = range;
  const res = await release(new Request(new URL(url.pathname, url.origin), { method, headers }));

  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(corsHeaders(origin))) out.headers.set(k, v);
  addVary(out.headers, "Origin");
  out.headers.set("X-Robots-Tag", "noindex");
  out.headers.set(GATE.sessionHeader, session.state);
  if (!open) out.headers.set("Cache-Control", "private, no-store");
  return out;
}

function upstreamHeaders(env, extra = {}) {
  const headers = { "User-Agent": USER_AGENT, ...extra };
  // Absent only in local development without worker/.dev.vars.
  if (env?.DATA_TOKEN) headers.Authorization = `Bearer ${env.DATA_TOKEN}`;
  return headers;
}

function contentType(path) {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1].toLowerCase();
  return CONTENT_TYPES[ext] || "application/octet-stream";
}

// Turns GitHub's answer for one file into the Worker's: fresh headers only.
function fileResponse(res, path, cacheControl, method) {
  if (res.status === 404 || res.status === 410) return plain(404, "Not found\n");
  if (res.status === 416) {
    const cr = res.headers.get("Content-Range");
    return plain(416, "Range not satisfiable\n", cr ? { "Content-Range": cr } : {});
  }
  if (res.status !== 200 && res.status !== 206) return plain(502, `GitHub answered ${res.status}\n`);

  const type = contentType(path);
  const headers = new Headers({
    "Content-Type": type,
    "Cache-Control": cacheControl,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  });
  const etag = res.headers.get("ETag");
  if (etag) headers.set("ETag", etag);
  // The runtime decodes a gzip body, so the upstream length would be wrong.
  const length = res.headers.get("Content-Length");
  if (length && !res.headers.get("Content-Encoding")) headers.set("Content-Length", length);
  if (res.status === 206) {
    const cr = res.headers.get("Content-Range");
    if (cr) headers.set("Content-Range", cr);
  }
  if (type !== "application/pdf") headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  return new Response(method === "HEAD" ? null : res.body, { status: res.status, headers });
}

function json(status, body, cacheControl) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": cacheControl, "X-Content-Type-Options": "nosniff" },
  });
}

// Internal (never routed by the gateway): name -> asset id for one release,
// from the API, so an asset miss costs one cached lookup, not a page walk.
async function assetMap(repo, tag, env, fetchImpl) {
  if (repo === "aimesy/sfsc") repo = REPO;
  const headers = upstreamHeaders(env, { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION });
  try {
    const rel = await fetchImpl(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, { headers });
    if (rel.status === 404) return json(404, { error: "no such release" }, NO_STORE);
    if (!rel.ok) return json(502, { error: `GitHub answered ${rel.status}` }, NO_STORE);
    const { id } = await rel.json();
    const ids = {};
    // GitHub allows 1,000 assets per release.
    for (let page = 1; page <= 10; page++) {
      const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/${id}/assets?per_page=100&page=${page}`, { headers });
      if (!res.ok) return json(502, { error: `GitHub answered ${res.status}` }, NO_STORE);
      const assets = await res.json();
      for (const a of assets) ids[a.name] = a.id;
      if (assets.length < 100) break;
    }
    return json(200, ids, ASSET_MAP);
  } catch {
    return json(502, { error: "GitHub unreachable" }, NO_STORE);
  }
}

// GitHub hands an asset out through a short-lived signed URL on its own hosts.
function signedAssetUrl(location) {
  try {
    const u = new URL(location);
    return u.protocol === "https:" && !u.username && !u.password && !u.hash && (!u.port || u.port === "443")
      && /(^|\.)(githubusercontent\.com|github\.com)$/.test(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

async function lookupId(lookup, target, fresh) {
  let ids;
  try {
    ids = await lookup(target.repo, target.tag, fresh);
  } catch {
    ids = undefined;
  }
  if (ids === null) return { found: false };
  if (!ids) return { failed: true };
  return { found: true, id: Object.hasOwn(ids, target.name) ? ids[target.name] : null };
}

async function assetResponse(request, target, env, fetchImpl, lookup) {
  let found = await lookupId(lookup, target, false);
  // Not in the cached map: the release may have gained the asset since.
  if (found.found && !Number.isInteger(found.id)) found = await lookupId(lookup, target, true);
  if (found.failed) return plain(502, "Release asset list unavailable.\n");
  if (!found.found || !Number.isInteger(found.id)) return plain(404, "Not found\n");
  const id = found.id;

  const extra = {};
  const range = request.headers.get("Range");
  if (range) extra.Range = range;
  let res;
  try {
    res = await fetchImpl(`https://api.github.com/repos/${target.repo}/releases/assets/${id}`, {
      headers: upstreamHeaders(env, { Accept: "application/octet-stream", "X-GitHub-Api-Version": API_VERSION, ...extra }),
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      const signed = signedAssetUrl(res.headers.get("Location"));
      if (!signed) return plain(502, "Unexpected asset redirect.\n");
      // The signed URL carries its own authorization; the token must not follow it.
      res = await fetchImpl(signed, { method: request.method === "HEAD" ? "HEAD" : "GET", headers: { "User-Agent": USER_AGENT, ...extra } });
    }
  } catch {
    return plain(502, "GitHub unreachable.\n");
  }
  return fileResponse(res, target.name, CONTENT_ADDRESSED.test(target.name) ? ASSET_BY_HASH : ASSET, request.method);
}

// The commits that changed one case JSON, reduced to what the viewer's
// version history shows (no e-mail addresses, no links into the private repository).
async function historyResponse(target, env, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(
      `https://api.github.com/repos/${REPO}/commits?sha=${BRANCH}&path=${encodeURIComponent(target.path)}&per_page=20`,
      { headers: upstreamHeaders(env, { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION }) },
    );
  } catch {
    return plain(502, "GitHub unreachable.\n");
  }
  if (!res.ok) return plain(502, `GitHub answered ${res.status}\n`);
  let rows;
  try {
    rows = await res.json();
  } catch {
    return plain(502, "Unreadable history.\n");
  }
  if (!Array.isArray(rows)) return plain(502, "Unreadable history.\n");
  const person = (p) => ({ name: String(p?.name || ""), date: String(p?.date || "") });
  const out = rows.map((row) => ({
    sha: String(row?.sha || ""),
    commit: {
      message: String(row?.commit?.message || ""),
      author: person(row?.commit?.author),
      committer: person(row?.commit?.committer),
    },
  }));
  const body = json(200, out, HISTORY);
  body.headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  return body;
}

// Release entrypoint. Fetches one file, one release asset, one case history,
// or the commit at master from GitHub. `lookup(repo, tag, fresh)` answers a
// release's name -> id map (null if there is no such release); index.js routes
// it through the cached /_assets/<owner>/<repo>/<tag>, with a query that
// changes every ten minutes when `fresh`.
export async function handleRelease(request, env, fetchImpl = fetch, lookup = async () => undefined, loadPrivate) {
  const url = new URL(request.url);

  const privateSource = privateJudgmentSource(url.pathname) || privateOcrSource(url.pathname)
    || privateCaseStatusReviewSource(url.pathname);
  if (privateSource) {
    const headers = privateSource.range ? {Range: privateSource.range} : {};
    if (privateSource.kind === "asset") {
      return assetResponse(new Request(request.url, {headers}), {...privateSource, repo: REPO}, env, fetchImpl, lookup);
    }
    let response;
    try {
      response = await fetchImpl(`https://raw.githubusercontent.com/${REPO}/${privateSource.ref}/${privateSource.path}`, {headers: upstreamHeaders(env, headers)});
    } catch { return plain(502, "GitHub unreachable.\n"); }
    return fileResponse(response, privateSource.path, SHA.test(privateSource.ref) ? IMMUTABLE : MASTER, request.method);
  }

  const internal = /^\/_assets\/(aimesy\/[A-Za-z0-9._-]+)\/([^/]+)$/.exec(url.pathname);
  if (internal) {
    return RELEASE_REPOS.includes(internal[1]) && TAG.test(internal[2])
      ? assetMap(internal[1], internal[2], env, fetchImpl)
      : plain(404, "Not found\n");
  }

  const target = route(url.pathname);
  if (target?.kind === "session") return plain(404, "Not found\n");
  if (!target || target.kind === "robots") return plain(404, "Not found\n");
  const privateFetch = loadPrivate || ((req) => handleRelease(req, env, fetchImpl, lookup));
  if (target.kind === "judgment") return serveJudgmentRecord(request, target, privateFetch);
  if (target.kind === "ocr") return serveOcrRecord(request, target, privateFetch);
  if (target.kind === "case_status_review") {
    const review = await readCaseStatusReview(request, target.ref, target.caseNumber, privateFetch);
    if (!review || review.status !== "unknown") return plain(404, "Not found\n");
    const response = json(200, { case_number: target.caseNumber, review }, SHA.test(target.ref) ? IMMUTABLE : MASTER);
    return request.method === "HEAD" ? new Response(null, response) : response;
  }

  if (target.kind === "ref") {
    let res;
    try {
      res = await fetchImpl(`https://api.github.com/repos/${REPO}/commits/${BRANCH}`, {
        headers: upstreamHeaders(env, { Accept: "application/vnd.github.sha", "X-GitHub-Api-Version": API_VERSION }),
      });
    } catch {
      return plain(502, "GitHub unreachable.\n");
    }
    const sha = res.ok ? (await res.text()).trim() : "";
    if (!SHA.test(sha)) return plain(502, `GitHub answered ${res.status} for ${BRANCH}\n`);
    return new Response(sha, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": REF,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  }

  if (target.kind === "asset") return assetResponse(request, target, env, fetchImpl, lookup);
  if (target.kind === "history") return historyResponse(target, env, fetchImpl);

  const extra = {};
  const range = request.headers.get("Range");
  if (range) extra.Range = range;
  let res;
  try {
    res = await fetchImpl(`https://raw.githubusercontent.com/${REPO}/${target.ref}/${target.path}`, {
      method: request.method === "HEAD" ? "HEAD" : "GET",
      headers: upstreamHeaders(env, extra),
    });
  } catch {
    return plain(502, "GitHub unreachable.\n");
  }
  const caseNumber = archivedDocketCaseNumber(target.path);
  if (res.ok && !range && caseNumber && request.method === "GET") {
    const review = await readCaseStatusReview(request, target.ref, caseNumber, privateFetch);
    if (review) {
      try {
        const record = await res.clone().json();
        const actual = String(record.case_number || record.CASE_NUMBER || record.caseNum || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
        const unavailable = record.unavailable_reason || /^(?:unavailable|restricted|sealed|confidential|not_found)$/i.test(record.status || "");
        if (actual === caseNumber && (!unavailable || review.status === "unknown")) {
          res = new Response(JSON.stringify({ ...record, case_status_review: review }), {
            headers: { "Content-Type": "application/json" },
          });
        }
      } catch {
        // The archived response remains available if review data cannot be merged.
      }
    }
  }
  return fileResponse(res, target.path, SHA.test(target.ref) ? IMMUTABLE : MASTER, request.method);
}
