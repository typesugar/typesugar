#!/bin/bash
# Makes the measured projects that aren't in the repo as they stand, in projects/. usage: REPO=<built checkout> ./projects.sh
cd "$(dirname "$0")" && : "${REPO:?set REPO to a built typesugar checkout}"
project() { mkdir -p projects/$1/src; echo '{"type":"module","private":true}' > projects/$1/package.json; ln -sfn "$REPO/node_modules" projects/$1/node_modules
 echo '{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,'$2'"skipLibCheck":true,"experimentalDecorators":true,"outDir":"out","rootDir":"src"},"include":["src"]}' > projects/$1/tsconfig.json; }
for n in 4 15; do s=scale$((n * 4)); project $s; for x in data-pipeline effect-service fp-domain rest-api; do for i in $(seq $n); do cp "$REPO/examples/dry-runs/$x/src/main.ts" projects/$s/src/$x-$i.ts; done; done; done
project corpus '"noUnusedLocals":true,"types":[],'; cp -R "$REPO"/packages/transformer/tests/fixtures/check-corpus/cases/* projects/corpus/src/
project docs '"types":[],'; cp -R "$REPO"/docs/examples/* projects/docs/src/
project rewritten '"types":[],'; cp rewritten/*.ts projects/rewritten/src/
