#!/usr/bin/env node
// node scripts/prepare_worker_assets.mjs [_site]
//
// Fits the built slim site to the Workers Free plan's static asset limits
// before site-worker/ deploys it: at most 20,000 files per Worker version and
// 25 MiB per file. A data file over 25 MiB (data/, archive/ or judges.json,
// the paths the site Worker gates) is replaced by <path>.gz, which the Worker
// serves for <path> with Content-Encoding: gzip. Any other oversized file, a
// compressed copy still over the limit, or too many files stops the deploy
// with the reason, instead of letting Wrangler fail halfway.

import { createReadStream, createWriteStream, existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { fileURLToPath } from "node:url";

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 20000;
// The paths site-worker/index.js gates and can answer from a .gz copy.
const GATED = /^(?:data|archive)\/|^judges\.json$/;
export const OCR_PATH = /^(?:data|archive)\/ocr(?:[-/.]|$)/;
export const BULK_PATH = /^data\/(?:tentatives-[^/]+\.parquet|(?:cases|parties|attorneys|calendar|payments|financials|representation|estate(?:_roles|_events)?|judgments)\.parquet)(?:\.gz)?$|^data\/judgments\/(?:shards|record-ranges)(?:\/|$)/;

function walk(dir, root = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, root, out);
    else if (entry.isFile()) out.push({ full, rel: relative(root, full).split(sep).join("/"), size: statSync(full).size });
  }
  return out;
}

export async function prepareAssets(siteDir, { maxFileBytes = MAX_FILE_BYTES, maxFiles = MAX_FILES } = {}) {
  const problems = [];
  const compressed = [];
  for (const file of walk(siteDir)) {
    if (OCR_PATH.test(file.rel)) {
      problems.push(`${file.rel} is OCR data; the viewer must fetch it from GitHub through the data Worker`);
      continue;
    }
    if (BULK_PATH.test(file.rel)) {
      problems.push(`${file.rel} is source data; the viewer must fetch individual records through the data Worker`);
      continue;
    }
    if (file.size <= maxFileBytes) continue;
    if (!GATED.test(file.rel)) {
      problems.push(`${file.rel} is ${file.size} bytes, over the per-file limit, and outside the gated data paths`);
      continue;
    }
    const gzPath = `${file.full}.gz`;
    if (existsSync(gzPath)) {
      problems.push(`${file.rel}.gz already exists`);
      continue;
    }
    await pipeline(createReadStream(file.full), createGzip({ level: 9 }), createWriteStream(gzPath));
    const gzSize = statSync(gzPath).size;
    if (gzSize > maxFileBytes) {
      problems.push(`${file.rel} is still ${gzSize} bytes after gzip`);
      continue;
    }
    unlinkSync(file.full);
    compressed.push({ path: file.rel, bytes: file.size, gzipBytes: gzSize });
  }
  const files = walk(siteDir);
  if (files.length > maxFiles) problems.push(`${files.length} files, over the limit of ${maxFiles} per Worker version`);
  const largest = files.reduce((a, b) => (b.size > (a?.size ?? -1) ? b : a), null);
  return {
    files: files.length,
    bytes: files.reduce((n, f) => n + f.size, 0),
    largest: largest ? { path: largest.rel, bytes: largest.size } : null,
    compressed,
    problems,
  };
}

async function main() {
  const siteDir = process.argv[2] || "_site";
  const result = await prepareAssets(siteDir);
  for (const c of result.compressed) console.log(`gzipped ${c.path}: ${c.bytes} -> ${c.gzipBytes} bytes`);
  console.log(`${result.files} files, ${result.bytes} bytes; largest ${result.largest?.path} (${result.largest?.bytes} bytes)`);
  if (result.problems.length) {
    for (const p of result.problems) console.error(`::error::${p}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
