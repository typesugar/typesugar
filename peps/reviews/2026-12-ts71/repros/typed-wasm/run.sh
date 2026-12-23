#!/bin/bash
# Typed WASM imports. src/ must pass and run; every file in bad/ must fail. usage: run.sh <built typesugar checkout>
R=$1; cd "$(dirname "$0")"; mkdir -p node_modules/@typesugar; for p in core macros transformer transformer-core; do ln -sfn "$R/packages/$p" node_modules/@typesugar/$p; done
ln -sfn "$R/packages/typesugar" node_modules/typesugar; ln -sfn "$R/node_modules/typescript" node_modules/typescript; ln -sfn ../pkg node_modules/typed-wasm-probe
C="node $R/packages/transformer/dist/cli.js"; export NO_COLOR=1
$C check --project tsconfig.bad.json > bad.check.log 2>&1 & $C check --strict --project tsconfig.bad.json > bad.strict.log 2>&1 & $C check --strict --project tsconfig.src.json > ok.strict.log 2>&1 & (rm -rf dist; $C build --project tsconfig.src.json > ok.build.log 2>&1; cp src/physics.wasm dist/) & wait
for l in ok.build ok.strict bad.check bad.strict; do echo "== $l"; grep -E "error|warning|Found" $l.log | sed "s|$PWD/||" | cut -c1-200; done; echo "== node dist/main.js"; node dist/main.js
