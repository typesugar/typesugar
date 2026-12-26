import * as ts from "typescript";

const {
  getEmitModuleFormatOfFileWorker: moduleFormatOf,
  importSyntaxAffectsModuleResolution: hasModes,
  getEmitModuleResolutionKind: resolutionOf,
} = ts as unknown as {
  getEmitModuleFormatOfFileWorker(file: ts.SourceFile, options: ts.CompilerOptions): ts.ModuleKind;
  importSyntaxAffectsModuleResolution(options: ts.CompilerOptions): boolean;
  getEmitModuleResolutionKind(options: ts.CompilerOptions): ts.ModuleResolutionKind;
};

/**
 * What an `import` declaration in `file` resolves as, for `ts.resolveModuleName`: with a
 * package's `import` or its `require` conditions. As `program.getModeForUsageLocation` says for
 * one that is in the file. `file.impliedNodeFormat` alone isn't it: it is unset outside
 * `node16`, where `module` decides, and `"module": "commonjs"` reads the `require` ones.
 * Undefined under `node16` for a file made without its format, and where a package's `exports`
 * aren't read (`"moduleResolution": "node10"`): with a mode, TypeScript would read them.
 */
export function importModeOf(file: ts.SourceFile, options: ts.CompilerOptions): ts.ResolutionMode {
  if (!hasModes(options)) return undefined;
  const format = moduleFormatOf(file, options);
  if (format === ts.ModuleKind.CommonJS) return ts.ModuleKind.CommonJS;
  const isESM = format >= ts.ModuleKind.ES2015 && format <= ts.ModuleKind.ESNext;
  return isESM || format === ts.ModuleKind.Preserve ? ts.ModuleKind.ESNext : undefined;
}

/** Is `./x.js` how a relative import is written, by the rules of Node.js, also where `module` gives them? */
export function hasNodeSpecifiers(options: ts.CompilerOptions): boolean {
  const resolution = resolutionOf(options);
  return (
    resolution === ts.ModuleResolutionKind.Node16 || resolution === ts.ModuleResolutionKind.NodeNext
  );
}

/**
 * Are imports resolved as `"moduleResolution": "node10"` does, without reading a package's
 * `exports`? Also where TypeScript 5.9 takes it for the default, with `"module": "commonjs"`.
 */
export function isNode10Resolution(options: ts.CompilerOptions): boolean {
  return resolutionOf(options) === ts.ModuleResolutionKind.Node10;
}
