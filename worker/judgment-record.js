// visibility: non-public:private
// Range indexes refer to immutable originals in the private data repository.
// Reading one record never requires downloading or parsing a whole evidence shard.
const SHA = /^[0-9a-f]{40}$/;
const SOURCE = /^data\/judgments\/shards\/([0-9a-f]{2})\.json$/;
const CASE = /^[A-Z0-9]{1,64}$/;
const IMMUTABLE = "public, max-age=31536000, immutable";
const MASTER = "public, max-age=300";

function unavailable(message = "Judgment record unavailable.\n", status = 502) {
  return new Response(message, {status, headers: {"Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store"}});
}

export async function serveJudgmentRecord(request, target, loadPrivate) {
  const number = target.caseNumber;
  if (!CASE.test(number)) return unavailable("Not found\n", 404);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(number)));
  const shard = digest[0].toString(16).padStart(2, "0");
  const cache = SHA.test(target.ref) ? IMMUTABLE : MASTER;
  const indexResponse = await loadPrivate(new Request(new URL(`/_private/${target.ref}/data/judgments/record-ranges/${shard}.json`, request.url)));
  if (indexResponse.status === 404) return unavailable("Judgment record index unavailable.\n", 503);
  if (!indexResponse.ok) return unavailable();
  let index;
  try { index = await indexResponse.json(); } catch { return unavailable(); }
  if (index?.schema_version !== 1 || !SHA.test(index.source_ref)
    || index.source_path !== `data/judgments/shards/${shard}.json`
    || !Number.isSafeInteger(index.source_bytes) || index.source_bytes <= 0
    || !index.cases || typeof index.cases !== "object") return unavailable();
  const range = Object.hasOwn(index.cases, number) ? index.cases[number] : null;
  if (range === null) {
    return Response.json({schema_version: 1, cases: {}}, {headers: {"Cache-Control": cache}});
  }
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger)
    || range[0] < 0 || range[1] <= 0 || range[0] + range[1] > index.source_bytes) return unavailable();
  const end = range[0] + range[1] - 1;
  const source = await loadPrivate(new Request(new URL(`/_range/${index.source_ref}/${shard}/${range[0]}/${range[1]}`, request.url)));
  if (source.status !== 206 || source.headers.get("Content-Range") !== `bytes ${range[0]}-${end}/${index.source_bytes}`) {
    await source.body?.cancel();
    return unavailable();
  }
  const headers = {"Content-Type": "application/json", "Cache-Control": cache,
    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox"};
  if (request.method === "HEAD") {
    await source.body?.cancel();
    return new Response(null, {headers});
  }
  // The generator validates the exact UTF-8 object boundaries. Keep its bytes
  // intact and stream them between a small JSON envelope for the viewer.
  const prefix = new TextEncoder().encode(`{"schema_version":1,"cases":{${JSON.stringify(number)}:`);
  const suffix = new TextEncoder().encode("}}");
  const reader = source.body.getReader();
  let started = false;
  let received = 0;
  return new Response(new ReadableStream({
    async pull(controller) {
      if (!started) { started = true; controller.enqueue(prefix); return; }
      const {value, done} = await reader.read();
      if (!done) {
        received += value.byteLength;
        if (received > range[1]) { controller.error(new Error("Judgment range length mismatch")); await reader.cancel(); return; }
        controller.enqueue(value);
      } else {
        if (received !== range[1]) { controller.error(new Error("Judgment range length mismatch")); return; }
        controller.enqueue(suffix);
        controller.close();
      }
    },
    cancel(reason) { return reader.cancel(reason); },
  }), {headers});
}

export function privateJudgmentSource(pathname) {
  const index = /^\/_private\/(master|[0-9a-f]{40})\/(data\/judgments\/record-ranges\/[0-9a-f]{2}\.json)$/.exec(pathname);
  if (index) return {ref: index[1], path: index[2]};
  const range = /^\/_range\/([0-9a-f]{40})\/([0-9a-f]{2})\/(\d+)\/(\d+)$/.exec(pathname);
  if (!range) return null;
  const start = Number(range[3]), length = Number(range[4]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length <= 0
    || !Number.isSafeInteger(start + length)) return null;
  const path = `data/judgments/shards/${range[2]}.json`;
  return SOURCE.test(path) ? {ref: range[1], path, range: `bytes=${start}-${start + length - 1}`} : null;
}
