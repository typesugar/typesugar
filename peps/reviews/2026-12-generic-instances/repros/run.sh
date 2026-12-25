#!/bin/bash
# Runs everything here in a scratch directory, up to five programs at a time. Give it a node_modules with typesugar 0.5.0,
# @typesugar/fp and TypeScript:  ./run.sh <path to node_modules> [number of a case, or: goals, output, strict, comments, time]
set -eu
here=$(cd "$(dirname "$0")" && pwd); modules=$(cd "$1" && pwd -P); only=${2:-}
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT; cp -R "$here"/. "$work"; cd "$work"; ln -s "$modules" node_modules
echo '{ "type": "module" }' > package.json
export options='"target": "ES2022", "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true, "skipLibCheck": true, "types": [], "declaration": true'
one() {
  name=$(basename "$1" .ts)
  echo "{ \"compilerOptions\": { $options, \"rootDir\": \"cases\", \"outDir\": \"dist/$name\" }, \"files\": [\"$1\"] }" > "tsconfig.$name.json"
  { echo "######## $name"; node_modules/.bin/typesugar check -p "tsconfig.$name.json"; node_modules/.bin/typesugar expand -p "tsconfig.$name.json" "$1"; } > "$name.log" 2>&1 || true
}
export -f one
wants() { [ -z "$only" ] || [ "$only" = "$1" ]; }
if ls cases/"$only"*.ts > /dev/null 2>&1; then
  ls cases/"$only"*.ts | xargs -P 5 -I{} bash -c 'one {}'
  cat ./*.log | sed "s|$(pwd -P)/||g"
fi
if wants goals; then
  all=$(ls goals-*.ts | sed 's/goals-//; s/\.ts//')
  # The goals see the packages as they are once std has its tags: a copy, for one copy of each typeclass in the program.
  tagged="$work/tagged/node_modules"; mkdir -p "$tagged"; for m in "$modules"/*; do ln -s "$m" "$tagged/"; done; rm "$tagged/typesugar" "$tagged/@typesugar"
  cp -R "$modules/typesugar" "$modules/@typesugar" "$tagged/"; rm node_modules; ln -s "$tagged" node_modules; node tag-std.mjs "$tagged"
  for goals in $all; do node match.mjs "goals-$goals.ts" > "$goals.goals" 2>&1 & done; wait
  for goals in $all; do echo "######## goals-$goals"; cat "$goals.goals"; done
  echo "######## goals-kit: std can't be imported, kit can"
  store=$(mktemp -d); project=$(mktemp -d); trap 'rm -rf "$work" "$store" "$project"' EXIT
  mkdir -p "$store/node_modules" "$project/node_modules"; cp -R kit/package "$store/node_modules/kit"; ln -s "$tagged/@typesugar" "$store/node_modules/@typesugar"
  ln -s "$store/node_modules/kit" "$project/node_modules/kit"; cp kit/goals-kit.ts package.json "$project"
  node match.mjs "$project/goals-kit.ts" || true
  echo "######## built-in-base"; node built-in-base.mjs built-in-base.ts
  rm node_modules; ln -s "$modules" node_modules
fi
if wants output; then
  echo "######## The proposed output, type-checked with --strict, then run; and two files that import each other"
  node_modules/.bin/tsc --strict --target es2022 --module nodenext --moduleResolution nodenext --skipLibCheck --rootDir . --outDir out emitted.ts literal.ts $(find cycle -name '*.ts' -o -name '*.cts')
  cp cycle/run.mjs out/cycle/; node out/emitted.js
  for kind in eager first-use; do for end in a b; do echo -n "$kind, "; node out/cycle/run.mjs "./$kind" $end; done; done
  for kind in const let var; do echo "called before the module runs, $kind: $(node "out/cycle/hoisted/$kind/tags.js" 2>&1 | grep -E '^(true|false|[A-Za-z]*Error)')"; done
  echo "a part that isn't ready, ES module: $(node out/cycle/commonjs/esm/start.js)"; echo "the same, CommonJS: $(node out/cycle/commonjs/start.cjs)"
  for kind in constant first-use; do echo "through a barrel, $kind: $(node "out/cycle/barrel/$kind/main.js" 2>&1 | grep -E '^(true|false|[A-Za-z]*Error)')"; done
fi
if wants strict; then
  echo "######## strict-install: only typesugar and typescript can be imported"
  mkdir -p alone/node_modules alone/src; cp strict-install/*.ts alone/src/; ln -s "$modules/typesugar" "$modules/typescript" alone/node_modules/
  echo "{ \"compilerOptions\": { $options, \"rootDir\": \"src\", \"outDir\": \"dist\" }, \"include\": [\"src\"] }" > alone/tsconfig.json
  # Moved out of $work, where Node would find the full node_modules above it.
  other=$(mktemp -d); trap 'rm -rf "$work" "$other" "${store:-}" "${project:-}"' EXIT; cp -R alone/. "$other"
  (cd "$other"; node "$modules/typesugar/dist/cli.js" check 2>&1 | sed "s|$(pwd -P)/||g") || true
fi
if wants comments; then
  mkdir -p rc/library/src rc/project; cp remove-comments/library.ts rc/library/src/; cp remove-comments/project.ts rc/project/main.ts
  echo "{ \"compilerOptions\": { $options, \"noEmit\": true }, \"files\": [\"project/main.ts\"] }" > rc/tsconfig.json
  for removed in false true; do
    echo "######## a library built with removeComments: $removed, and a project that uses it"
    echo "{ \"compilerOptions\": { $options, \"removeComments\": $removed, \"rootDir\": \"src\", \"outDir\": \"dist\" }, \"files\": [\"src/library.ts\"] }" > rc/library/tsconfig.json
    node_modules/.bin/typesugar build -p rc/library/tsconfig.json; cat rc/library/dist/library.d.ts
    { node_modules/.bin/typesugar check -p rc/tsconfig.json; node_modules/.bin/typesugar expand -p rc/tsconfig.json rc/project/main.ts; } 2>&1 | sed "s|$(pwd -P)/||g" || true
  done
fi
if wants time; then echo "######## run-time"; node run-time.mjs; fi
