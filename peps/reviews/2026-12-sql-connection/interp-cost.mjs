// The interpreter loop awaiting a promise, against the same loop through a Monad<Promise> dictionary. 200k steps, median of 7.
const N = 200_000,
  step = async (i) => i;
const direct = async () => {
  let s = 0;
  for (let i = 0; i < N; i++) s += await step(i);
  return s;
};
const M = { pure: async (a) => a, flatMap: (fa, f) => fa.then(f) };
const general = (M, step) => {
  const go = (i, s) => (i === N ? M.pure(s) : M.flatMap(step(i), (x) => go(i + 1, s + x)));
  return go(0, 0);
};
const med = async (f) => {
  const t = [];
  for (let k = 0; k < 7; k++) {
    const a = performance.now();
    await f();
    t.push(performance.now() - a);
  }
  return t.sort((a, b) => a - b)[3];
};
console.log(
  "await loop",
  (await med(direct)).toFixed(0),
  "ms; dictionary",
  (await med(() => general(M, step))).toFixed(0),
  "ms for",
  N,
  "steps"
);
