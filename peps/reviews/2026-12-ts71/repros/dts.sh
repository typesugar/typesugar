#!/bin/bash
# Are the .d.ts files that TypeScript 7.1 writes from the expanded text the same as today's build's? usage: dts.sh <repo> <tsconfig> <name> [extra compiler options as JSON]
R=$(cd "$1" && pwd) || exit 1; T=$2; N=$3; X=${4:-{\}}; HERE=$(cd "$(dirname "$0")" && pwd); mkdir -p "$HERE/out/dts"; O=$(cd "$HERE/out/dts" && pwd)/$N; rm -rf "$O"; mkdir -p "$O"; P=$(cd "$(dirname "$T")" && pwd)
cfg() { node -e 'const [t,b,o,x]=process.argv.slice(1); require("fs").writeFileSync(t, JSON.stringify({extends:"./"+b,compilerOptions:{noEmit:false,composite:false,incremental:false,declaration:true,declarationMap:false,sourceMap:false,emitDeclarationOnly:true,allowImportingTsExtensions:false,outDir:o,declarationDir:o,...JSON.parse(x)}}))' "$1" "$(basename "$T")" "$2" "$X"; }
cfg "$P/tsconfig.dts5.json" "$O/today"; cfg "$P/tsconfig.dts7.json" "$O/v7"; cd "$P"; ds="$R/packages/transformer/dist/cli.js build --emitDeclarationOnly --project"
node $ds "$P/tsconfig.dts5.json" > "$O/today.log" 2>&1 & B_ENGINE=ts7 B_LOG=$O/cpu.jsonl node --require "$HERE/b-hook.cjs" $ds "$P/tsconfig.dts7.json" > "$O/v7.log" 2>&1 & wait
rm -f "$P/tsconfig.dts5.json" "$P/tsconfig.dts7.json"
node -e '
const fs=require("fs"),path=require("path"),[o,n]=process.argv.slice(1), ls=(d)=>fs.existsSync(d)?fs.readdirSync(d,{recursive:true}).filter((f)=>f.endsWith(".d.ts")):[]; const a=ls(o+"/today"),b=ls(o+"/v7"); if (!a.length) console.log(n+": the build wrote no .d.ts files today, see "+o+"/today.log"); let same=0; const diff=[];
for (const f of a) { if (!b.includes(f)) continue; fs.readFileSync(path.join(o,"today",f),"utf8")===fs.readFileSync(path.join(o,"v7",f),"utf8")?same++:diff.push(f); }
console.log(`${n}: today ${a.length} files, 7.1 ${b.length}; identical ${same}, different ${diff.length}${diff.length?": "+diff.slice(0,12).join(", "):""}; only today ${a.filter((f)=>!b.includes(f)).length}, only 7.1 ${b.filter((f)=>!a.includes(f)).length}`);
const err=(l)=>Object.entries(Object.groupBy([...fs.readFileSync(o+"/"+l,"utf8").matchAll(/error (?:.\[\d+m)*\s*(TS\d+)/g)].map((m)=>m[1]),(x)=>x)).map(([k,v])=>k+" ×"+v.length).join(", ")||"no errors"; console.log("  today:",err("today.log"),"| 7.1:",err("v7.log"));' "$O" "$N"
