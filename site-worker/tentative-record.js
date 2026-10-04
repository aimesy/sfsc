// visibility: non-public:private
// Select one complete ruling from a private NDJSON asset. The caller gates
// and meters the public route; raw internal assets must never be routable.

export const TENTATIVE_RECORD = /^\/data\/tentative-record\/([0-9]{1,6})\/([0-9a-f]{40})\.json$/;
export const TENTATIVE_INTERNAL = /^\/data\/_tentative-text(?:\/|$)/;
const FIELDS = ["row_hash", "department", "case_number", "case_title", "calendar_matter", "ruling", "ruling_admin", "ruling_courtcall"];

function refusal(status, text) {
  return new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" } });
}

export function tentativeRecordKey(pathname) {
  const match = TENTATIVE_RECORD.exec(pathname);
  return match ? `tentative:${match[2]}` : null;
}

export async function serveTentativeRecord(request, assets) {
  const url = new URL(request.url);
  const match = TENTATIVE_RECORD.exec(url.pathname);
  if (!match) return refusal(404, "Not Found\n");
  const [, department, rowHash] = match;
  const partition = parseInt(rowHash[2], 16) >> 2;
  const path = `/data/_tentative-text/${department}/${rowHash.slice(0, 2)}-${partition}.ndjson`;
  const source = await assets.fetch(new Request(new URL(path, url.origin)));
  if (source.status === 404) return refusal(404, "Not Found\n");
  if (!source.ok || !source.body) return refusal(502, "Ruling text could not be read\n");
  const reader = source.body.getReader();
  const decoder = new TextDecoder();
  const prefix = `{"row_hash":"${rowHash}",`;
  let carry = "", selected = null, duplicate = false;
  const inspect = (line) => {
    if (!line.startsWith(prefix)) return;
    if (selected !== null) { duplicate = true; return; }
    selected = line;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      carry += decoder.decode(value, { stream: !done });
      let start = 0, end;
      while ((end = carry.indexOf("\n", start)) !== -1) {
        inspect(carry.substring(start, end));
        start = end + 1;
      }
      carry = carry.substring(start);
      if (done) { if (carry) inspect(carry); break; }
    }
  } catch {
    return refusal(502, "Ruling text could not be read\n");
  } finally {
    reader.releaseLock();
  }
  if (duplicate) return refusal(502, "Ambiguous ruling text\n");
  if (!selected) return refusal(404, "Not Found\n");
  let row;
  try { row = JSON.parse(selected); } catch { return refusal(502, "Invalid ruling text\n"); }
  if (row.row_hash !== rowHash || String(row.department) !== department) return refusal(502, "Ruling text reference mismatch\n");
  const result = Object.fromEntries(FIELDS.filter((field) => Object.hasOwn(row, field)).map((field) => [field, row[field]]));
  return new Response(request.method === "HEAD" ? null : JSON.stringify(result), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
