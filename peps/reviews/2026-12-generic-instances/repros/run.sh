#!/bin/bash
# Runs everything here in a scratch directory, five programs at a time. Give it a node_modules with typesugar 0.5.0,
# @typesugar/fp and TypeScript:  ./run.sh <path to node_modules> [name of a case, or its number]
set -eu
here=$(cd "$(dirname "$0")" && pwd); modules=$(cd "$1" && pwd); only=${2:-}
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT; cp -R "$here"/. "$work"; cd "$work"; ln -s "$modules" node_modules
echo '{ "type": "module" }' > package.json
one() {
  name=$(basename "$1" .ts)
  cat > "tsconfig.$name.json" <<J
{ "compilerOptions": { "target": "ES2022", "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true, "skipLibCheck": true,
  "types": [], "declaration": true, "rootDir": "cases", "outDir": "dist/$name" }, "files": ["$1"] }
J
  { echo "######## $name"; node_modules/.bin/typesugar check -p "tsconfig.$name.json"; node_modules/.bin/typesugar expand -p "tsconfig.$name.json" "$1"; } > "$name.log" 2>&1 || true
}
export -f one
ls cases/"$only"*.ts | xargs -P 5 -I{} bash -c 'one {}'
cat ./*.log | sed "s|$(pwd -P)/||g"
[ -n "$only" ] && exit
for goals in std other refused; do echo "######## goals-$goals"; node match.mjs "goals-$goals.ts" eqSet eqMap eqRecord eqArray hashMap hashArray ordArray; done
echo "######## emitted.ts and literal.ts, type-checked with --strict, then run"
node_modules/.bin/tsc --strict --target es2022 --module nodenext --moduleResolution nodenext --skipLibCheck --outDir out emitted.ts literal.ts
node out/emitted.js
echo "######## run-time.mjs"; node run-time.mjs
