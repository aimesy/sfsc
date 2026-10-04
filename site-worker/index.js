// The sfsc site Worker: serves the slim site built by .github/workflows/pages.yml
// (_site) as static assets on sfsc.amyc.us (README "Hosting").
//
// All paths run this code first (wrangler.toml run_worker_first), so escaped
// data aliases cannot reach the asset handler without the same gate as the
// sfsc-data Worker. Ordinary viewer code and styles remain static assets.
// Before any data file
// is served: the caller must be the site itself (Origin, Sec-Fetch-Site or
// Referer), each IP address is rate limited, and every answer is noindex.
// The amyc.us home page may also read HOME_PATHS, with CORS. robots.txt is
// the site-wide policy shared with amyc.us (robots.txt in the repository root), a
// plain static asset.
//
// Workers static assets refuse files over 25 MiB, so the build stores each
// larger data file gzipped as <path>.gz (scripts/prepare_worker_assets.mjs);
// a request for <path> is answered from <path>.gz with Content-Encoding: gzip.
//
// The same browser check and document limits as the data Workers apply to
// every data path (gate.js, the file every data Worker carries; TURNSTILE-
// SPEC.md): the viewer passes Turnstile and posts the token to /session
// (wrangler.toml run_worker_first), and each case's docket counts as a
// document. This file keeps no Workers-only imports, so
// scripts/test_site_worker.mjs can run it under Node with a stub ASSETS
// binding; worker.js, the Worker's main module, adds the DailyQuota class.

import { addressKey, chargeDocument, checkSessionAccess, durableCounters, hasSession, readSession, startSession } from "./gate.js";
import { TENTATIVE_INTERNAL, TENTATIVE_RECORD, tentativeRecordKey, serveTentativeRecord } from "./tentative-record.js";

// Data routes gated below; run_worker_first=true also checks escaped aliases.
export const GATED_PATHS = ["/data/*", "/archive/*", "/judges.json"];
export const GATED = /^\/(?:data|archive)\/|^\/judges\.json$/;
// OCR remains in GitHub. Never serve an older uploaded copy from this host.
export const OCR_PATH = /^\/(?:data|archive)\/ocr(?:[-/.]|$)/;
export const BULK_PATH = /^\/data\/(?:tentatives-[^/]+\.parquet|(?:cases|parties|attorneys|calendar|payments|financials|representation|estate(?:_roles|_events)?|judgments)\.parquet)(?:\.gz)?$|^\/data\/judgments\/(?:shards|record-ranges)(?:\/|$)/;
// What the home page (HOME_ORIGINS in wrangler.toml) reads: two data files and
// the live counts table, which is public and needs the Worker only for CORS.
export const HOME_PATHS = ["/data/manifest.json", "/data/case-table-stats.json", "/LIVE.md"];
// What gate.js needs from this Worker. Its cookies are sfsc_session and
// sfsc_browser on sfsc.amyc.us; the data Worker keeps its own (sfscdata_*).
export const GATE = {
  cookiePrefix: "sfsc",
  sessionHeader: "X-SFSC-Session",
  viewer: "https://sfsc.amyc.us",
};
// Open summary files skip the session check (they still need an allowed
// caller and pass the flood guard). Only aggregate files are open: what the
// amyc.us home page reads, and facets that hold only labels and counts by
// judge, courtroom, status and outcome, plus the profile metrics manifest
// (shard names and counts). Each was walked key by key on October 4, 2026.
// Anything with records about a named or identifiable person needs a session,
// even when IDs are hashed: the attorney rankings and their topic files, the
// profile metrics shards (judges, attorneys, litigants), /judges.json (the
// roster, with pro tem attorneys), and the case and clerk category files,
// whose labels can name a party, a trust or a trustee. Exact paths only,
// never a prefix or a pattern. Only HOME_PATHS get CORS for the home page.
export const OPEN_PATHS = [
  ...HOME_PATHS,
  "/data/judge-facet.json",
  "/data/location-facet.json",
  "/data/status-facet.json",
  "/data/outcome-facet.json",
  "/data/profile-metrics-manifest.json",
];
export function isOpenPath(pathname) {
  return OPEN_PATHS.includes(pathname);
}
// Documents count toward the limits in gate.js: each case's docket,
// archive/cases/**/<CASE>.json, and each case's parties and counsel file,
// data/case-representation/<PREFIX>/<CASE>.json, one key per case. Every
// other data file (manifests, facets, profiles, parquet tables, judges.json)
// is an index file and never counts.
export function documentKey(pathname) {
  const tentative = tentativeRecordKey(pathname);
  if (tentative) return tentative;
  const m = /^\/archive\/cases\/(?:[A-Za-z0-9._-]+\/)*([A-Za-z0-9._-]+)\.json$/.exec(pathname)
    || /^\/data\/case-representation\/[A-Za-z0-9._-]+\/([A-Za-z0-9._-]+)\.json$/.exec(pathname);
  return m ? `case:${m[1].toUpperCase()}` : null;
}
const RETRY_AFTER_SECONDS = "60"; // the period of the RATE_LIMITER binding in wrangler.toml
const NO_STORE = "no-store";
const REVALIDATE = "public, max-age=0, must-revalidate";

