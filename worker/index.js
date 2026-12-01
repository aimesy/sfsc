// Entrypoints for the sfsc-data Worker; the logic is in release.js.

import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { handleGateway, handleRelease } from "./release.js";
import { durableCounters, quotaMethods, storeAlarm } from "./gate.js";
import { recordViewerCrawl } from "./viewer-crawl.js";

// Cached (wrangler.toml [exports.Release.cache]): one file from GitHub.
export class Release extends WorkerEntrypoint {
  fetch(request) {
    // A release's name -> asset id map comes from this same entrypoint at
    // /_assets/<owner>/<repo>/<tag>, so the cache keeps it between asset
    // misses. The gateway never routes that path. `fresh` adds a query that
    // changes every ten minutes, so a newly added asset is found within ten
    // minutes at the cost of at most one map rebuild per ten minutes.
    const lookup = async (repo, tag, fresh) => {
      const query = fresh ? `?t=${Math.floor(Date.now() / 600000)}` : "";
      const res = await this.ctx.exports.Release.fetch(new Request(new URL(`/_assets/${repo}/${tag}${query}`, request.url)));
      if (res.status === 404) return null;
      return res.ok ? res.json() : undefined;
    };
    return handleRelease(request, this.env, fetch, lookup, (req) => this.ctx.exports.Release.fetch(req));
  }
}

// The document counters (gate.js): one object per browser ID ("b:<id>") and
// one per address ("a:<address>"). Named as in aimesy/mfa.
export class DailyQuota extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.methods = quotaMethods(ctx.storage);
  }
  doc(args) { return this.methods.doc(args); }
  refund(args) { return this.methods.refund(args); }
  status(args) { return this.methods.status(args); }
  browserSession(args) { return this.methods.browserSession(args); }
  addressSession(args) { return this.methods.addressSession(args); }
  sessionGate(args) { return this.methods.sessionGate(args); }
  trip(args) { return this.methods.trip(args); }
  alarm() { return storeAlarm(this.ctx.storage); }
}

// The site and data Workers share an address's browsing window.
export class ViewerCrawl extends DurableObject {
  record(args) {
    return this.ctx.blockConcurrencyWhile(() => recordViewerCrawl(this.ctx.storage, args));
  }
  alarm() { return this.ctx.storage.deleteAll(); }
}

// Not cached (wrangler.toml [exports.default.cache]): origin check, flood
// guard, session check and document limits, then the cached Release
// entrypoint through ctx.exports.
export default {
  fetch(request, env, ctx) {
    return handleGateway(request, env, {
      release: (req) => ctx.exports.Release.fetch(req),
      counters: durableCounters(env.DAILY_QUOTA),
    });
  },
};
