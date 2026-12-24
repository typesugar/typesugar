#!/bin/bash
# Which extensions may a content mapper register? Writes one project per candidate and runs tsc --runExternalCode.
cd "$(dirname "$0")"; TSC="node node_modules/typescript/bin/tsc"
for e in .ts .tsx .mts .d.ts .sugar.ts .sugar.tsx .sts .stsx .ts.sugar .tsugar; do
  d=out/q1/$e; rm -rf "$d"; mkdir -p "$d/node_modules"; ln -s ../../../../probe-mapper "$d/node_modules/probe-mapper"
  echo 'export const bad: number = "x";' > "$d/a$e"
  cat > "$d/tsconfig.json" <<T
{ "compilerOptions": { "strict": true, "noEmit": true, "types": [], "module": "nodenext" }, "files": ["a$e"],
  "contentMappers": [{ "package": "probe-mapper", "extensions": ["$e"] }] }
T
  echo "== $e"; PROBE_LOG=$PWD/$d/log $TSC -p "$d" --runExternalCode --pretty false; [ -f "$d/log" ] && echo "mapper ran: $(grep -c transform "$d/log") transform(s)" || echo "mapper never started"
done
