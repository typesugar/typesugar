import { createRequire } from "node:module";
const ts = createRequire(process.argv[2] + "/")("typescript");
const files = process.argv.slice(3);
const p = ts.createProgram(files, {
  strict: true,
  target: 9,
  module: 199,
  moduleResolution: 99,
  noEmit: true,
  skipLibCheck: true,
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts"],
});
const c = p.getTypeChecker();
console.log("TypeScript", ts.version);
for (const f of files) {
  const s = p.getSourceFile(f);
  ts.forEachChild(s, (n) => {
    if (
      ts.isVariableStatement(n) &&
      n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      for (const d of n.declarationList.declarations)
        console.log(
          `${d.getText().slice(0, 60).padEnd(62)} : ${c.typeToString(c.getTypeAtLocation(d.name), undefined, ts.TypeFormatFlags.NoTruncation)}`
        );
  });
}
for (const d of ts.getPreEmitDiagnostics(p))
  console.log(
    d.file?.fileName.split("/").pop() +
      ":" +
      (d.file ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : ""),
    "TS" + d.code,
    ts.flattenDiagnosticMessageText(d.messageText, "\n").slice(0, 300)
  );
