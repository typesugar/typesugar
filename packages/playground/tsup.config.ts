import { defineConfig } from "tsup";
import { typescriptStubPlugin } from "./src/esbuild-ts-stub-plugin";

const runtimePackages = [
  "@typesugar/codec",
  "@typesugar/collections",
  "@typesugar/contracts",
  "@typesugar/core",
  "@typesugar/fp",
  "@typesugar/graph",
  "@typesugar/mapper",
  "@typesugar/math",
  "@typesugar/parser",
  "@typesugar/std",
  "@typesugar/type-system",
  "@typesugar/typeclass",
  "@typesugar/units",
  "@typesugar/validate",
];

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm"],
    dts: !process.env.TYPESUGAR_SKIP_DTS,
    sourcemap: true,
    clean: true,
    external: ["typescript"],
    outDir: "dist",
  },
  {
    entry: { runtime: "src/runtime-entry.ts" },
    format: ["iife"],
    dts: false,
    sourcemap: false,
    clean: false,
    outDir: "dist",
    platform: "browser",
    target: "es2022",
    minify: true,
    bundle: true,
    noExternal: [...runtimePackages, "@typesugar/macros", "magic-string"],
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    esbuildPlugins: [typescriptStubPlugin],
    esbuildOptions(options) {
      options.alias = {
        fs: "./src/browser-shims/fs.ts",
        path: "./src/browser-shims/path.ts",
        crypto: "./src/browser-shims/crypto.ts",
        process: "./src/browser-shims/process.ts",
        vm: "./src/browser-shims/vm.ts",
        os: "./src/browser-shims/os.ts",
        readline: "./src/browser-shims/readline.ts",
      };
    },
  },
]);
