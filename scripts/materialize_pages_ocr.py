#!/usr/bin/env python3
"""Materialize verified release OCR, retaining completed assets across retries.

visibility: public
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import threading
import time
from typing import Any, Callable
import urllib.error
import urllib.parse
import urllib.request


SHA_RE = re.compile(r"^[0-9a-f]{64}$")
PUBLIC_RELEASE_RE = re.compile(
    r"^https://github\.com/aimesy/(?:sfsc|sfsc-data)/releases/download/[^/]+/[^/?#]+$"
)
PUBLIC_ASSET_API_RE = re.compile(
    r"^https://api\.github\.com/repos/(?P<repository>aimesy/(?:sfsc|sfsc-data))/"
    r"releases/assets/(?P<asset_id>\d+)$"
)
REPOSITORY_RE = re.compile(r"^aimesy/[A-Za-z0-9_.-]+$")
SHARD_KEY_RE = re.compile(r"^[^/\s]+/[0-9a-f]{2}$")
SHARD_REF_PREFIX = "release-shard:"
RETRYABLE_HTTP_CODES = {408, 429, 500, 502, 503, 504}


class ApiBudgetExceeded(RuntimeError):
    """Stop the current build without spending the account's remaining requests."""


class ApiBudget:
    def __init__(self, remaining: int, *, reserve: int = 250, maximum: int = 1800, reset: int = 0):
        self.reserve = reserve
        self.remaining = min(maximum, max(0, remaining - reserve))
        self.reset = reset
        self.lock = threading.Lock()

    def check(self, *, consume: bool = False) -> None:
        with self.lock:
            if self.remaining <= 0:
                reset = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(self.reset)) if self.reset else "the next rate-limit window"
                raise ApiBudgetExceeded(
                    f"GitHub OCR request budget exhausted; keeping {self.reserve} requests in reserve. "
                    f"Completed OCR is checkpointed; rerun after {reset}."
                )
            if consume:
                self.remaining -= 1

    def observe(self, headers: Any) -> None:
        with self.lock:
            try:
                self.remaining = min(self.remaining, max(0, int(headers["X-RateLimit-Remaining"]) - self.reserve))
                self.reset = int(headers.get("X-RateLimit-Reset") or self.reset)
            except (TypeError, ValueError, KeyError):
                pass


def github_api_budget(token: str, *, reserve: int, maximum: int) -> ApiBudget:
    # /rate_limit does not spend the primary REST allowance. Check it once,
    # then use the authoritative headers on each asset API response.
    request = urllib.request.Request("https://api.github.com/rate_limit", headers={
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "sfsc-pages-ocr-materializer",
    })
    with urllib.request.urlopen(request, timeout=30) as response:
        core = json.loads(response.read())["resources"]["core"]
    return ApiBudget(int(core["remaining"]), reserve=reserve, maximum=maximum, reset=int(core["reset"]))


class AssetRedirectHandler(urllib.request.HTTPRedirectHandler):
    def __init__(self, budget: ApiBudget | None = None):
        self.budget = budget

    def redirect_request(self, request, fp, code, message, headers, newurl):
        if self.budget and urllib.parse.urlsplit(request.full_url).hostname == "api.github.com":
            self.budget.observe(headers)
        redirected = super().redirect_request(request, fp, code, message, headers, newurl)
        if redirected and urllib.parse.urlsplit(newurl).hostname != "api.github.com":
            # Signed asset URLs authorize themselves. Never forward the PAT.
            redirected.remove_header("Authorization")
        return redirected


def open_asset(request: urllib.request.Request, budget: ApiBudget | None):
    return urllib.request.build_opener(AssetRedirectHandler(budget)).open(request, timeout=120)


def clean_sha(value: Any) -> str:
    sha = str(value or "").strip().lower()
    if not SHA_RE.fullmatch(sha):
        raise ValueError(f"invalid OCR sha256: {sha!r}")
    return sha


def aliased_asset_api_url(url: str, aliases: dict[str, str]) -> str:
    match = PUBLIC_ASSET_API_RE.fullmatch(url)
    if not match:
        raise ValueError("invalid OCR asset API URL")
    repository = aliases.get(match.group("repository"), match.group("repository"))
    if not REPOSITORY_RE.fullmatch(repository):
        raise ValueError("invalid OCR asset repository alias")
    return f"https://api.github.com/repos/{repository}/releases/assets/{match.group('asset_id')}"


