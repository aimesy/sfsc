"""visibility: non-public:private"""
import importlib.util
import hashlib
import json
import tempfile
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("build_tentative_access", ROOT / "scripts" / "build_tentative_access.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


def main():
    qa = ROOT / ".tentative-qa"
    qa.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=qa) as directory:
        data = Path(directory)
        row_hash = "ab" + "1" * 38
        ruling = "The motion is granted. SECRET FULL TEXT 中文 🙂."
        caption = "Motion for summary judgment " + "SECRET LONG CAPTION " * 100
        row = {"department": "501", "case_number": "CGC-25-1", "case_title": "A v. B", "court_date": "2025-01-01", "hearing_time": "09:30", "calendar_matter": caption, "judge": "Judge Example", "ruling": ruling, "row_hash": row_hash, "future_private_text": "SECRET FUTURE FIELD"}
        source = data / "tentatives-501.parquet"
        pq.write_table(pa.Table.from_pylist([row]), source)
        pq.write_table(pa.Table.from_pylist([{"row_hash": row_hash, "ruling_admin": "SECRET COMPLETE ADMIN", "ruling_courtcall": "SECRET COMPLETE COURTCALL"}]), data / "tentatives-501-extras.parquet")
        source_copy = data / "preserved-source.parquet"
        source_copy.write_bytes(source.read_bytes())
        original_sha = hashlib.sha256(source_copy.read_bytes()).hexdigest()
        (data / "manifest.json").write_text(json.dumps({"departments": [{"department": "501", "rulings": 1, "size_bytes": 999}]}))
        report = builder.build(data, ROOT / "index.html")
        assert report["rows"] == 1
        summary_path = data / "tentative-index-501.parquet"
        summary = pq.read_table(summary_path).to_pylist()[0]
        assert "SECRET" not in json.dumps(summary)
        meta = json.loads(summary["ruling"][len(builder.META_PREFIX):])
        assert meta["outcome"] == {"outcome": "Granted / Sustained", "subtype": "Granted"}
        assert meta["motion"]["type"] == "Summary Judgment / Adjudication"
        assert meta["remote"] is True
        record = json.loads((data / "_tentative-text" / "501" / "ab-0.ndjson").read_text(encoding="utf-8"))
        assert record["ruling"] == ruling
        assert record["calendar_matter"] == caption
        assert record["ruling_admin"] == "SECRET COMPLETE ADMIN"
        assert record["ruling_courtcall"] == "SECRET COMPLETE COURTCALL"
        assert report["departments"]["501"]["source_sha256"] == original_sha
        assert hashlib.sha256(source_copy.read_bytes()).hexdigest() == original_sha
        assert not source.exists() and not (data / "tentatives-501-extras.parquet").exists()
        manifest = json.loads((data / "manifest.json").read_text())
        assert manifest["departments"][0]["size_bytes"] == summary_path.stat().st_size
        assert manifest["news_available"] is False
        source.write_bytes(source_copy.read_bytes())
        pq.write_table(pa.Table.from_pylist([{"case_number": "CGC-25-1", "in_news": True}]), data / "news.parquet")
        builder.build(data, ROOT / "index.html")
        assert json.loads((data / "manifest.json").read_text())["news_available"] is True
    print("Tentative metadata builder checks passed.")


if __name__ == "__main__":
    main()
