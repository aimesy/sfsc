"""Build public SFSC coverage tables from the same snapshot as the site.

No per-case records, text or credentials are included. The directory contains
the counts for every prefix and filing year. The court_date column measures
hearing days. Observation dates come from filenames in the private Git tree.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date
import json
from pathlib import Path
import re
import subprocess

import pyarrow.parquet as pq

TERMS = "[T&Cs](https://amyc.us/terms)"
BUCKETS = {
    "complete": "Completed", "core_docs": "Core", "partial_docs": "Partial",
    "summary_only": "Docket only", "no_docs": "Docket complete", "indexed": "Indexed",
    "discovered": "Discovered", "not_found": "No match", "restricted": "Restricted",
}
CALENDARS = {
    ("204", ""): "204 · Probate",
    ("301", ""): "301 · Discovery",
    ("302", ""): "302 · Civil Law and Motion",
    ("304", "law-and-motion"): "304 · Asbestos Law and Motion",
    ("304", "discovery"): "304 · Asbestos Discovery",
    ("501", ""): "501 · Real Property",
}
RAW = re.compile(r"raw/dept(\d+)/(?:([\w-]+)/)?(\d{4}-\d\d-\d\d)(?:-[^/]*)?\.json$")


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def span(years):
    numbers = sorted(x for x in years if x.isdigit())
    if not numbers:
        return "unknown-year rows"
    label = numbers[0] if numbers[0] == numbers[-1] else f"{numbers[0]} to {numbers[-1]}"
    return label + (", plus unknown-year rows" if "unknown" in years else "")


def fields(row):
    counts = Counter(row["scan_state_counts"])
    if set(counts) - BUCKETS.keys() or sum(counts.values()) != row["count"]:
        raise ValueError("case directory scan states disagree with row count")
    if sum(counts[k] for k in list(BUCKETS)[:5]) != row["case_count"]:
        raise ValueError("captured case count disagrees with scan states")
    return " | ".join(f"{counts[k]:,}" for k in BUCKETS)


def case_table(directory):
    root = read(directory / "manifest.json")
    footer = " | ".join(BUCKETS.values()) + " |"
    top = ["| Prefix | Range | Records | " + footer, "|---|---:" + "|---:" * 10 + "|"]
    groups, all_years = [], set()
    totals = Counter()
    for entry in root["prefixes"]:
        if not re.fullmatch(r"[A-Za-z0-9_-]+/manifest\.json", entry["manifest"]):
            raise ValueError("invalid directory manifest path")
        prefix = read(directory / entry["manifest"])
        name = entry["prefix"]
        if not re.fullmatch(r"[A-Z0-9-]+|\(none\)", name):
            raise ValueError("unexpected case prefix")
        years = [str(r["year"]) for r in prefix["years"]]
        if not all(re.fullmatch(r"\d{4}|unknown", y) for y in years):
            raise ValueError("unexpected filing year")
        all_years.update(years)
        detail = ["<details>", f"<summary><strong>{name}</strong> | {entry['count']:,} records | "
                  f"{span(years)} | {entry['case_count']:,} captured</summary>", "",
                  "| Filing year | Records | " + footer, "|---" + "|---:" * 10 + "|"]
        subtotal = Counter()
        for year, row in zip(years, prefix["years"]):
            detail.append(f"| {year} | {row['count']:,} | {fields(row)} |")
            subtotal.update(row["scan_state_counts"])
        if subtotal != Counter(entry["scan_state_counts"]) or fields(entry) != fields(prefix):
            raise ValueError("year and prefix totals disagree")
        totals.update(subtotal)
        top.append(f"| {name} | {span(years)} | {entry['count']:,} | {fields(entry)} |")
        groups.append("\n".join([*detail, "</details>"]))
    if totals != Counter(root["scan_state_counts"]) or sum(totals.values()) != root["display_row_count"]:
        raise ValueError("prefix totals disagree with directory")
    if sum(r["case_count"] for r in root["prefixes"]) != root["case_count"]:
        raise ValueError("case record total disagrees with directory")
    overview = (
        f"Across {root['display_row_count']:,} known case-directory rows ({span(all_years)}), "
        f"{root['case_count']:,} are captured case records, "
        f"{totals['indexed'] + totals['discovered']:,} are indexed or discovered backlog rows, "
        f"and {totals['restricted']:,} are restricted or unavailable."
    )
    return "\n\n".join([overview, "\n".join(top), *groups])


def observations(files):
    observed = defaultdict(set)
    for name in files:
        match = RAW.fullmatch(name)
        if match:
            key = match[1], match[2] or ""
            if key in CALENDARS:
                try:
                    observed[key].add(date.fromisoformat(match[3]).isoformat())
                except ValueError:
                    continue
    return observed


def tentative_table(data, raw_files):
    raw = observations(raw_files)
    calendars = defaultdict(Counter)
    manifest = read(data / "manifest.json")
    for item in manifest["departments"]:
        dept = str(item["department"])
        if not dept.isdigit():
            raise ValueError("invalid department")
        path = data / f"tentatives-{dept}.parquet"
        cols = ["court_date"] + (["calendar_kind"] if dept == "304" else [])
        table = pq.read_table(path, columns=cols)
        dates = [date.fromisoformat(str(day)[:10]).isoformat() for day in table["court_date"].to_pylist()]
        if len(dates) != item["rulings"] or max(dates) != item["latest"]:
            raise ValueError("tentative totals or hearing dates differ from the department manifest")
        kinds = table["calendar_kind"].to_pylist() if dept == "304" else [""] * len(dates)
        for day, kind in zip(dates, kinds):
            calendars[dept, kind][day] += 1
    if set(calendars) != CALENDARS.keys():
        raise ValueError("check department or subcalendar coverage")
    lines = ["## Tentative Rulings", "",
             "| Calendar | Rulings | Hearing days | First hearing | Latest hearing | Dates checked | Latest check¹ |",
             "|---|---:|---:|---|---|---:|---|"]
    for key, label in CALENDARS.items():
        counts = calendars[key]
        checked = raw[key].union(counts.keys())
        lines.append(f"| {label} | {counts.total():,} | {len(counts):,} | {min(counts)} | {max(counts)} "
                     f"| {len(checked):,} | {max(checked)} |")
    lines += ["", "¹ Hearing days count distinct court dates with rulings. Dates checked include dates with an "
              "archived calendar response even when no ruling was posted. The last column is the latest calendar "
              "date checked. It can be later than the retrieval date."]
    older = calendars["204", ""]
    early = [day for day in older if day < "2000-04-05"]
    if early:
        lines += ["", f"Probate includes {sum(older[d] for d in early):,} "
                  f"{'ruling' if sum(older[d] for d in early) == 1 else 'rulings'} dated before the regular "
                  "coverage beginning April 5, 2000."]
    return "\n".join(lines)


def refresh(site: Path, source: Path) -> None:
    """Update the generated sections only. Keep the repository's prose."""
    readme = site / "README.md"
    original = readme.read_text(encoding="utf-8")
    before, marker, rest = original.partition("\nAcross ")
    if not marker or "## Case Record Archive" not in before or "## Tentative Rulings" not in rest:
        raise ValueError("SFSC README coverage boundaries missing")
    raw_files = subprocess.check_output(
        ["git", "-C", str(source), "ls-tree", "-r", "--name-only", "HEAD", "raw/"], text=True,
    ).splitlines()
    if not raw_files:
        raise ValueError("archive tree missing")
    cases = case_table(site / "archive" / "case-directory")
    rulings = tentative_table(site / "data", raw_files)
    updated = "\n\n".join((before.rstrip(), cases, rulings, TERMS)) + "\n"
    readme.write_text(updated, encoding="utf-8")
