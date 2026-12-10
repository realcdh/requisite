#!/bin/sh
# Re-download the raw catalog data used by `req import` and scripts/eval.js into data/raw/ (gitignored).
# Sources (public, no login):
#   MIT FireRoad      https://fireroad.mit.edu/courses/all?full=true          (~9 MB)
#   Georgia Tech      https://gt-scheduler.github.io/crawler-v2/<term>.json  (~14 MB for 6 terms)
# The live data changes over time; results/coverage.json records the SHA-256 of the files the
# published numbers were computed from.
set -eu
cd "$(dirname "$0")/.."
mkdir -p data/raw/mit data/raw/gt
curl -fsSL --retry 2 "https://fireroad.mit.edu/courses/all?full=true" -o data/raw/mit/courses_all.json
for t in 202502 202508 202602 202605 202608 202702; do
  curl -fsSL --retry 2 "https://gt-scheduler.github.io/crawler-v2/$t.json" -o "data/raw/gt/$t.json"
  sleep 1
done
echo "done: data/raw/mit/courses_all.json and data/raw/gt/{202502,202508,202602,202605,202608,202702}.json"
echo "next: node bin/req.js import mit data/raw/mit/courses_all.json && node bin/req.js import gt data/raw/gt && node scripts/eval.js"
