// `prefetch`, and questions sent with the ones that usually go with them. For each kind of subject (a type, symbol, signature or node, by its flags or kind) it counts which
// questions are asked. When a question misses, those asked of at least SHARE of the earlier subjects of that kind are sent in the same message.
const prefetch = require("./prefetch.cjs");
module.exports = (b) => {
  const inner = prefetch(b), SHARE = +(process.env.SHARE ?? 0.4), MIN = 6, kinds = new Map(), extra = new Set(), stats = Object.assign(inner.stats ?? {}, { extra: 0, extraUsed: 0, groups: 0 });
  const kindOf = (x) => x.constructor?.name + ":" + (x.kind ?? `${x.flags ?? ""}:${x.objectFlags ?? ""}`);
  const note = (subject, key, info, self, tail, rest) => { const k = kindOf(subject); let e = kinds.get(k); if (!e) kinds.set(k, e = { seen: new Set(), patterns: new Map() }); e.seen.add(subject); const p = `${info.method}|${self}|${tail}`; let q = e.patterns.get(p); if (!q) e.patterns.set(p, q = { n: 0, method: info.method, self, tail, rest }); q.n++; return e; };
  const parts = (key, info) => { const self = info.of !== b.c7 && info.of !== b.p7, subject = self ? info.of : info.args[0]; if (!subject || typeof subject !== "object" || info.of === b.p7) return undefined; const rest = self ? info.args : info.args.slice(1); if (rest.some((a) => a && typeof a === "object")) return undefined; const id = b.idOf(subject), body = key.slice(info.method.length + 1); return body.startsWith(id) ? { subject, self, rest, tail: body.slice(id.length) } : undefined; };
  const get = b.cache.get; b.cache.get = (k) => { if (extra.size && extra.delete(k)) { stats.extraUsed++; const i = later.get(k); if (i) { later.delete(k); note(i.subject, k, { method: i.method }, i.self, i.tail, i.rest); } } return get(k); }; const later = new Map();
  return { stats, ask: (_b, key, gen, sync, info) => {
    const p = parts(key, info); if (!p) return sync(); const e = note(p.subject, key, info, p.self, p.tail, p.rest); if (e.seen.size < MIN) return sync();
    const id = b.idOf(p.subject), more = []; for (const q of e.patterns.values()) { const k = `${q.method}|${id}${q.tail}`; if (k !== key && q.n >= SHARE * e.seen.size && !b.cache.has(k)) more.push([k, q]); }
    if (!more.length) return sync(); let got; try { got = b.api.batch(gen(), ...more.map(([, q]) => q.self ? p.subject[q.method].gen(...q.rest) : b.c7[q.method].gen(p.subject, ...q.rest))); } catch { stats.failed = (stats.failed ?? 0) + 1; return sync(); }
    stats.groups++; more.forEach(([k, q], i) => { b.cache.set(k, got[i + 1]); extra.add(k); later.set(k, { subject: p.subject, method: q.method, self: q.self, tail: q.tail, rest: q.rest }); stats.extra++; }); return got[0];
  } };
};
