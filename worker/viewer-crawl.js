import { hasSession, plain, sha256Hex } from './gate.js';

export function viewerCrawlEnabled(env) {
  const threshold = Number(env?.VIEWER_CRAWL_THRESHOLD);
  return Number.isInteger(threshold) && threshold > 0;
}

// Both hosts use this counter, so a case's docket, judgment and representation
// consume one place in the window. The key is hashed before it reaches storage.
export async function checkViewerCrawl(env, { namespace, address, key, session, cors, cfg, now }) {
  if (session.trusted || !namespace) return null;
  if (key.startsWith('case:')) key = `case:${key.slice(5).replace(/[^A-Z0-9]/g, '')}`;
  try {
    const counter = namespace.get(namespace.idFromName(`viewer:${address}`));
    const windowSeconds = Number(env.VIEWER_CRAWL_WINDOW_SECONDS);
    const challenge = await counter.record({
      key: (await sha256Hex(key)).slice(0, 24),
      now,
      threshold: Number(env.VIEWER_CRAWL_THRESHOLD),
      windowMs: Number.isFinite(windowSeconds) && windowSeconds > 0 ? windowSeconds * 1000 : 600000,
    });
    if (challenge && !hasSession(session)) {
      return plain(401, 'Rapid browsing detected. Complete the browser check to continue.\n', {
        ...cors, 'X-Check': 'visible', [cfg.sessionHeader]: 'crawl-check',
      });
    }
  } catch (err) {
    console.error('Viewer crawl counter unavailable', err);
  }
  return null;
}

// Keep at most one short window of hashed keys. A burst that crosses the
// threshold is challenged for one window without growing the stored set.
export async function recordViewerCrawl(storage, { key, now, threshold, windowMs }) {
  const state = (await storage.get('window')) || { keys: [], challengeUntil: 0, alarmAt: 0 };
  if (state.challengeUntil > now) return true;
  const cutoff = now - windowMs;
  state.keys = state.keys.filter(([id, time]) => id !== key && time > cutoff);
  state.keys.push([key, now]);
  const challenge = state.keys.length >= threshold;
  if (challenge) {
    state.challengeUntil = now + windowMs;
    state.keys = [];
  }
  if (state.alarmAt < now + windowMs) {
    state.alarmAt = now + 2 * windowMs;
    await storage.setAlarm(state.alarmAt);
  }
  await storage.put('window', state);
  return challenge;
}