def sidecar_url(
    row: dict[str, Any],
    *,
    prefer_api: bool = False,
    repository_aliases: dict[str, str] | None = None,
) -> str:
    ocr_json = row.get("ocr_json") if isinstance(row.get("ocr_json"), dict) else {}
    browser_candidates = [
        row.get("plain_text_url"),
        row.get("plain_text_ref"),
        ocr_json.get("browser_download_url"),
        ocr_json.get("url"),
    ]
    api_candidates = [
        ocr_json.get("api_url"),
    ]
    candidates = api_candidates + browser_candidates if prefer_api else browser_candidates + api_candidates
    for value in candidates:
        url = str(value or "").strip()
        if PUBLIC_ASSET_API_RE.fullmatch(url):
            return aliased_asset_api_url(url, repository_aliases or {})
        if PUBLIC_RELEASE_RE.fullmatch(url):
            return url
    raise ValueError(f"no public OCR JSON asset URL for {clean_sha(row.get('sha256'))}")


def shard_url(
    metadata: dict[str, Any],
    *,
    prefer_api: bool = False,
    repository_aliases: dict[str, str] | None = None,
) -> str:
    if prefer_api:
        repository = str(metadata.get("release_repo") or "").strip()
        asset_id = metadata.get("asset_id")
        if re.fullmatch(r"aimesy/(?:sfsc|sfsc-data)", repository) and isinstance(asset_id, int):
            url = f"https://api.github.com/repos/{repository}/releases/assets/{asset_id}"
            return aliased_asset_api_url(url, repository_aliases or {})
    url = str(metadata.get("url") or "").strip()
    if not PUBLIC_RELEASE_RE.fullmatch(url):
        raise ValueError("OCR shard has no public release URL")
    return url


def text_shard_key(row: dict[str, Any]) -> str:
    candidates = []
    explicit = str(row.get("text_shard") or "").strip()
    if explicit:
        candidates.append(explicit)
    plain_text_ref = str(row.get("plain_text_ref") or "").strip()
    if plain_text_ref.startswith(SHARD_REF_PREFIX):
        candidates.append(plain_text_ref.removeprefix(SHARD_REF_PREFIX))
    if not candidates:
        return ""
    if len(set(candidates)) != 1:
        raise ValueError(f"conflicting OCR shard references for {clean_sha(row.get('sha256'))}")
    key = candidates[0]
    if not SHARD_KEY_RE.fullmatch(key):
        raise ValueError(f"invalid OCR shard key for {clean_sha(row.get('sha256'))}: {key!r}")
    return key


def asset_url_candidates(public_url: str, fallback_url: str = "") -> tuple[str, ...]:
    return tuple(dict.fromkeys(url for url in (public_url, fallback_url) if url))


def validate_sidecar(payload: bytes, expected_sha: str) -> dict[str, Any]:
    try:
        value = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"invalid OCR JSON for {expected_sha}: {exc}") from exc
    if not isinstance(value, dict):
        raise ValueError(f"OCR JSON for {expected_sha} is not an object")
    actual_sha = clean_sha(value.get("sha256"))
    if actual_sha != expected_sha:
        raise ValueError(f"OCR sha256 mismatch: expected {expected_sha}, found {actual_sha}")
    text = value.get("text")
    if not isinstance(text, str) or not text.strip():
        raise ValueError(f"OCR JSON for {expected_sha} has no text")
    if value.get("truncated") is True:
        raise ValueError(f"OCR JSON for {expected_sha} is truncated")
    stored_count = value.get("stored_char_count")
    if stored_count is not None and int(stored_count) != len(text):
        raise ValueError(
            f"OCR stored_char_count mismatch for {expected_sha}: {stored_count} != {len(text)}"
        )
    value["sha256"] = expected_sha
    return value


