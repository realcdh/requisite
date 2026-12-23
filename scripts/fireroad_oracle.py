#!/usr/bin/env python3
"""Runs FireRoad's own requirements code as an oracle. Used by scripts/fireroad_diff.js.

  python3 -I scripts/fireroad_oracle.py <dir with reqlist.py and progress.py> [--patch a,b,…] < jobs.json > answers.json

The two files come from https://github.com/sipb/fireroad-server (requirements/); they are not
copied into this repository. They are Python 2 and import Django, so this shim supplies the three
names they need from it, `reduce`, list-returning `map`, and integer `/`. No other line changes
unless --patch asks for one of PATCHES: each replaces one behaviour of progress.py by the wording
FireRoad shows next to the requirement, to find out which behaviour a disagreement comes from.
"""
import functools, json, re, sys, types, zlib

src = sys.argv[1]
text = lambda f: open(f"{src}/{f}", encoding="utf-8").read()

# constants, Threshold and its helpers: everything above the Django model, minus the string helpers
req_src = text("reqlist.py")
part = req_src[req_src.index("CONNECTION_TYPE_ALL ="):req_src.index("def top_level_separator_regex")] \
     + req_src[req_src.index("class Threshold(object)"):req_src.index("class SyntaxConstants")]
prog_src = "\n".join(l for l in text("progress.py").split("\n") if not re.match(r"(from|import) ", l))
CHILD = "                req_satisfied_courses = req_progress.satisfied_courses\n"
IS_ALL = "req_progress.statement.connection_type == CONNECTION_TYPE_ALL and req_progress.children"
PATCHES = {
    # "from at least D categories": subjects of every category count, not only of the D fullest
    "every-category": ("min(self.distinct_threshold.get_actual_cutoff(), len(sorted_progresses))", "len(sorted_progresses)"),
    # half of an "A and B" option earns nothing
    "whole-options": (CHILD, CHILD + f"                if {IS_ALL} and not req_progress.is_fulfilled: req_satisfied_courses = []\n"),
    # "select at most N": no more than N of them count
    "at-most": (CHILD, CHILD + "                if req_progress.threshold is not None and req_progress.threshold.type == THRESHOLD_TYPE_LTE and req_progress.threshold.criterion == CRITERION_SUBJECTS: req_satisfied_courses = list(req_satisfied_courses)[:req_progress.threshold.cutoff]\n"),
    # "optional - select any" may stay empty
    "optional": ("if req_progress.is_fulfilled and len(req_progress.satisfied_courses) > 0:",
                 "if req_progress.is_fulfilled and (len(req_progress.satisfied_courses) > 0 or (req_progress.threshold is not None and req_progress.threshold.type == THRESHOLD_TYPE_GTE and req_progress.threshold.cutoff == 0 and self.statement.connection_type == CONNECTION_TYPE_ALL)):"),
    # a subject listed twice, or in two categories, is one subject
    "once": ("                    num_courses_satisfied += len(req_satisfied_courses)\n",
             "                    num_courses_satisfied += len(set(req_satisfied_courses) - seen); seen |= set(req_satisfied_courses)\n"),
    "once2": ("                            num_courses_satisfied += len(satisfied_by_category[i])\n",
              "                            num_courses_satisfied += len(set(satisfied_by_category[i]) - seen); seen |= set(satisfied_by_category[i])\n"),
    "once3": ("num_courses_satisfied = 0\n", "num_courses_satisfied = 0; seen = set()\n"),
}
wanted = sys.argv[3].split(",") if sys.argv[2:3] == ["--patch"] else []
wanted += ["once2", "once3"] if "once" in wanted else []
for w in wanted:
    old, new = PATCHES[w]
    assert old in prog_src, f"progress.py changed: patch {w} does not apply"
    prog_src = prog_src.replace(old, new)
int_div = lambda s: re.sub(r"(self\.cutoff|self\.progress|manual_progress) ?/ ?(DEFAULT_UNIT_COUNT|denom)", r"\1 // \2", s)
ns = {"reduce": functools.reduce, "map": lambda f, xs: [f(x) for x in xs]}
exec(compile(int_div(part), "reqlist.py", "exec"), ns)
exec(compile(int_div(prog_src), "progress.py", "exec"), ns)


class Course:
    is_half_class = False
    def __init__(self, sid, units): self.subject_id, self.total_units = sid, units
    # progress.py walks sets of courses; a hash by code, not by address, gives every run the same order
    def __hash__(self): return zlib.crc32(self.subject_id.encode())
    def satisfies(self, req, _all): return req == self.subject_id


class Statement:
    """What RequirementsProgress reads from the Django model, filled from the list's JSON."""
    def __init__(self, j):
        kids = [Statement(c) for c in j.get("reqs", [])]
        self.requirement = None if "reqs" in j else j.get("req")
        self.is_plain_string = bool(j.get("plain-string"))
        self.connection_type = j.get("connection-type", "all")
        self.t, self.d = j.get("threshold"), j.get("distinct-threshold")
        self.requirements = types.SimpleNamespace(iterator=lambda: iter(kids))
    def _th(self, t): return ns["Threshold"](t["type"], t["cutoff"], t["criterion"]) if t else None
    def get_threshold(self): return self._th(self.t)
    def get_distinct_threshold(self): return self._th(self.d)


out = []
for job in json.load(sys.stdin):
    lines = [ns["RequirementsProgress"](Statement(c), f"r.{i}") for i, c in enumerate(job["reqs"])]
    rows = []
    for h in job["histories"]:
        courses = [Course(s, job["units"].get(s, 12)) for s in h]
        for p in lines: p.compute(courses, {}, {})
        rows.append([bool(p.is_fulfilled) for p in lines])
    out.append(rows)
json.dump(out, sys.stdout)
