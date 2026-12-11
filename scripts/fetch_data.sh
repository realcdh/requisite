#!/bin/sh
# Re-download the raw catalog data used by `req import` and scripts/eval.js into data/raw/ (gitignored).
# Sources (public, no login):
#   MIT FireRoad      https://fireroad.mit.edu/courses/all?full=true          (~9 MB)
#   Georgia Tech      https://gt-scheduler.github.io/crawler-v2/<term>.json  (~14 MB for 6 terms)
#   MIT requirements  https://fireroad.mit.edu/requirements/list_reqs/ and get_json/<key>/ (162 lists, ~1.6 MB)
# The live data changes over time; results/coverage.json records the SHA-256 of the files the
# published numbers were computed from.
set -eu
cd "$(dirname "$0")/.."
mkdir -p data/raw/mit data/raw/gt data/raw/fireroad_reqs
curl -fsSL --retry 2 "https://fireroad.mit.edu/courses/all?full=true" -o data/raw/mit/courses_all.json
for t in 202502 202508 202602 202605 202608 202702; do
  curl -fsSL --retry 2 "https://gt-scheduler.github.io/crawler-v2/$t.json" -o "data/raw/gt/$t.json"
  sleep 1
done
curl -fsSL --retry 2 "https://fireroad.mit.edu/requirements/list_reqs/" -o data/raw/fireroad_reqs/_list_reqs.json
for k in $(node -e 'console.log(Object.keys(JSON.parse(require("fs").readFileSync("data/raw/fireroad_reqs/_list_reqs.json","utf8"))).join("\n"))'); do
  curl -fsSL --retry 2 "https://fireroad.mit.edu/requirements/get_json/$k/" -o "data/raw/fireroad_reqs/$k.json"
  sleep 0.5
done
echo "done: data/raw/mit/courses_all.json, data/raw/gt/{202502,202508,202602,202605,202608,202702}.json, data/raw/fireroad_reqs/*.json"
echo "next: node bin/req.js import mit data/raw/mit/courses_all.json && node bin/req.js import gt data/raw/gt && node scripts/eval.js"
echo "      node scripts/degrees_eval.js   (checks catalogs/degrees/*.req; re-import with req import fireroad-reqs if the lists changed)"
