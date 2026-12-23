# Requisite

**Course prerequisites as code.** Requisite (`.req`) is a small declarative language for university course requirements: prerequisites, corequisites, renumbered courses, offering terms, grades and degree requirements (`2 of (…)`, `5 distinct of (…)`, `units 36 from (…)`). A checker compares a catalog edit with the version before it and reports what the edit broke. The same source also runs as an interpreter ("can I take this?", "what is left for this degree?"), a planner and a standalone JavaScript module.

**What eleven days of real edits broke.** Between 12 and 23 December 2026, 26 of the 162 MIT degree lists in FireRoad (a course planner run by MIT students) changed. `req check --baseline` on each changed file, and on the course catalog (`scripts/watch.js`, `results/watch.json`):

| What changed | What the edit broke |
|---|---|
| EECS lists 6-2, 6-3, 6-4, 6-5 | six subject numbers that are not in the catalog came in: 6.5370, 6.5380, 6.5390, 6.5480, 6.5690, 6.6440. The same edits removed three older missing numbers. |
| 22 other changed lists | 21 gained nothing; the Spanish minor gained 4 warnings |
| 17 new subjects in the catalog between 10 and 23 December | two of them, 11.C01 and 11.C51, joined an existing cycle: 11.C01 needs 6.C01 first, and 6.C01 has to be taken together with one of its modules |
| rest of the catalog | 2,119 older diagnostics in the catalog stay hidden, so the catalog report is those two errors |

The innocent reading: the six numbers may be planned subjects that are not listed yet, and every line that names them can still be met with other options. That is why they are warnings (W271) and the cycle is an error (E221).

**What was already there.** In MIT's catalog, 20.490 asks for 6.041, which became 6.3700 in fall 2022 ([MIT EECS subject numbering](https://www.eecs.mit.edu/academics/subject-numbering/)); 21G.451 "German I" lists itself as its prerequisite; 6.C01 and its modules wait for each other. All three were in FireRoad's live feed on 2026-12-23 and in MIT's official Subject Listing on 2026-12-10 (`results/official_check.json`).

Playground: **https://realcdh.github.io/requisite/** (static page in `docs/`, runs the same compiler in the browser).

---

## 60-second tour

```req
# A group names a requirement: GIR.CAL1 means "any Calculus I".
group GIR.CAL1 = 18.01

course 6.100A "Introduction to Computer Science Programming in Python"
  offered fall
  units 6
  was 6.0001                       # old number; references to 6.0001 get a fix-it

course 6.1210 "Introduction to Algorithms"
  needs 6.100A and (6.1200 or (6.120A and (6.3700 or 18.600)))   # `and` binds tighter than `or`
  offered fall spring
  units 12

course 20.490 "Computational Systems Biology"
  needs GIR.BIOL and (6.041 or 18.600)     # warning E203: 6.041 was renumbered to 6.3700

course 18.03 "Differential Equations"
  with GIR.CAL2                            # corequisite: same term is fine

plan "first two years"
  start fall 2026
  have 18.01
  want 6.1210 by spring 2028
  load 3

ask can 6.1210 given 6.100A, 18.01
ask path 6.1210 given 18.01
```

