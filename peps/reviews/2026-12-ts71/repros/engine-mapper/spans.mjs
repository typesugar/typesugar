// Converts one typesugar expansion (its token source map and its macro records) to content-mapper span segments.
// Token -> Verbatim, for as long as the expanded and the written text agree (whitespace the printer changed ends it). The rest of the text a
// macro produced -> Atom over the macro call; other generated text (the printer's parentheses, commas) -> Atom over the source between its
// neighbours, or no segment when there is none.
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const vlq = (s) => { const out = []; let v = 0, sh = 0; for (const c of s) { const d = B64.indexOf(c); v |= (d & 31) << sh; if (d & 32) sh += 5; else { out.push(v & 1 ? -(v >>> 1) : v >>> 1); v = sh = 0; } } return out; };
const starts = (t) => { const a = [0]; for (let i = 0; i < t.length; i++) if (t[i] === "\n") a.push(i + 1); return a; };
export function toSpans(code, written, map, expansions = []) {
  if (!map || code === written) return [[0, code.length, 0, code.length, 0]].filter((s) => code === written && s[1]);
  const gs = starts(code), os = starts(written), points = []; let ol = 0, oc = 0;
  map.mappings.split(";").forEach((line, i) => { let gc = 0; for (const seg of line.split(",")) { if (!seg) continue; const [a, , c, d] = vlq(seg); gc += a; if (c === undefined) continue; ol += c; oc += d; if (os[ol] !== undefined) points.push([gs[i] + gc, os[ol] + oc]); } });
  points.sort((a, b) => a[0] - b[0]);
  const spans = []; let end = 0;
  points.forEach(([g, o], i) => { if (g < end) return; const stop = points.slice(i + 1).find((p) => p[0] > g)?.[0] ?? code.length; let n = 0; while (g + n < stop && o + n < written.length && code[g + n] === written[o + n]) n++; if (!n) return;
    const last = spans.at(-1); if (last && last[0] + last[1] === g && last[2] + last[3] === o) { last[1] += n; last[3] += n; } else spans.push([g, n, o, n, 0]); end = g + n; });
  // Gaps
  const macroAt = (o) => expansions.filter((e) => e.originalStart <= o && o <= e.originalEnd).sort((a, b) => (a.originalEnd - a.originalStart) - (b.originalEnd - b.originalStart))[0];
  const out = []; let g = 0, prev;
  const gap = (to, next) => { if (to <= g || !code.slice(g, to).trim()) return; const lo = prev ? prev[2] + prev[3] : 0, hi = next ? next[2] : written.length;
    const m = (prev && macroAt(prev[2])) || (next && macroAt(next[2])) || expansions.find((e) => e.originalStart >= lo && e.originalEnd <= hi);
    if (m && m.originalEnd > m.originalStart) out.push([g, to - g, m.originalStart, m.originalEnd - m.originalStart, 1]); else if (hi > lo) out.push([g, to - g, lo, hi - lo, 1]); };
  for (const s of spans) { gap(s[0], s); out.push(s); g = s[0] + s[1]; prev = s; } gap(code.length);
  return out;
}
