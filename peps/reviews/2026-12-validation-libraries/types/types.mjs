import ts from "typescript";
const f = process.argv[2];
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
for (const s of p.getSourceFile(f).statements)
  if (ts.isVariableStatement(s) && s.modifiers)
    for (const d of s.declarationList.declarations)
      console.log(
        d.name.text.padEnd(14),
        c
          .typeToString(
            c.getTypeAtLocation(d.name),
            undefined,
            ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias
          )
          .slice(0, 150)
      );
console.log(
  ts.formatDiagnostics(ts.getPreEmitDiagnostics(p), {
    getCanonicalFileName: (x) => x,
    getCurrentDirectory: () => "",
    getNewLine: () => "\n",
  })
);
