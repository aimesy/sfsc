// Entrypoints for the sfsc-data Worker; the logic is in release.js.

import { WorkerEntrypoint } from "cloudflare:workers";
import { handleGateway, handleRelease } from "./release.js";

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
    return handleRelease(request, this.env, fetch, lookup);
  }
}

// Not cached (wrangler.toml [exports.default.cache]): origin check and rate
// limit, then the cached Release entrypoint through ctx.exports.
export default {
  fetch(request, env, ctx) {
    return handleGateway(request, env, (req) => ctx.exports.Release.fetch(req));
  },
};
