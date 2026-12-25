// Loads a pair of files that import each other, from each end, and compares two values: run.mjs <directory>
const dir = process.argv[2];
const [first, second] = [process.argv[3], process.argv[3] === "a" ? "b" : "a"];
try {
  const m = await import(`${dir}/${first}.js`);
  const o = await import(`${dir}/${second}.js`);
  const { A } = { ...m, ...o };
  const a = (n, ...bs) => ({ n, bs: new Set(bs) });
  const b = (n, ...as) => ({ n, as: new Set(as) });
  const x = a(1, b(1), b(2, a(3))), y = a(1, b(2, a(3)), b(1)), z = a(1, b(1), b(2, a(4)));
  console.log(`loaded from ${first}:`, A.Eq.equals(x, y), A.Eq.equals(x, z));
} catch (e) {
  console.log(`loaded from ${first}: throws ${e.constructor.name}: ${e.message}`);
}
