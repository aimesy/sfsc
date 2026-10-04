// visibility: non-public:private
import assert from "node:assert/strict";
import { serveTentativeRecord, tentativeRecordKey } from "../site-worker/tentative-record.js";

const ID = "ab" + "1".repeat(38), OTHER = "ab" + "2".repeat(38);
const request = new Request(`https://sfsc.amyc.us/data/tentative-record/501/${ID}.json`);
const record = { row_hash: ID, department: "501", case_number: "CGC-25-1", case_title: "Complete title", calendar_matter: "Motion", ruling: "Full ruling: 中文 🙂\nSecond line.", ruling_admin: "Complete administrative notes.", ruling_courtcall: "Complete CourtCall instructions.", private_future_field: "must not be returned" };
function binding(lines, step = 11) {
  const calls = [];
  return { calls, fetch: async (req) => {
    calls.push(req.url);
    const bytes = new TextEncoder().encode(lines.join("\n"));
    let offset = 0;
    return new Response(new ReadableStream({ pull(controller) {
      if (offset >= bytes.length) { controller.close(); return; }
      controller.enqueue(bytes.subarray(offset, offset += step));
    } }));
  } };
}
const asset = binding([JSON.stringify({ row_hash: OTHER, department: "501", ruling: "OTHER RULING" }), JSON.stringify(record)]);
const res = await serveTentativeRecord(request, asset);
assert.equal(res.status, 200);
const output = await res.json();
assert.equal(output.ruling, record.ruling);
assert.equal(output.ruling_admin, record.ruling_admin);
assert.equal(output.ruling_courtcall, record.ruling_courtcall);
assert.equal(output.private_future_field, undefined);
assert.equal(output.row_hash, ID);
assert.deepEqual(asset.calls, ["https://sfsc.amyc.us/data/_tentative-text/501/ab-0.ndjson"]);
assert.equal(tentativeRecordKey(new URL(request.url).pathname), `tentative:${ID}`);
assert.equal((await serveTentativeRecord(request, binding([JSON.stringify({ row_hash: OTHER, department: "501", ruling: "OTHER" })]))).status, 404);
assert.equal((await serveTentativeRecord(request, binding([JSON.stringify(record), JSON.stringify(record)]))).status, 502);
assert.equal((await serveTentativeRecord(request, binding([JSON.stringify({ ...record, department: "502" })]))).status, 502);
assert.equal((await serveTentativeRecord(new Request(request.url, { method: "HEAD" }), binding([JSON.stringify(record)], 1))).body, null);
const bad = new Request("https://sfsc.amyc.us/data/_tentative-text/501/ab.ndjson");
assert.equal((await serveTentativeRecord(bad, asset)).status, 404);
console.log("Tentative record projection checks passed.");
