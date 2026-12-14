"""visibility: non-public:private

Derive metadata Parquets and internal full-text NDJSON from private build inputs.
The complete upstream corpus is preserved in the private data repository.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
from collections import defaultdict
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

META_PREFIX = "__SFSC_METADATA__"
ROOT = Path(__file__).resolve().parents[1]
REQUIRED = ("department", "case_number", "case_title", "court_date", "hearing_time", "calendar_matter", "judge", "ruling", "row_hash", "calendar_kind")
ID = re.compile(r"^[0-9a-f]{40}$")
SOURCE = re.compile(r"^tentatives-([0-9]{1,6})\.parquet$")
MAX_SHARD_BYTES = 20 * 1024 * 1024


def encode(row):
    return json.dumps(row, ensure_ascii=False, separators=(",", ":"))


def build(data_root: Path, html_path: Path) -> dict:
    report = {"visibility": "non-public:private", "departments": {}, "rows": 0}
    sources = sorted(path for path in data_root.glob("tentatives-*.parquet") if SOURCE.fullmatch(path.name))
    if not sources:
        raise ValueError("No tentative department source tables found")
    for source in sources:
        department = SOURCE.fullmatch(source.name).group(1)
        before = hashlib.sha256(source.read_bytes()).hexdigest()
        rows = pq.read_table(source).to_pylist()
        extras_path = data_root / f"tentatives-{department}-extras.parquet"
        extras = {}
        if extras_path.exists():
            for row in pq.read_table(extras_path).to_pylist():
                key = row["row_hash"]
                if key in extras and extras[key] != row:
                    raise ValueError(f"Conflicting notes for tentative ID in department {department}")
                extras[key] = row
        classifier_rows = [dict(row, **{key: value for key, value in extras.get(row.get("row_hash"), {}).items() if key in ("ruling_admin", "ruling_courtcall")}) for row in rows]
        result = subprocess.run(["node", str(ROOT / "scripts" / "tentative_metadata_classifier.mjs"), str(html_path)], input=encode(classifier_rows), text=True, encoding="utf-8", capture_output=True, check=True)
        derived = json.loads(result.stdout)
        if len(derived) != len(rows):
            raise ValueError(f"Classifier row count mismatch for department {department}")
        indexes = []
        shards = defaultdict(dict)
        for row, meta in zip(rows, derived):
            row_hash = str(row.get("row_hash") or "")
            if not ID.fullmatch(row_hash) or str(row.get("department")) != department:
                raise ValueError(f"Invalid tentative reference in department {department}")
            extra = extras.get(row_hash, {})
            record = {"row_hash": row_hash, "department": department,
                      "case_number": row.get("case_number") or "", "case_title": row.get("case_title") or "",
                      "calendar_matter": row.get("calendar_matter") or "", "ruling": row.get("ruling") or "",
                      "ruling_admin": extra.get("ruling_admin") or row.get("ruling_admin") or "",
                      "ruling_courtcall": extra.get("ruling_courtcall") or row.get("ruling_courtcall") or ""}
            partition = f"{row_hash[:2]}-{int(row_hash[2], 16) >> 2}"
            bucket = shards[partition]
            if row_hash in bucket and bucket[row_hash] != record:
                raise ValueError(f"Conflicting text for tentative ID in department {department}")
            bucket[row_hash] = record
            # Keep the DuckDB viewer's required schema and exact derived outcomes,
            # without source quotations. Unknown future columns are omitted.
            index = {key: row.get(key) for key in REQUIRED}
            index["department"] = department
            index["ruling"] = META_PREFIX + encode(meta)
            if len(str(index.get("case_title") or "")) > 512:
                index["case_title"] = ""
            if len(str(index.get("calendar_matter") or "")) > 512:
                index["calendar_matter"] = META_PREFIX + encode({"motion": meta["motion"]})
            indexes.append(index)
        for prefix, records in shards.items():
            payload = "".join(encode(record) + "\n" for _, record in sorted(records.items())).encode("utf-8")
            if len(payload) > MAX_SHARD_BYTES:
                raise ValueError(f"Tentative text shard exceeds asset size budget for department {department}/{prefix}")
            path = data_root / "_tentative-text" / department / f"{prefix}.ndjson"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(payload)
        # String columns remain typed even when a small department has only NULLs.
        schema = pa.schema([(key, pa.string()) for key in REQUIRED])
        for index in indexes:
            for key in REQUIRED:
                if index[key] is not None:
                    index[key] = str(index[key])
        index_path = data_root / f"tentative-index-{department}.parquet"
        pq.write_table(pa.Table.from_pylist(indexes, schema=schema), index_path, compression="zstd")
        if hashlib.sha256(source.read_bytes()).hexdigest() != before:
            raise ValueError("Source changed during tentative metadata preparation")
        report["departments"][department] = {"rows": len(rows), "source_sha256": before, "summary_bytes": index_path.stat().st_size, "shards": len(shards)}
        report["rows"] += len(rows)
    manifest_path = data_root / "manifest.json"
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        news = data_root / "news.parquet"
        manifest["news_available"] = news.is_file() and news.stat().st_size > 0
        for item in manifest.get("departments", []):
            info = report["departments"].get(str(item.get("department")))
            if info:
                item["size_bytes"] = info["summary_bytes"]
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    # These are temporary slim-site build inputs. Their preserved upstream
    # originals stay in _data_repo and in the private source repository.
    for source in sources:
        source.unlink()
        extra = source.with_name(source.stem + "-extras.parquet")
        if extra.exists():
            extra.unlink()
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=Path("_site/data"))
    parser.add_argument("--html", type=Path, default=Path("index.html"))
    args = parser.parse_args()
    report = build(args.data_root, args.html)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
