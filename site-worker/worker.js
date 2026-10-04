// The sfsc site Worker's main module (wrangler.toml main): the request
// handler from index.js, which tests run under Node, and the DailyQuota
// Durable Object that holds the document counters (gate.js), which needs the
// Workers runtime.

import { DurableObject } from "cloudflare:workers";
import { quotaMethods, storeAlarm } from "./gate.js";

export { default } from "./index.js";

// One object per browser ID ("b:<id>") and one per address ("a:<address>").
// Named as in aimesy/mfa.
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
