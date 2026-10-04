// visibility: non-public:private
const SHA = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const TAG = /^ocr-[A-Za-z0-9._-]{1,96}$/;
const NAME = /^ocr-text-[0-9a-f]{2}\.ndjson$/;

function error(status = 502, message = "OCR record unavailable.\n") {
  return new Response(message, {status, headers: {"Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store"}});
}
function validRange(position) {
  return position && [position.offset, position.length, position.source_bytes].every(Number.isSafeInteger)
    && position.offset >= 0 && position.length > 0 && position.offset + position.length <= position.source_bytes
    && SHA.test(position.record_sha256);
}
function validate(row, sha) {
  return row && row.sha256 === sha && typeof row.text === "string" && row.text.trim()
    && row.truncated !== true && (row.stored_char_count == null || row.stored_char_count === Array.from(row.text).length);
}
async function readRange(response, position, sha) {
  const end = position.offset + position.length - 1;
  if (response.status !== 206 || response.headers.get("Content-Range") !== `bytes ${position.offset}-${end}/${position.source_bytes}`) {
    await response.body?.cancel();
    throw new Error("OCR source range mismatch");
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== position.length) throw new Error("OCR byte count mismatch");
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(value => value.toString(16).padStart(2, "0")).join("");
  if (hash !== position.record_sha256) throw new Error("OCR record fingerprint mismatch");
  const row = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
  if (!validate(row, sha)) throw new Error("Invalid OCR record identity or complete text");
  return row;
}

export async function serveOcrRecord(request, target, loadPrivate) {
  const sha = target.sha;
  if (!SHA.test(sha)) return error(404, "Not found\n");
  const index = await loadPrivate(new Request(new URL(`/_private/${target.ref}/archive/ocr-record-metadata/${sha.slice(0, 2)}.json`, request.url)));
  if (!index.ok) return error(index.status === 404 ? 503 : 502, "OCR record index unavailable.\n");
  let payload;
  try { payload = await index.json(); } catch { return error(); }
  if (payload?.schema_version !== 1 || !payload.documents || typeof payload.documents !== "object") return error();
  const selected = Object.hasOwn(payload.documents, sha) ? payload.documents[sha] : null;
  if (!selected) return error(404, "OCR record not found\n");
  let row;
  if (selected.inline && validate(selected.inline, sha)) row = selected.inline;
  if (!row && validRange(selected.raw) && COMMIT.test(selected.raw.source_ref)
    && selected.raw.path === `archive/ocr-text-shards/${sha.slice(0, 2)}.ndjson`) {
    try {
      const source = await loadPrivate(new Request(new URL(`/_ocr-range/${selected.raw.source_ref}/${sha.slice(0, 2)}/${selected.raw.offset}/${selected.raw.length}`, request.url)));
      row = await readRange(source, selected.raw, sha);
    } catch { /* A preserved release can still supply the same complete record. */ }
  }
  if (!row && validRange(selected.release) && TAG.test(selected.release.tag) && NAME.test(selected.release.name)) {
    try {
      const position = selected.release;
      const source = await loadPrivate(new Request(new URL(`/_ocr-asset/${position.tag}/${position.name}/${position.offset}/${position.length}`, request.url)));
      row = await readRange(source, position, sha);
    } catch { return error(); }
  }
  if (!row) return error();
  const body = {...row, ...(selected.metadata?.ocr_pdf && !row.ocr_pdf ? {ocr_pdf: selected.metadata.ocr_pdf} : {})};
  const headers = {"Content-Type": "application/json", "Cache-Control": COMMIT.test(target.ref) ? "public, max-age=31536000, immutable" : "public, max-age=300",
    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox"};
  return new Response(request.method === "HEAD" ? null : JSON.stringify(body), {headers});
}

export function privateOcrSource(pathname) {
  const metadata = /^\/_private\/(master|[0-9a-f]{40})\/(archive\/ocr-record-metadata\/[0-9a-f]{2}\.json)$/.exec(pathname);
  if (metadata) return {ref: metadata[1], path: metadata[2]};
  const range = /^\/_ocr-range\/([0-9a-f]{40})\/([0-9a-f]{2})\/(\d+)\/(\d+)$/.exec(pathname);
  const asset = /^\/_ocr-asset\/(ocr-[A-Za-z0-9._-]{1,96})\/(ocr-text-[0-9a-f]{2}\.ndjson)\/(\d+)\/(\d+)$/.exec(pathname);
  const parts = range || asset;
  if (!parts) return null;
  const start = Number(parts[3]), length = Number(parts[4]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length <= 0
    || !Number.isSafeInteger(start + length)) return null;
  return range ? {ref: range[1], path: `archive/ocr-text-shards/${range[2]}.ndjson`, range: `bytes=${start}-${start + length - 1}`}
    : {kind: "asset", tag: asset[1], name: asset[2], range: `bytes=${start}-${start + length - 1}`};
}
