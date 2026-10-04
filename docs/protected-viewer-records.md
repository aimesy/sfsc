---
visibility: non-public:private
---

The viewer loads browse metadata in batches and complete source records individually.
The gate meters selected judgment cases, OCR documents, dockets, and tentative
rulings before their response reaches a reader. Protected responses are private
and are never cached in the browser or a shared downstream cache. Internal
GitHub reads remain cached behind that gate.

Judgment requests use `/master/data/judgments/cases/<CASE>.json`. The private
`sfsc-data` workflow `viewer-record-ranges.yml` validates complete JSON object
boundaries and publishes small indexes pointing into preserved immutable source
shards. The Worker requires an exact upstream byte range and returns one case.
It rejects public requests for full source shards, tables, and range indexes at
both `master` and historical commits.

OCR uses `/master/data/ocr-records/<SHA256>.json` when an individual JSON sidecar
is unavailable. Its private range index binds the exact row bytes to a digest,
the PDF identity, and complete text. The old OCR index URL resolves to text-free
browse metadata. Release archives missing from the canonical repository remain
explicitly unavailable; the preparation workflow records those omissions. It
does not broaden credentials, substitute empty text, or remove original files.

The slim-site build projects tentative metadata and private text assets from its
temporary build inputs. Original upstream Parquets remain preserved. Public
`/data/tentative-record/<DEPT>/<ROW_HASH>.json` requests select one complete row,
including administrative and CourtCall notes. The original full Parquet paths
and internal text assets are blocked. Every static path runs the site Worker
first, including escaped aliases, so private text assets cannot bypass it.

The account uses Workers Paid. The existing document/session quotas still apply.
Checks: `test_data_worker.mjs`, `test_site_worker.mjs`,
`test_protected_records.mjs`, `test_viewer_ocr.mjs`,
`test_tentative_record.mjs`, `test_tentative_viewer.mjs`,
`test_build_tentative_access.py`, and `test_prepare_worker_assets.mjs`.
