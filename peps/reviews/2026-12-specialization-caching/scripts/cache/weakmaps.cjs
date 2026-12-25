// Preload (node -r): counts what each WeakMap of typesugar's own code saves. For a map used as a cache, a miss is followed by a
// `set` of the same key: the time between is what the answer cost, so hits x mean miss cost is about what the map saved.
const Real = WeakMap,
  sites = new Map();
globalThis.WeakMap = class WeakMap extends Real {
  constructor(it) {
    super(it);
    const line = (
      new Error().stack
        .split("\n")
        .slice(2)
        .find((l) => /packages\/[^/]+\/dist/.test(l) || /node_modules\//.test(l)) ?? ""
    ).trim();
    if (
      !/packages\/[^/]+\/dist/.test(line) ||
      /node_modules\/(?!.*packages)/.test(line.replace(/.*packages/, "packages"))
    )
      return;
    const site = line.replace(/.*(packages\/[^)]*)\)?$/, "$1");
    this.s = sites.get(site) ?? { site, maps: 0, hits: 0, misses: 0, sets: 0, ms: 0 };
    sites.set(site, this.s);
    this.s.maps++;
    this.t = new Real();
  }
  get(k) {
    const v = super.get(k);
    if (this.s && Object(k) === k) {
      if (v !== undefined || super.has(k)) this.s.hits++;
      else {
        this.s.misses++;
        this.t.set(k, performance.now());
      }
    }
    return v;
  }
  has(k) {
    const v = super.has(k);
    if (this.s && Object(k) === k && !v && !this.t.has(k)) this.t.set(k, performance.now());
    return v;
  }
  set(k, v) {
    if (this.s) {
      this.s.sets++;
      const t = this.t.get(k);
      if (t !== undefined) {
        this.s.ms += performance.now() - t;
        this.t.delete(k);
      }
    }
    return super.set(k, v);
  }
};
process.on("exit", () => {
  const fs = require("fs");
  fs.writeFileSync(
    process.env.WEAKMAPS_OUT,
    JSON.stringify(
      [...sites.values()]
        .map((s) => ({ ...s, saved: s.sets ? (s.hits * s.ms) / s.sets : 0 }))
        .sort((a, b) => b.saved - a.saved),
      null,
      1
    )
  );
});
