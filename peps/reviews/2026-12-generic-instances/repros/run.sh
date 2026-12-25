#!/bin/bash
# Runs everything here in a scratch directory, up to five programs at a time. Give it a node_modules with typesugar 0.5.0,
# @typesugar/fp and TypeScript:  ./run.sh <path to node_modules> [number of a case, or: goals, output, strict, time]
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
  all="std other refused scanned named own barrel home nearest covers derived settled lists ambiguous text apart used"
  tagged="eqSet eqMap eqRecord eqArray hashMap hashSet hashArray ordArray cloneArray jsonArray"
  match() { node match.mjs $2 "goals-$1.ts" $tagged > "$1$2.goals" 2>&1 || true; }
  for goals in $all; do match "$goals" "" & done; match covers --own-first & match apart --take-apart & wait
  # The other goals don't change with either option.
  for goals in $all; do match "$goals" "--own-first --take-apart" & done; wait
  for goals in $all; do echo "######## goals-$goals"; cat "$goals.goals"; done
  for goals in covers--own-first apart--take-apart; do echo "######## goals-$goals"; cat "$goals.goals"; done
  echo "######## Wrong with both options: $(cat ./*"--own-first --take-apart.goals" | grep -c '^WRONG' || true)"
  echo "######## goals-kit: std can't be imported, kit can"
  store=$(mktemp -d); project=$(mktemp -d); trap 'rm -rf "$work" "$store" "$project"' EXIT
  mkdir -p "$store/node_modules" "$project/node_modules"; cp -R kit/package "$store/node_modules/kit"; ln -s "$modules/@typesugar" "$store/node_modules/@typesugar"
  ln -s "$store/node_modules/kit" "$project/node_modules/kit"; cp kit/goals-kit.ts package.json "$project"
  node match.mjs "$project/goals-kit.ts" $tagged || true
  echo "######## built-in-base"; node built-in-base.mjs built-in-base.ts
fi
if wants output; then
  echo "######## The proposed output, type-checked with --strict, then run; and two files that import each other"
  node_modules/.bin/tsc --strict --target es2022 --module nodenext --moduleResolution nodenext --skipLibCheck --rootDir . --outDir out emitted.ts literal.ts $(find cycle -name '*.ts')
  cp cycle/run.mjs out/cycle/; node out/emitted.js
  for kind in eager first-use; do for end in a b; do echo -n "$kind, "; node out/cycle/run.mjs "./$kind" $end; done; done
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
if wants time; then echo "######## run-time"; node run-time.mjs; fi
