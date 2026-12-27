// Does each library's schema type meet the bound of the two instances? And are two bounds ever both met?
import ts from "typescript";
const f = "bound.ts";
const p = ts.createProgram([f], {
  strict: true,
  skipLibCheck: true,
  target: 99,
  module: 199,
  moduleResolution: 99,
  noEmit: true,
  esModuleInterop: true,
});
const c = p.getTypeChecker();
const t = {};
for (const s of p.getSourceFile(f).statements)
  if (ts.isVariableStatement(s))
    for (const d of s.declarationList.declarations) t[d.name.text] = c.getTypeAtLocation(d.name);
for (const k of Object.keys(t))
  if (!k.startsWith("$"))
    console.log(
      k.padEnd(12),
      "standard:",
      c.isTypeAssignableTo(t[k], t.$std),
      "guard:",
      c.isTypeAssignableTo(t[k], t.$guard)
    );
console.log(
  ts.formatDiagnostics(ts.getPreEmitDiagnostics(p), {
    getCanonicalFileName: (x) => x,
    getCurrentDirectory: () => "",
    getNewLine: () => "\n",
  })
);
