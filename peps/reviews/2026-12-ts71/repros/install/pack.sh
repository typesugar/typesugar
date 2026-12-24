#!/bin/bash
# Wave 1 of PEP-071 as packages: every typesugar package packed from a built checkout (read only), with TypeScript 6 as its own dependency and no `typescript` peer.
# Nothing is published. usage: pack.sh <repo> <out dir>
set -e; R=$(cd "$1" && pwd); mkdir -p "$2"; O=$(cd "$2" && pwd); T=$O/tmp; rm -rf "$T"; mkdir -p "$T" "$O/tgz"
one() { p=$1; n=$(basename "$p"); mkdir -p "$T/$n"; f=$(cd "$p" && npm pack --ignore-scripts --silent --pack-destination "$T/$n" | tail -1); tar -xzf "$T/$n/$f" -C "$T/$n"
  node -e 'const fs=require("fs"), f=process.argv[1], out=process.argv[2], p=JSON.parse(fs.readFileSync(f,"utf8")); const peer=p.peerDependencies??{}; if (peer.typescript) { delete peer.typescript; delete p.peerDependenciesMeta?.typescript; (p.dependencies??={}).typescript="npm:@typescript/typescript6@6.0.2"; }
    const tgz=(n)=>`file:${out}/tgz/${n.replace("@typesugar/","ts-")}.tgz`; for (const k of ["dependencies","peerDependencies","optionalDependencies"]) for (const d of Object.keys(p[k]??{})) if (/^(@typesugar\/|(unplugin-)?typesugar$)/.test(d)) p[k][d]=tgz(d); delete p.devDependencies; delete p.scripts; fs.writeFileSync(f, JSON.stringify(p,null,1)); fs.writeFileSync(out+"/tmp/'$n'.name", p.name.replace("@typesugar/","ts-"));' "$T/$n/package/package.json" "$O"
  tar -czf "$O/tgz/$(cat "$T/$n.name").tgz" -C "$T/$n" package; }
for p in "$R"/packages/*/; do n=$(basename "$p"); case $n in playground|vscode) continue;; esac; while [ "$(jobs -rp | wc -l)" -ge 6 ]; do sleep 0.1; done; one "${p%/}" & done; wait; rm -rf "$T"; ls "$O/tgz" | wc -l; du -sh "$O/tgz" | cut -f1