```
$ node bin/req.js check examples/tour.req
examples/tour.req:64:23: warning E203: 6.041 no longer exists: renumbered — did you mean 6.3700 (was 6.041)? (another alternative still works)
   |
64 |   needs GIR.BIOL and (6.041 or 18.600)
   |                       ^^^^^
  fix: Replace 6.041 with 6.3700
...
examples/tour.req:83:8: error E211: requisite cycle: 1.C01 needs 6.C01; 6.C01 with 1.C01 (a prerequisite and a corequisite point at each other)
  hint: if these are meant to be taken together, make 6.C01 a corequisite of 1.C01 (with 6.C01)

$ node bin/req.js ask examples/tour.req
can 6.1210 given 6.100A, 18.01? no — still needs 6.1200 or (6.120A and (6.3700 or 18.600))
shortest path to 6.1210 given 18.01: 6.100A, 6.1200, 6.1210
taking 6.1200 given 6.100A, 18.01 unlocks 1 course(s): 6.1210

$ node bin/req.js plan examples/my_plan.req      # uses the full MIT catalog via `use`
| Fall 2026   | 18.02, 6.1200, 6.1903, 8.02 | 4 |
| Spring 2027 | 18.03, 6.1910, 6.1210       | 3 |
| Fall 2027   | 6.3900                      | 1 |
| Spring 2028 | 6.1800                      | 1 |
Deadline Spring 2028: met

$ node bin/req.js compile examples/tour.req --target js -o tour.js
$ node -e "import('./tour.js').then(m => console.log(m.canTake('6.1210', new Set(['6.100A','6.1200']))))"
true
```

Every example in `examples/` is canonical (`req fmt --check` passes) except `errors_demo.req`, which deliberately contains one instance of every diagnostic, including syntax errors.

## Degree requirements

A `degree` is a list of `require` lines. Three expression forms count: `N of (A, B, …)` holds when at least N options hold, `N distinct of (A, B, …)` when N options hold through N different courses, and `units N from (A, B, …)` holds when the courses the holding options name add up to N units (each course's `units` clause). Options may be courses, groups or any requirement. `examples/degree.req` (an excerpt of MIT 6-3, written by hand against the full catalog):

```req
group CS.MATH = 18.05 or 18.06 or 18.C06 or 6.3700 or 6.3800 or 6.C06

degree 6-3 "Computer Science and Engineering (excerpt)"
  require "Programming Skills" (6.100A or 6.100L) and (6.1903 or 6.1904)
  require "Discrete Math" 6.1200
  require "Math" CS.MATH
  require "Foundation" 6.1010 and 6.1210 and 6.1910
  require "Communication-Intensive" 2 of (6.1800, 6.1850, 6.2040, 6.2050, 6.4590, 6.8301)
  require "Electives" units 36 from (6.1020, 6.1040, 6.1060, 6.1100, 6.1220, 6.1400, 6.3720, 6.3900)
```

```
$ node bin/req.js audit examples/degree.req --given 6.100A,6.1903,6.1200,18.06,6.1010,6.1800,6.3900
degree 6-3 "Computer Science and Engineering (excerpt)" given 6.100A, 6.1903, 6.1200, 18.06, 6.1010, 6.1800, 6.3900
  [x] Programming Skills
  [x] Discrete Math
  [x] Math
  [ ] Foundation — still needs 6.1210 and 6.1910
  [ ] Communication-Intensive (1/2 subjects) — 1 more of: 6.1850, 6.2040, 6.2050, 6.4590, 6.8301
  [ ] Electives (12/36 units) — 24 more units from: 6.1020, 6.1040, 6.1060, 6.1100, 6.1220, 6.1400, 6.3720
3 of 6 requirement lines met
```

The same report is available in a file as `ask audit 6-3 given …` and in the playground's Ask tab.

**`N distinct of`** exists because of one real line. In the list of 12 December, MIT 6-4 asks for "5 subjects from at least 5 categories", and 6.4110, 6.4400 and 6.7201 each sit in two of the five categories. The importer writes it as `5 distinct of (…)`, and four subjects are not five:

```
$ node bin/req.js audit catalogs/degrees/major6-4.req --given 6.3900,6.4110,6.4400,6.3950
  [ ] Centers (4/5 subjects) — 1 more distinct of: (6.3720 or 6.3900 or …), (6.3000 or 6.4110 or 6.4400), …
```

FireRoad's published progress code accepts the same four subjects for that line. We have not asked MIT how the rule is applied. By 23 December the line itself had changed to one subject from each category, which four subjects can meet, so the newer import uses a plain `and`. Imported lists are in `catalogs/degrees/` (6-3, 6-4 and 12 of 2026-12-12; the four EECS lists of 2026-12-23).

## Install and run

Node ≥ 18. No dependencies, no build step.

```sh
git clone https://github.com/realcdh/requisite && cd requisite
node bin/req.js check catalogs/mit.req          # 7,249 MIT courses, well under a second
npm test                                        # node --test tests/*.test.js
npm link                                        # optional: puts `req` on your PATH
```

### In a pull request

`action.yml` is a GitHub Action. With a `baseline` it reports only the defects the change adds, as annotations on the changed lines, and fails on new errors:

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }
- uses: realcdh/requisite@main
  with:
    file: catalogs/mit.req
    baseline: ${{ github.event.pull_request.base.sha }}
