# San Francisco Superior Court Database

<!-- sfsc-live-counts:start -->
## LIVE

| Metric | Count |
|---|---:|
| Tentative rulings | 387,852 |
| Latest tentative ruling | 2026-12-15 |
| Case records | 1,458,119 |
| Docket entries | 28,265,584 |
| Documents indexed | 6,534,168 |
| Documents in the compatibility index | 94,862 |
| Size of those documents | 87.14 GB |

| Full PDF archive | [Measured 2026-11-09](https://amyc.us/assets/sfsc-archive.json) |
|---|---:|
| Documents archived | 6,126,494 |
| Archive size | 6,073,195,931,136 bytes (6.07 TB) |

Rulings are dated by hearing. Case records come from `archive/case-directory/manifest.json`.
The indexed total counts documents listed in court dockets. The compatibility
index (`archive/document-index.ndjson`) covers only part of the PDF archive.
<!-- sfsc-live-counts:end -->

This repository contains the public SFSC archive viewer.

**[Open the searchable viewer](https://sfsc.amyc.us/)**

## Viewer

The viewer combines case records, register of actions entries, parties,
attorneys, documents, calendars, payments, tentative rulings, and derived
research fields. Availability varies by case and source. Derived tags,
classifications, entity matches, and inferred outcomes are research aids and
are not court findings.

Shared tentative ruling links load the linked department's index and open the
selected ruling. Opening a link leaves the reader's saved department list intact.

SFSC is an independent public record archive. It is not affiliated with or
operated by the San Francisco Superior Court.

## Hosting

The viewer code is public. Court records are stored in the private
`aimesy/sfsc-data` repository. Cloudflare Workers serve the site and its data.

`.github/workflows/pages.yml` deploys the `sfsc` Worker on
[sfsc.amyc.us](https://sfsc.amyc.us/) daily, on pushes to `master`, on an
`sfsc-data-updated` dispatch, and by hand with a `data_ref`. The current
build refreshes the GitHub coverage tables from the same files as the site.
The viewer's own files are plain static assets. Case JSON and
the case directory are omitted from the site assets; the viewer requests them
directly from `sfsc-data.amyc.us` without probing a local copy. Judgment evidence
shards are also omitted and requested through the data Worker. Every data path
(`/data/*`, `/archive/*`, `/judges.json`) runs the Worker first: it
answers only the site itself (by `Origin`, by `Sec-Fetch-Site: same-origin`,
or by `Referer`), limits each address (an IPv4 address, or an IPv6 /64) to 600
requests a minute, and marks every answer `X-Robots-Tag: noindex`. The amyc.us
home page may also read `/data/manifest.json`, `/data/case-table-stats.json`
and `/LIVE.md` with CORS.

Both SFSC Workers let readers open records without a browser check during
ordinary use. They share a `ViewerCrawl` Durable Object for each IPv4 address
or IPv6 /64. At 1,000 distinct records in a rolling 10-minute window, the
Workers ask for Cloudflare Turnstile. A docket, its representation, and its
judgment share one case key. A document's PDF and OCR share a key, and requests
for open aggregate files stay outside this window. Reopening a record does
not add another key. `VIEWER_CRAWL_THRESHOLD` and
`VIEWER_CRAWL_WINDOW_SECONDS` configure the policy in both `wrangler.toml`
files. The separate burst rate limit can return 429 under heavy load.

The viewer sends the Turnstile token to the Worker that requested it and
retries the record with the resulting 10-minute cookie bound to its address.
A trusted key (`TRUSTED_KEY_HASHES`, made with `scripts/new-trusted-key.mjs`
in aimesy/mfa) still gives a trusted session. Exact open paths and the origin
checks continue to control which resources the home page and the viewer may
request. The Workers also continue to refuse bulk data and private shards.

Because each docket counts, the viewer never reads case files for rows: the
Tentatives table's order packet button looks its case up only when clicked;
a docket text search runs only when the indexed filters leave 15 cases or
fewer and reads OCR for at most 10 documents; a profile's figures and filings
rollups cover its first 15 cases and 10 OCR texts; and a judge's department
filter uses the department index (`data/location-cases.json`).

The `criminal-statute-originals-2026-06-22` release was still missing on
December 14, 2026. The viewer shows the citation and source metadata for
`73Vol1_Chapters.pdf`. Restore the release and verify the PDF through the data
Worker before restoring its button.

`robots.txt` in this repository is the site's robots policy, published as is.

Workers static assets allow 20,000 files per version and 25 MiB per file.
`scripts/prepare_worker_assets.mjs` stores each data file over 25 MiB as
`<path>.gz`, which the Worker serves under the original name with
`Content-Encoding: gzip`, and stops the deploy if any other file is too large
or the site has too many files. The deploy of 2026-09-15 held 17,154 files.

## Data Worker

`worker/` is the Worker `sfsc-data` on `sfsc-data.amyc.us`. It holds a
read-only GitHub token and serves the private data repository and the
document releases to the viewer. Its URLs mirror GitHub's:

| Path | Answer |
|---|---|
| `/master/<path>` | that file in `aimesy/sfsc-data` at `master`, cached for five minutes |
| `/<commit>/<path>` | that file at that commit, cached for a year |
| `/aimesy/sfsc-data/releases/download/<tag>/<name>.pdf` | a document released in `aimesy/sfsc-data` |
| `/aimesy/sfsc/releases/download/<tag>/<name>.pdf` | legacy alias for the same document in `aimesy/sfsc-data` |
| `/history/<case JSON path>` | the last 20 commits that changed that case JSON, without e-mail addresses, cached for an hour |
| `/ref` | the commit at `master` |
| `/robots.txt` | disallows everything; every answer also carries `X-Robots-Tag: noindex` |

`<path>` must be under `archive/` or `data/`; anything else is a 404. A
document named by its SHA-256 is cached for 30 days. For a document, the
Worker looks up the asset's id in the release's list (cached for a day, and
looked up again at most every ten minutes when a name is missing), then
fetches it from the signed URL the API redirects to, without the token.

It has two entrypoints. The default one is uncached: it answers CORS
preflights, refuses (403) any request whose `Origin`, or failing that
`Referer`, is not `https://sfsc.amyc.us` (the home page `https://amyc.us` may
read `/master/archive/case-directory/manifest.json` only), and limits each IP
address to 600 requests a minute. It then sends the cached `Release`
entrypoint a fresh request built from the path and `Range` alone. The default
entrypoint must stay uncached, or a cache hit would skip the origin check and
the rate limit.

The viewer's links to documents keep the `Referer` the Worker checks, and
pdf.js reads documents through it with CORS.

GitHub's REST limit of 5,000 requests an hour is shared by every token on the
account. Files come from `raw.githubusercontent.com`; only a document (one
call, plus the release's asset list when it is not cached), a version history
(one call) and `/ref` use the REST API, and every answer is cached.

Secrets, in this repository's Actions secrets:

- `SFSC_DATA_ACCESS`: a fine-grained GitHub token with read access to the
  contents of `aimesy/sfsc-data`. The workflow stores it as the Worker secret `DATA_TOKEN`
  and also uses it to check out the case directory.
- `CLOUDFLARE_API_KEY`: a Cloudflare API token from the "Edit Cloudflare
  Workers" template, limited to the account and the `amyc.us` zone. The
  workflow hands it to Wrangler as `CLOUDFLARE_API_TOKEN` for both Workers.
- `TURNSTILE_SECRET_KEY`: the secret key of the Turnstile widget the five
  amyc.us viewers share; its site key is in `assets/js/data-session.js`. The
  workflow stores it as a secret of both Workers, with a new random
  `SESSION_KEY` on each deploy of each. Without it the Workers still deploy,
  but `/session` answers 503.
- `SFSC_DATA_REPOSITORY`, `SFSC_DATA_TOKEN` and
  `SFSC_RELEASE_REPOSITORY_ALIASES` still feed the slim site build.

The job `data-worker` deploys `worker/` only when it or the workflow changed
(each deploy empties its cache), or on a manual run; the site deploy waits for
it. Worker requests, CPU time and Durable Object usage share the account's
Workers Paid allowances. Every static path runs the site Worker before its
asset handler. A request from `sfsc-data.amyc.us` also invokes the cached
Release entrypoint, and a document checks its counters before content is
returned. The browser and document limits remain separate from billing.
Bot Fight Mode on `amyc.us` can challenge GitHub's runners, so the live checks
after each deploy warn instead of failing on a challenge.

OCR text, curated sidecars, the OCR index and release text shards stay in
GitHub. The viewer receives one complete OCR record at a time through the
data Worker, which reads only its verified private source range and applies
the same session and document limits as document downloads. Full text shards
and internal range indexes cannot be requested through the public gateway. Site
builds neither download OCR releases nor unpack or upload their text. Asset
preparation rejects OCR paths, and the site Worker refuses those paths even
if an older deployment contained them.

The viewer's bulk access controls and bug reports open email drafts to
`db@amyc.us`. Case history links open that case JSON at the selected commit
through the data Worker. Historical statute PDFs also use the Worker and
retain their page fragments and browser Referer.

Tests: `node scripts/test_data_worker.mjs`, `node scripts/test_site_worker.mjs`
and `node scripts/test_prepare_worker_assets.mjs`. To run a Worker locally,
put `DATA_TOKEN=<token>` in `worker/.dev.vars` (git ignores it) and run
`npx wrangler@4 dev` in `worker/`; for the site, build `_site` and run it in
`site-worker/`. On Windows, pass `--persist-to` a short path, or the local
rate limiter fails on long paths.

## Case Record Archive

Civil, criminal, probate, family, and other case records grouped by case-number prefix and scan state. Completed means every listed public document has archived bytes; core means the essential document set is captured; partial means some document bytes are captured; docket only means docket or summary rows are captured but document bytes are not; docket complete means the public docket has no document bytes to capture. Indexed, discovered, no-match, and restricted rows are visible terminal, backlog, or access states, not hidden records.

Across 1,587,958 known case-directory rows (1947 to 2026, plus unknown-year rows), 1,458,119 are captured case records, 0 are indexed or discovered backlog rows, and 129,839 are restricted or unavailable.

| Prefix | Range | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| CGC | 1973 to 2026 | 444,002 | 242 | 2,227 | 7,534 | 252,943 | 172,071 | 0 | 0 | 0 | 8,985 |
| CRI | 1974 to 2026, plus unknown-year rows | 408,062 | 0 | 0 | 0 | 68,066 | 275,327 | 0 | 0 | 0 | 64,669 |
| CSM | 1982 to 2026 | 188,509 | 5 | 0 | 3 | 53,928 | 134,339 | 0 | 0 | 0 | 234 |
| CUD | 1979 to 2026 | 133,311 | 1 | 16 | 1 | 49,075 | 48,207 | 0 | 0 | 0 | 36,011 |
| FDI | 1973 to 2026 | 103,732 | 0 | 0 | 0 | 4 | 99,036 | 0 | 0 | 0 | 4,692 |
| FCS | 1974 to 2026 | 94,741 | 0 | 0 | 0 | 0 | 94,508 | 0 | 0 | 0 | 233 |
| PES | 1947 to 2026 | 46,833 | 26 | 0 | 4 | 19,933 | 22,730 | 0 | 0 | 0 | 4,140 |
| FDV | 1980 to 2026 | 30,367 | 0 | 0 | 0 | 1 | 30,161 | 0 | 0 | 0 | 205 |
| CPF | 1951 to 2026 | 29,792 | 107 | 25 | 835 | 17,629 | 10,630 | 0 | 0 | 0 | 566 |
| CNC | 1976 to 2026 | 25,871 | 105 | 17,964 | 0 | 2,459 | 5,176 | 0 | 0 | 0 | 167 |
| PDW | 1990 to 2026 | 21,807 | 0 | 0 | 0 | 54 | 21,575 | 0 | 0 | 0 | 178 |
| FSD | 1979 to 2026 | 15,844 | 0 | 0 | 0 | 0 | 15,824 | 0 | 0 | 0 | 20 |
| PCN | 1947 to 2026 | 9,515 | 0 | 0 | 0 | 0 | 9,473 | 0 | 0 | 0 | 42 |
| PTR | 1959 to 2026 | 6,562 | 6 | 1 | 60 | 6,068 | 416 | 0 | 0 | 0 | 11 |
| FMS | 1974 to 2026 | 5,199 | 0 | 0 | 0 | 0 | 3,545 | 0 | 0 | 0 | 1,654 |
| APP | 1987 to 2026 | 5,045 | 0 | 0 | 0 | 3,261 | 1,774 | 0 | 0 | 0 | 10 |
| CCH | 2001 to 2024 | 4,862 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 4,862 |
| PGN | 1962 to 2026 | 4,197 | 0 | 0 | 0 | 0 | 4,182 | 0 | 0 | 0 | 15 |
| FPT | 1974 to 2026 | 3,880 | 0 | 0 | 0 | 0 | 743 | 0 | 0 | 0 | 3,137 |
| FLD | 1997 to 2026 | 2,824 | 0 | 0 | 0 | 0 | 2,824 | 0 | 0 | 0 | 0 |
| DPO | 1991 to 2001 | 1,357 | 0 | 0 | 0 | 0 | 1,351 | 0 | 0 | 0 | 6 |
| ALM | 1987 to 2002 | 898 | 0 | 0 | 0 | 64 | 833 | 0 | 0 | 0 | 1 |
| CJC | 1987 to 2026 | 281 | 0 | 0 | 0 | 175 | 106 | 0 | 0 | 0 | 0 |
| PPF | 1987 to 1999 | 227 | 0 | 0 | 0 | 2 | 225 | 0 | 0 | 0 | 0 |
| PED | 2008 to 2013 | 205 | 0 | 0 | 0 | 0 | 205 | 0 | 0 | 0 | 0 |
| (none) | 1989 to 2006 | 24 | 4 | 0 | 3 | 3 | 14 | 0 | 0 | 0 | 0 |
| CMS | 1982 to 1987 | 9 | 0 | 0 | 0 | 0 | 9 | 0 | 0 | 0 | 0 |
| CXX | 2026 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| PMH | 2014 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |

<details>
<summary><strong>CGC</strong> | 444,002 records | 1973 to 2026 | 435,017 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 8,573 | 1 | 46 | 22 | 8,486 | 16 | 0 | 0 | 0 | 2 |
| 2025 | 11,564 | 9 | 198 | 191 | 11,133 | 1 | 0 | 0 | 0 | 32 |
| 2024 | 9,835 | 24 | 283 | 398 | 9,100 | 1 | 0 | 0 | 0 | 29 |
| 2023 | 7,688 | 43 | 230 | 408 | 6,968 | 1 | 0 | 0 | 0 | 38 |
| 2022 | 6,478 | 34 | 53 | 442 | 5,923 | 0 | 0 | 0 | 0 | 26 |
| 2021 | 8,283 | 23 | 70 | 499 | 7,654 | 2 | 0 | 0 | 0 | 35 |
| 2020 | 7,409 | 25 | 114 | 398 | 6,765 | 1 | 0 | 0 | 0 | 106 |
| 2019 | 9,553 | 15 | 47 | 444 | 9,016 | 3 | 0 | 0 | 0 | 28 |
| 2018 | 9,091 | 8 | 43 | 370 | 8,637 | 0 | 0 | 0 | 0 | 33 |
| 2017 | 7,335 | 5 | 68 | 275 | 6,959 | 1 | 0 | 0 | 0 | 27 |
| 2016 | 6,601 | 2 | 64 | 338 | 6,180 | 0 | 0 | 0 | 0 | 17 |
| 2015 | 6,317 | 1 | 38 | 221 | 6,037 | 1 | 0 | 0 | 0 | 19 |
| 2014 | 7,088 | 0 | 73 | 254 | 6,740 | 0 | 0 | 0 | 0 | 21 |
| 2013 | 9,008 | 3 | 55 | 201 | 8,735 | 0 | 0 | 0 | 0 | 14 |
| 2012 | 10,592 | 8 | 57 | 202 | 10,292 | 0 | 0 | 0 | 0 | 33 |
| 2011 | 10,558 | 3 | 50 | 197 | 10,283 | 2 | 0 | 0 | 0 | 23 |
| 2010 | 11,452 | 4 | 32 | 136 | 11,273 | 2 | 0 | 0 | 0 | 5 |
| 2009 | 12,200 | 5 | 50 | 153 | 11,974 | 0 | 0 | 0 | 0 | 18 |
| 2008 | 13,892 | 7 | 38 | 166 | 13,621 | 0 | 0 | 0 | 0 | 60 |
| 2007 | 11,915 | 4 | 80 | 274 | 11,545 | 0 | 0 | 0 | 0 | 12 |
| 2006 | 10,909 | 4 | 54 | 250 | 10,582 | 0 | 0 | 0 | 0 | 19 |
| 2005 | 10,784 | 8 | 87 | 237 | 10,425 | 2 | 0 | 0 | 0 | 25 |
| 2004 | 9,671 | 1 | 74 | 249 | 9,329 | 2 | 0 | 0 | 0 | 16 |
| 2003 | 11,710 | 0 | 119 | 387 | 11,182 | 1 | 0 | 0 | 0 | 21 |
| 2002 | 13,254 | 2 | 161 | 561 | 12,511 | 3 | 0 | 0 | 0 | 16 |
| 2001 | 14,384 | 3 | 43 | 193 | 8,945 | 4,719 | 0 | 0 | 0 | 481 |
| 2000 | 14,485 | 0 | 0 | 32 | 4,012 | 9,942 | 0 | 0 | 0 | 499 |
| 1999 | 14,368 | 0 | 0 | 23 | 2,049 | 11,799 | 0 | 0 | 0 | 497 |
| 1998 | 13,941 | 0 | 0 | 6 | 1,130 | 12,309 | 0 | 0 | 0 | 496 |
| 1997 | 14,556 | 0 | 0 | 3 | 841 | 13,212 | 0 | 0 | 0 | 500 |
| 1996 | 15,338 | 0 | 0 | 2 | 980 | 13,855 | 0 | 0 | 0 | 501 |
| 1995 | 15,280 | 0 | 0 | 0 | 861 | 13,919 | 0 | 0 | 0 | 500 |
| 1994 | 15,562 | 0 | 0 | 1 | 612 | 14,450 | 0 | 0 | 0 | 499 |
| 1993 | 16,777 | 0 | 0 | 0 | 591 | 14,995 | 0 | 0 | 0 | 1,191 |
| 1992 | 12,198 | 0 | 0 | 0 | 298 | 11,401 | 0 | 0 | 0 | 499 |
| 1991 | 8,243 | 0 | 0 | 0 | 160 | 7,582 | 0 | 0 | 0 | 501 |
| 1990 | 8,120 | 0 | 0 | 1 | 192 | 7,426 | 0 | 0 | 0 | 501 |
| 1989 | 8,270 | 0 | 0 | 0 | 188 | 7,583 | 0 | 0 | 0 | 499 |
| 1988 | 9,440 | 0 | 0 | 0 | 180 | 8,766 | 0 | 0 | 0 | 494 |
| 1987 | 11,266 | 0 | 0 | 0 | 168 | 10,597 | 0 | 0 | 0 | 501 |
| 1986 | 4,661 | 0 | 0 | 0 | 155 | 4,376 | 0 | 0 | 0 | 130 |
| 1985 | 2,439 | 0 | 0 | 0 | 145 | 2,275 | 0 | 0 | 0 | 19 |
| 1984 | 1,174 | 0 | 0 | 0 | 23 | 1,149 | 0 | 0 | 0 | 2 |
| 1983 | 714 | 0 | 0 | 0 | 30 | 684 | 0 | 0 | 0 | 0 |
| 1982 | 446 | 0 | 0 | 0 | 14 | 432 | 0 | 0 | 0 | 0 |
| 1981 | 193 | 0 | 0 | 0 | 5 | 188 | 0 | 0 | 0 | 0 |
| 1980 | 123 | 0 | 0 | 0 | 2 | 121 | 0 | 0 | 0 | 0 |
| 1979 | 72 | 0 | 0 | 0 | 3 | 69 | 0 | 0 | 0 | 0 |
| 1978 | 51 | 0 | 0 | 0 | 0 | 51 | 0 | 0 | 0 | 0 |
| 1977 | 47 | 0 | 0 | 0 | 5 | 42 | 0 | 0 | 0 | 0 |
| 1976 | 61 | 0 | 0 | 0 | 2 | 59 | 0 | 0 | 0 | 0 |
| 1975 | 22 | 0 | 0 | 0 | 1 | 21 | 0 | 0 | 0 | 0 |
| 1974 | 10 | 0 | 0 | 0 | 1 | 9 | 0 | 0 | 0 | 0 |
| 1973 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>CRI</strong> | 408,062 records | 1974 to 2026, plus unknown-year rows | 343,393 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 5,198 | 0 | 0 | 0 | 954 | 4,243 | 0 | 0 | 0 | 1 |
| 2025 | 10,532 | 0 | 0 | 0 | 1,839 | 8,693 | 0 | 0 | 0 | 0 |
| 2024 | 9,474 | 0 | 0 | 0 | 1,686 | 7,778 | 0 | 0 | 0 | 10 |
| 2023 | 7,800 | 0 | 0 | 0 | 1,159 | 6,591 | 0 | 0 | 0 | 50 |
| 2022 | 6,733 | 0 | 0 | 0 | 974 | 5,016 | 0 | 0 | 0 | 743 |
| 2021 | 5,062 | 0 | 0 | 0 | 773 | 3,206 | 0 | 0 | 0 | 1,083 |
| 2020 | 4,398 | 0 | 0 | 0 | 785 | 2,292 | 0 | 0 | 0 | 1,321 |
| 2019 | 6,106 | 0 | 0 | 0 | 1,276 | 3,388 | 0 | 0 | 0 | 1,442 |
| 2018 | 7,106 | 0 | 0 | 0 | 837 | 4,699 | 0 | 0 | 0 | 1,570 |
| 2017 | 6,186 | 0 | 0 | 0 | 391 | 4,396 | 0 | 0 | 0 | 1,399 |
| 2016 | 6,436 | 0 | 0 | 0 | 350 | 4,829 | 0 | 0 | 0 | 1,257 |
| 2015 | 5,925 | 0 | 0 | 0 | 399 | 4,867 | 0 | 0 | 0 | 659 |
| 2014 | 6,295 | 0 | 0 | 0 | 426 | 5,063 | 0 | 0 | 0 | 806 |
| 2013 | 6,759 | 0 | 0 | 0 | 470 | 4,965 | 0 | 0 | 0 | 1,324 |
| 2012 | 6,397 | 0 | 0 | 0 | 422 | 4,378 | 0 | 0 | 0 | 1,597 |
| 2011 | 7,142 | 0 | 0 | 0 | 442 | 4,735 | 0 | 0 | 0 | 1,965 |
| 2010 | 8,366 | 0 | 0 | 0 | 451 | 5,395 | 0 | 0 | 0 | 2,520 |
| 2009 | 6,863 | 0 | 0 | 0 | 1,141 | 5,106 | 0 | 0 | 0 | 616 |
| 2008 | 7,338 | 0 | 0 | 0 | 2,084 | 4,996 | 0 | 0 | 0 | 258 |
| 2007 | 8,717 | 0 | 0 | 0 | 2,358 | 6,058 | 0 | 0 | 0 | 301 |
| 2006 | 7,694 | 0 | 0 | 0 | 2,157 | 5,256 | 0 | 0 | 0 | 281 |
| 2005 | 8,683 | 0 | 0 | 0 | 2,408 | 5,932 | 0 | 0 | 0 | 343 |
| 2004 | 7,837 | 0 | 0 | 0 | 2,262 | 5,225 | 0 | 0 | 0 | 350 |
| 2003 | 8,672 | 0 | 0 | 0 | 2,485 | 4,509 | 0 | 0 | 0 | 1,678 |
| 2002 | 9,093 | 0 | 0 | 0 | 2,625 | 4,515 | 0 | 0 | 0 | 1,953 |
| 2001 | 8,617 | 0 | 0 | 0 | 2,539 | 4,179 | 0 | 0 | 0 | 1,899 |
| 2000 | 7,943 | 0 | 0 | 0 | 2,418 | 3,997 | 0 | 0 | 0 | 1,528 |
| 1999 | 8,932 | 0 | 0 | 0 | 2,764 | 4,351 | 0 | 0 | 0 | 1,817 |
| 1998 | 9,549 | 0 | 0 | 0 | 2,895 | 4,603 | 0 | 0 | 0 | 2,051 |
| 1997 | 9,515 | 0 | 0 | 0 | 2,908 | 4,405 | 0 | 0 | 0 | 2,202 |
| 1996 | 10,441 | 0 | 0 | 0 | 3,128 | 4,983 | 0 | 0 | 0 | 2,330 |
| 1995 | 8,291 | 0 | 0 | 0 | 2,541 | 3,687 | 0 | 0 | 0 | 2,063 |
| 1994 | 8,112 | 0 | 0 | 0 | 2,534 | 3,518 | 0 | 0 | 0 | 2,060 |
| 1993 | 8,907 | 0 | 0 | 0 | 2,891 | 3,762 | 0 | 0 | 0 | 2,254 |
| 1992 | 7,007 | 0 | 0 | 0 | 2,300 | 3,131 | 0 | 0 | 0 | 1,576 |
| 1991 | 4,217 | 0 | 0 | 0 | 1,567 | 1,824 | 0 | 0 | 0 | 826 |
| 1990 | 3,341 | 0 | 0 | 0 | 1,198 | 1,548 | 0 | 0 | 0 | 595 |
| 1989 | 3,736 | 0 | 0 | 0 | 1,306 | 1,654 | 0 | 0 | 0 | 776 |
| 1988 | 3,791 | 0 | 0 | 0 | 1,361 | 1,744 | 0 | 0 | 0 | 686 |
| 1987 | 2,896 | 0 | 0 | 0 | 1,074 | 1,341 | 0 | 0 | 0 | 481 |
| 1986 | 2,146 | 0 | 0 | 0 | 840 | 952 | 0 | 0 | 0 | 354 |
| 1985 | 1,958 | 0 | 0 | 0 | 822 | 878 | 0 | 0 | 0 | 258 |
| 1984 | 1,985 | 0 | 0 | 0 | 862 | 851 | 0 | 0 | 0 | 272 |
| 1983 | 1,947 | 0 | 0 | 0 | 569 | 1,141 | 0 | 0 | 0 | 237 |
| 1982 | 1,902 | 0 | 0 | 0 | 60 | 1,652 | 0 | 0 | 0 | 190 |
| 1981 | 2,046 | 0 | 0 | 0 | 43 | 1,680 | 0 | 0 | 0 | 323 |
| 1980 | 2,021 | 0 | 0 | 0 | 46 | 1,683 | 0 | 0 | 0 | 292 |
| 1979 | 1,857 | 0 | 0 | 0 | 46 | 1,557 | 0 | 0 | 0 | 254 |
| 1978 | 1,748 | 0 | 0 | 0 | 88 | 1,408 | 0 | 0 | 0 | 252 |
| 1977 | 1,453 | 0 | 0 | 0 | 61 | 1,210 | 0 | 0 | 0 | 182 |
| 1976 | 514 | 0 | 0 | 0 | 32 | 450 | 0 | 0 | 0 | 32 |
| 1975 | 77 | 0 | 0 | 0 | 8 | 67 | 0 | 0 | 0 | 2 |
| 1974 | 78 | 0 | 0 | 0 | 7 | 71 | 0 | 0 | 0 | 0 |
| unknown | 102,223 | 0 | 0 | 0 | 4 | 86,869 | 0 | 0 | 0 | 15,350 |
</details>

<details>
<summary><strong>CSM</strong> | 188,509 records | 1982 to 2026 | 188,275 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 1,563 | 0 | 0 | 0 | 1,552 | 11 | 0 | 0 | 0 | 0 |
| 2025 | 1,642 | 0 | 0 | 0 | 1,633 | 0 | 0 | 0 | 0 | 9 |
| 2024 | 1,529 | 0 | 0 | 0 | 1,522 | 0 | 0 | 0 | 0 | 7 |
| 2023 | 1,345 | 0 | 0 | 0 | 1,337 | 0 | 0 | 0 | 0 | 8 |
| 2022 | 1,223 | 0 | 0 | 0 | 1,195 | 4 | 0 | 0 | 0 | 24 |
| 2021 | 1,217 | 0 | 0 | 0 | 1,202 | 0 | 0 | 0 | 0 | 15 |
| 2020 | 1,608 | 0 | 0 | 0 | 1,601 | 2 | 0 | 0 | 0 | 5 |
| 2019 | 2,607 | 0 | 0 | 0 | 2,605 | 0 | 0 | 0 | 0 | 2 |
| 2018 | 2,664 | 0 | 0 | 0 | 2,662 | 0 | 0 | 0 | 0 | 2 |
| 2017 | 2,872 | 0 | 0 | 0 | 2,861 | 1 | 0 | 0 | 0 | 10 |
| 2016 | 2,867 | 0 | 0 | 0 | 2,864 | 0 | 0 | 0 | 0 | 3 |
| 2015 | 2,597 | 0 | 0 | 0 | 2,593 | 0 | 0 | 0 | 0 | 4 |
| 2014 | 2,901 | 0 | 0 | 0 | 2,900 | 0 | 0 | 0 | 0 | 1 |
| 2013 | 3,063 | 0 | 0 | 0 | 3,060 | 1 | 0 | 0 | 0 | 2 |
| 2012 | 3,241 | 5 | 0 | 3 | 3,232 | 0 | 0 | 0 | 0 | 1 |
| 2011 | 3,355 | 0 | 0 | 0 | 3,354 | 0 | 0 | 0 | 0 | 1 |
| 2010 | 3,933 | 0 | 0 | 0 | 3,929 | 0 | 0 | 0 | 0 | 4 |
| 2009 | 4,318 | 0 | 0 | 0 | 4,309 | 0 | 0 | 0 | 0 | 9 |
| 2008 | 4,037 | 0 | 0 | 0 | 4,017 | 2 | 0 | 0 | 0 | 18 |
| 2007 | 4,156 | 0 | 0 | 0 | 2,122 | 2,030 | 0 | 0 | 0 | 4 |
| 2006 | 4,299 | 0 | 0 | 0 | 560 | 3,731 | 0 | 0 | 0 | 8 |
| 2005 | 4,652 | 0 | 0 | 0 | 455 | 4,197 | 0 | 0 | 0 | 0 |
| 2004 | 5,267 | 0 | 0 | 0 | 488 | 4,777 | 0 | 0 | 0 | 2 |
| 2003 | 6,102 | 0 | 0 | 0 | 521 | 5,580 | 0 | 0 | 0 | 1 |
| 2002 | 6,653 | 0 | 0 | 0 | 429 | 6,223 | 0 | 0 | 0 | 1 |
| 2001 | 6,395 | 0 | 0 | 0 | 136 | 6,258 | 0 | 0 | 0 | 1 |
| 2000 | 6,147 | 0 | 0 | 0 | 46 | 6,100 | 0 | 0 | 0 | 1 |
| 1999 | 6,949 | 0 | 0 | 0 | 51 | 6,893 | 0 | 0 | 0 | 5 |
| 1998 | 7,492 | 0 | 0 | 0 | 153 | 7,329 | 0 | 0 | 0 | 10 |
| 1997 | 8,644 | 0 | 0 | 0 | 172 | 8,468 | 0 | 0 | 0 | 4 |
| 1996 | 9,201 | 0 | 0 | 0 | 133 | 9,060 | 0 | 0 | 0 | 8 |
| 1995 | 9,659 | 0 | 0 | 0 | 107 | 9,539 | 0 | 0 | 0 | 13 |
| 1994 | 11,410 | 0 | 0 | 0 | 60 | 11,340 | 0 | 0 | 0 | 10 |
| 1993 | 11,915 | 0 | 0 | 0 | 11 | 11,902 | 0 | 0 | 0 | 2 |
| 1992 | 13,186 | 0 | 0 | 0 | 4 | 13,177 | 0 | 0 | 0 | 5 |
| 1991 | 13,667 | 0 | 0 | 0 | 25 | 13,633 | 0 | 0 | 0 | 9 |
| 1990 | 2,452 | 0 | 0 | 0 | 14 | 2,414 | 0 | 0 | 0 | 24 |
| 1989 | 618 | 0 | 0 | 0 | 10 | 607 | 0 | 0 | 0 | 1 |
| 1988 | 542 | 0 | 0 | 0 | 0 | 542 | 0 | 0 | 0 | 0 |
| 1987 | 474 | 0 | 0 | 0 | 1 | 473 | 0 | 0 | 0 | 0 |
| 1986 | 14 | 0 | 0 | 0 | 1 | 13 | 0 | 0 | 0 | 0 |
| 1985 | 19 | 0 | 0 | 0 | 1 | 18 | 0 | 0 | 0 | 0 |
| 1984 | 7 | 0 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 0 |
| 1983 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| 1982 | 3 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>CUD</strong> | 133,311 records | 1979 to 2026 | 97,300 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 3,440 | 0 | 13 | 0 | 559 | 686 | 0 | 0 | 0 | 2,182 |
| 2025 | 3,654 | 0 | 1 | 0 | 662 | 1,454 | 0 | 0 | 0 | 1,537 |
| 2024 | 3,346 | 0 | 0 | 0 | 675 | 0 | 0 | 0 | 0 | 2,671 |
| 2023 | 2,995 | 1 | 2 | 0 | 766 | 0 | 0 | 0 | 0 | 2,226 |
| 2022 | 2,073 | 0 | 0 | 0 | 487 | 0 | 0 | 0 | 0 | 1,586 |
| 2021 | 921 | 0 | 0 | 0 | 248 | 0 | 0 | 0 | 0 | 673 |
| 2020 | 1,040 | 0 | 0 | 1 | 185 | 0 | 0 | 0 | 0 | 854 |
| 2019 | 2,787 | 0 | 0 | 0 | 665 | 1 | 0 | 0 | 0 | 2,121 |
| 2018 | 3,061 | 0 | 0 | 0 | 776 | 0 | 0 | 0 | 0 | 2,285 |
| 2017 | 3,205 | 0 | 0 | 0 | 787 | 0 | 0 | 0 | 0 | 2,418 |
| 2016 | 3,211 | 0 | 0 | 0 | 1,557 | 0 | 0 | 0 | 0 | 1,654 |
| 2015 | 3,230 | 0 | 0 | 0 | 1,516 | 0 | 0 | 0 | 0 | 1,714 |
| 2014 | 3,544 | 0 | 0 | 0 | 1,787 | 0 | 0 | 0 | 0 | 1,757 |
| 2013 | 3,652 | 0 | 0 | 0 | 1,921 | 1 | 0 | 0 | 0 | 1,730 |
| 2012 | 3,920 | 0 | 0 | 0 | 2,532 | 0 | 0 | 0 | 0 | 1,388 |
| 2011 | 4,425 | 0 | 0 | 0 | 3,301 | 0 | 0 | 0 | 0 | 1,124 |
| 2010 | 3,596 | 0 | 0 | 0 | 2,686 | 1 | 0 | 0 | 0 | 909 |
| 2009 | 3,521 | 0 | 0 | 0 | 2,732 | 0 | 0 | 0 | 0 | 789 |
| 2008 | 3,829 | 0 | 0 | 0 | 3,021 | 5 | 0 | 0 | 0 | 803 |
| 2007 | 3,947 | 0 | 0 | 0 | 3,204 | 15 | 0 | 0 | 0 | 728 |
| 2006 | 3,685 | 0 | 0 | 0 | 2,937 | 16 | 0 | 0 | 0 | 732 |
| 2005 | 4,065 | 0 | 0 | 0 | 3,356 | 17 | 0 | 0 | 0 | 692 |
| 2004 | 4,029 | 0 | 0 | 0 | 3,432 | 15 | 0 | 0 | 0 | 582 |
| 2003 | 3,984 | 0 | 0 | 0 | 3,961 | 0 | 0 | 0 | 0 | 23 |
| 2002 | 3,881 | 0 | 0 | 0 | 3,853 | 14 | 0 | 0 | 0 | 14 |
| 2001 | 4,304 | 0 | 0 | 0 | 1,127 | 2,988 | 0 | 0 | 0 | 189 |
| 2000 | 4,090 | 0 | 0 | 0 | 57 | 3,858 | 0 | 0 | 0 | 175 |
| 1999 | 4,291 | 0 | 0 | 0 | 73 | 3,969 | 0 | 0 | 0 | 249 |
| 1998 | 4,924 | 0 | 0 | 0 | 48 | 4,601 | 0 | 0 | 0 | 275 |
| 1997 | 5,741 | 0 | 0 | 0 | 31 | 5,379 | 0 | 0 | 0 | 331 |
| 1996 | 5,799 | 0 | 0 | 0 | 44 | 5,391 | 0 | 0 | 0 | 364 |
| 1995 | 6,063 | 0 | 0 | 0 | 33 | 5,688 | 0 | 0 | 0 | 342 |
| 1994 | 5,901 | 0 | 0 | 0 | 30 | 5,505 | 0 | 0 | 0 | 366 |
| 1993 | 6,128 | 0 | 0 | 0 | 21 | 5,738 | 0 | 0 | 0 | 369 |
| 1992 | 2,799 | 0 | 0 | 0 | 3 | 2,637 | 0 | 0 | 0 | 159 |
| 1991 | 2 | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 | 0 |
| 1988 | 20 | 0 | 0 | 0 | 0 | 20 | 0 | 0 | 0 | 0 |
| 1987 | 176 | 0 | 0 | 0 | 1 | 175 | 0 | 0 | 0 | 0 |
| 1986 | 23 | 0 | 0 | 0 | 0 | 23 | 0 | 0 | 0 | 0 |
| 1985 | 5 | 0 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 0 |
| 1984 | 3 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| 1979 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>FDI</strong> | 103,732 records | 1973 to 2026 | 99,040 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 1,510 | 0 | 0 | 0 | 0 | 1,495 | 0 | 0 | 0 | 15 |
| 2025 | 1,636 | 0 | 0 | 0 | 0 | 1,635 | 0 | 0 | 0 | 1 |
| 2024 | 1,700 | 0 | 0 | 0 | 0 | 1,700 | 0 | 0 | 0 | 0 |
| 2023 | 1,614 | 0 | 0 | 0 | 0 | 1,614 | 0 | 0 | 0 | 0 |
| 2022 | 1,574 | 0 | 0 | 0 | 1 | 1,572 | 0 | 0 | 0 | 1 |
| 2021 | 1,549 | 0 | 0 | 0 | 0 | 1,549 | 0 | 0 | 0 | 0 |
| 2020 | 1,512 | 0 | 0 | 0 | 1 | 1,508 | 0 | 0 | 0 | 3 |
| 2019 | 1,828 | 0 | 0 | 0 | 0 | 1,826 | 0 | 0 | 0 | 2 |
| 2018 | 1,986 | 0 | 0 | 0 | 0 | 1,985 | 0 | 0 | 0 | 1 |
| 2017 | 1,915 | 0 | 0 | 0 | 0 | 1,907 | 0 | 0 | 0 | 8 |
| 2016 | 2,065 | 0 | 0 | 0 | 0 | 2,063 | 0 | 0 | 0 | 2 |
| 2015 | 2,114 | 0 | 0 | 0 | 0 | 2,111 | 0 | 0 | 0 | 3 |
| 2014 | 2,236 | 0 | 0 | 0 | 0 | 2,234 | 0 | 0 | 0 | 2 |
| 2013 | 2,153 | 0 | 0 | 0 | 0 | 2,146 | 0 | 0 | 0 | 7 |
| 2012 | 2,294 | 0 | 0 | 0 | 0 | 2,294 | 0 | 0 | 0 | 0 |
| 2011 | 2,370 | 0 | 0 | 0 | 0 | 2,366 | 0 | 0 | 0 | 4 |
| 2010 | 2,554 | 0 | 0 | 0 | 0 | 2,546 | 0 | 0 | 0 | 8 |
| 2009 | 2,616 | 0 | 0 | 0 | 0 | 2,606 | 0 | 0 | 0 | 10 |
| 2008 | 2,646 | 0 | 0 | 0 | 0 | 2,633 | 0 | 0 | 0 | 13 |
| 2007 | 2,709 | 0 | 0 | 0 | 0 | 2,705 | 0 | 0 | 0 | 4 |
| 2006 | 2,675 | 0 | 0 | 0 | 0 | 2,662 | 0 | 0 | 0 | 13 |
| 2005 | 2,708 | 0 | 0 | 0 | 0 | 2,697 | 0 | 0 | 0 | 11 |
| 2004 | 2,559 | 0 | 0 | 0 | 0 | 2,544 | 0 | 0 | 0 | 15 |
| 2003 | 2,728 | 0 | 0 | 0 | 1 | 2,716 | 0 | 0 | 0 | 11 |
| 2002 | 2,637 | 0 | 0 | 0 | 0 | 2,610 | 0 | 0 | 0 | 27 |
| 2001 | 2,850 | 0 | 0 | 0 | 0 | 2,600 | 0 | 0 | 0 | 250 |
| 2000 | 2,856 | 0 | 0 | 0 | 1 | 2,577 | 0 | 0 | 0 | 278 |
| 1999 | 3,034 | 0 | 0 | 0 | 0 | 2,721 | 0 | 0 | 0 | 313 |
| 1998 | 3,064 | 0 | 0 | 0 | 0 | 2,760 | 0 | 0 | 0 | 304 |
| 1997 | 3,092 | 0 | 0 | 0 | 0 | 2,744 | 0 | 0 | 0 | 348 |
| 1996 | 3,311 | 0 | 0 | 0 | 0 | 2,899 | 0 | 0 | 0 | 412 |
| 1995 | 3,293 | 0 | 0 | 0 | 0 | 2,965 | 0 | 0 | 0 | 328 |
| 1994 | 3,435 | 0 | 0 | 0 | 0 | 3,009 | 0 | 0 | 0 | 426 |
| 1993 | 3,203 | 0 | 0 | 0 | 0 | 2,782 | 0 | 0 | 0 | 421 |
| 1992 | 3,224 | 0 | 0 | 0 | 0 | 2,815 | 0 | 0 | 0 | 409 |
| 1991 | 2,992 | 0 | 0 | 0 | 0 | 2,753 | 0 | 0 | 0 | 239 |
| 1990 | 3,075 | 0 | 0 | 0 | 0 | 2,838 | 0 | 0 | 0 | 237 |
| 1989 | 3,122 | 0 | 0 | 0 | 0 | 2,848 | 0 | 0 | 0 | 274 |
| 1988 | 3,263 | 0 | 0 | 0 | 0 | 3,007 | 0 | 0 | 0 | 256 |
| 1987 | 3,221 | 0 | 0 | 0 | 0 | 3,185 | 0 | 0 | 0 | 36 |
| 1986 | 520 | 0 | 0 | 0 | 0 | 520 | 0 | 0 | 0 | 0 |
| 1985 | 345 | 0 | 0 | 0 | 0 | 345 | 0 | 0 | 0 | 0 |
| 1984 | 327 | 0 | 0 | 0 | 0 | 327 | 0 | 0 | 0 | 0 |
| 1983 | 260 | 0 | 0 | 0 | 0 | 260 | 0 | 0 | 0 | 0 |
| 1982 | 221 | 0 | 0 | 0 | 0 | 221 | 0 | 0 | 0 | 0 |
| 1981 | 197 | 0 | 0 | 0 | 0 | 197 | 0 | 0 | 0 | 0 |
| 1980 | 170 | 0 | 0 | 0 | 0 | 170 | 0 | 0 | 0 | 0 |
| 1979 | 170 | 0 | 0 | 0 | 0 | 170 | 0 | 0 | 0 | 0 |
| 1978 | 146 | 0 | 0 | 0 | 0 | 146 | 0 | 0 | 0 | 0 |
| 1977 | 142 | 0 | 0 | 0 | 0 | 142 | 0 | 0 | 0 | 0 |
| 1976 | 112 | 0 | 0 | 0 | 0 | 112 | 0 | 0 | 0 | 0 |
| 1975 | 111 | 0 | 0 | 0 | 0 | 111 | 0 | 0 | 0 | 0 |
| 1974 | 78 | 0 | 0 | 0 | 0 | 78 | 0 | 0 | 0 | 0 |
| 1973 | 10 | 0 | 0 | 0 | 0 | 10 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>FCS</strong> | 94,741 records | 1974 to 2026 | 94,508 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 421 | 0 | 0 | 0 | 0 | 421 | 0 | 0 | 0 | 0 |
| 2025 | 514 | 0 | 0 | 0 | 0 | 513 | 0 | 0 | 0 | 1 |
| 2024 | 528 | 0 | 0 | 0 | 0 | 528 | 0 | 0 | 0 | 0 |
| 2023 | 561 | 0 | 0 | 0 | 0 | 560 | 0 | 0 | 0 | 1 |
| 2022 | 672 | 0 | 0 | 0 | 0 | 672 | 0 | 0 | 0 | 0 |
| 2021 | 567 | 0 | 0 | 0 | 0 | 567 | 0 | 0 | 0 | 0 |
| 2020 | 596 | 0 | 0 | 0 | 0 | 595 | 0 | 0 | 0 | 1 |
| 2019 | 723 | 0 | 0 | 0 | 0 | 722 | 0 | 0 | 0 | 1 |
| 2018 | 862 | 0 | 0 | 0 | 0 | 862 | 0 | 0 | 0 | 0 |
| 2017 | 701 | 0 | 0 | 0 | 0 | 700 | 0 | 0 | 0 | 1 |
| 2016 | 698 | 0 | 0 | 0 | 0 | 697 | 0 | 0 | 0 | 1 |
| 2015 | 906 | 0 | 0 | 0 | 0 | 906 | 0 | 0 | 0 | 0 |
| 2014 | 947 | 0 | 0 | 0 | 0 | 944 | 0 | 0 | 0 | 3 |
| 2013 | 1,086 | 0 | 0 | 0 | 0 | 1,086 | 0 | 0 | 0 | 0 |
| 2012 | 1,085 | 0 | 0 | 0 | 0 | 1,084 | 0 | 0 | 0 | 1 |
| 2011 | 1,060 | 0 | 0 | 0 | 0 | 1,058 | 0 | 0 | 0 | 2 |
| 2010 | 1,110 | 0 | 0 | 0 | 0 | 1,108 | 0 | 0 | 0 | 2 |
| 2009 | 1,256 | 0 | 0 | 0 | 0 | 1,249 | 0 | 0 | 0 | 7 |
| 2008 | 1,364 | 0 | 0 | 0 | 0 | 1,361 | 0 | 0 | 0 | 3 |
| 2007 | 1,603 | 0 | 0 | 0 | 0 | 1,600 | 0 | 0 | 0 | 3 |
| 2006 | 2,147 | 0 | 0 | 0 | 0 | 2,144 | 0 | 0 | 0 | 3 |
| 2005 | 1,845 | 0 | 0 | 0 | 0 | 1,843 | 0 | 0 | 0 | 2 |
| 2004 | 2,080 | 0 | 0 | 0 | 0 | 2,079 | 0 | 0 | 0 | 1 |
| 2003 | 2,234 | 0 | 0 | 0 | 0 | 2,233 | 0 | 0 | 0 | 1 |
| 2002 | 2,562 | 0 | 0 | 0 | 0 | 2,558 | 0 | 0 | 0 | 4 |
| 2001 | 2,234 | 0 | 0 | 0 | 0 | 2,230 | 0 | 0 | 0 | 4 |
| 2000 | 2,602 | 0 | 0 | 0 | 0 | 2,601 | 0 | 0 | 0 | 1 |
| 1999 | 2,583 | 0 | 0 | 0 | 0 | 2,581 | 0 | 0 | 0 | 2 |
| 1998 | 2,920 | 0 | 0 | 0 | 0 | 2,916 | 0 | 0 | 0 | 4 |
| 1997 | 3,397 | 0 | 0 | 0 | 0 | 3,393 | 0 | 0 | 0 | 4 |
| 1996 | 4,407 | 0 | 0 | 0 | 0 | 4,405 | 0 | 0 | 0 | 2 |
| 1995 | 4,614 | 0 | 0 | 0 | 0 | 4,614 | 0 | 0 | 0 | 0 |
| 1994 | 6,172 | 0 | 0 | 0 | 0 | 6,172 | 0 | 0 | 0 | 0 |
| 1993 | 8,002 | 0 | 0 | 0 | 0 | 7,998 | 0 | 0 | 0 | 4 |
| 1992 | 6,756 | 0 | 0 | 0 | 0 | 6,754 | 0 | 0 | 0 | 2 |
| 1991 | 4,690 | 0 | 0 | 0 | 0 | 4,688 | 0 | 0 | 0 | 2 |
| 1990 | 5,890 | 0 | 0 | 0 | 0 | 5,887 | 0 | 0 | 0 | 3 |
| 1989 | 1,920 | 0 | 0 | 0 | 0 | 1,919 | 0 | 0 | 0 | 1 |
| 1988 | 3,889 | 0 | 0 | 0 | 0 | 3,887 | 0 | 0 | 0 | 2 |
| 1987 | 2,084 | 0 | 0 | 0 | 0 | 2,014 | 0 | 0 | 0 | 70 |
| 1986 | 758 | 0 | 0 | 0 | 0 | 716 | 0 | 0 | 0 | 42 |
| 1985 | 577 | 0 | 0 | 0 | 0 | 560 | 0 | 0 | 0 | 17 |
| 1984 | 451 | 0 | 0 | 0 | 0 | 438 | 0 | 0 | 0 | 13 |
| 1983 | 560 | 0 | 0 | 0 | 0 | 550 | 0 | 0 | 0 | 10 |
| 1982 | 451 | 0 | 0 | 0 | 0 | 446 | 0 | 0 | 0 | 5 |
| 1981 | 402 | 0 | 0 | 0 | 0 | 399 | 0 | 0 | 0 | 3 |
| 1980 | 291 | 0 | 0 | 0 | 0 | 290 | 0 | 0 | 0 | 1 |
| 1979 | 326 | 0 | 0 | 0 | 0 | 325 | 0 | 0 | 0 | 1 |
| 1978 | 376 | 0 | 0 | 0 | 0 | 374 | 0 | 0 | 0 | 2 |
| 1977 | 231 | 0 | 0 | 0 | 0 | 231 | 0 | 0 | 0 | 0 |
| 1976 | 24 | 0 | 0 | 0 | 0 | 24 | 0 | 0 | 0 | 0 |
| 1975 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| 1974 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>PES</strong> | 46,833 records | 1947 to 2026 | 42,693 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 420 | 0 | 0 | 0 | 408 | 8 | 0 | 0 | 0 | 4 |
| 2025 | 528 | 7 | 0 | 0 | 482 | 0 | 0 | 0 | 0 | 39 |
| 2024 | 549 | 11 | 0 | 0 | 510 | 0 | 0 | 0 | 0 | 28 |
| 2023 | 555 | 6 | 0 | 0 | 495 | 0 | 0 | 0 | 0 | 54 |
| 2022 | 596 | 2 | 0 | 1 | 522 | 0 | 0 | 0 | 0 | 71 |
| 2021 | 619 | 0 | 0 | 0 | 554 | 0 | 0 | 0 | 0 | 65 |
| 2020 | 444 | 0 | 0 | 1 | 408 | 0 | 0 | 0 | 0 | 35 |
| 2019 | 514 | 0 | 0 | 0 | 467 | 0 | 0 | 0 | 0 | 47 |
| 2018 | 599 | 0 | 0 | 0 | 523 | 1 | 0 | 0 | 0 | 75 |
| 2017 | 618 | 0 | 0 | 0 | 532 | 2 | 0 | 0 | 0 | 84 |
| 2016 | 638 | 0 | 0 | 0 | 565 | 0 | 0 | 0 | 0 | 73 |
| 2015 | 634 | 0 | 0 | 0 | 548 | 1 | 0 | 0 | 0 | 85 |
| 2014 | 629 | 0 | 0 | 1 | 541 | 0 | 0 | 0 | 0 | 87 |
| 2013 | 630 | 0 | 0 | 0 | 550 | 0 | 0 | 0 | 0 | 80 |
| 2012 | 577 | 0 | 0 | 0 | 510 | 0 | 0 | 0 | 0 | 67 |
| 2011 | 703 | 0 | 0 | 0 | 615 | 0 | 0 | 0 | 0 | 88 |
| 2010 | 679 | 0 | 0 | 0 | 590 | 0 | 0 | 0 | 0 | 89 |
| 2009 | 684 | 0 | 0 | 0 | 592 | 0 | 0 | 0 | 0 | 92 |
| 2008 | 736 | 0 | 0 | 0 | 639 | 0 | 0 | 0 | 0 | 97 |
| 2007 | 754 | 0 | 0 | 0 | 656 | 0 | 0 | 0 | 0 | 98 |
| 2006 | 840 | 0 | 0 | 0 | 732 | 0 | 0 | 0 | 0 | 108 |
| 2005 | 934 | 0 | 0 | 0 | 787 | 0 | 0 | 0 | 0 | 147 |
| 2004 | 980 | 0 | 0 | 0 | 830 | 0 | 0 | 0 | 0 | 150 |
| 2003 | 1,001 | 0 | 0 | 0 | 869 | 0 | 0 | 0 | 0 | 132 |
| 2002 | 1,156 | 0 | 0 | 0 | 988 | 1 | 0 | 0 | 0 | 167 |
| 2001 | 1,179 | 0 | 0 | 0 | 1,021 | 0 | 0 | 0 | 0 | 158 |
| 2000 | 1,218 | 0 | 0 | 0 | 1,032 | 27 | 0 | 0 | 0 | 159 |
| 1999 | 1,242 | 0 | 0 | 0 | 815 | 318 | 0 | 0 | 0 | 109 |
| 1998 | 1,328 | 0 | 0 | 0 | 468 | 761 | 0 | 0 | 0 | 99 |
| 1997 | 1,474 | 0 | 0 | 0 | 286 | 1,072 | 0 | 0 | 0 | 116 |
| 1996 | 1,643 | 0 | 0 | 0 | 205 | 1,317 | 0 | 0 | 0 | 121 |
| 1995 | 1,596 | 0 | 0 | 0 | 157 | 1,307 | 0 | 0 | 0 | 132 |
| 1994 | 1,848 | 0 | 0 | 1 | 123 | 1,594 | 0 | 0 | 0 | 130 |
| 1993 | 1,932 | 0 | 0 | 0 | 115 | 1,677 | 0 | 0 | 0 | 140 |
| 1992 | 2,014 | 0 | 0 | 0 | 80 | 1,817 | 0 | 0 | 0 | 117 |
| 1991 | 2,157 | 0 | 0 | 0 | 95 | 1,925 | 0 | 0 | 0 | 137 |
| 1990 | 2,462 | 0 | 0 | 0 | 81 | 2,226 | 0 | 0 | 0 | 155 |
| 1989 | 2,937 | 0 | 0 | 0 | 96 | 2,680 | 0 | 0 | 0 | 161 |
| 1988 | 3,477 | 0 | 0 | 0 | 143 | 3,188 | 0 | 0 | 0 | 146 |
| 1987 | 2,337 | 0 | 0 | 0 | 40 | 2,099 | 0 | 0 | 0 | 198 |
| 1986 | 128 | 0 | 0 | 0 | 23 | 105 | 0 | 0 | 0 | 0 |
| 1985 | 101 | 0 | 0 | 0 | 20 | 81 | 0 | 0 | 0 | 0 |
| 1984 | 69 | 0 | 0 | 0 | 13 | 56 | 0 | 0 | 0 | 0 |
| 1983 | 76 | 0 | 0 | 0 | 18 | 58 | 0 | 0 | 0 | 0 |
| 1982 | 83 | 0 | 0 | 0 | 14 | 69 | 0 | 0 | 0 | 0 |
| 1981 | 84 | 0 | 0 | 0 | 23 | 61 | 0 | 0 | 0 | 0 |
| 1980 | 55 | 0 | 0 | 0 | 13 | 42 | 0 | 0 | 0 | 0 |
| 1979 | 53 | 0 | 0 | 0 | 17 | 36 | 0 | 0 | 0 | 0 |
| 1978 | 68 | 0 | 0 | 0 | 16 | 52 | 0 | 0 | 0 | 0 |
| 1977 | 39 | 0 | 0 | 0 | 11 | 28 | 0 | 0 | 0 | 0 |
| 1976 | 49 | 0 | 0 | 0 | 9 | 40 | 0 | 0 | 0 | 0 |
| 1975 | 51 | 0 | 0 | 0 | 5 | 46 | 0 | 0 | 0 | 0 |
| 1974 | 39 | 0 | 0 | 0 | 6 | 33 | 0 | 0 | 0 | 0 |
| 1973 | 12 | 0 | 0 | 0 | 10 | 2 | 0 | 0 | 0 | 0 |
| 1972 | 9 | 0 | 0 | 0 | 9 | 0 | 0 | 0 | 0 | 0 |
| 1971 | 7 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 0 | 0 |
| 1970 | 7 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 0 | 0 |
| 1969 | 7 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 0 | 0 |
| 1968 | 8 | 0 | 0 | 0 | 8 | 0 | 0 | 0 | 0 | 0 |
| 1967 | 3 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| 1966 | 3 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| 1965 | 5 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 0 | 0 |
| 1963 | 2 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 0 |
| 1962 | 5 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 0 | 0 |
| 1961 | 3 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| 1959 | 3 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| 1957 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| 1949 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| 1947 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>FDV</strong> | 30,367 records | 1980 to 2026 | 30,162 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 710 | 0 | 0 | 0 | 0 | 710 | 0 | 0 | 0 | 0 |
| 2025 | 759 | 0 | 0 | 0 | 0 | 753 | 0 | 0 | 0 | 6 |
| 2024 | 772 | 0 | 0 | 0 | 0 | 772 | 0 | 0 | 0 | 0 |
| 2023 | 683 | 0 | 0 | 0 | 0 | 677 | 0 | 0 | 0 | 6 |
| 2022 | 547 | 0 | 0 | 0 | 0 | 544 | 0 | 0 | 0 | 3 |
| 2021 | 542 | 0 | 0 | 0 | 0 | 541 | 0 | 0 | 0 | 1 |
| 2020 | 490 | 0 | 0 | 0 | 0 | 489 | 0 | 0 | 0 | 1 |
| 2019 | 665 | 0 | 0 | 0 | 0 | 665 | 0 | 0 | 0 | 0 |
| 2018 | 703 | 0 | 0 | 0 | 0 | 701 | 0 | 0 | 0 | 2 |
| 2017 | 764 | 0 | 0 | 0 | 0 | 762 | 0 | 0 | 0 | 2 |
| 2016 | 708 | 0 | 0 | 0 | 0 | 706 | 0 | 0 | 0 | 2 |
| 2015 | 751 | 0 | 0 | 0 | 0 | 748 | 0 | 0 | 0 | 3 |
| 2014 | 763 | 0 | 0 | 0 | 0 | 762 | 0 | 0 | 0 | 1 |
| 2013 | 764 | 0 | 0 | 0 | 0 | 763 | 0 | 0 | 0 | 1 |
| 2012 | 813 | 0 | 0 | 0 | 0 | 809 | 0 | 0 | 0 | 4 |
| 2011 | 780 | 0 | 0 | 0 | 0 | 780 | 0 | 0 | 0 | 0 |
| 2010 | 836 | 0 | 0 | 0 | 0 | 833 | 0 | 0 | 0 | 3 |
| 2009 | 896 | 0 | 0 | 0 | 0 | 888 | 0 | 0 | 0 | 8 |
| 2008 | 905 | 0 | 0 | 0 | 0 | 902 | 0 | 0 | 0 | 3 |
| 2007 | 915 | 0 | 0 | 0 | 0 | 913 | 0 | 0 | 0 | 2 |
| 2006 | 851 | 0 | 0 | 0 | 0 | 845 | 0 | 0 | 0 | 6 |
| 2005 | 880 | 0 | 0 | 0 | 0 | 871 | 0 | 0 | 0 | 9 |
| 2004 | 874 | 0 | 0 | 0 | 0 | 869 | 0 | 0 | 0 | 5 |
| 2003 | 961 | 0 | 0 | 0 | 0 | 960 | 0 | 0 | 0 | 1 |
| 2002 | 969 | 0 | 0 | 0 | 1 | 967 | 0 | 0 | 0 | 1 |
| 2001 | 1,117 | 0 | 0 | 0 | 0 | 1,100 | 0 | 0 | 0 | 17 |
| 2000 | 1,042 | 0 | 0 | 0 | 0 | 1,026 | 0 | 0 | 0 | 16 |
| 1999 | 883 | 0 | 0 | 0 | 0 | 872 | 0 | 0 | 0 | 11 |
| 1998 | 858 | 0 | 0 | 0 | 0 | 850 | 0 | 0 | 0 | 8 |
| 1997 | 784 | 0 | 0 | 0 | 0 | 773 | 0 | 0 | 0 | 11 |
| 1996 | 738 | 0 | 0 | 0 | 0 | 731 | 0 | 0 | 0 | 7 |
| 1995 | 803 | 0 | 0 | 0 | 0 | 795 | 0 | 0 | 0 | 8 |
| 1994 | 710 | 0 | 0 | 0 | 0 | 701 | 0 | 0 | 0 | 9 |
| 1993 | 732 | 0 | 0 | 0 | 0 | 725 | 0 | 0 | 0 | 7 |
| 1992 | 674 | 0 | 0 | 0 | 0 | 668 | 0 | 0 | 0 | 6 |
| 1991 | 573 | 0 | 0 | 0 | 0 | 558 | 0 | 0 | 0 | 15 |
| 1990 | 519 | 0 | 0 | 0 | 0 | 514 | 0 | 0 | 0 | 5 |
| 1989 | 562 | 0 | 0 | 0 | 0 | 556 | 0 | 0 | 0 | 6 |
| 1988 | 571 | 0 | 0 | 0 | 0 | 565 | 0 | 0 | 0 | 6 |
| 1987 | 485 | 0 | 0 | 0 | 0 | 482 | 0 | 0 | 0 | 3 |
| 1986 | 6 | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 0 |
| 1985 | 3 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| 1984 | 3 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| 1981 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| 1980 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>CPF</strong> | 29,792 records | 1951 to 2026 | 29,226 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 725 | 1 | 4 | 7 | 693 | 9 | 0 | 0 | 0 | 11 |
| 2025 | 588 | 2 | 5 | 43 | 517 | 1 | 0 | 0 | 0 | 20 |
| 2024 | 390 | 11 | 1 | 15 | 347 | 0 | 0 | 0 | 0 | 16 |
| 2023 | 425 | 4 | 0 | 5 | 402 | 1 | 0 | 0 | 0 | 13 |
| 2022 | 300 | 4 | 1 | 28 | 249 | 0 | 0 | 0 | 0 | 18 |
| 2021 | 308 | 3 | 5 | 51 | 231 | 4 | 0 | 0 | 0 | 14 |
| 2020 | 345 | 2 | 3 | 45 | 282 | 3 | 0 | 0 | 0 | 10 |
| 2019 | 477 | 0 | 0 | 46 | 400 | 4 | 0 | 0 | 0 | 27 |
| 2018 | 491 | 2 | 1 | 14 | 444 | 9 | 0 | 0 | 0 | 21 |
| 2017 | 525 | 0 | 1 | 23 | 472 | 3 | 0 | 0 | 0 | 26 |
| 2016 | 724 | 0 | 0 | 65 | 633 | 6 | 0 | 0 | 0 | 20 |
| 2015 | 592 | 1 | 0 | 60 | 511 | 5 | 0 | 0 | 0 | 15 |
| 2014 | 645 | 0 | 0 | 8 | 602 | 10 | 0 | 0 | 0 | 25 |
| 2013 | 702 | 1 | 1 | 44 | 625 | 9 | 0 | 0 | 0 | 22 |
| 2012 | 824 | 2 | 2 | 89 | 703 | 12 | 0 | 0 | 0 | 16 |
| 2011 | 905 | 1 | 0 | 23 | 803 | 59 | 0 | 0 | 0 | 19 |
| 2010 | 846 | 0 | 0 | 2 | 726 | 102 | 0 | 0 | 0 | 16 |
| 2009 | 991 | 3 | 0 | 4 | 779 | 167 | 0 | 0 | 0 | 38 |
| 2008 | 1,170 | 6 | 0 | 48 | 937 | 155 | 0 | 0 | 0 | 24 |
| 2007 | 1,045 | 6 | 0 | 29 | 819 | 167 | 0 | 0 | 0 | 24 |
| 2006 | 951 | 0 | 0 | 6 | 772 | 136 | 0 | 0 | 0 | 37 |
| 2005 | 1,080 | 7 | 1 | 51 | 821 | 161 | 0 | 0 | 0 | 39 |
| 2004 | 988 | 19 | 0 | 50 | 757 | 133 | 0 | 0 | 0 | 29 |
| 2003 | 1,616 | 22 | 0 | 52 | 1,351 | 169 | 0 | 0 | 0 | 22 |
| 2002 | 1,811 | 9 | 0 | 24 | 1,602 | 161 | 0 | 0 | 0 | 15 |
| 2001 | 836 | 0 | 0 | 2 | 643 | 187 | 0 | 0 | 0 | 4 |
| 2000 | 481 | 1 | 0 | 1 | 111 | 365 | 0 | 0 | 0 | 3 |
| 1999 | 476 | 0 | 0 | 0 | 91 | 385 | 0 | 0 | 0 | 0 |
| 1998 | 564 | 0 | 0 | 0 | 54 | 510 | 0 | 0 | 0 | 0 |
| 1997 | 571 | 0 | 0 | 0 | 65 | 506 | 0 | 0 | 0 | 0 |
| 1996 | 571 | 0 | 0 | 0 | 51 | 520 | 0 | 0 | 0 | 0 |
| 1995 | 637 | 0 | 0 | 0 | 23 | 610 | 0 | 0 | 0 | 4 |
| 1994 | 586 | 0 | 0 | 0 | 6 | 578 | 0 | 0 | 0 | 2 |
| 1993 | 686 | 0 | 0 | 0 | 3 | 681 | 0 | 0 | 0 | 2 |
| 1992 | 630 | 0 | 0 | 0 | 42 | 585 | 0 | 0 | 0 | 3 |
| 1991 | 628 | 0 | 0 | 0 | 14 | 613 | 0 | 0 | 0 | 1 |
| 1990 | 741 | 0 | 0 | 0 | 5 | 730 | 0 | 0 | 0 | 6 |
| 1989 | 613 | 0 | 0 | 0 | 8 | 604 | 0 | 0 | 0 | 1 |
| 1988 | 679 | 0 | 0 | 0 | 15 | 664 | 0 | 0 | 0 | 0 |
| 1987 | 1,394 | 0 | 0 | 0 | 2 | 1,389 | 0 | 0 | 0 | 3 |
| 1986 | 101 | 0 | 0 | 0 | 4 | 97 | 0 | 0 | 0 | 0 |
| 1985 | 34 | 0 | 0 | 0 | 2 | 32 | 0 | 0 | 0 | 0 |
| 1984 | 22 | 0 | 0 | 0 | 3 | 19 | 0 | 0 | 0 | 0 |
| 1983 | 23 | 0 | 0 | 0 | 3 | 20 | 0 | 0 | 0 | 0 |
| 1982 | 11 | 0 | 0 | 0 | 0 | 11 | 0 | 0 | 0 | 0 |
| 1981 | 6 | 0 | 0 | 0 | 1 | 5 | 0 | 0 | 0 | 0 |
| 1980 | 10 | 0 | 0 | 0 | 0 | 10 | 0 | 0 | 0 | 0 |
| 1979 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| 1978 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| 1977 | 9 | 0 | 0 | 0 | 3 | 6 | 0 | 0 | 0 | 0 |
| 1976 | 9 | 0 | 0 | 0 | 1 | 8 | 0 | 0 | 0 | 0 |
| 1975 | 2 | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 | 0 |
| 1974 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1951 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>CNC</strong> | 25,871 records | 1976 to 2026 | 25,704 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 573 | 0 | 233 | 0 | 95 | 221 | 0 | 0 | 0 | 24 |
| 2025 | 865 | 0 | 660 | 0 | 185 | 0 | 0 | 0 | 0 | 20 |
| 2024 | 961 | 1 | 627 | 0 | 313 | 2 | 0 | 0 | 0 | 18 |
| 2023 | 801 | 0 | 592 | 0 | 206 | 0 | 0 | 0 | 0 | 3 |
| 2022 | 829 | 0 | 787 | 0 | 35 | 6 | 0 | 0 | 0 | 1 |
| 2021 | 779 | 1 | 744 | 0 | 32 | 0 | 0 | 0 | 0 | 2 |
| 2020 | 546 | 0 | 513 | 0 | 26 | 1 | 0 | 0 | 0 | 6 |
| 2019 | 986 | 0 | 934 | 0 | 49 | 0 | 0 | 0 | 0 | 3 |
| 2018 | 955 | 0 | 896 | 0 | 56 | 0 | 0 | 0 | 0 | 3 |
| 2017 | 881 | 0 | 804 | 0 | 66 | 0 | 0 | 0 | 0 | 11 |
| 2016 | 894 | 0 | 826 | 0 | 62 | 2 | 0 | 0 | 0 | 4 |
| 2015 | 938 | 0 | 865 | 0 | 72 | 0 | 0 | 0 | 0 | 1 |
| 2014 | 819 | 0 | 723 | 0 | 88 | 3 | 0 | 0 | 0 | 5 |
| 2013 | 820 | 0 | 740 | 0 | 76 | 1 | 0 | 0 | 0 | 3 |
| 2012 | 863 | 0 | 778 | 0 | 79 | 0 | 0 | 0 | 0 | 6 |
| 2011 | 925 | 6 | 830 | 0 | 85 | 2 | 0 | 0 | 0 | 2 |
| 2010 | 872 | 7 | 749 | 0 | 105 | 5 | 0 | 0 | 0 | 6 |
| 2009 | 889 | 4 | 788 | 0 | 81 | 7 | 0 | 0 | 0 | 9 |
| 2008 | 968 | 6 | 832 | 0 | 122 | 2 | 0 | 0 | 0 | 6 |
| 2007 | 1,097 | 3 | 945 | 0 | 140 | 1 | 0 | 0 | 0 | 8 |
| 2006 | 933 | 0 | 782 | 0 | 141 | 1 | 0 | 0 | 0 | 9 |
| 2005 | 924 | 1 | 802 | 0 | 111 | 3 | 0 | 0 | 0 | 7 |
| 2004 | 593 | 4 | 535 | 0 | 52 | 0 | 0 | 0 | 0 | 2 |
| 2003 | 570 | 3 | 493 | 0 | 69 | 1 | 0 | 0 | 0 | 4 |
| 2002 | 458 | 59 | 354 | 0 | 27 | 17 | 0 | 0 | 0 | 1 |
| 2001 | 487 | 4 | 119 | 0 | 70 | 293 | 0 | 0 | 0 | 1 |
| 2000 | 409 | 1 | 1 | 0 | 5 | 402 | 0 | 0 | 0 | 0 |
| 1999 | 395 | 0 | 3 | 0 | 3 | 389 | 0 | 0 | 0 | 0 |
| 1998 | 364 | 0 | 0 | 0 | 2 | 362 | 0 | 0 | 0 | 0 |
| 1997 | 391 | 2 | 1 | 0 | 1 | 386 | 0 | 0 | 0 | 1 |
| 1996 | 367 | 0 | 0 | 0 | 2 | 365 | 0 | 0 | 0 | 0 |
| 1995 | 318 | 0 | 1 | 0 | 1 | 316 | 0 | 0 | 0 | 0 |
| 1994 | 375 | 0 | 0 | 0 | 0 | 375 | 0 | 0 | 0 | 0 |
| 1993 | 342 | 0 | 0 | 0 | 1 | 340 | 0 | 0 | 0 | 1 |
| 1992 | 302 | 1 | 0 | 0 | 0 | 301 | 0 | 0 | 0 | 0 |
| 1991 | 270 | 0 | 1 | 0 | 0 | 269 | 0 | 0 | 0 | 0 |
| 1990 | 282 | 1 | 1 | 0 | 0 | 280 | 0 | 0 | 0 | 0 |
| 1989 | 275 | 0 | 0 | 0 | 0 | 275 | 0 | 0 | 0 | 0 |
| 1988 | 276 | 0 | 1 | 0 | 1 | 274 | 0 | 0 | 0 | 0 |
| 1987 | 266 | 0 | 1 | 0 | 0 | 265 | 0 | 0 | 0 | 0 |
| 1986 | 10 | 0 | 1 | 0 | 0 | 9 | 0 | 0 | 0 | 0 |
| 1983 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 1976 | 2 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>PDW</strong> | 21,807 records | 1990 to 2026 | 21,629 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 548 | 0 | 0 | 0 | 2 | 545 | 0 | 0 | 0 | 1 |
| 2025 | 500 | 0 | 0 | 0 | 3 | 497 | 0 | 0 | 0 | 0 |
| 2024 | 549 | 0 | 0 | 0 | 4 | 545 | 0 | 0 | 0 | 0 |
| 2023 | 555 | 0 | 0 | 0 | 4 | 551 | 0 | 0 | 0 | 0 |
| 2022 | 548 | 0 | 0 | 0 | 4 | 544 | 0 | 0 | 0 | 0 |
| 2021 | 488 | 0 | 0 | 0 | 3 | 484 | 0 | 0 | 0 | 1 |
| 2020 | 483 | 0 | 0 | 0 | 2 | 481 | 0 | 0 | 0 | 0 |
| 2019 | 569 | 0 | 0 | 0 | 2 | 566 | 0 | 0 | 0 | 1 |
| 2018 | 522 | 0 | 0 | 0 | 4 | 518 | 0 | 0 | 0 | 0 |
| 2017 | 591 | 0 | 0 | 0 | 1 | 590 | 0 | 0 | 0 | 0 |
| 2016 | 587 | 0 | 0 | 0 | 5 | 582 | 0 | 0 | 0 | 0 |
| 2015 | 602 | 0 | 0 | 0 | 1 | 601 | 0 | 0 | 0 | 0 |
| 2014 | 515 | 0 | 0 | 0 | 4 | 511 | 0 | 0 | 0 | 0 |
| 2013 | 715 | 0 | 0 | 0 | 1 | 712 | 0 | 0 | 0 | 2 |
| 2012 | 592 | 0 | 0 | 0 | 2 | 588 | 0 | 0 | 0 | 2 |
| 2011 | 667 | 0 | 0 | 0 | 3 | 664 | 0 | 0 | 0 | 0 |
| 2010 | 648 | 0 | 0 | 0 | 2 | 645 | 0 | 0 | 0 | 1 |
| 2009 | 667 | 0 | 0 | 0 | 2 | 665 | 0 | 0 | 0 | 0 |
| 2008 | 637 | 0 | 0 | 0 | 3 | 632 | 0 | 0 | 0 | 2 |
| 2007 | 587 | 0 | 0 | 0 | 1 | 582 | 0 | 0 | 0 | 4 |
| 2006 | 545 | 0 | 0 | 0 | 1 | 538 | 0 | 0 | 0 | 6 |
| 2005 | 632 | 0 | 0 | 0 | 0 | 626 | 0 | 0 | 0 | 6 |
| 2004 | 584 | 0 | 0 | 0 | 0 | 577 | 0 | 0 | 0 | 7 |
| 2003 | 564 | 0 | 0 | 0 | 0 | 555 | 0 | 0 | 0 | 9 |
| 2002 | 592 | 0 | 0 | 0 | 0 | 587 | 0 | 0 | 0 | 5 |
| 2001 | 590 | 0 | 0 | 0 | 0 | 578 | 0 | 0 | 0 | 12 |
| 2000 | 633 | 0 | 0 | 0 | 0 | 617 | 0 | 0 | 0 | 16 |
| 1999 | 579 | 0 | 0 | 0 | 0 | 572 | 0 | 0 | 0 | 7 |
| 1998 | 600 | 0 | 0 | 0 | 0 | 589 | 0 | 0 | 0 | 11 |
| 1997 | 619 | 0 | 0 | 0 | 0 | 603 | 0 | 0 | 0 | 16 |
| 1996 | 612 | 0 | 0 | 0 | 0 | 606 | 0 | 0 | 0 | 6 |
| 1995 | 595 | 0 | 0 | 0 | 0 | 583 | 0 | 0 | 0 | 12 |
| 1994 | 606 | 0 | 0 | 0 | 0 | 596 | 0 | 0 | 0 | 10 |
| 1993 | 633 | 0 | 0 | 0 | 0 | 620 | 0 | 0 | 0 | 13 |
| 1992 | 618 | 0 | 0 | 0 | 0 | 613 | 0 | 0 | 0 | 5 |
| 1991 | 657 | 0 | 0 | 0 | 0 | 647 | 0 | 0 | 0 | 10 |
| 1990 | 578 | 0 | 0 | 0 | 0 | 565 | 0 | 0 | 0 | 13 |
</details>

<details>
<summary><strong>FSD</strong> | 15,844 records | 1979 to 2026 | 15,824 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 101 | 0 | 0 | 0 | 0 | 101 | 0 | 0 | 0 | 0 |
| 2025 | 110 | 0 | 0 | 0 | 0 | 110 | 0 | 0 | 0 | 0 |
| 2024 | 133 | 0 | 0 | 0 | 0 | 133 | 0 | 0 | 0 | 0 |
| 2023 | 153 | 0 | 0 | 0 | 0 | 153 | 0 | 0 | 0 | 0 |
| 2022 | 162 | 0 | 0 | 0 | 0 | 162 | 0 | 0 | 0 | 0 |
| 2021 | 165 | 0 | 0 | 0 | 0 | 165 | 0 | 0 | 0 | 0 |
| 2020 | 196 | 0 | 0 | 0 | 0 | 196 | 0 | 0 | 0 | 0 |
| 2019 | 239 | 0 | 0 | 0 | 0 | 238 | 0 | 0 | 0 | 1 |
| 2018 | 283 | 0 | 0 | 0 | 0 | 282 | 0 | 0 | 0 | 1 |
| 2017 | 322 | 0 | 0 | 0 | 0 | 319 | 0 | 0 | 0 | 3 |
| 2016 | 324 | 0 | 0 | 0 | 0 | 324 | 0 | 0 | 0 | 0 |
| 2015 | 346 | 0 | 0 | 0 | 0 | 345 | 0 | 0 | 0 | 1 |
| 2014 | 362 | 0 | 0 | 0 | 0 | 362 | 0 | 0 | 0 | 0 |
| 2013 | 404 | 0 | 0 | 0 | 0 | 404 | 0 | 0 | 0 | 0 |
| 2012 | 443 | 0 | 0 | 0 | 0 | 441 | 0 | 0 | 0 | 2 |
| 2011 | 430 | 0 | 0 | 0 | 0 | 430 | 0 | 0 | 0 | 0 |
| 2010 | 412 | 0 | 0 | 0 | 0 | 410 | 0 | 0 | 0 | 2 |
| 2009 | 400 | 0 | 0 | 0 | 0 | 398 | 0 | 0 | 0 | 2 |
| 2008 | 433 | 0 | 0 | 0 | 0 | 431 | 0 | 0 | 0 | 2 |
| 2007 | 456 | 0 | 0 | 0 | 0 | 455 | 0 | 0 | 0 | 1 |
| 2006 | 412 | 0 | 0 | 0 | 0 | 410 | 0 | 0 | 0 | 2 |
| 2005 | 449 | 0 | 0 | 0 | 0 | 449 | 0 | 0 | 0 | 0 |
| 2004 | 414 | 0 | 0 | 0 | 0 | 414 | 0 | 0 | 0 | 0 |
| 2003 | 371 | 0 | 0 | 0 | 0 | 371 | 0 | 0 | 0 | 0 |
| 2002 | 494 | 0 | 0 | 0 | 0 | 494 | 0 | 0 | 0 | 0 |
| 2001 | 445 | 0 | 0 | 0 | 0 | 445 | 0 | 0 | 0 | 0 |
| 2000 | 451 | 0 | 0 | 0 | 0 | 451 | 0 | 0 | 0 | 0 |
| 1999 | 402 | 0 | 0 | 0 | 0 | 402 | 0 | 0 | 0 | 0 |
| 1998 | 401 | 0 | 0 | 0 | 0 | 401 | 0 | 0 | 0 | 0 |
| 1997 | 546 | 0 | 0 | 0 | 0 | 546 | 0 | 0 | 0 | 0 |
| 1996 | 483 | 0 | 0 | 0 | 0 | 483 | 0 | 0 | 0 | 0 |
| 1995 | 496 | 0 | 0 | 0 | 0 | 496 | 0 | 0 | 0 | 0 |
| 1994 | 511 | 0 | 0 | 0 | 0 | 511 | 0 | 0 | 0 | 0 |
| 1993 | 521 | 0 | 0 | 0 | 0 | 520 | 0 | 0 | 0 | 1 |
| 1992 | 531 | 0 | 0 | 0 | 0 | 531 | 0 | 0 | 0 | 0 |
| 1991 | 493 | 0 | 0 | 0 | 0 | 492 | 0 | 0 | 0 | 1 |
| 1990 | 547 | 0 | 0 | 0 | 0 | 546 | 0 | 0 | 0 | 1 |
| 1989 | 503 | 0 | 0 | 0 | 0 | 503 | 0 | 0 | 0 | 0 |
| 1988 | 643 | 0 | 0 | 0 | 0 | 643 | 0 | 0 | 0 | 0 |
| 1987 | 811 | 0 | 0 | 0 | 0 | 811 | 0 | 0 | 0 | 0 |
| 1986 | 28 | 0 | 0 | 0 | 0 | 28 | 0 | 0 | 0 | 0 |
| 1985 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| 1984 | 3 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| 1983 | 7 | 0 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 0 |
| 1982 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1981 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| 1979 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>PCN</strong> | 9,515 records | 1947 to 2026 | 9,473 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 103 | 0 | 0 | 0 | 0 | 102 | 0 | 0 | 0 | 1 |
| 2025 | 103 | 0 | 0 | 0 | 0 | 103 | 0 | 0 | 0 | 0 |
| 2024 | 111 | 0 | 0 | 0 | 0 | 110 | 0 | 0 | 0 | 1 |
| 2023 | 96 | 0 | 0 | 0 | 0 | 96 | 0 | 0 | 0 | 0 |
| 2022 | 74 | 0 | 0 | 0 | 0 | 74 | 0 | 0 | 0 | 0 |
| 2021 | 93 | 0 | 0 | 0 | 0 | 93 | 0 | 0 | 0 | 0 |
| 2020 | 72 | 0 | 0 | 0 | 0 | 72 | 0 | 0 | 0 | 0 |
| 2019 | 140 | 0 | 0 | 0 | 0 | 140 | 0 | 0 | 0 | 0 |
| 2018 | 123 | 0 | 0 | 0 | 0 | 123 | 0 | 0 | 0 | 0 |
| 2017 | 160 | 0 | 0 | 0 | 0 | 160 | 0 | 0 | 0 | 0 |
| 2016 | 169 | 0 | 0 | 0 | 0 | 167 | 0 | 0 | 0 | 2 |
| 2015 | 142 | 0 | 0 | 0 | 0 | 141 | 0 | 0 | 0 | 1 |
| 2014 | 134 | 0 | 0 | 0 | 0 | 134 | 0 | 0 | 0 | 0 |
| 2013 | 148 | 0 | 0 | 0 | 0 | 148 | 0 | 0 | 0 | 0 |
| 2012 | 161 | 0 | 0 | 0 | 0 | 161 | 0 | 0 | 0 | 0 |
| 2011 | 171 | 0 | 0 | 0 | 0 | 171 | 0 | 0 | 0 | 0 |
| 2010 | 140 | 0 | 0 | 0 | 0 | 140 | 0 | 0 | 0 | 0 |
| 2009 | 156 | 0 | 0 | 0 | 0 | 156 | 0 | 0 | 0 | 0 |
| 2008 | 215 | 0 | 0 | 0 | 0 | 214 | 0 | 0 | 0 | 1 |
| 2007 | 232 | 0 | 0 | 0 | 0 | 230 | 0 | 0 | 0 | 2 |
| 2006 | 215 | 0 | 0 | 0 | 0 | 215 | 0 | 0 | 0 | 0 |
| 2005 | 203 | 0 | 0 | 0 | 0 | 201 | 0 | 0 | 0 | 2 |
| 2004 | 208 | 0 | 0 | 0 | 0 | 208 | 0 | 0 | 0 | 0 |
| 2003 | 242 | 0 | 0 | 0 | 0 | 241 | 0 | 0 | 0 | 1 |
| 2002 | 246 | 0 | 0 | 0 | 0 | 246 | 0 | 0 | 0 | 0 |
| 2001 | 305 | 0 | 0 | 0 | 0 | 301 | 0 | 0 | 0 | 4 |
| 2000 | 262 | 0 | 0 | 0 | 0 | 261 | 0 | 0 | 0 | 1 |
| 1999 | 259 | 0 | 0 | 0 | 0 | 257 | 0 | 0 | 0 | 2 |
| 1998 | 238 | 0 | 0 | 0 | 0 | 234 | 0 | 0 | 0 | 4 |
| 1997 | 281 | 0 | 0 | 0 | 0 | 281 | 0 | 0 | 0 | 0 |
| 1996 | 262 | 0 | 0 | 0 | 0 | 260 | 0 | 0 | 0 | 2 |
| 1995 | 241 | 0 | 0 | 0 | 0 | 241 | 0 | 0 | 0 | 0 |
| 1994 | 247 | 0 | 0 | 0 | 0 | 246 | 0 | 0 | 0 | 1 |
| 1993 | 270 | 0 | 0 | 0 | 0 | 268 | 0 | 0 | 0 | 2 |
| 1992 | 259 | 0 | 0 | 0 | 0 | 256 | 0 | 0 | 0 | 3 |
| 1991 | 265 | 0 | 0 | 0 | 0 | 263 | 0 | 0 | 0 | 2 |
| 1990 | 427 | 0 | 0 | 0 | 0 | 423 | 0 | 0 | 0 | 4 |
| 1989 | 654 | 0 | 0 | 0 | 0 | 652 | 0 | 0 | 0 | 2 |
| 1988 | 1,042 | 0 | 0 | 0 | 0 | 1,039 | 0 | 0 | 0 | 3 |
| 1987 | 380 | 0 | 0 | 0 | 0 | 379 | 0 | 0 | 0 | 1 |
| 1986 | 36 | 0 | 0 | 0 | 0 | 36 | 0 | 0 | 0 | 0 |
| 1985 | 41 | 0 | 0 | 0 | 0 | 41 | 0 | 0 | 0 | 0 |
| 1984 | 24 | 0 | 0 | 0 | 0 | 24 | 0 | 0 | 0 | 0 |
| 1983 | 23 | 0 | 0 | 0 | 0 | 23 | 0 | 0 | 0 | 0 |
| 1982 | 29 | 0 | 0 | 0 | 0 | 29 | 0 | 0 | 0 | 0 |
| 1981 | 26 | 0 | 0 | 0 | 0 | 26 | 0 | 0 | 0 | 0 |
| 1980 | 5 | 0 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 0 |
| 1979 | 12 | 0 | 0 | 0 | 0 | 12 | 0 | 0 | 0 | 0 |
| 1978 | 21 | 0 | 0 | 0 | 0 | 21 | 0 | 0 | 0 | 0 |
| 1977 | 12 | 0 | 0 | 0 | 0 | 12 | 0 | 0 | 0 | 0 |
| 1976 | 16 | 0 | 0 | 0 | 0 | 16 | 0 | 0 | 0 | 0 |
| 1975 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| 1974 | 7 | 0 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 0 |
| 1973 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| 1972 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1971 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1970 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1968 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1965 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1962 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1955 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1947 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>PTR</strong> | 6,562 records | 1959 to 2026 | 6,551 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 184 | 0 | 0 | 1 | 183 | 0 | 0 | 0 | 0 | 0 |
| 2025 | 181 | 1 | 0 | 8 | 172 | 0 | 0 | 0 | 0 | 0 |
| 2024 | 202 | 1 | 0 | 11 | 190 | 0 | 0 | 0 | 0 | 0 |
| 2023 | 194 | 1 | 1 | 9 | 183 | 0 | 0 | 0 | 0 | 0 |
| 2022 | 149 | 0 | 0 | 9 | 140 | 0 | 0 | 0 | 0 | 0 |
| 2021 | 171 | 0 | 0 | 11 | 160 | 0 | 0 | 0 | 0 | 0 |
| 2020 | 175 | 2 | 0 | 2 | 171 | 0 | 0 | 0 | 0 | 0 |
| 2019 | 224 | 1 | 0 | 2 | 221 | 0 | 0 | 0 | 0 | 0 |
| 2018 | 220 | 0 | 0 | 2 | 218 | 0 | 0 | 0 | 0 | 0 |
| 2017 | 229 | 0 | 0 | 0 | 229 | 0 | 0 | 0 | 0 | 0 |
| 2016 | 249 | 0 | 0 | 1 | 248 | 0 | 0 | 0 | 0 | 0 |
| 2015 | 241 | 0 | 0 | 0 | 241 | 0 | 0 | 0 | 0 | 0 |
| 2014 | 252 | 0 | 0 | 0 | 248 | 2 | 0 | 0 | 0 | 2 |
| 2013 | 264 | 0 | 0 | 1 | 262 | 0 | 0 | 0 | 0 | 1 |
| 2012 | 244 | 0 | 0 | 0 | 242 | 0 | 0 | 0 | 0 | 2 |
| 2011 | 259 | 0 | 0 | 0 | 258 | 0 | 0 | 0 | 0 | 1 |
| 2010 | 236 | 0 | 0 | 0 | 236 | 0 | 0 | 0 | 0 | 0 |
| 2009 | 256 | 0 | 0 | 0 | 255 | 0 | 0 | 0 | 0 | 1 |
| 2008 | 266 | 0 | 0 | 0 | 266 | 0 | 0 | 0 | 0 | 0 |
| 2007 | 325 | 0 | 0 | 1 | 321 | 0 | 0 | 0 | 0 | 3 |
| 2006 | 282 | 0 | 0 | 0 | 282 | 0 | 0 | 0 | 0 | 0 |
| 2005 | 295 | 0 | 0 | 0 | 294 | 0 | 0 | 0 | 0 | 1 |
| 2004 | 197 | 0 | 0 | 0 | 197 | 0 | 0 | 0 | 0 | 0 |
| 2003 | 191 | 0 | 0 | 1 | 190 | 0 | 0 | 0 | 0 | 0 |
| 2002 | 189 | 0 | 0 | 0 | 189 | 0 | 0 | 0 | 0 | 0 |
| 2001 | 162 | 0 | 0 | 0 | 162 | 0 | 0 | 0 | 0 | 0 |
| 2000 | 185 | 0 | 0 | 0 | 182 | 3 | 0 | 0 | 0 | 0 |
| 1999 | 225 | 0 | 0 | 1 | 61 | 163 | 0 | 0 | 0 | 0 |
| 1998 | 80 | 0 | 0 | 0 | 20 | 60 | 0 | 0 | 0 | 0 |
| 1997 | 79 | 0 | 0 | 0 | 13 | 66 | 0 | 0 | 0 | 0 |
| 1996 | 69 | 0 | 0 | 0 | 11 | 58 | 0 | 0 | 0 | 0 |
| 1995 | 67 | 0 | 0 | 0 | 9 | 58 | 0 | 0 | 0 | 0 |
| 1994 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1993 | 5 | 0 | 0 | 0 | 2 | 3 | 0 | 0 | 0 | 0 |
| 1992 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1989 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| 1986 | 2 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 0 |
| 1985 | 2 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 0 |
| 1984 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| 1981 | 2 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 0 |
| 1978 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1972 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| 1969 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| 1967 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| 1959 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>FMS</strong> | 5,199 records | 1974 to 2026 | 3,545 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 55 | 0 | 0 | 0 | 0 | 53 | 0 | 0 | 0 | 2 |
| 2025 | 65 | 0 | 0 | 0 | 0 | 65 | 0 | 0 | 0 | 0 |
| 2024 | 64 | 0 | 0 | 0 | 0 | 64 | 0 | 0 | 0 | 0 |
| 2023 | 60 | 0 | 0 | 0 | 0 | 60 | 0 | 0 | 0 | 0 |
| 2022 | 36 | 0 | 0 | 0 | 0 | 36 | 0 | 0 | 0 | 0 |
| 2021 | 31 | 0 | 0 | 0 | 0 | 31 | 0 | 0 | 0 | 0 |
| 2020 | 56 | 0 | 0 | 0 | 0 | 56 | 0 | 0 | 0 | 0 |
| 2019 | 134 | 0 | 0 | 0 | 0 | 134 | 0 | 0 | 0 | 0 |
| 2018 | 101 | 0 | 0 | 0 | 0 | 101 | 0 | 0 | 0 | 0 |
| 2017 | 137 | 0 | 0 | 0 | 0 | 136 | 0 | 0 | 0 | 1 |
| 2016 | 122 | 0 | 0 | 0 | 0 | 122 | 0 | 0 | 0 | 0 |
| 2015 | 149 | 0 | 0 | 0 | 0 | 149 | 0 | 0 | 0 | 0 |
| 2014 | 124 | 0 | 0 | 0 | 0 | 124 | 0 | 0 | 0 | 0 |
| 2013 | 123 | 0 | 0 | 0 | 0 | 123 | 0 | 0 | 0 | 0 |
| 2012 | 160 | 0 | 0 | 0 | 0 | 158 | 0 | 0 | 0 | 2 |
| 2011 | 106 | 0 | 0 | 0 | 0 | 106 | 0 | 0 | 0 | 0 |
| 2010 | 151 | 0 | 0 | 0 | 0 | 147 | 0 | 0 | 0 | 4 |
| 2009 | 121 | 0 | 0 | 0 | 0 | 121 | 0 | 0 | 0 | 0 |
| 2008 | 176 | 0 | 0 | 0 | 0 | 176 | 0 | 0 | 0 | 0 |
| 2007 | 120 | 0 | 0 | 0 | 0 | 120 | 0 | 0 | 0 | 0 |
| 2006 | 95 | 0 | 0 | 0 | 0 | 95 | 0 | 0 | 0 | 0 |
| 2005 | 82 | 0 | 0 | 0 | 0 | 82 | 0 | 0 | 0 | 0 |
| 2004 | 84 | 0 | 0 | 0 | 0 | 84 | 0 | 0 | 0 | 0 |
| 2003 | 66 | 0 | 0 | 0 | 0 | 65 | 0 | 0 | 0 | 1 |
| 2002 | 59 | 0 | 0 | 0 | 0 | 58 | 0 | 0 | 0 | 1 |
| 2001 | 151 | 0 | 0 | 0 | 0 | 35 | 0 | 0 | 0 | 116 |
| 2000 | 201 | 0 | 0 | 0 | 0 | 66 | 0 | 0 | 0 | 135 |
| 1999 | 242 | 0 | 0 | 0 | 0 | 82 | 0 | 0 | 0 | 160 |
| 1998 | 175 | 0 | 0 | 0 | 0 | 43 | 0 | 0 | 0 | 132 |
| 1997 | 193 | 0 | 0 | 0 | 0 | 61 | 0 | 0 | 0 | 132 |
| 1996 | 271 | 0 | 0 | 0 | 0 | 123 | 0 | 0 | 0 | 148 |
| 1995 | 223 | 0 | 0 | 0 | 0 | 105 | 0 | 0 | 0 | 118 |
| 1994 | 241 | 0 | 0 | 0 | 0 | 109 | 0 | 0 | 0 | 132 |
| 1993 | 229 | 0 | 0 | 0 | 0 | 93 | 0 | 0 | 0 | 136 |
| 1992 | 153 | 0 | 0 | 0 | 0 | 32 | 0 | 0 | 0 | 121 |
| 1991 | 116 | 0 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 109 |
| 1990 | 101 | 0 | 0 | 0 | 0 | 66 | 0 | 0 | 0 | 35 |
| 1989 | 106 | 0 | 0 | 0 | 0 | 105 | 0 | 0 | 0 | 1 |
| 1988 | 66 | 0 | 0 | 0 | 0 | 61 | 0 | 0 | 0 | 5 |
| 1987 | 108 | 0 | 0 | 0 | 0 | 25 | 0 | 0 | 0 | 83 |
| 1986 | 24 | 0 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 19 |
| 1985 | 22 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 18 |
| 1984 | 11 | 0 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 6 |
| 1983 | 12 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 8 |
| 1982 | 12 | 0 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 7 |
| 1981 | 10 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 6 |
| 1980 | 5 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 1 |
| 1979 | 6 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 2 |
| 1978 | 4 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 2 |
| 1977 | 23 | 0 | 0 | 0 | 0 | 18 | 0 | 0 | 0 | 5 |
| 1976 | 10 | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 4 |
| 1975 | 5 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 2 |
| 1974 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>APP</strong> | 5,045 records | 1987 to 2026 | 5,035 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 94 | 0 | 0 | 0 | 93 | 1 | 0 | 0 | 0 | 0 |
| 2025 | 69 | 0 | 0 | 0 | 67 | 0 | 0 | 0 | 0 | 2 |
| 2024 | 125 | 0 | 0 | 0 | 125 | 0 | 0 | 0 | 0 | 0 |
| 2023 | 20 | 0 | 0 | 0 | 20 | 0 | 0 | 0 | 0 | 0 |
| 2022 | 12 | 0 | 0 | 0 | 12 | 0 | 0 | 0 | 0 | 0 |
| 2021 | 28 | 0 | 0 | 0 | 28 | 0 | 0 | 0 | 0 | 0 |
| 2020 | 48 | 0 | 0 | 0 | 48 | 0 | 0 | 0 | 0 | 0 |
| 2019 | 126 | 0 | 0 | 0 | 126 | 0 | 0 | 0 | 0 | 0 |
| 2018 | 144 | 0 | 0 | 0 | 144 | 0 | 0 | 0 | 0 | 0 |
| 2017 | 151 | 0 | 0 | 0 | 151 | 0 | 0 | 0 | 0 | 0 |
| 2016 | 141 | 0 | 0 | 0 | 140 | 0 | 0 | 0 | 0 | 1 |
| 2015 | 196 | 0 | 0 | 0 | 195 | 1 | 0 | 0 | 0 | 0 |
| 2014 | 162 | 0 | 0 | 0 | 160 | 2 | 0 | 0 | 0 | 0 |
| 2013 | 213 | 0 | 0 | 0 | 211 | 2 | 0 | 0 | 0 | 0 |
| 2012 | 199 | 0 | 0 | 0 | 197 | 2 | 0 | 0 | 0 | 0 |
| 2011 | 124 | 0 | 0 | 0 | 119 | 5 | 0 | 0 | 0 | 0 |
| 2010 | 126 | 0 | 0 | 0 | 124 | 2 | 0 | 0 | 0 | 0 |
| 2009 | 166 | 0 | 0 | 0 | 161 | 5 | 0 | 0 | 0 | 0 |
| 2008 | 237 | 0 | 0 | 0 | 221 | 16 | 0 | 0 | 0 | 0 |
| 2007 | 209 | 0 | 0 | 0 | 189 | 19 | 0 | 0 | 0 | 1 |
| 2006 | 150 | 0 | 0 | 0 | 141 | 9 | 0 | 0 | 0 | 0 |
| 2005 | 150 | 0 | 0 | 0 | 141 | 8 | 0 | 0 | 0 | 1 |
| 2004 | 116 | 0 | 0 | 0 | 93 | 23 | 0 | 0 | 0 | 0 |
| 2003 | 62 | 0 | 0 | 0 | 54 | 8 | 0 | 0 | 0 | 0 |
| 2002 | 117 | 0 | 0 | 0 | 109 | 8 | 0 | 0 | 0 | 0 |
| 2001 | 208 | 0 | 0 | 0 | 127 | 80 | 0 | 0 | 0 | 1 |
| 2000 | 109 | 0 | 0 | 0 | 24 | 85 | 0 | 0 | 0 | 0 |
| 1999 | 93 | 0 | 0 | 0 | 26 | 67 | 0 | 0 | 0 | 0 |
| 1998 | 99 | 0 | 0 | 0 | 9 | 90 | 0 | 0 | 0 | 0 |
| 1997 | 75 | 0 | 0 | 0 | 2 | 73 | 0 | 0 | 0 | 0 |
| 1996 | 76 | 0 | 0 | 0 | 0 | 76 | 0 | 0 | 0 | 0 |
| 1995 | 109 | 0 | 0 | 0 | 1 | 108 | 0 | 0 | 0 | 0 |
| 1994 | 235 | 0 | 0 | 0 | 0 | 234 | 0 | 0 | 0 | 1 |
| 1993 | 213 | 0 | 0 | 0 | 0 | 213 | 0 | 0 | 0 | 0 |
| 1992 | 146 | 0 | 0 | 0 | 1 | 145 | 0 | 0 | 0 | 0 |
| 1991 | 143 | 0 | 0 | 0 | 0 | 141 | 0 | 0 | 0 | 2 |
| 1990 | 169 | 0 | 0 | 0 | 1 | 168 | 0 | 0 | 0 | 0 |
| 1989 | 143 | 0 | 0 | 0 | 1 | 141 | 0 | 0 | 0 | 1 |
| 1988 | 40 | 0 | 0 | 0 | 0 | 40 | 0 | 0 | 0 | 0 |
| 1987 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>CCH</strong> | 4,862 records | 2001 to 2024 | 0 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2024 | 522 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 522 |
| 2019 | 982 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 982 |
| 2018 | 173 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 173 |
| 2014 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| 2013 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| 2012 | 1,147 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1,147 |
| 2007 | 534 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 534 |
| 2006 | 13 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 13 |
| 2005 | 935 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 935 |
| 2004 | 83 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 83 |
| 2003 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| 2002 | 469 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 469 |
| 2001 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
</details>

<details>
<summary><strong>PGN</strong> | 4,197 records | 1962 to 2026 | 4,182 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 192 | 0 | 0 | 0 | 0 | 192 | 0 | 0 | 0 | 0 |
| 2025 | 275 | 0 | 0 | 0 | 0 | 272 | 0 | 0 | 0 | 3 |
| 2024 | 286 | 0 | 0 | 0 | 0 | 286 | 0 | 0 | 0 | 0 |
| 2023 | 208 | 0 | 0 | 0 | 0 | 208 | 0 | 0 | 0 | 0 |
| 2022 | 135 | 0 | 0 | 0 | 0 | 135 | 0 | 0 | 0 | 0 |
| 2021 | 94 | 0 | 0 | 0 | 0 | 94 | 0 | 0 | 0 | 0 |
| 2020 | 62 | 0 | 0 | 0 | 0 | 62 | 0 | 0 | 0 | 0 |
| 2019 | 93 | 0 | 0 | 0 | 0 | 93 | 0 | 0 | 0 | 0 |
| 2018 | 110 | 0 | 0 | 0 | 0 | 110 | 0 | 0 | 0 | 0 |
| 2017 | 95 | 0 | 0 | 0 | 0 | 93 | 0 | 0 | 0 | 2 |
| 2016 | 96 | 0 | 0 | 0 | 0 | 96 | 0 | 0 | 0 | 0 |
| 2015 | 73 | 0 | 0 | 0 | 0 | 73 | 0 | 0 | 0 | 0 |
| 2014 | 71 | 0 | 0 | 0 | 0 | 71 | 0 | 0 | 0 | 0 |
| 2013 | 63 | 0 | 0 | 0 | 0 | 63 | 0 | 0 | 0 | 0 |
| 2012 | 48 | 0 | 0 | 0 | 0 | 48 | 0 | 0 | 0 | 0 |
| 2011 | 51 | 0 | 0 | 0 | 0 | 51 | 0 | 0 | 0 | 0 |
| 2010 | 63 | 0 | 0 | 0 | 0 | 63 | 0 | 0 | 0 | 0 |
| 2009 | 63 | 0 | 0 | 0 | 0 | 63 | 0 | 0 | 0 | 0 |
| 2008 | 66 | 0 | 0 | 0 | 0 | 66 | 0 | 0 | 0 | 0 |
| 2007 | 66 | 0 | 0 | 0 | 0 | 66 | 0 | 0 | 0 | 0 |
| 2006 | 64 | 0 | 0 | 0 | 0 | 64 | 0 | 0 | 0 | 0 |
| 2005 | 90 | 0 | 0 | 0 | 0 | 89 | 0 | 0 | 0 | 1 |
| 2004 | 52 | 0 | 0 | 0 | 0 | 51 | 0 | 0 | 0 | 1 |
| 2003 | 63 | 0 | 0 | 0 | 0 | 63 | 0 | 0 | 0 | 0 |
| 2002 | 51 | 0 | 0 | 0 | 0 | 50 | 0 | 0 | 0 | 1 |
| 2001 | 70 | 0 | 0 | 0 | 0 | 70 | 0 | 0 | 0 | 0 |
| 2000 | 60 | 0 | 0 | 0 | 0 | 60 | 0 | 0 | 0 | 0 |
| 1999 | 72 | 0 | 0 | 0 | 0 | 72 | 0 | 0 | 0 | 0 |
| 1998 | 80 | 0 | 0 | 0 | 0 | 77 | 0 | 0 | 0 | 3 |
| 1997 | 74 | 0 | 0 | 0 | 0 | 72 | 0 | 0 | 0 | 2 |
| 1996 | 88 | 0 | 0 | 0 | 0 | 88 | 0 | 0 | 0 | 0 |
| 1995 | 117 | 0 | 0 | 0 | 0 | 116 | 0 | 0 | 0 | 1 |
| 1994 | 121 | 0 | 0 | 0 | 0 | 120 | 0 | 0 | 0 | 1 |
| 1993 | 109 | 0 | 0 | 0 | 0 | 109 | 0 | 0 | 0 | 0 |
| 1992 | 93 | 0 | 0 | 0 | 0 | 93 | 0 | 0 | 0 | 0 |
| 1991 | 109 | 0 | 0 | 0 | 0 | 109 | 0 | 0 | 0 | 0 |
| 1990 | 142 | 0 | 0 | 0 | 0 | 142 | 0 | 0 | 0 | 0 |
| 1989 | 163 | 0 | 0 | 0 | 0 | 163 | 0 | 0 | 0 | 0 |
| 1988 | 204 | 0 | 0 | 0 | 0 | 204 | 0 | 0 | 0 | 0 |
| 1987 | 107 | 0 | 0 | 0 | 0 | 107 | 0 | 0 | 0 | 0 |
| 1986 | 11 | 0 | 0 | 0 | 0 | 11 | 0 | 0 | 0 | 0 |
| 1985 | 8 | 0 | 0 | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| 1984 | 12 | 0 | 0 | 0 | 0 | 12 | 0 | 0 | 0 | 0 |
| 1983 | 5 | 0 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 0 |
| 1982 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| 1981 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| 1980 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| 1979 | 3 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| 1978 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| 1977 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| 1976 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1975 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1974 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| 1962 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>FPT</strong> | 3,880 records | 1974 to 2026 | 743 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 207 | 0 | 0 | 0 | 0 | 206 | 0 | 0 | 0 | 1 |
| 2025 | 212 | 0 | 0 | 0 | 0 | 204 | 0 | 0 | 0 | 8 |
| 2024 | 165 | 0 | 0 | 0 | 0 | 159 | 0 | 0 | 0 | 6 |
| 2023 | 170 | 0 | 0 | 0 | 0 | 159 | 0 | 0 | 0 | 11 |
| 2022 | 161 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 161 |
| 2021 | 144 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 144 |
| 2020 | 128 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 128 |
| 2019 | 142 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 142 |
| 2018 | 197 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 197 |
| 2017 | 152 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 152 |
| 2016 | 160 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 160 |
| 2015 | 167 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 167 |
| 2014 | 138 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 138 |
| 2013 | 142 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 142 |
| 2012 | 121 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 121 |
| 2011 | 137 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 137 |
| 2010 | 172 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 172 |
| 2009 | 163 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 163 |
| 2008 | 129 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 128 |
| 2007 | 118 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 115 |
| 2006 | 124 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 123 |
| 2005 | 134 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 132 |
| 2004 | 118 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 117 |
| 2003 | 150 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 148 |
| 2002 | 191 | 0 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 186 |
| 2001 | 35 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 35 |
| 1986 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| 1985 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| 1974 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
</details>

<details>
<summary><strong>FLD</strong> | 2,824 records | 1997 to 2026 | 2,824 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 91 | 0 | 0 | 0 | 0 | 91 | 0 | 0 | 0 | 0 |
| 2025 | 98 | 0 | 0 | 0 | 0 | 98 | 0 | 0 | 0 | 0 |
| 2024 | 123 | 0 | 0 | 0 | 0 | 123 | 0 | 0 | 0 | 0 |
| 2023 | 113 | 0 | 0 | 0 | 0 | 113 | 0 | 0 | 0 | 0 |
| 2022 | 125 | 0 | 0 | 0 | 0 | 125 | 0 | 0 | 0 | 0 |
| 2021 | 103 | 0 | 0 | 0 | 0 | 103 | 0 | 0 | 0 | 0 |
| 2020 | 77 | 0 | 0 | 0 | 0 | 77 | 0 | 0 | 0 | 0 |
| 2019 | 84 | 0 | 0 | 0 | 0 | 84 | 0 | 0 | 0 | 0 |
| 2018 | 78 | 0 | 0 | 0 | 0 | 78 | 0 | 0 | 0 | 0 |
| 2017 | 108 | 0 | 0 | 0 | 0 | 108 | 0 | 0 | 0 | 0 |
| 2016 | 103 | 0 | 0 | 0 | 0 | 103 | 0 | 0 | 0 | 0 |
| 2015 | 101 | 0 | 0 | 0 | 0 | 101 | 0 | 0 | 0 | 0 |
| 2014 | 116 | 0 | 0 | 0 | 0 | 116 | 0 | 0 | 0 | 0 |
| 2013 | 91 | 0 | 0 | 0 | 0 | 91 | 0 | 0 | 0 | 0 |
| 2012 | 114 | 0 | 0 | 0 | 0 | 114 | 0 | 0 | 0 | 0 |
| 2011 | 93 | 0 | 0 | 0 | 0 | 93 | 0 | 0 | 0 | 0 |
| 2010 | 105 | 0 | 0 | 0 | 0 | 105 | 0 | 0 | 0 | 0 |
| 2009 | 69 | 0 | 0 | 0 | 0 | 69 | 0 | 0 | 0 | 0 |
| 2008 | 109 | 0 | 0 | 0 | 0 | 109 | 0 | 0 | 0 | 0 |
| 2007 | 124 | 0 | 0 | 0 | 0 | 124 | 0 | 0 | 0 | 0 |
| 2006 | 125 | 0 | 0 | 0 | 0 | 125 | 0 | 0 | 0 | 0 |
| 2005 | 129 | 0 | 0 | 0 | 0 | 129 | 0 | 0 | 0 | 0 |
| 2004 | 126 | 0 | 0 | 0 | 0 | 126 | 0 | 0 | 0 | 0 |
| 2003 | 117 | 0 | 0 | 0 | 0 | 117 | 0 | 0 | 0 | 0 |
| 2002 | 109 | 0 | 0 | 0 | 0 | 109 | 0 | 0 | 0 | 0 |
| 2001 | 98 | 0 | 0 | 0 | 0 | 98 | 0 | 0 | 0 | 0 |
| 2000 | 94 | 0 | 0 | 0 | 0 | 94 | 0 | 0 | 0 | 0 |
| 1997 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>DPO</strong> | 1,357 records | 1991 to 2001 | 1,351 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2001 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1992 | 317 | 0 | 0 | 0 | 0 | 315 | 0 | 0 | 0 | 2 |
| 1991 | 1,039 | 0 | 0 | 0 | 0 | 1,035 | 0 | 0 | 0 | 4 |
</details>

<details>
<summary><strong>ALM</strong> | 898 records | 1987 to 2002 | 897 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2002 | 31 | 0 | 0 | 0 | 29 | 2 | 0 | 0 | 0 | 0 |
| 2001 | 42 | 0 | 0 | 0 | 20 | 22 | 0 | 0 | 0 | 0 |
| 2000 | 61 | 0 | 0 | 0 | 10 | 51 | 0 | 0 | 0 | 0 |
| 1999 | 52 | 0 | 0 | 0 | 2 | 50 | 0 | 0 | 0 | 0 |
| 1998 | 67 | 0 | 0 | 0 | 1 | 66 | 0 | 0 | 0 | 0 |
| 1997 | 64 | 0 | 0 | 0 | 2 | 62 | 0 | 0 | 0 | 0 |
| 1996 | 58 | 0 | 0 | 0 | 0 | 58 | 0 | 0 | 0 | 0 |
| 1995 | 66 | 0 | 0 | 0 | 0 | 66 | 0 | 0 | 0 | 0 |
| 1994 | 56 | 0 | 0 | 0 | 0 | 56 | 0 | 0 | 0 | 0 |
| 1993 | 64 | 0 | 0 | 0 | 0 | 63 | 0 | 0 | 0 | 1 |
| 1992 | 67 | 0 | 0 | 0 | 0 | 67 | 0 | 0 | 0 | 0 |
| 1991 | 87 | 0 | 0 | 0 | 0 | 87 | 0 | 0 | 0 | 0 |
| 1990 | 86 | 0 | 0 | 0 | 0 | 86 | 0 | 0 | 0 | 0 |
| 1989 | 73 | 0 | 0 | 0 | 0 | 73 | 0 | 0 | 0 | 0 |
| 1988 | 23 | 0 | 0 | 0 | 0 | 23 | 0 | 0 | 0 | 0 |
| 1987 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>CJC</strong> | 281 records | 1987 to 2026 | 281 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 7 | 0 | 0 | 0 | 5 | 2 | 0 | 0 | 0 | 0 |
| 2025 | 4 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 | 0 |
| 2024 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| 2023 | 4 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 | 0 |
| 2022 | 4 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 | 0 |
| 2021 | 6 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 0 | 0 |
| 2020 | 3 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| 2019 | 8 | 0 | 0 | 0 | 8 | 0 | 0 | 0 | 0 | 0 |
| 2018 | 5 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 0 | 0 |
| 2017 | 10 | 0 | 0 | 0 | 10 | 0 | 0 | 0 | 0 | 0 |
| 2016 | 3 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| 2015 | 2 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 0 |
| 2014 | 3 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| 2013 | 3 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| 2012 | 5 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 0 | 0 |
| 2011 | 9 | 0 | 0 | 0 | 9 | 0 | 0 | 0 | 0 | 0 |
| 2010 | 5 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 0 | 0 |
| 2009 | 4 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 | 0 |
| 2008 | 6 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 0 | 0 |
| 2007 | 3 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 | 0 |
| 2006 | 6 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 0 | 0 |
| 2005 | 12 | 0 | 0 | 0 | 12 | 0 | 0 | 0 | 0 | 0 |
| 2004 | 11 | 0 | 0 | 0 | 11 | 0 | 0 | 0 | 0 | 0 |
| 2003 | 12 | 0 | 0 | 0 | 12 | 0 | 0 | 0 | 0 | 0 |
| 2002 | 11 | 0 | 0 | 0 | 10 | 1 | 0 | 0 | 0 | 0 |
| 2001 | 15 | 0 | 0 | 0 | 9 | 6 | 0 | 0 | 0 | 0 |
| 2000 | 14 | 0 | 0 | 0 | 5 | 9 | 0 | 0 | 0 | 0 |
| 1999 | 6 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 0 | 0 |
| 1998 | 9 | 0 | 0 | 0 | 5 | 4 | 0 | 0 | 0 | 0 |
| 1997 | 5 | 0 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 0 |
| 1996 | 11 | 0 | 0 | 0 | 3 | 8 | 0 | 0 | 0 | 0 |
| 1995 | 10 | 0 | 0 | 0 | 0 | 10 | 0 | 0 | 0 | 0 |
| 1994 | 6 | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 0 |
| 1993 | 13 | 0 | 0 | 0 | 1 | 12 | 0 | 0 | 0 | 0 |
| 1992 | 21 | 0 | 0 | 0 | 1 | 20 | 0 | 0 | 0 | 0 |
| 1991 | 5 | 0 | 0 | 0 | 0 | 5 | 0 | 0 | 0 | 0 |
| 1990 | 10 | 0 | 0 | 0 | 1 | 9 | 0 | 0 | 0 | 0 |
| 1989 | 8 | 0 | 0 | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| 1987 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>PPF</strong> | 227 records | 1987 to 1999 | 227 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1999 | 19 | 0 | 0 | 0 | 1 | 18 | 0 | 0 | 0 | 0 |
| 1998 | 27 | 0 | 0 | 0 | 1 | 26 | 0 | 0 | 0 | 0 |
| 1997 | 18 | 0 | 0 | 0 | 0 | 18 | 0 | 0 | 0 | 0 |
| 1996 | 23 | 0 | 0 | 0 | 0 | 23 | 0 | 0 | 0 | 0 |
| 1995 | 21 | 0 | 0 | 0 | 0 | 21 | 0 | 0 | 0 | 0 |
| 1994 | 25 | 0 | 0 | 0 | 0 | 25 | 0 | 0 | 0 | 0 |
| 1993 | 28 | 0 | 0 | 0 | 0 | 28 | 0 | 0 | 0 | 0 |
| 1992 | 17 | 0 | 0 | 0 | 0 | 17 | 0 | 0 | 0 | 0 |
| 1991 | 25 | 0 | 0 | 0 | 0 | 25 | 0 | 0 | 0 | 0 |
| 1990 | 8 | 0 | 0 | 0 | 0 | 8 | 0 | 0 | 0 | 0 |
| 1989 | 7 | 0 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 0 |
| 1988 | 7 | 0 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 0 |
| 1987 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>PED</strong> | 205 records | 2008 to 2013 | 205 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2013 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| 2012 | 92 | 0 | 0 | 0 | 0 | 92 | 0 | 0 | 0 | 0 |
| 2011 | 24 | 0 | 0 | 0 | 0 | 24 | 0 | 0 | 0 | 0 |
| 2010 | 43 | 0 | 0 | 0 | 0 | 43 | 0 | 0 | 0 | 0 |
| 2009 | 36 | 0 | 0 | 0 | 0 | 36 | 0 | 0 | 0 | 0 |
| 2008 | 6 | 0 | 0 | 0 | 0 | 6 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>(none)</strong> | 24 records | 1989 to 2006 | 24 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2006 | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| 2002 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| 2001 | 3 | 1 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| 2000 | 2 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1998 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1996 | 4 | 0 | 0 | 0 | 1 | 3 | 0 | 0 | 0 | 0 |
| 1994 | 4 | 1 | 0 | 0 | 1 | 2 | 0 | 0 | 0 | 0 |
| 1993 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1992 | 3 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| 1991 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1990 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| 1989 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>CMS</strong> | 9 records | 1982 to 1987 | 9 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1987 | 7 | 0 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 0 |
| 1986 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| 1982 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>CXX</strong> | 1 records | 2026 | 1 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2026 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
</details>

<details>
<summary><strong>PMH</strong> | 1 records | 2014 | 0 captured</summary>

| Filing year | Records | Completed | Core | Partial | Docket only | Docket complete | Indexed | Discovered | No match | Restricted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2014 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
</details>

## Tentative Rulings

| Calendar | Rulings | Hearing days | First hearing | Latest hearing | Dates checked | Latest check¹ |
|---|---:|---:|---|---|---:|---|
| 204 · Probate | 211,772 | 4,813 | 1999-04-07 | 2026-12-15 | 7,416 | 2026-12-15 |
| 301 · Discovery | 6,135 | 513 | 2024-03-19 | 2026-12-14 | 676 | 2026-12-15 |
| 302 · Civil Law and Motion | 125,204 | 6,138 | 2001-10-22 | 2026-12-14 | 7,450 | 2026-12-15 |
| 304 · Asbestos Law and Motion | 6,260 | 1,302 | 2010-01-11 | 2026-12-15 | 4,272 | 2026-12-15 |
| 304 · Asbestos Discovery | 1,477 | 494 | 2010-01-12 | 2026-10-27 | 1,861 | 2026-12-15 |
| 501 · Real Property | 37,004 | 3,676 | 2011-10-18 | 2026-12-14 | 5,346 | 2026-12-15 |

¹ Hearing days count distinct court dates with rulings. Dates checked include dates with an archived calendar response even when no ruling was posted. The last column is the latest calendar date checked. It can be later than the retrieval date.

Probate includes 1 ruling dated before the regular coverage beginning April 5, 2000.

[T&Cs](https://amyc.us/terms)
