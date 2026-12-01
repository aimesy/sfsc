// Per-case status reviews are stored alongside the archived court records.
const REVIEW_CATEGORIES = new Set([
  'affirmatively_open', 'case_terminated', 'dismissed', 'dismissed_settled',
  'disposition_evidence', 'disposition_vacated', 'judgment_entered',
  'judgment_satisfied', 'open', 'settled', 'unknown',
]);
const reviewCache = new Map();

function normalizeCaseNumber(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export async function loadCaseStatusReview(caseNumber, dataBase, fetchImpl = globalThis.fetch) {
  const key = normalizeCaseNumber(caseNumber);
  if (key.length < 3 || typeof fetchImpl !== 'function') return null;
  const url = new URL(`data/case-status-reviews/cases/${key}.json`, dataBase).href;
  const useCache = fetchImpl === globalThis.fetch;
  let read = useCache ? reviewCache.get(url) : null;
  if (!read) {
    read = (async () => {
      const response = await fetchImpl(url);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`Case status review returned HTTP ${response.status}`);
      const payload = await response.json();
      return payload?.case_number === key ? payload.review : null;
    })();
    if (useCache) {
      reviewCache.set(url, read);
      read.catch(() => reviewCache.delete(url));
    }
  }
  const review = await read;
  return review && REVIEW_CATEGORIES.has(review.status) && typeof review.label === 'string'
    ? review
    : null;
}

export function applyCaseStatusReview(rec, summary) {
  const review = rec?.case_status_review;
  if (!review || !REVIEW_CATEGORIES.has(review.status)) return summary;
  if (summary.no_data && review.status !== 'unknown') return summary;
  const reviewed = { ...summary, status_review: review };
  const knownOutcome = review.status !== 'unknown' && review.status !== 'open';
  const knownCanonical = summary.has_disposition_evidence || summary.whole_case_terminated
    || summary.affirmatively_open || summary.has_final_judgment;
  const sameDayReview = String(review.date || '').slice(0, 10);
  const canonicalDate = String(summary.final_disposition_date || summary.judgment_date || '').slice(0, 10);
  const reviewedCapture = String(review.captured_at || '').slice(0, 10);
  const recordCapture = String(rec.captured_at || '').slice(0, 10);
  const newerRecord = reviewedCapture && recordCapture > reviewedCapture;
  if (knownCanonical && (!knownOutcome || newerRecord || (canonicalDate && (!sameDayReview || canonicalDate > sameDayReview)))) {
    return reviewed;
  }
  const detail = [review.date, review.evidence || review.event || review.availability]
    .filter(Boolean).join(' · ');
  reviewed.case_status = review.status;
  reviewed.status_label = review.label;
  if (!summary.no_data) reviewed.status_label_html = '';
  reviewed.status_detail = detail || (summary.no_data ? summary.status_detail : '');
  if (knownOutcome && review.status !== 'affirmatively_open') {
    reviewed.has_disposition_evidence = true;
    reviewed.finality_label = review.label;
    reviewed.whole_case_terminated = Boolean(review.whole_case);
    reviewed.case_closure_basis = review.whole_case ? 'Whole-case disposition in the archived register' : '';
  }
  return reviewed;
}
