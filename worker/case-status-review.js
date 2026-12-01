const REVIEW_PATH = /^\/_case-status-review\/(master|[a-f0-9]{40})\/([a-z0-9]{3})\.json$/;

export function privateCaseStatusReviewSource(pathname) {
  const match = REVIEW_PATH.exec(pathname);
  return match ? { kind: "file", ref: match[1], path: `archive/case-status-reviews/${match[2]}.json` } : null;
}

export function archivedDocketCaseNumber(path) {
  const match = /^archive\/cases\/(?:[A-Za-z0-9._-]+\/)*([A-Za-z0-9_-]+)\.json$/.exec(path);
  return match ? match[1].toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
}

export async function readCaseStatusReview(request, ref, caseNumber, privateFetch) {
  if (!/^[A-Z0-9]{3,64}$/.test(caseNumber)) return null;
  const bucket = caseNumber.slice(-3).toLowerCase();
  const source = new URL(`/_case-status-review/${ref}/${bucket}.json`, request.url);
  try {
    const response = await privateFetch(new Request(source));
    if (!response.ok) return null;
    const shard = await response.json();
    if (shard.schema_version !== 1 || typeof shard.reviewed_at !== "string") return null;
    const review = shard.cases?.[caseNumber];
    return review && typeof review.status === "string" && typeof review.label === "string"
      ? { ...review, reviewed_at: shard.reviewed_at }
      : null;
  } catch {
    return null;
  }
}
