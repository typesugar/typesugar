#!/bin/bash
# A new project on typescript@7.1.2 with the packages from pack.sh, installed by one package manager; then check, build, run, and a Vite build.
# usage: project.sh <npm|pnpm|yarn> <pack.sh's out dir> <repo>
M=$1; O=$(cd "$2" && pwd); HERE=$(cd "$(dirname "$0")" && pwd); W=$O/$M; rm -rf "$W"; mkdir -p "$W/src" "$W/macro-src"; cd "$W" || exit 1
cp -R "$HERE/sql-tag-macros/." macro-src/; node -e 'const fs=require("fs"),p=JSON.parse(fs.readFileSync("macro-src/package.json","utf8")); p.peerDependencies={"@typesugar/core":"*"}; fs.writeFileSync("macro-src/package.json",JSON.stringify(p))'; (cd macro-src && npm pack --silent --pack-destination .. > /dev/null)
node -e 'const fs=require("fs"), o=process.argv[1], t=(n)=>`file:${o}/tgz/${n}.tgz`, all={}; for (const f of fs.readdirSync(o+"/tgz")) { const n=f.slice(0,-4); all[n.startsWith("ts-")?"@typesugar/"+n.slice(3):n]=t(n); }
 const d={typescript:"7.1.2", typesugar:all.typesugar, "@typesugar/std":all["@typesugar/std"], "@typesugar/core":all["@typesugar/core"], "@typesugar/ts-plugin":all["@typesugar/ts-plugin"], "unplugin-typesugar":all["unplugin-typesugar"], "sql-tag-macros":"file:./sql-tag-macros-1.0.0.tgz", vite:"^7"}; fs.writeFileSync("package.json", JSON.stringify({name:"ts7-app",private:true,type:"module",dependencies:d,overrides:Object.fromEntries(Object.entries(all).filter(([k])=>!d[k])),resolutions:all,pnpm:{overrides:all}},null,1))' "$O"
echo '{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,"skipLibCheck":true,"lib":["ES2022","DOM"],"types":[],"outDir":"out","rootDir":"src","declaration":true},"include":["src"]}' > tsconfig.json
echo 'import { defineConfig } from "@typesugar/core"; export default defineConfig({ security: { allowedMacroPackages: ["sql-tag-macros"] } });' > typesugar.config.ts
cat > src/main.ts <<'X'
import "typesugar/required";
import { match } from "@typesugar/std";
import type { Eq } from "@typesugar/std";
import { double, lineOf } from "sql-tag-macros";
type Shape = { kind: "circle"; r: number } | { kind: "square"; s: number };
/** @derive(Eq) */
export interface Point { x: number; y: number }
export const area = (shape: Shape): number => match(shape).case({ kind: "circle", r }).then(3 * r * r).case({ kind: "square", s }).then(s * s).else(0);
console.log("result", area({ kind: "circle", r: 2 }), Point.Eq.equals({ x: 1, y: 2 }, { x: 1, y: 2 }), double(21), lineOf());
X
echo 'import typesugar from "unplugin-typesugar/vite"; export default { plugins: [typesugar()], logLevel: "warn", build: { lib: { entry: "src/main.ts", formats: ["es"], fileName: "main" }, outDir: "vite-out", minify: false } };' > vite.config.js
# Yarn 4: yarn 1 hangs while it resolves these local tarballs.
t0=$SECONDS; case $M in npm) npm install --no-audit --no-fund --ignore-scripts > install.log 2>&1;; pnpm) pnpm install --ignore-scripts > install.log 2>&1;; yarn) export COREPACK_ENABLE_DOWNLOAD_PROMPT=0; node -e 'const fs=require("fs"),p=JSON.parse(fs.readFileSync("package.json","utf8")); p.packageManager="yarn@4.19.0"; fs.writeFileSync("package.json",JSON.stringify(p,null,1))'; printf 'nodeLinker: node-modules\nenableTelemetry: false\nenableScripts: false\n' > .yarnrc.yml; touch yarn.lock; timeout 60 yarn install < /dev/null > install.log 2>&1;; esac; echo "== $M $($M -v): install exit $?, $((SECONDS-t0)) s, $(du -sm node_modules | cut -f1) MB"
tail -3 install.log | cut -c1-200; bin=$(node -p 'const p=JSON.parse(require("fs").readFileSync("node_modules/typesugar/package.json")); const b=p.bin; "node_modules/typesugar/"+(typeof b==="string"?b:Object.values(b)[0])')
eng() { node -e 'const r=require("module").createRequire(require("fs").realpathSync(process.argv[1])); console.log(r("typescript").version, r.resolve("typescript").replace(process.cwd()+"/",""))' "$1"; }
echo "project's typescript $(node -p 'require("typescript").version'); typesugar gets $(eng node_modules/typesugar/package.json); std gets $(eng node_modules/@typesugar/std/package.json); 6.x compilers on disk $(find node_modules -name typescript.js -size +5M | xargs -n1 stat -f %i | sort -u | wc -l | tr -d ' ')"
for h in "" "--require $HERE/../macro-ts.cjs"; do echo "-- ${h:+with macro-ts.cjs}"; node $h "$bin" check 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | cut -c1-220 | head -6; rm -rf out; node $h "$bin" build > build.log 2>&1; echo "build exit $?"; node out/main.js 2>&1 | head -3 | cut -c1-200; done
rm -rf vite-out; NODE_OPTIONS="--require $HERE/../macro-ts.cjs" node_modules/.bin/vite build > vite.log 2>&1; echo "vite exit $?"; tail -4 vite.log | cut -c1-240; node vite-out/main.js 2>&1 | head -3 | cut -c1-200
