// One measurement in a fresh process: node one.mjs <case> <size> <dict|bound|inline> <instances through the function>
// The last is a number (the first n of the case) or names: number,point
// Prints { cold1, cold100, hot } in ns per call. `hot` is the median of 9 samples of 12 ms after a warm-up in which all the
// instances take turns; only the first instance's calls are timed.
import { cases, fn, instance, prelude } from "./cases.mjs";
const [name, size, how, k] = process.argv.slice(2);
const c = cases[name],
  insts = +k ? Object.values(c.insts).slice(0, +k) : k.split(",").map((n) => c.insts[n]);
let code = `${prelude}\n` + insts.map((x, i) => `const I${i} = ${instance(c, x)};`).join("\n");
if (how === "dict") code += `\nconst g = ${fn(c, "dict")};`;
else code += insts.map((x, i) => `\nconst g${i} = ${fn(c, how, x, `I${i}`)};`).join("");
// Four sets of arguments in turn, so that V8 can't fold a call on constants.
insts.forEach((x, i) => {
  code += `\nconst a${i} = [0, 1, 2, 3].map((o) => [${c.args(+size, `((v) => (i) => v(i + o))(${x.v})`)}]);`;
});
const call = (i) => {
  const a = c.args(1, "0").map((_, j) => `a[${j}]`);
  return how === "dict" ? `g(${[...a, `I${i}`]})` : `g${i}(${a})`;
};
insts.forEach((_, i) => {
  code += `\nconst run${i} = (n) => { let r; for (let i = 0; i < n; i++) { const a = a${i}[i & 3]; r = ${call(i)}; if (r === S) sink++; } return r; };`;
});
code += `\nreturn { runs: [${insts.map((_, i) => `run${i}`)}] };`;
const { runs } = new Function(code)();
const t = (f) => {
  const s = process.hrtime.bigint();
  f();
  return Number(process.hrtime.bigint() - s);
};
if (process.argv[6] === "check") {
  console.log(
    JSON.stringify(
      runs.map((r) => {
        const v = r(1);
        return JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `${x}n` : x));
      })
    )
  );
  process.exit();
}
t(() => {});
t(() => {});
const cold1 = t(() => runs[0](1)),
  cold100 = t(() => runs[0](100)) / 100;
const until = performance.now() + 60;
let n = 1;
while (performance.now() < until)
  for (const r of runs) {
    const d = t(() => r(n));
    if (d < 2e5) n = Math.min(n * 2, 1 << 20);
  }
n = 1;
while (t(() => runs[0](n)) < 12e6) n *= 2;
const s = [];
for (let i = 0; i < 9; i++) s.push(t(() => runs[0](n)) / n);
console.log(JSON.stringify({ cold1, cold100, hot: s.sort((a, b) => a - b)[4] }));
