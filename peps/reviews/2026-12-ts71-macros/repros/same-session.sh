#!/bin/bash
# The proposal and what it costs without each later part, interleaved round by round, so that the rows compare with each other.
# usage: REPO=.. same-session.sh <rounds> [project...]
cd "$(dirname "$0")"; R=$1; shift; P=${@:-scale16 fp std}
for r in $(seq $R); do
  FROM=$r SET="SCOPE=1 GOGC=200 LAZY=1 PROPS=1" ./final.sh $r s-full $P
  FROM=$r SET="SCOPE=1 GOGC=200 PROPS=1" ./final.sh $r s-not-lazy $P
  FROM=$r SET="SCOPE=1 GOGC=200 LAZY=1 PROPS=1 OWN_TSC=1" ./final.sh $r s-own-tsc $P
  FROM=$r SET="SCOPE=1 GOGC=200 PROPS=1 OWN_TSC=1" ./final.sh $r s-wave2-only $P
  FROM=$r SET="SCOPE=1 LAZY=1 PROPS=1" ./final.sh $r s-default-gc $P
done
