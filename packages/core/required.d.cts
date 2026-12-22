/**
 * `import "@typesugar/core/required";` marks a file that only works once the typesugar
 * transformer has run on it. The transformer removes the import. This module
 * has types and, on purpose, no JavaScript: if a bundler or Node can't
 * resolve it, the importing file was not transformed. Set up the transformer:
 * https://typesugar.org/errors/TS9705
 */
export {};
