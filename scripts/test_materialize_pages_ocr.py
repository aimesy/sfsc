#!/usr/bin/env python3

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock
import urllib.error

import materialize_pages_ocr as module


class MaterializePagesOcrTests(unittest.TestCase):
    def test_permanent_missing_asset_fails_without_retry_delay(self) -> None:
        error = urllib.error.HTTPError(
            "https://api.github.com/repos/aimesy/sfsc/releases/assets/123",
            404,
            "Not Found",
            {},
            None,
        )
        with (
            mock.patch.object(module, "open_asset", side_effect=error) as opener,
            mock.patch.object(module.time, "sleep") as sleeper,
            self.assertRaises(urllib.error.HTTPError),
        ):
            module.fetch_asset(error.url, attempts=6)
        self.assertEqual(opener.call_count, 1)
        sleeper.assert_not_called()

    def test_materializes_verified_sidecar(self) -> None:
        sha = "a" * 64
        url = f"https://github.com/aimesy/sfsc/releases/download/ocr-test/{sha}.json"
        index = {
            "documents": [
                {
                    "sha256": sha,
                    "plain_text_ref": url,
                }
            ]
        }
        sidecar = {
            "sha256": sha,
            "text": "verified OCR text",
            "stored_char_count": 17,
            "truncated": False,
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index_path = root / "index.json"
            index_path.write_text(json.dumps(index), encoding="utf-8")
            output = root / "ocr"
            result = module.materialize(
                index_path,
                output,
                fetcher=lambda candidate: json.dumps(sidecar).encode("utf-8")
                if candidate == url
                else b"",
            )
            self.assertEqual(result["documents"], 1)
            written = json.loads((output / f"{sha}.json").read_text(encoding="utf-8"))
            self.assertEqual(written["text"], "verified OCR text")

    def test_failed_run_retains_verified_work_and_retry_fetches_only_missing_asset(self) -> None:
        first, second = "a" * 64, "b" * 64
        urls = {sha: f"https://github.com/aimesy/sfsc/releases/download/ocr-test/{sha}.json" for sha in (first, second)}
        index = {"documents": [{"sha256": sha, "plain_text_url": urls[sha]} for sha in (first, second)]}
        fetched = []

        def fetcher(url):
            fetched.append(url)
            if url == urls[second]:
                raise module.ApiBudgetExceeded("rate limit reset pending")
            return json.dumps({"sha256": first, "text": "complete first text"}).encode()

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index_path = root / "index.json"
            index_path.write_text(json.dumps(index))
            output, published = root / "cache", root / "site"
            with self.assertRaisesRegex(RuntimeError, "1/2 verified documents retained"):
                module.materialize(index_path, output, publish_dir=published, workers=1, fetcher=fetcher)
            self.assertTrue((output / f"{first}.json").exists())
            self.assertFalse(published.exists(), "incomplete OCR must not be published")
            fetched.clear()

            def retry(url):
                fetched.append(url)
                self.assertEqual(url, urls[second])
                return json.dumps({"sha256": second, "text": "complete second text"}).encode()

            result = module.materialize(index_path, output, publish_dir=published, workers=1, fetcher=retry)
            self.assertEqual(fetched, [urls[second]])
            self.assertEqual(result["reused"], 1)
            self.assertEqual(sorted(p.name for p in published.iterdir()), [f"{first}.json", f"{second}.json"])
            # A complete restored cache makes no budget/API request at all.
            with mock.patch.object(module, "github_api_budget", side_effect=AssertionError("unnecessary API check")):
                result = module.materialize(index_path, output, token="token", publish_dir=published)
            self.assertEqual(result["reused"], 2)

    def test_changed_index_asset_and_corrupted_cache_are_downloaded_again(self) -> None:
        sha = "c" * 64
        row = {"sha256": sha, "plain_text_url": f"https://github.com/aimesy/sfsc/releases/download/v1/{sha}.json"}
        payload = json.dumps({"sha256": sha, "text": "complete OCR"}).encode()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index_path, output = root / "index.json", root / "ocr"
            index_path.write_text(json.dumps({"documents": [row]}))
            module.materialize(index_path, output, fetcher=lambda _: payload)
            (output / f"{sha}.json").write_text(json.dumps({"sha256": sha, "text": "corrupted text"}))
            fetcher = mock.Mock(return_value=payload)
            self.assertEqual(module.materialize(index_path, output, fetcher=fetcher)["reused"], 0)
            fetcher.assert_called_once()
            row["plain_text_url"] = row["plain_text_url"].replace("/v1/", "/v2/")
            index_path.write_text(json.dumps({"documents": [row]}))
            fetcher.reset_mock()
            self.assertEqual(module.materialize(index_path, output, fetcher=fetcher)["reused"], 0)
            fetcher.assert_called_once_with(row["plain_text_url"])

    def test_cache_survives_interrupted_checkpoint_append(self) -> None:
        first, second = "1" * 64, "2" * 64
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index_path, output = root / "index.json", root / "ocr"
            rows = [{"sha256": sha, "plain_text_url": f"https://github.com/aimesy/sfsc/releases/download/test/{sha}.json"} for sha in (first, second)]
            index_path.write_text(json.dumps({"documents": rows[:1]}))
            module.materialize(index_path, output, fetcher=lambda _: json.dumps({"sha256": first, "text": "first"}).encode())
            checkpoint = root / ".ocr-checkpoints.jsonl"
            with checkpoint.open("a") as stream:
                stream.write('{"interrupted":')
            index_path.write_text(json.dumps({"documents": rows}))
            result = module.materialize(index_path, output, fetcher=lambda _: json.dumps({"sha256": second, "text": "second"}).encode())
            self.assertEqual(result["reused"], 1)
            result = module.materialize(index_path, output, fetcher=mock.Mock(side_effect=AssertionError("should reuse")))
            self.assertEqual(result["reused"], 2)

    def test_api_budget_reserves_capacity_and_obeys_decreasing_response_headers(self) -> None:
        budget = module.ApiBudget(254, reserve=250, maximum=1800, reset=1800000000)
        budget.check(consume=True)
        self.assertEqual(budget.remaining, 3)
        budget.observe({"X-RateLimit-Remaining": "251", "X-RateLimit-Reset": "1800000100"})
        self.assertEqual(budget.remaining, 1)
        budget.observe({"X-RateLimit-Remaining": "4999"})
        self.assertEqual(budget.remaining, 1, "a response from another region must not grow the budget")
        budget.check(consume=True)
        with self.assertRaisesRegex(module.ApiBudgetExceeded, "checkpointed"):
            budget.check()

    def test_empty_api_budget_prevents_asset_request(self) -> None:
        with mock.patch.object(module, "open_asset") as opener:
            with self.assertRaises(module.ApiBudgetExceeded):
                module.fetch_asset("https://api.github.com/repos/aimesy/sfsc/releases/assets/123", budget=module.ApiBudget(250))
        opener.assert_not_called()

    def test_budget_stops_scheduling_after_verified_asset_and_retry_resumes(self) -> None:
        shas = [digit * 64 for digit in "123"]
        rows = [{
            "sha256": sha,
            "plain_text_url": f"https://github.com/aimesy/sfsc/releases/download/test/{sha}.json",
            "ocr_json": {"api_url": f"https://api.github.com/repos/aimesy/sfsc/releases/assets/{number}"},
        } for number, sha in enumerate(shas, 1)]
        downloaded = []

        def asset(url, *, token, budget):
            if not url.startswith("https://api.github.com/"):
                raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
            budget.check(consume=True)
            sha = shas[int(url.rsplit("/", 1)[1]) - 1]
            downloaded.append(sha)
            return json.dumps({"sha256": sha, "text": "complete OCR"}).encode()

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index, output = root / "index.json", root / "cache"
            index.write_text(json.dumps({"documents": rows}))
            with (
                mock.patch.object(module, "github_api_budget", return_value=module.ApiBudget(251)),
                mock.patch.object(module, "fetch_asset", side_effect=asset),
                self.assertRaisesRegex(RuntimeError, "1/3 verified documents retained"),
            ):
                module.materialize(index, output, token="token", workers=1)
            self.assertEqual(downloaded, shas[:1], "no queued requests may run after the budget stop")
            with (
                mock.patch.object(module, "github_api_budget", return_value=module.ApiBudget(5000)),
                mock.patch.object(module, "fetch_asset", side_effect=asset),
            ):
                result = module.materialize(index, output, token="token", workers=1)
            self.assertEqual(downloaded, shas, "the retry must fetch only the missing assets")
            self.assertEqual(result["reused"], 1)

    def test_rate_limit_stops_without_retry_and_asset_redirect_never_forwards_token(self) -> None:
        url = "https://api.github.com/repos/aimesy/sfsc/releases/assets/123"
        error = urllib.error.HTTPError(url, 403, "Forbidden", {"X-RateLimit-Remaining": "0"}, None)
        with (
            mock.patch.object(module, "open_asset", side_effect=error) as opener,
            mock.patch.object(module.time, "sleep") as sleeper,
            self.assertRaises(module.ApiBudgetExceeded),
        ):
            module.fetch_asset(url, token="private-token", budget=module.ApiBudget(5000))
        opener.assert_called_once()
        sleeper.assert_not_called()
        budget = module.ApiBudget(5000)
        redirected = module.AssetRedirectHandler(budget).redirect_request(
            module.urllib.request.Request(url, headers={"Authorization": "Bearer private-token"}),
            None, 302, "Found", {"X-RateLimit-Remaining": "300"}, "https://release-assets.githubusercontent.com/signed",
        )
        self.assertFalse(redirected.has_header("Authorization"))
        self.assertEqual(budget.remaining, 50)

    def test_authenticated_materialization_uses_public_asset_before_private_fallback(self) -> None:
        sha = "9" * 64
        browser_url = f"https://github.com/aimesy/sfsc/releases/download/ocr-test/{sha}.json"
        api_url = "https://api.github.com/repos/aimesy/sfsc/releases/assets/456"
        private_api_url = "https://api.github.com/repos/aimesy/sfsc-internal/releases/assets/456"
        index = {
            "documents": [{
                "sha256": sha,
                "plain_text_url": browser_url,
                "ocr_json": {"api_url": api_url},
            }]
        }
        sidecar = json.dumps({"sha256": sha, "text": "public OCR"}).encode()
        fetched = []

        def fetcher(candidate: str) -> bytes:
            fetched.append(candidate)
            if candidate == browser_url:
                return sidecar
            raise AssertionError(f"unexpected fallback: {candidate}")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index_path = root / "index.json"
            index_path.write_text(json.dumps(index), encoding="utf-8")
            module.materialize(
                index_path,
                root / "ocr",
                token="token",
                repository_aliases={"aimesy/sfsc": "aimesy/sfsc-internal"},
                fetcher=fetcher,
            )
        self.assertEqual(fetched, [browser_url])

        fetched.clear()

        def fallback_fetcher(candidate: str) -> bytes:
            fetched.append(candidate)
            if candidate == browser_url:
                raise urllib.error.HTTPError(candidate, 404, "Not Found", {}, None)
            if candidate == private_api_url:
                return sidecar
            raise AssertionError(f"unexpected URL: {candidate}")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index_path = root / "index.json"
            index_path.write_text(json.dumps(index), encoding="utf-8")
            module.materialize(
                index_path,
                root / "ocr",
                token="token",
                repository_aliases={"aimesy/sfsc": "aimesy/sfsc-internal"},
                fetcher=fallback_fetcher,
            )
        self.assertEqual(fetched, [browser_url, private_api_url])

    def test_rejects_identity_only_or_empty_sidecars(self) -> None:
        sha = "b" * 64
        with self.assertRaisesRegex(ValueError, "has no text"):
            module.validate_sidecar(json.dumps({"sha256": sha, "text": ""}).encode(), sha)
        with self.assertRaisesRegex(ValueError, "mismatch"):
            module.validate_sidecar(
                json.dumps({"sha256": "c" * 64, "text": "text"}).encode(),
                sha,
            )

    def test_rejects_non_archive_url(self) -> None:
        with self.assertRaisesRegex(ValueError, "no public OCR JSON asset URL"):
            module.sidecar_url(
                {
                    "sha256": "d" * 64,
                    "plain_text_ref": "https://example.com/not-the-archive.json",
                }
            )

    def test_accepts_canonical_data_archive_release_urls(self) -> None:
        sha = "d" * 64
        browser_url = (
            "https://github.com/aimesy/sfsc-data/releases/download/"
            "ocr-test/ocr-text-dd.ndjson"
        )
        api_url = "https://api.github.com/repos/aimesy/sfsc-data/releases/assets/123"
        self.assertEqual(
            module.sidecar_url({"sha256": sha, "plain_text_url": browser_url}),
            browser_url,
        )
        self.assertEqual(
            module.sidecar_url({"sha256": sha, "ocr_json": {"api_url": api_url}}),
            api_url,
        )
        self.assertEqual(
            module.sidecar_url(
                {
                    "sha256": sha,
                    "plain_text_url": browser_url,
                    "ocr_json": {"api_url": api_url},
                },
                prefer_api=True,
            ),
            api_url,
        )

    def test_authenticated_shard_uses_asset_api(self) -> None:
        metadata = {
            "url": "https://github.com/aimesy/sfsc-data/releases/download/ocr-test/ocr.ndjson",
            "release_repo": "aimesy/sfsc-data",
            "asset_id": 123,
        }
        self.assertEqual(
            module.shard_url(metadata, prefer_api=True),
            "https://api.github.com/repos/aimesy/sfsc-data/releases/assets/123",
        )

    def test_authenticated_assets_apply_secret_repository_alias(self) -> None:
        aliases = {"aimesy/sfsc": "aimesy/private-publication-source"}
        api_url = "https://api.github.com/repos/aimesy/sfsc/releases/assets/456"
        self.assertEqual(
            module.aliased_asset_api_url(api_url, aliases),
            "https://api.github.com/repos/aimesy/private-publication-source/releases/assets/456",
        )
        metadata = {
            "url": "https://github.com/aimesy/sfsc/releases/download/ocr-test/ocr.ndjson",
            "release_repo": "aimesy/sfsc",
            "asset_id": 456,
        }
        self.assertEqual(
            module.shard_url(
                metadata,
                prefer_api=True,
                repository_aliases=aliases,
            ),
            "https://api.github.com/repos/aimesy/private-publication-source/releases/assets/456",
        )

    def test_materializes_hash_verified_release_shard_once(self) -> None:
        first_sha = "e" * 64
        second_sha = "f" * 64
        shard_key = "ocr-test/ef"
        url = "https://github.com/aimesy/sfsc/releases/download/ocr-test/ocr-text-ef.ndjson"
        rows = [
            {"sha256": first_sha, "text": "first OCR text"},
            {"sha256": second_sha, "text": "second OCR text"},
        ]
        payload = b"".join(
            (json.dumps(row, separators=(",", ":")) + "\n").encode("utf-8")
            for row in rows
        )
        index = {
            "documents": [
                {
                    "sha256": first_sha,
                    "plain_text_ref": f"release-shard:{shard_key}",
                    "text_shard": shard_key,
                },
                {
                    "sha256": second_sha,
                    "plain_text_ref": f"release-shard:{shard_key}",
                    "text_shard": shard_key,
                },
            ],
            "text_shards": {
                shard_key: {
                    "url": url,
                    "bytes": len(payload),
                    "sha256": hashlib.sha256(payload).hexdigest(),
                    "record_count": 2,
                }
            },
        }
        fetched = []
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index_path = root / "index.json"
            index_path.write_text(json.dumps(index), encoding="utf-8")
            output = root / "ocr"

            def fetcher(candidate: str) -> bytes:
                fetched.append(candidate)
                return payload if candidate == url else b""

            result = module.materialize(index_path, output, fetcher=fetcher)

            self.assertEqual(result["documents"], 2)
            self.assertEqual(result["shards"], 1)
            self.assertEqual(fetched, [url])
            self.assertEqual(
                json.loads((output / f"{first_sha}.json").read_text())["text"],
                "first OCR text",
            )
            self.assertEqual(
                json.loads((output / f"{second_sha}.json").read_text())["text"],
                "second OCR text",
            )

    def test_rejects_shard_hash_mismatch_before_writing(self) -> None:
        sha = "1" * 64
        shard_key = "ocr-test/11"
        url = "https://github.com/aimesy/sfsc/releases/download/ocr-test/ocr-text-11.ndjson"
        payload = (json.dumps({"sha256": sha, "text": "OCR text"}) + "\n").encode()
        index = {
            "documents": [{"sha256": sha, "text_shard": shard_key}],
            "text_shards": {
                shard_key: {
                    "url": url,
                    "bytes": len(payload),
                    "sha256": "2" * 64,
                    "record_count": 1,
                }
            },
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index_path = root / "index.json"
            index_path.write_text(json.dumps(index), encoding="utf-8")
            output = root / "ocr"
            with self.assertRaisesRegex(RuntimeError, "shard sha256 mismatch"):
                module.materialize(index_path, output, fetcher=lambda _url: payload)
            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