const CONTENT_TYPES = {
  json: "application/json",
  ndjson: "application/x-ndjson",
  csv: "text/csv; charset=utf-8",
  parquet: "application/vnd.apache.parquet",
  md: "text/plain; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};

export function isGated(pathname) {
  return GATED.test(pathname);
}

function list(value) {
  return String(value || "").split(/[\s,]+/).filter(Boolean);
}

export function allowedOrigins(env) {
  return list(env?.ALLOWED_ORIGINS);
}

// The calling page's origin, or null unless it is listed. A cross-origin
// fetch() sends Origin. A same-origin GET sends no Origin, but the browser
// marks it Sec-Fetch-Site: same-origin (page script cannot set that header),
// and it usually sends Referer as well.
export function siteCaller(request, origins) {
  const origin = request.headers.get("Origin");
  if (origin !== null) return origins.includes(origin) ? origin : null;
  if (request.headers.get("Sec-Fetch-Site") === "same-origin") {
    const self = new URL(request.url).origin;
    return origins.includes(self) ? self : null;
  }
  const referer = request.headers.get("Referer");
  if (!referer) return null;
  try {
    const o = new URL(referer).origin;
    return origins.includes(o) ? o : null;
  } catch {
    return null;
  }
}

// The home page's origin when it asks, by fetch(), for one of HOME_PATHS.
function homeCaller(request, env, pathname) {
  const origin = request.headers.get("Origin");
  return origin && HOME_PATHS.includes(pathname) && list(env?.HOME_ORIGINS).includes(origin) ? origin : null;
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

function contentType(path) {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1].toLowerCase();
  return CONTENT_TYPES[ext] || "application/octet-stream";
}

// Headers on every data answer. `home` is the home page's origin, if it asked.
function decorate(headers, home) {
  headers.set("X-Robots-Tag", "noindex");
  headers.set("X-Content-Type-Options", "nosniff");
  // Other sites cannot embed the data with a no-cors request either.
  headers.set("Cross-Origin-Resource-Policy", home ? "same-site" : "same-origin");
  if (home) headers.set("Access-Control-Allow-Origin", home);
  addVary(headers, "Origin");
  return headers;
}

function addVary(headers, name) {
  const vary = headers.get("Vary");
  if (!vary) headers.set("Vary", name);
  else if (!vary.split(",").some((v) => v.trim().toLowerCase() === name.toLowerCase())) headers.set("Vary", `${vary}, ${name}`);
}

function withHeaders(res, home) {
  const out = new Response(res.body, res);
  decorate(out.headers, home);
  return out;
}

// A data file, or failing that its gzipped copy from the build.
async function dataAsset(request, env, url, home) {
  const res = await env.ASSETS.fetch(request);
  if (res.status !== 404) return withHeaders(res, home);

  const headers = {};
  const inm = request.headers.get("If-None-Match");
  if (inm) headers["If-None-Match"] = inm;
  // No Range: a range of the compressed bytes is not a range of the file.
  const gz = await env.ASSETS.fetch(new Request(new URL(`${url.pathname}.gz`, url.origin), { method: request.method, headers }));
  if (gz.status === 404) return withHeaders(res, home);
  if (gz.status !== 200 && gz.status !== 304) return withHeaders(gz, home);
  const out = decorate(new Headers({
    "Content-Type": contentType(url.pathname),
    "Cache-Control": gz.headers.get("Cache-Control") || REVALIDATE,
    Vary: "Accept-Encoding",
  }), home);
  const etag = gz.headers.get("ETag");
  if (etag) out.set("ETag", etag);
  if (gz.status === 304) return new Response(null, { status: 304, headers: out });
  out.set("Content-Encoding", "gzip");
  // encodeBody "manual" sends the stored gzip bytes as they are; every browser
  // accepts gzip, and Cloudflare decompresses for a client that does not.
  return new Response(request.method === "HEAD" ? null : gz.body, { status: 200, headers: out, encodeBody: "manual" });
}

// `counters` answers the DailyQuota objects for a browser and an address
// (gate.js durableCounters in the default export; memoryCounters in the
// tests). `log` gets one line for each data request (Workers Logs): its
// path kind, session state and limit outcome, never an address.
export async function handleSite(request, env, { counters, fetchImpl = fetch, now = Date.now(), log = (line) => console.log(line) } = {}) {
  const url = new URL(request.url);
  const method = request.method;
  // Static assets normalize escaped paths. Reject data aliases before they
  // can bypass the exact public routes or expose a private text asset.
  let decoded = url.pathname;
  const canonicalSlashes = decoded.replace(/\\/g, "/").replace(/\/+/g, "/");
  if (canonicalSlashes !== decoded && isGated(canonicalSlashes)) return plain(404, "Not Found\n");
  try {
    for (let depth = 0; depth < 4; depth++) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      const normalized = next.replace(/\\/g, "/").replace(/\/+/g, "/");
      if (isGated(normalized) || isGated(url.pathname)) return plain(404, "Not Found\n");
      decoded = next;
    }
  } catch { return plain(404, "Not Found\n"); }
  const record = (fields) => log(JSON.stringify(fields));
  const cfg = { ...GATE, origins: allowedOrigins(env) };

  // POST /session from the site itself: a Turnstile token for a session.
  if (url.pathname === "/session") {
    if (!siteCaller(request, allowedOrigins(env))) return plain(403, "Forbidden\n");
    if (method !== "POST") return plain(405, "Method not allowed\n", { Allow: "POST" });
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const address = addressKey(ip);
    if (env.RATE_LIMITER) {
      const { success } = await env.RATE_LIMITER.limit({ key: address });
      if (!success) return plain(429, "Too many requests. Retry in 60 seconds.\n", { "Retry-After": RETRY_AFTER_SECONDS });
    }
    return startSession(request, env, { ip, address, cors: {}, cfg, counters, fetchImpl, now, log: record });
  }

  if (!isGated(url.pathname)) {
    // The live counts table is public; the home page gets it with CORS.
    if (url.pathname === "/LIVE.md") {
      const home = homeCaller(request, env, url.pathname);
      const res = await env.ASSETS.fetch(request);
      const out = new Response(res.body, res);
      if (home) out.headers.set("Access-Control-Allow-Origin", home);
      addVary(out.headers, "Origin");
      return out;
    }
    // Anything else that reaches the Worker matched no static asset.
    return env.ASSETS.fetch(request);
  }

  const home = homeCaller(request, env, url.pathname);
  if (!home && !siteCaller(request, allowedOrigins(env))) return plain(403, "Forbidden\n");
  if (OCR_PATH.test(url.pathname)) return plain(404, "Not Found\n");
  if (TENTATIVE_INTERNAL.test(url.pathname) || BULK_PATH.test(url.pathname)) return plain(404, "Not Found\n");
  if (method !== "GET" && method !== "HEAD") return plain(405, "Method not allowed\n", { Allow: "GET, HEAD" });

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const address = addressKey(ip);
  if (env.RATE_LIMITER) {
    const { success } = await env.RATE_LIMITER.limit({ key: address });
    if (!success) {
      return plain(429, "Too many requests. Retry in 60 seconds.\n", {
        "Retry-After": RETRY_AFTER_SECONDS,
        ...(home ? { "Access-Control-Allow-Origin": home, Vary: "Origin" } : {}),
      });
    }
  }

  // The browser check and the document limits (gate.js).
  const cors = home ? { "Access-Control-Allow-Origin": home, Vary: "Origin" } : {};
  const open = isOpenPath(url.pathname);
  const docKey = open ? null : documentKey(url.pathname);
  const session = await readSession(request, env, address, now, cfg);
  if (!open && !hasSession(session) && env.REQUIRE_SESSION === "true") {
    record({ kind: "site", document: Boolean(docKey), session: session.state, outcome: "no session" });
    return plain(401, `Open the viewer at ${GATE.viewer}; it checks your browser first.\n`, { ...cors, [GATE.sessionHeader]: session.state });
  }
  if (!open) {
    const refused = await checkSessionAccess(env, {session, cors, cfg, counters, now});
    if (refused) return refused;
  }
  const res = TENTATIVE_RECORD.test(url.pathname)
    ? withHeaders(await serveTentativeRecord(request, env.ASSETS), home)
    : await dataAsset(request, env, url, home);
  let outcome = open ? "open" : "index";
  // A docket the build does not hold is a 404 and never counts.
  if (docKey && counters && res.status !== 404) {
    const charged = await chargeDocument(env, { session, address, key: docKey, cors, cfg, counters, now });
    outcome = charged.outcome;
    if (charged.refusal) {
      record({ kind: "site", document: true, session: session.state, outcome });
      return charged.refusal;
    }
  }
  record({ kind: "site", document: Boolean(docKey), session: session.state, outcome });
  res.headers.set(GATE.sessionHeader, session.state);
  if (!open) res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export default {
  fetch(request, env) {
    return handleSite(request, env, { counters: env.DAILY_QUOTA ? durableCounters(env.DAILY_QUOTA) : null });
  },
};
