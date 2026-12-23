import type * as ts from "typescript";

/**
 * `options` with `changes` applied, knowing where its tsconfig is.
 *
 * TypeScript keeps the parsed tsconfig in `configFile`, a property it hides
 * from `{ ...options }`. A program made without it resolves a package's import
 * of itself as if the tsconfig were in the package's folder, and reports a
 * wrong option without its place in the file. Here it is an ordinary property,
 * so a later `{ ...options }` keeps it too. Use this for options that came
 * from TypeScript (a tsconfig it parsed, a program, the editor), and for a
 * program that reuses one with other options.
 */
export function copyCompilerOptions(
  options: ts.CompilerOptions,
  changes?: ts.CompilerOptions
): ts.CompilerOptions {
  const configFile = options.configFile as ts.TsConfigSourceFile | undefined;
  if (configFile === undefined) return { ...options, ...changes };
  // To TypeScript the same `configFile` means the same options: a program would
  // take over the option errors of one it reuses, so changed options get their own.
  return { ...options, configFile: changes ? Object.create(configFile) : configFile, ...changes };
}
