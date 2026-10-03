// The sfsc site Worker: serves the slim site built by .github/workflows/pages.yml
// (_site) as static assets on sfsc.amyc.us (README "Hosting").
//
// The viewer's own files (index.html, assets/) are plain static assets and
// never run this code. Every data path (wrangler.toml run_worker_first) runs it
// first, so the same gate as the sfsc-data Worker applies before any data file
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
// Kept free of Workers-only imports so scripts/test_site_worker.mjs can run it
// under Node with a stub ASSETS binding.

// Must match run_worker_first in wrangler.toml (scripts/test_site_worker.mjs checks).
export const GATED_PATHS = ["/data/*", "/archive/*", "/judges.json"];
export const GATED = /^\/(?:data|archive)\/|^\/judges\.json$/;
// OCR remains in GitHub. Never serve an older uploaded copy from this host.
export const OCR_PATH = /^\/(?:data|archive)\/ocr(?:[-/.]|$)/;
// What the home page (HOME_ORIGINS in wrangler.toml) reads: two data files and
// the live counts table, which is public and needs the Worker only for CORS.
export const HOME_PATHS = ["/data/manifest.json", "/data/case-table-stats.json", "/LIVE.md"];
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

export async function handleSite(request, env) {
  const url = new URL(request.url);
  const method = request.method;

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
  if (method !== "GET" && method !== "HEAD") return plain(405, "Method not allowed\n", { Allow: "GET, HEAD" });

  if (env.RATE_LIMITER) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.RATE_LIMITER.limit({ key: ip });
    if (!success) {
      return plain(429, "Too many requests. Retry in 60 seconds.\n", {
        "Retry-After": RETRY_AFTER_SECONDS,
        ...(home ? { "Access-Control-Allow-Origin": home, Vary: "Origin" } : {}),
      });
    }
  }

  return dataAsset(request, env, url, home);
}

export default {
  fetch(request, env) {
    return handleSite(request, env);
  },
};