```

`results/action_run.txt` is the output of the action's script, run locally on the real 6-3 edit: 23 new warnings, 5 known, 9 fixed (22 of the 23 are seven numbers repeated on every line that lists them, 1 is a simplification note). `.github/workflows/catalog.yml` runs it on this repository.

### In VS Code

`editors/vscode/` is a client for the same checker: highlighting, diagnostics as you type, quick fixes, format document. No packaging needed:

```sh
code --extensionDevelopmentPath="$PWD/editors/vscode" examples/tour.req
```

![tour.req in the editor: squiggle under 6.041, quick fix, Problems panel](docs/img/vscode.png)

(The screenshot is from code-server 4.151.0, VS Code in the browser.)

### Playground locally

The playground is plain static files: `python3 -m http.server --directory docs` and open http://localhost:8000. After changing `src/`, run `node scripts/build_pages.js` to copy the sources into `docs/lib/`.

## Language

### Grammar (EBNF)

```ebnf
file         = { decl } ;
decl         = "catalog" STRING | "use" STRING | group | course | plan | ask | degree ;
group        = "group" CODE "=" expr ;
course       = "course" CODE [ STRING ] { courseClause } ;
courseClause = "needs" expr
             | "with" expr                              (* corequisite: before or in the same term *)
             | "offered" ( season { season } | "none" )
             | "units" NUMBER                              (* what this course is worth *)
             | "was" CODE { "," CODE }                  (* former numbers *)
             | "retired" season NUMBER ;                (* last offered *)
plan         = "plan" STRING { planClause } ;
planClause   = "start" season NUMBER
             | "have" item { "," item }
             | "want" CODE { "," CODE } [ "by" season NUMBER ]
             | "load" NUMBER [ "units" ]                (* courses per term, or units per term *)
             | "terms" season { season } ;              (* which terms the student enrols in *)
