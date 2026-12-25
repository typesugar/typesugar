import * as ts from "typescript";

const { getEmitModuleFormatOfFileWorker: moduleFormatOf } = ts as unknown as {
  getEmitModuleFormatOfFileWorker(file: ts.SourceFile, options: ts.CompilerOptions): ts.ModuleKind;
};

/**
 * What an `import` declaration in `file` resolves as, for `ts.resolveModuleName`: with a
 * package's `import` or its `require` conditions. As `program.getModeForUsageLocation` says for
 * one that is in the file. `file.impliedNodeFormat` alone isn't it: it is unset outside
 * `node16`, where `module` decides, and `"module": "commonjs"` reads the `require` ones.
 * Undefined under `node16` for a file made without its format.
 */
export function importModeOf(file: ts.SourceFile, options: ts.CompilerOptions): ts.ResolutionMode {
  const format = moduleFormatOf(file, options);
  if (format === ts.ModuleKind.CommonJS) return ts.ModuleKind.CommonJS;
  const isESM = format >= ts.ModuleKind.ES2015 && format <= ts.ModuleKind.ESNext;
  return isESM || format === ts.ModuleKind.Preserve ? ts.ModuleKind.ESNext : undefined;
}
