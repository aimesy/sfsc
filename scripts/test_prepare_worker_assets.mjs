// node scripts/test_prepare_worker_assets.mjs
// Checks scripts/prepare_worker_assets.mjs on a small site with small limits.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { prepareAssets, MAX_FILE_BYTES, MAX_FILES } from "./prepare_worker_assets.mjs";

assert.equal(MAX_FILE_BYTES, 25 * 1024 * 1024, "Workers static assets: 25 MiB per file");
assert.equal(MAX_FILES, 20000, "Workers Free plan: 20,000 files per Worker version");

function site(files) {
  const dir = mkdtempSync(join(tmpdir(), "sfsc-assets-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

const big = JSON.stringify({ rows: Array.from({ length: 400 }, (_, i) => ({ i, name: "party name" })) });

// Oversized data files become .gz copies; small files and code stay as they are.
{
  const dir = site({ "index.html": "<!doctype html>", "data/small.json": "{}", "data/parties-facet.json": big, "archive/documents-index.json": big, "judges.json": big });
  try {
    const result = await prepareAssets(dir, { maxFileBytes: 1024, maxFiles: 10 });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.compressed.map((c) => c.path).sort(), ["archive/documents-index.json", "data/parties-facet.json", "judges.json"]);
    assert.equal(existsSync(join(dir, "data/parties-facet.json")), false);
    assert.equal(gunzipSync(readFileSync(join(dir, "data/parties-facet.json.gz"))).toString(), big);
    assert.equal(readFileSync(join(dir, "data/small.json"), "utf8"), "{}");
    assert.equal(result.files, 5);
    assert.ok(result.largest.bytes <= 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// OCR must stay in GitHub even when every file fits the size and count limits.
{
  const paths = ["data/ocr/a.json", "data/ocr-curated/a.json", "archive/ocr-index.json", "archive/ocr-index.json.gz", "archive/ocr-text-shards/ab.ndjson"];
  const dir = site(Object.fromEntries(paths.map((path) => [path, "{}"] )));
  try {
    const result = await prepareAssets(dir);
    assert.equal(result.problems.length, paths.length);
    assert.ok(result.problems.every((problem) => problem.includes("is OCR data")));
    assert.deepEqual(result.compressed, []);
    for (const path of paths) assert.equal(readFileSync(join(dir, path), "utf8"), "{}", "source kept intact");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Original source tables must not be uploaded, including the actual estate
// filenames and compressed copies left by an older build.
{
  const paths = ['data/financials.parquet', 'data/financials.parquet.gz',
    'data/estate_roles.parquet', 'data/estate_events.parquet.gz'];
  const dir = site(Object.fromEntries(paths.map(path => [path, 'original source'])));
  try {
    const result = await prepareAssets(dir);
    assert.equal(result.problems.length, paths.length);
    assert.ok(result.problems.every(problem => problem.includes('is source data')));
    assert.deepEqual(result.compressed, []);
    for (const path of paths) assert.equal(readFileSync(join(dir, path), 'utf8'), 'original source');
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

// An oversized file outside the gated paths cannot be served gzipped: stop.
{
  const dir = site({ "assets/js/huge.js": big, "index.html": "x" });
  try {
    const result = await prepareAssets(dir, { maxFileBytes: 1024, maxFiles: 10 });
    assert.equal(result.problems.length, 1);
    assert.match(result.problems[0], /assets\/js\/huge\.js .* outside the gated data paths/);
    assert.equal(existsSync(join(dir, "assets/js/huge.js")), true, "left in place");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Still too large after gzip, or too many files: stop with the reason.
{
  const random = Buffer.alloc(4096);
  for (let i = 0; i < random.length; i++) random[i] = (i * 2654435761) >>> 24;
  const dir = site({ "data/noise.parquet": random, "a.txt": "1", "b.txt": "2", "c.txt": "3" });
  try {
    const result = await prepareAssets(dir, { maxFileBytes: 1024, maxFiles: 3 });
    assert.ok(result.problems.some((p) => /data\/noise\.parquet is still \d+ bytes after gzip/.test(p)), result.problems.join("; "));
    assert.ok(result.problems.some((p) => /files, over the limit of 3/.test(p)), result.problems.join("; "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log("prepare worker assets tests passed");
