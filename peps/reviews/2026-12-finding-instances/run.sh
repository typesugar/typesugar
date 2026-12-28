#!/bin/bash
# Usage: run.sh <a built typesugar checkout> [program...]
# Runs each program with that checkout's CLI, checks check.ts, and prints what TypeScript infers for options/.
# Works in a temporary folder, and changes nothing else.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$1" && pwd)
shift
OUT=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT/node_modules/@typesugar"
for p in "$REPO"/packages/*/; do
  ln -sfn "${p%/}" "$OUT/node_modules/$(node -p "require('$p/package.json').name")"
done
ln -sfn "$(ls -d "$REPO"/node_modules/.pnpm/zod@*/node_modules/zod | tail -1)" "$OUT/node_modules/zod"
cp -R "$HERE/programs/." "$HERE/options" "$OUT/"
echo '{"type":"module","private":true}' > "$OUT/package.json"
echo '{"compilerOptions":{"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","strict":true,"skipLibCheck":true,"noEmit":true},"include":["check.ts","lib/*.ts"]}' > "$OUT/tsconfig.json"
CLI="$REPO/packages/transformer/$(node -p "const b = require('$REPO/packages/transformer/package.json').bin; typeof b === 'string' ? b : b.typesugar")"
cd "$OUT" || exit 1
ALL=$#
[ $# -gt 0 ] || set -- [0-9]*.ts
for f in "$@"; do
  echo "### $f"
  node "$CLI" run "$f" 2>&1 | grep -v '^$' | sed "s#$OUT/##g" | cut -c1-260 | head -9
done
[ "$ALL" -eq 0 ] || exit 0
echo "### check.ts, with typesugar check"
node "$CLI" check 2>&1 | grep -A1 "error TS" | sed "s#$OUT/##g" | cut -c1-260
for f in options/*.ts; do
  echo "### $f, plain TypeScript"
  node options/types.mjs "$REPO/packages/transformer" "$f"
done
