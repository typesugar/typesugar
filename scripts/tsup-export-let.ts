import type { Options } from "tsup";

type Plugin = NonNullable<Options["plugins"]>[number];

/**
 * A tsup plugin for a package that exports the name `let` (the do-notation
 * label): without it, the CommonJS build is a syntax error.
 *
 * So that Node can list a CommonJS file's exports, esbuild ends it with
 * `0 && (module.exports = { all, let })`, which never runs. It writes a
 * reserved word there as `if: null`, but doesn't count `let`, which is
 * reserved in strict code only.
 */
export const exportLet = (): Plugin => ({
  name: "export-let",
  renderChunk(code, { map }) {
    if (this.format !== "cjs") return;
    const named = code.replace(/^0 && \(module\.exports = \{[^}]*\}\);/m, (names) =>
      names.replace(/^( *)let(,?)$/m, "$1let: null$2")
    );
    return { code: named, map };
  },
});