def validate_shard(
    payload: bytes,
    metadata: dict[str, Any],
    expected_shas: set[str],
) -> dict[str, dict[str, Any]]:
    expected_bytes = metadata.get("bytes")
    if isinstance(expected_bytes, bool) or not isinstance(expected_bytes, int):
        raise ValueError("OCR shard byte count is missing or invalid")
    if len(payload) != expected_bytes:
        raise ValueError(f"OCR shard byte count mismatch: {len(payload)} != {expected_bytes}")
    expected_digest = clean_sha(metadata.get("sha256"))
    actual_digest = hashlib.sha256(payload).hexdigest()
    if actual_digest != expected_digest:
        raise ValueError(
            f"OCR shard sha256 mismatch: expected {expected_digest}, found {actual_digest}"
        )

    records: dict[str, dict[str, Any]] = {}
    for line_number, line in enumerate(payload.splitlines(), 1):
        if not line.strip():
            continue
        try:
            raw = json.loads(line.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError(f"invalid OCR shard row {line_number}: {exc}") from exc
        if not isinstance(raw, dict):
            raise ValueError(f"OCR shard row {line_number} is not an object")
        sha = clean_sha(raw.get("sha256"))
        if sha in records:
            raise ValueError(f"duplicate OCR shard row for {sha}")
        records[sha] = validate_sidecar(line, sha)

    record_count = metadata.get("record_count")
    if isinstance(record_count, bool) or not isinstance(record_count, int):
        raise ValueError("OCR shard record count is missing or invalid")
    if len(records) != record_count:
        raise ValueError(f"OCR shard record count mismatch: {len(records)} != {record_count}")
    if set(records) != expected_shas:
        missing = sorted(expected_shas - set(records))
        unexpected = sorted(set(records) - expected_shas)
        raise ValueError(f"OCR shard index mismatch: missing={missing} unexpected={unexpected}")
    return records


def fetch_asset(url: str, *, token: str = "", attempts: int = 6, budget: ApiBudget | None = None) -> bytes:
    headers = {
        "Accept": "application/octet-stream",
        "User-Agent": "sfsc-pages-ocr-materializer",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    for attempt in range(1, attempts + 1):
        if budget and url.startswith("https://api.github.com/"):
            budget.check(consume=True)
        request = urllib.request.Request(url, headers=headers)
        try:
            with open_asset(request, budget) as response:
                if budget:
                    budget.observe(response.headers)
                return response.read()
        except Exception as exc:
            if isinstance(exc, urllib.error.HTTPError):
                if budget:
                    budget.observe(exc.headers)
                if exc.code in (403, 429):
                    raise ApiBudgetExceeded(
                        f"GitHub stopped OCR downloads (HTTP {exc.code}); completed OCR is checkpointed. "
                        "Rerun after the rate-limit reset or resolve token access."
                    ) from exc
                retryable = exc.code in RETRYABLE_HTTP_CODES
            else:
                retryable = isinstance(
                    exc,
                    (urllib.error.URLError, TimeoutError, ConnectionError),
                )
            if not retryable or attempt == attempts:
                raise
            delay = min(2**attempt, 30)
            if isinstance(exc, urllib.error.HTTPError) and exc.code == 429:
                try:
                    delay = max(delay, int(exc.headers.get("Retry-After", "0")))
                except ValueError:
                    pass
            time.sleep(delay)
    raise AssertionError("unreachable")


def materialize(
    index_path: Path,
    output_dir: Path,
    *,
    workers: int = 6,
    token: str = "",
    repository_aliases: dict[str, str] | None = None,
    fetcher: Callable[[str], bytes] | None = None,
    checkpoint_file: Path | None = None,
    publish_dir: Path | None = None,
    api_reserve: int = 250,
    max_api_requests: int = 1800,
) -> dict[str, int]:
    if api_reserve < 0 or max_api_requests < 1:
        raise ValueError("OCR API reserve must be nonnegative and maximum must be positive")
    index = json.loads(index_path.read_text(encoding="utf-8"))
    rows = index.get("documents") if isinstance(index, dict) else None
    if not isinstance(rows, list):
        raise ValueError("OCR index documents must be an array")
    text_shards = index.get("text_shards") if isinstance(index, dict) else None
    if text_shards is None:
        text_shards = {}
    if not isinstance(text_shards, dict):
        raise ValueError("OCR index text_shards must be an object")

    direct_jobs: dict[str, tuple[str, ...]] = {}
    direct_metadata: dict[str, dict[str, Any]] = {}
    shard_jobs: dict[str, set[str]] = {}
    owners: dict[str, tuple[str, Any]] = {}
    for raw in rows:
        if not isinstance(raw, dict):
            raise ValueError("OCR index document row must be an object")
        sha = clean_sha(raw.get("sha256"))
        shard_key = text_shard_key(raw)
        if shard_key:
            owner = ("shard", shard_key)
            shard_jobs.setdefault(shard_key, set()).add(sha)
        else:
            public_url = sidecar_url(raw)
            fallback_url = sidecar_url(
                raw,
                prefer_api=True,
                repository_aliases=repository_aliases,
            ) if token else ""
            urls = asset_url_candidates(public_url, fallback_url)
            owner = ("direct", urls)
            direct_jobs[sha] = urls
            direct_metadata[sha] = raw
        previous = owners.get(sha)
        if previous and previous != owner:
            raise ValueError(f"conflicting OCR asset locations for {sha}")
        owners[sha] = owner

    shard_metadata: dict[str, dict[str, Any]] = {}
    for key in shard_jobs:
        metadata = text_shards.get(key)
        if not isinstance(metadata, dict):
            raise ValueError(f"OCR shard metadata is missing for {key}")
        shard_url(
            metadata,
            prefer_api=bool(token),
            repository_aliases=repository_aliases,
        )
        shard_metadata[key] = metadata

    checkpoint_file = checkpoint_file or output_dir.with_name(f".{output_dir.name}-checkpoints.jsonl")
    checkpoints: dict[str, dict[str, Any]] = {}
    if checkpoint_file.exists():
        # An interrupted append may leave the last line incomplete. A malformed
        # checkpoint never qualifies a file for reuse; it will be fetched again.
        for line in checkpoint_file.read_text(encoding="utf-8").splitlines():
            try:
                entry = json.loads(line)
                if isinstance(entry, dict) and isinstance(entry.get("label"), str):
                    checkpoints[entry["label"]] = entry
            except json.JSONDecodeError:
                continue
        if checkpoint_file.stat().st_size:
            with checkpoint_file.open("rb+") as checkpoint:
                checkpoint.seek(-1, os.SEEK_END)
                if checkpoint.read(1) != b"\n":
                    checkpoint.write(b"\n")

    def fingerprint(metadata: Any) -> str:
        return hashlib.sha256(json.dumps(metadata, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

    tasks = [
        (f"direct:{sha}", "direct", (sha, urls), fingerprint(direct_metadata[sha]), {sha})
        for sha, urls in sorted(direct_jobs.items())
    ] + [
        (f"shard:{key}", "shard", (key, shas), fingerprint([shard_metadata[key], sorted(shas)]), shas)
        for key, shas in sorted(shard_jobs.items())
    ]
    completed: set[str] = set()
    pending = []
    total_bytes = 0
    for task in tasks:
        label, _, _, source_fingerprint, expected_shas = task
        entry = checkpoints.get(label, {})
        digests = entry.get("files")
        valid = entry.get("fingerprint") == source_fingerprint and isinstance(digests, dict) and set(digests) == expected_shas
        size = 0
        if valid:
            try:
                for sha in expected_shas:
                    payload = (output_dir / f"{sha}.json").read_bytes()
                    if hashlib.sha256(payload).hexdigest() != digests[sha]:
                        raise ValueError("cached sidecar digest changed")
                    validate_sidecar(payload, sha)
                    size += len(payload)
            except (OSError, ValueError):
                valid = False
        if valid:
            completed.update(expected_shas)
            total_bytes += size
        else:
            pending.append(task)

    reused = len(completed)
    budget = github_api_budget(token, reserve=api_reserve, maximum=max_api_requests) if pending and token and not fetcher else None

    def fetch_candidates(urls: tuple[str, ...]) -> bytes:
        for index, url in enumerate(urls):
            try:
                if fetcher:
                    return fetcher(url)
                api_token = token if url.startswith("https://api.github.com/") else ""
                return fetch_asset(url, token=api_token, budget=budget)
            except urllib.error.HTTPError as exc:
                if exc.code != 404 or index + 1 == len(urls):
                    raise
        raise AssertionError("unreachable")

    def run_direct(item: tuple[str, tuple[str, ...]]) -> tuple[str, dict[str, dict[str, Any]]]:
        sha, urls = item
        return sha, {sha: validate_sidecar(fetch_candidates(urls), sha)}

    def run_shard(item: tuple[str, set[str]]) -> tuple[str, dict[str, dict[str, Any]]]:
        key, expected_shas = item
        metadata = shard_metadata[key]
        public_url = shard_url(metadata)
        fallback_url = shard_url(
            metadata,
            prefer_api=True,
            repository_aliases=repository_aliases,
        ) if token else ""
        payload = fetch_candidates(
            asset_url_candidates(
                public_url,
                fallback_url,
            )
        )
        return key, validate_shard(payload, metadata, expected_shas)

    failures: list[str] = []
    stopped = False
    task_iterator = iter(pending)

    def persist(task, records: dict[str, dict[str, Any]]) -> None:
        nonlocal total_bytes
        label, _, _, source_fingerprint, expected_shas = task
        if set(records) != expected_shas or completed.intersection(records):
            raise ValueError(f"materialized OCR records do not match {label}")
        output_dir.mkdir(parents=True, exist_ok=True)
        digests = {}
        for sha, sidecar in sorted(records.items()):
            encoded = (json.dumps(sidecar, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
            destination = output_dir / f"{sha}.json"
            temporary = destination.with_suffix(".json.tmp")
            temporary.write_bytes(encoded)
            os.replace(temporary, destination)
            digests[sha] = hashlib.sha256(encoded).hexdigest()
            total_bytes += len(encoded)
        checkpoint_file.parent.mkdir(parents=True, exist_ok=True)
        # Save only complete, validated assets. Neither repository aliases nor
        # tokens go in the checkpoint or the published directory.
        with checkpoint_file.open("a", encoding="utf-8") as checkpoint:
            checkpoint.write(json.dumps({"label": label, "fingerprint": source_fingerprint, "files": digests}, separators=(",", ":")) + "\n")
            checkpoint.flush()
            os.fsync(checkpoint.fileno())
        completed.update(records)

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        active = {}
        while active or not stopped:
            while not stopped and len(active) < max(1, workers):
                task = next(task_iterator, None)
                if task is None:
                    stopped = True
                    break
                try:
                    if budget:
                        budget.check()
                    runner = run_direct if task[1] == "direct" else run_shard
                    active[pool.submit(runner, task[2])] = task
                except ApiBudgetExceeded as exc:
                    failures.append(str(exc))
                    stopped = True
            if not active:
                break
            finished, _ = concurrent.futures.wait(active, return_when=concurrent.futures.FIRST_COMPLETED)
            for future in finished:
                task = active.pop(future)
                try:
                    _, fetched = future.result()
                    persist(task, fetched)
                except Exception as exc:
                    failures.append(f"{task[0]}: {exc}")
                    if isinstance(exc, ApiBudgetExceeded):
                        stopped = True
    if failures:
        raise RuntimeError(f"OCR materialization failed; {len(completed)}/{len(owners)} verified documents retained: " + "; ".join(sorted(failures)))
    if completed != set(owners):
        raise RuntimeError("OCR materialization did not produce every indexed document")

    if publish_dir:
        publish_dir.mkdir(parents=True, exist_ok=True)
        for sha in sorted(completed):
            source = output_dir / f"{sha}.json"
            destination = publish_dir / source.name
            temporary = destination.with_suffix(".json.tmp")
            # Only the materializer's temporary file can be replaced here.
            temporary.unlink(missing_ok=True)
            try:
                os.link(source, temporary)
            except OSError:
                shutil.copyfile(source, temporary)
            os.replace(temporary, destination)
    return {"documents": len(completed), "shards": len(shard_jobs), "bytes": total_bytes, "reused": reused}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--index", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--checkpoint-file", type=Path)
    parser.add_argument("--publish-dir", type=Path)
    parser.add_argument("--api-reserve", type=int, default=250)
    parser.add_argument("--max-api-requests", type=int, default=1800)
    args = parser.parse_args()
    aliases_raw = os.environ.get("SFSC_RELEASE_REPOSITORY_ALIASES", "").strip()
    aliases = json.loads(aliases_raw) if aliases_raw else {}
    if not isinstance(aliases, dict) or any(
        not REPOSITORY_RE.fullmatch(str(key)) or not REPOSITORY_RE.fullmatch(str(value))
        for key, value in aliases.items()
    ):
        raise ValueError("invalid release repository aliases")
    result = materialize(
        args.index,
        args.output_dir,
        workers=args.workers,
        token=os.environ.get("GITHUB_TOKEN", ""),
        repository_aliases={str(key): str(value) for key, value in aliases.items()},
        checkpoint_file=args.checkpoint_file,
        publish_dir=args.publish_dir,
        api_reserve=args.api_reserve,
        max_api_requests=args.max_api_requests,
    )
    print(
        f"Materialized {result['documents']} verified OCR sidecars "
        f"({result['bytes']} bytes) from existing release assets; reused {result['reused']} verified sidecars."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
