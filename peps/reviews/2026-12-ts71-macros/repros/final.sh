#!/bin/bash
# The layer against PEP-071 Wave 2: both engines side by side, <rounds> times, JOBS projects at a time (default 1: more at once favours the layer).
# usage: REPO=.. [ENGINE=ts7:prefetch] [SET="SCOPE=1 ..."] final.sh <rounds> <out> [project...]
cd "$(dirname "$0")"; R=$1; O=out/final/$2; shift 2; mkdir -p $O; export ENGINE=${ENGINE:-ts7:prefetch} SET=${SET:-SCOPE=1 GOGC=200 LAZY=1 PROPS=1}
P=${@:-units math scientific-computing sql std parser graph remeda/case-study/stage-2 neverthrow/case-study/consumer dinero/case-study/demo/operators parser-compiler scale60 corpus contracts effect fp validate data-pipeline scale16 effect-service rest-api fp-domain docs rewritten}
one() { x=$1; n=${x//\//_}; T=projects/$x/tsconfig.json; [ -f $T ] || T=projects/$x/tsconfig.json; [ -f $T ] || T=$REPO/packages/$x/tsconfig.json; [ -f $T ] || T=$REPO/examples/dry-runs/$x/tsconfig.json
 # the edited file is the one of middle size
 F=$(node -e 'const p=require("path"),fs=require("fs"),d=p.dirname(process.argv[1]);const w=(x)=>fs.readdirSync(x,{withFileTypes:true}).flatMap(e=>e.isDirectory()?(e.name=="node_modules"||e.name=="dist"?[]:w(x+"/"+e.name)):/\.tsx?$/.test(e.name)&&!/\.(test|d)\.tsx?$/.test(e.name)?[x+"/"+e.name]:[]);const c=w(fs.existsSync(d+"/src")?d+"/src":d).sort((a,b)=>fs.statSync(b).size-fs.statSync(a).size);console.log(p.relative(d,c[c.length>>1]))' $T)
 node expand.mjs $T ts6 --check --edit $F --rounds 5 --out $O/$n.6 > $O/$n.$r.ts6.json 2>$O/$n.6.err & env $SET node expand.mjs $T $ENGINE --check --edit $F --rounds 5 --out $O/$n.7 > $O/$n.$r.ts7.json 2>$O/$n.7.err & wait; [ $r = 1 ] && diff -r $O/$n.7 $O/$n.6 | grep '^[<>]' | grep -vcE 'BUILD_|buildId' > $O/$n.diff; return 0; }
export -f one; export O; for r in $(seq ${FROM:-1} $R); do export r; echo $P | tr ' ' '\n' | xargs -P ${JOBS:-1} -I{} bash -c 'one {}'; done