degree       = "degree" CODE [ STRING ] { "require" [ STRING ] expr } ;   (* one line per requirement *)
ask          = "ask" ( "can" | "unlock" | "path" | "audit" ) CODE [ "given" item { "," item } ] ;
item         = CODE [ "grade" GRADE ] ;
expr         = term { "or" term } ;                     (* and binds tighter than or *)
term         = factor { "and" factor } ;
factor       = "(" expr ")" | count | atom ;
count        = NUMBER "of" options                      (* at least N of the options hold *)
             | NUMBER "distinct" "of" options           (* … through N different courses *)
             | "units" NUMBER "from" options ;          (* the options' courses add up to N units *)
options      = "(" expr { "," expr } ")" ;
atom         = CODE [ "grade" GRADE ]                   (* a course, or a group if declared as one *)
             | "with" CODE                              (* inline corequisite *)
             | "credit" CODE [ "grade" GRADE ]          (* transfer/AP placeholder, e.g. MATH-1X51 *)
             | "permission"                             (* instructor permission *)
             | "note" STRING ;                          (* condition only a human can judge *)
season       = "fall" | "spring" | "iap" | "summer" ;

CODE   = letters/digits joined by "." or "-"   e.g. 6.1210  21G.451  CS-1332  GIR.CAL1
NUMBER = digits [ "." digits ]      STRING = '"' … '"' (one line, \" escapes)
GRADE  = A | B | C | D | S | T | U | V | P      comment = "#" to end of line
```

Layout is free-form: clauses are recognised by keyword, so a declaration may span any number of lines. Counts are expressions, so they also work inside `needs`, `with` and groups (`needs 6.1210 and 2 of (6.3900, 6.4100, 6.4110)`). The parser recovers at the next line that starts a clause or declaration, so one run reports every syntax error.

### Semantics

* **Evaluation.** A requirement is evaluated against a history: the set of courses taken (optionally with letter grades), the courses being taken this term, and whether instructor permission was granted. `CODE grade C` passes if the recorded grade is C or better, or unknown; pass/fail grades always pass. `with X` is satisfied by X taken earlier *or* this term. `note "…"` and `credit X` are false unless granted (the planner treats them as needing a human).
* **Groups** are named requirements, expanded by reference; a group that refers to itself is an error and evaluates to false.
* **`N of (E1, …, Ek)`** holds when at least N of the options hold. A course that appears in two options can fill both (the checker warns, W277).
* **`N distinct of (E1, …, Ek)`** holds when N of the options hold and can each be credited to a different course (a bipartite matching). An `and` option takes one slot, a nested `K of` option takes K, and permission or a note takes no course. `0 distinct of (…)` always holds and marks an optional part.
* **`units N from (E1, …, Ek)`** takes the options that hold, collects the taken courses they name (groups expanded, each course once) and holds when their `units` add up to N or more. A course without a `units` clause counts 0. The two uses of the word follow one rule: `units N` is a clause of a `course` and says what it is worth, `units N from (…)` is an expression and adds those numbers up. `with` works the same way: as a clause it applies to a whole expression, inside `needs` it marks one course (`needs 8.01 and with 18.02`).
* **Audit.** `req audit` / `ask audit D given …` evaluates each `require` line of degree D against the history alone (no same-term courses, no permission) and reports whether it is met; for a line whose top level is `N of` it reports how many options hold, for `units N from` how many units, and for every unmet line the residual requirement: what is still missing (`1 more of: …`, `24 more units from: …`). The history is taken at face value; whether each course was takeable is `req plan`'s job.
* **Reachability** (used by E221 and the planner) is a fixpoint: starting from an empty history, repeatedly add every course whose requirement holds, letting mutually corequisite courses enter in the same term. A course that never enters is unreachable.
* **Planning** picks the cheapest set of extra courses that makes every wanted course reachable (cheapest `or` branch, shared prerequisites counted once, permission costs extra), then list-schedules them term by term, longest downstream chain first, respecting `offered`, `load`, `terms`, corequisite partners and the `by` deadline. It is a greedy heuristic, not an optimal solver.
* **Compilation** emits an ES module with one function per requirement and per group; it exports `canTake(code, taken, concurrent?, permitted?)`, `catalog` and `courseCount`, plus `audit(degree, taken)` and `degrees` when the program declares degrees, and imports nothing. A catalog without degrees compiles to the same module as before the degree feature. `N of` compiles to a sum of 0/1 terms, `N distinct of` and `units N from` to calls of small helpers that are emitted only when used. The interpreter and the compiled module are tested against each other (below).

All diagnostics are listed with real examples in **[ERRORS.md](ERRORS.md)**.

## CLI

```
req check <file> [--all] [--info] [--json] [--max N] [--baseline OLD] [--github]
                                                         diagnostics; exit 1 on errors
req fmt <file...> [--write | --check]                    canonical formatting (comments kept)
req plan <file> [--name NAME] [--json]                   schedule a `plan` block
req ask <file> ["can CODE given A, B"]                   run the file's `ask` lines, or one query
req audit <file> [--degree CODE] [--given A,B,...] [--json]   degree progress; exit 1 while incomplete
req compile <file> --target js|json|dot [--focus CODE] [-o OUT]
req import mit <courses_all.json> [-o catalogs/mit.req]  FireRoad JSON -> .req
req import gt <dir> [-o catalogs/gt.req] [--terms 202502,...]   gt-scheduler JSON -> .req
req import fireroad-reqs <list.json> [-o catalogs/degrees/<key>.req] [--fetched DATE]   FireRoad requirements list -> degree
```

`--baseline OLD` hides every defect that the older file already has; `--github` prints GitHub annotations. `--all` also reports diagnostics inside files pulled in by `use`; `--info` shows notes (I222, I274, retired courses). Exit status: 0 clean, 1 errors (or an unschedulable plan, or an incomplete degree for `audit`), 2 usage/I/O. `--given` takes `CODE` or `CODE:GRADE` items.

## Evaluation

Everything below is produced by `scripts/eval.js` (writes `results/*.json`) on the data listed under *Data*; the SHA-256 of each input is recorded in `results/coverage.json`.

```sh
sh scripts/fetch_data.sh                          # ~23 MB into data/raw/ (gitignored)
node bin/req.js import mit data/raw/mit/courses_all.json
node bin/req.js import gt data/raw/gt
node scripts/eval.js                              # or REQ_MIT_JSON=… REQ_GT_DIR=… node scripts/eval.js
node scripts/official_check.js                    # 9 requests to MIT's Subject Listing, 2 s apart
npm test                                          # 94 tests
```

| What | MIT (FireRoad) | Georgia Tech (gt-scheduler) |
|---|---|---|
| Courses imported | 7,249 | 3,901 (union of 6 terms) |
| Requirement strings/trees parsed by the importer | **4,212 / 4,216** | **1,473 / 1,473** |
| Round trip `print ∘ parse` on generated catalogs | 4,222/4,222 expressions, 7,256/7,256 decls | 1,473/1,473, 3,902/3,902 |
| Compiled JS vs interpreter (200 random histories) | 1,450,000 decisions, **0 mismatches** | 780,400 decisions, **0 mismatches** |
| `check` time, whole catalog (median of 5) | 46.1 ms (parse 13.3, check 31.5, compile 2.4) | 81.8 ms |

Plus a property test: 10,000 random programs survive `parse ∘ print` unchanged and `print` is idempotent.

The 4 MIT strings the importer keeps as `note` are not formal requirements ("…, based on previous coursework"; "8.044 recommended but not necessary").

**Defect census** (`results/census_*.json`; MIT counts are for active subjects, diagnostics inside 995 retired FireRoad entries are reported separately as notes):

| Diagnostic | MIT | Georgia Tech |
|---|---|---|
| E203 renumbered course still referenced | 2 active (20.490 → 6.041, 16.391 → 6.431); 39 more in retired entries | 0 |
| E210 self-requisite | 1 (21G.451) | 0 |
| E211 prerequisite/corequisite cycle | 2 (6.C01 and 6.C51 families) | 0 |
| E221 unreachable without permission | 23 (all caused by the two cycles) | 223 |
| E201 unknown course that blocks | 0 | 213 refs in 141 courses |
| W202 dead alternative | 1 code in 6 subjects (CC.A10) | 668 refs in 329 courses |
| W231 duplicate operand | 1 (18.655: "18.100A, 18.100A") | 2 |
| W241 retired course required by an active one | 85 refs in 68 subjects (e.g. 5.60) | — |
| I222 reachable only via permission/prose | 1,940 | 1 |

Georgia Tech caveat: "unknown" means "not listed in any of the six terms imported", which may mean "exists but was not scheduled" rather than a typo.

**Official check.** `scripts/official_check.js` fetched 9 MIT Subject Listing pages (all HTTP 200). All 7 active MIT defects above are still in the official text (e.g. 20.490 "(6.041 or 18.600)", 21G.451 "21G.451 or permission of instructor", 18.655 "18.100A, 18.100A"). The 3 retired subjects checked are no longer listed.

**Why a language and not a flat list?** Many tools store prerequisites as a list of codes. We re-ran reachability on the same catalogs reading every requirement as all-AND and as all-OR (`results/baselines.json`):

| Baseline | MIT: courses whose reachability changes | GT |
|---|---|---|
| all-AND | 1,419 / 4,119 (34.5 %) | 847 / 1,473 (57.5 %) |
| all-OR | 164 (4.0 %) | 60 (4.1 %) |

**Degree requirements.** FireRoad publishes MIT's degree requirements as JSON trees (https://fireroad.mit.edu/requirements/list_reqs/, 162 lists: majors, minors, masters, GIRs). `importers/fireroad_reqs.js` turns one list into a `degree`; `scripts/degrees_eval.js` checks the three committed lists and, in one program, all 162 lists against `catalogs/mit.req`, and writes `results/degrees.json` (URL, fetch date and SHA-256 of every list).

```sh
sh scripts/fetch_data.sh                          # also fetches the 162 lists (~0.9 MB) into data/raw/fireroad_reqs/
node bin/req.js import fireroad-reqs data/raw/fireroad_reqs/major6-3.json --fetched 2026-12-12   # likewise major6-4, major12
node scripts/degrees_eval.js --lookup             # --lookup: asks FireRoad's course lookup about each missing number
```

Lists fetched 2026-12-12; catalog `catalogs/mit.req` as committed (7,249 courses). "Unreachable" and "permission only" are the E221 and I222 sets.

| | 6-3 Computer Science and Engineering | 6-4 AI and Decision Making | 12 Earth, Atmospheric and Planetary Sciences | all 162 lists |
|---|---|---|---|---|
| requirement lines (`N of` / `units` lines) | 9 (3 / 0) | 5 (3 / 0) | 6 (2 / 2) | 496 |
| distinct subject names referenced | 201 | 197 | 97 | 2,155 |
| not in the catalog | 5 numbers + 1 malformed (`6.C01.6.S052`) | 4 | 0 | 83 numbers, 7 attribute names (CI-H, HASS-A, GIR.LAB …), 1 malformed |
| renumbered (old number used) | 0 | 0 | 0 | 23 (e.g. 6.036 → 6.3900) |
| retired (FireRoad `is_historical`) | 3 (6.4100, 6.7201, 6.9030) | 3 | 2 | 169 |
| unreachable (E221) | 4 (6.C01 and 6.C51 families) | 5 (+ 6.3930) | 2 (1.C01, 6.C01) | 19 |
| permission only (I222) | 7 | 8 | 4 | 244 |
| lines that cannot be met (E270 / E273) | 0 / 0 | 0 / 0 | 0 / 0 | 8 / 0 (all 8: attribute names) |
| lines met only with permission or prose (I274) | 0 | 0 | 0 | 109 |
| W271 / W272 / W277 / W231 / W230 | 15 / 10 / 0 / 3 / 0 | 4 / 6 / 0 / 1 / 0 | 0 / 3 / 0 / 0 / 0 | 277 / 421 / 0 / 26 / 1 |
| approximate translations | 2 | 0 | 0 | 54 in 36 lists |

The six names missing from 6-3 (6.5890, 6.5490, 6.4580, 6.7370, 5.5430, 6.C01.6.S052) all got HTTP 404 from `https://fireroad.mit.edu/courses/lookup/<code>` on 2026-12-12, so they are missing from FireRoad's own course data too, not only from our snapshot. Every one of them is a dead option (W271): the lines can still be met. The all-lists numbers are counts over 162 lists of very different kinds, including two versions of some programs (e.g. `major6-3` and `major6-3new`); they are reported, not interpreted.

**What `N distinct of` changed.** Same 162 lists, same catalog, before and after the construct:

| | before | after |
|---|---|---|
| lines translated approximately | 108 in 68 lists | **54 in 36 lists** |
| W277 (one course fills two options) | 13 | **0** |

The remaining 54 are 25 "at most N subjects" and 2 "at most N units" bounds, 25 counts over prose items ("78 units of …") and 2 "N from one category". Each file lists its own in its header and `results/degrees.json` has them all.

**Checked against FireRoad's own code.** `scripts/fireroad_diff.js` runs the imported lists and FireRoad's published progress code ([sipb/fireroad-server](https://github.com/sipb/fireroad-server/tree/master/requirements)) on the same 300 random histories per list and compares every line without a prose item; 112 lines per date have one and are skipped (`results/fireroad_diff.json` and `results/fireroad_diff_2026-12-23.json`, seed 20261223):

| Lists of | Lines | Answers compared | Differ, FireRoad as published | Differ after we changed five places in it to follow its displayed wording |
|---|---|---|---|---|
| 12 December | exact translations (363) | 108,900 | 611 | **0** |
| 12 December | `N distinct of` (9) | 2,700 | 194 | 11 |
| 12 December | approximate (12) | 3,600 | 1,184 | 1,179 |
| 23 December | exact translations (368) | 110,400 | 460 | **0** |
| 23 December | `N distinct of` (9) | 2,700 | 45 | 6 |
| 23 December | approximate (11) | 3,300 | 1,188 | 1,204 |

The zeros are for exact lines only, and only after our changes. All 611 differences of 12 December, and all 460 of 23 December, come from five places where the code differs from the sentence FireRoad shows next to the requirement: subjects outside the fullest categories are not counted, half of an "A and B" option earns credit, "at most N" is not enforced, optional parts block, and a subject listed twice counts twice. `scripts/fireroad_oracle.py` replaces each one separately, so the effect of each can be measured; on the lists of 12 December, leaving any one out brings back 10 to 317 differences.

The `N distinct of` lines that still differ:

* 12 December, 10 answers on 6-4 "Centers": FireRoad lets 6.4110 fill two categories and we do not. One answer on 6-5 "Electives": we count a complete track as one option.
* 23 December, 6 answers on the "Electives" of 6-2, 6-3 and 6-5: FireRoad accepts a history where one subject (6.2050 or 6.C395) is counted in two tracks, and we do not.

```sh
node scripts/fireroad_diff.js <fireroad-server>/requirements      # needs python3 and a checkout of FireRoad
node scripts/watch.js <old> <new>                                 # two downloads: courses_all.json and reqs/*.json
```

Notes on method (also in `results/coverage.json`): the grammar's `grade` and `credit` atoms and decimal `units` were added after inspecting the Georgia Tech data; the first GT import produced 18 E110 errors on `units 1.5` before decimals were allowed. The MIT parser was written against the FireRoad format after inspecting it. The random histories, programs and seeds are in `scripts/lib/gen.js` (seed 20261210).

## Playground

`docs/` is a static page (no framework, no CDN) that imports `src/` unchanged:

* editor with highlighting, line numbers, squiggles, live checking as you type (the full MIT catalog re-checks in under 0.1 s on a laptop);
* diagnostics list with click-to-jump, F8 for next problem and one-click quick fixes;
* Plan tab (term table), Graph tab (requirement tree as SVG, click a course to refocus), Compiled JS tab with download and a "verify against interpreter" button, Ask tab (REPL with history);
* examples: the tour, a plan over the full MIT catalog, a degree audit (`ask audit` in the Ask tab), both full catalogs, the error gallery, a GT sample with grades and credit placeholders.

Shortcuts: Ctrl/⌘+Enter check · F8 next problem · Shift+Alt+F format · Tab indents.

## Related tools

What we found in public documentation on 2026-12-23. "Not mentioned" means the page we read does not say, not that the product cannot.

| Tool | Notation | What it checks | What it does not say it checks |
|---|---|---|---|
| Ellucian Degree Works, Scribe ([5.0.1 guide](https://banadmin.jefferson.edu/Banner_Docs/OtherDocs/Degree_Works_Scribe_Language_User_Guide_5.0.1.pdf)) | `2 Classes in …`, qualifiers such as `MinSpread 3`, REQUISITE blocks | syntax on save; course numbers against the student system, if a flag is on | cycles, reachability, what an edit broke |
| CourseLeaf CIM ([impact tools](https://www.courseleaf.com/software/cim/proposal-impact-tools/)) | forms and workflow | shows where a proposed course is referenced across the catalog and notifies departments | circular prerequisites, missing numbers |
| CollegeSource uAchieve ([K-State](https://www.k-state.edu/registrar/systems/dars_uachieve/darsresources/interpretaudit)) | requirements and sub-requirements, entered by staff | one student's record | errors in the course lists |
| CurricularAnalytics.jl ([data types](https://curricularanalytics.github.io/CurricularAnalytics.jl/latest/types.html)) | Julia objects, one curriculum | directed cycles and unsatisfiable requisites in that curriculum | renumbered or missing course numbers, comparison with an older version |
| Uni Degree Planner ([syntax](https://alexdboxall.github.io/uni-degree-planner-docs/syntax)) | `6 * <COMP1100 \| COMP1130>` | one student's plan | the catalog itself |

Cycle detection is therefore not new. New here is the combination: one text notation for courses and degrees, whole-catalog checks with stable codes, and a comparison with the version before the edit.

The same requirement, "two of three courses", in the notations whose syntax is public:

```
Scribe              2 Classes in 6.1800, 6.1850, 6.2040        (shape taken from the guide's course rules)
Uni Degree Planner  24 * <6.1800 | 6.1850 | 6.2040>            (counts units, here 12 each)
Requisite           2 of (6.1800, 6.1850, 6.2040)
```

## Limits

* The planner is greedy: it finds a valid schedule, not the shortest one, and it ignores time-slot clashes and credit-hour minimums. It plans towards wanted courses, not towards a degree: `audit` reports degree progress but nothing schedules the missing lines.
* "At most N" bounds and prose items that stand for several subjects are still translated approximately (54 lines, listed per file).
* Audits take the history at face value: no check that each course was takeable when it was taken, no double-counting rules between lines (a course may satisfy several lines), no grade or pass/fail policies beyond the `grade` atom.
* `note "…"` conditions ("junior standing", "based on previous coursework") are opaque; the checker counts them as needing a human.
* Grade semantics are letter-order only (A > B > C > D); +/− and institution-specific scales are not modelled.
* The importers cover MIT FireRoad courses, MIT FireRoad requirements lists and gt-scheduler. Other catalogs need a new importer (the three here are 167, 148 and 106 lines). The generated MIT catalog has no groups for HASS/CI attributes, so degree lines that name them (the GIRs list) report E270.
* Catalog data changes daily; the numbers above are for the snapshot whose hashes are in `results/coverage.json`.

## Data and licences

* **MIT** subject data from the FireRoad API, https://fireroad.mit.edu/courses/all?full=true (public, no login), maintained by MIT students; derived from MIT's Subject Listing & Schedule. Official spot check against https://student.mit.edu/catalog/.
* **MIT degree requirements** from the FireRoad requirements API, https://fireroad.mit.edu/requirements/list_reqs/ and `https://fireroad.mit.edu/requirements/get_json/<key>/` (public, no login), fetched 2026-12-12; `catalogs/degrees/*.req` are generated from three of these lists.
* **Georgia Tech** course data from gt-scheduler's public crawler output, https://gt-scheduler.github.io/crawler-v2/ (terms 202502–202702), derived from Georgia Tech's Banner course catalog.
* `catalogs/*.req` are derived works (course codes, titles and requirement structure) generated by the importers here; they are included so the checker and playground work offline. Raw downloads are not committed (`data/raw/` is gitignored); `scripts/fetch_data.sh` re-creates them. All rights in the underlying course information remain with the universities.
* Code: MIT licence (`LICENSE`).

## How AI tools were used

The language design, implementation, tests, evaluation scripts, playground and documentation in this repository were written with **Claude Code** (Anthropic), working from the author's specification and instructions, during the hackathon. Every number in this README was produced by running the scripts in this repository; none was estimated. No AI model is used at run time — Requisite is plain JavaScript with zero dependencies.
