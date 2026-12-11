# Requisite

**Course prerequisites as code.** Requisite (`.req`) is a small declarative language for university course requirements — prerequisites, corequisites, renumbered courses, offering terms, grades — with a checker that finds real defects in real catalogs, an interpreter that answers "can I take this?", a planner that schedules a degree path, and a compiler to a standalone JavaScript module.

Catalogs today are prose ("Prereq: 6.041 or 18.600; Coreq: 1.C01, 2.C01, …"). Nobody can type-check prose. Requisite turns it into a program, and the program shows what the prose hides:

* MIT's live catalog asks students of **20.490** for **6.041** — a number that no longer exists (it became 6.3700 in 2022).
* **21G.451 "German I"** lists **21G.451** as its own prerequisite.
* **6.C01** must be taken *together with* 1.C01 (or one of six sibling modules), but every one of those modules needs 6.C01 *first*. Without instructor permission, nobody can take any of them (23 subjects).

All three were found by `req check` on the full MIT catalog generated from public data, and all three were still present in MIT's official Subject Listing when we checked (`results/official_check.json`).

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

## Install and run

Node ≥ 18. No dependencies, no build step.

```sh
git clone https://github.com/realcdh/requisite && cd requisite
node bin/req.js check catalogs/mit.req          # 7,249 MIT courses, well under a second
npm test                                        # node --test tests/*.test.js
npm link                                        # optional: puts `req` on your PATH
```

The playground is plain static files: `python3 -m http.server --directory docs` and open http://localhost:8000. After changing `src/`, run `node scripts/build_pages.js` to copy the sources into `docs/lib/`.

## Language

### Grammar (EBNF)

```ebnf
file         = { decl } ;
decl         = "catalog" STRING | "use" STRING | group | course | plan | ask ;
group        = "group" CODE "=" expr ;
course       = "course" CODE [ STRING ] { courseClause } ;
courseClause = "needs" expr
             | "with" expr                              (* corequisite: before or in the same term *)
             | "offered" ( season { season } | "none" )
             | "units" NUMBER
             | "was" CODE { "," CODE }                  (* former numbers *)
             | "retired" season NUMBER ;                (* last offered *)
plan         = "plan" STRING { planClause } ;
planClause   = "start" season NUMBER
             | "have" item { "," item }
             | "want" CODE { "," CODE } [ "by" season NUMBER ]
             | "load" NUMBER [ "units" ]                (* courses per term, or units per term *)
             | "terms" season { season } ;              (* which terms the student enrols in *)
ask          = "ask" ( "can" | "unlock" | "path" ) CODE [ "given" item { "," item } ] ;
item         = CODE [ "grade" GRADE ] ;
expr         = term { "or" term } ;                     (* and binds tighter than or *)
term         = factor { "and" factor } ;
factor       = "(" expr ")" | atom ;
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

Layout is free-form: clauses are recognised by keyword, so a declaration may span any number of lines. The parser recovers at the next line that starts a clause or declaration, so one run reports every syntax error.

### Semantics

* **Evaluation.** A requirement is evaluated against a history: the set of courses taken (optionally with letter grades), the courses being taken this term, and whether instructor permission was granted. `CODE grade C` passes if the recorded grade is C or better, or unknown; pass/fail grades always pass. `with X` is satisfied by X taken earlier *or* this term. `note "…"` and `credit X` are false unless granted (the planner treats them as needing a human).
* **Groups** are named requirements, expanded by reference; a group that refers to itself is an error and evaluates to false.
* **Reachability** (used by E221 and the planner) is a fixpoint: starting from an empty history, repeatedly add every course whose requirement holds, letting mutually corequisite courses enter in the same term. A course that never enters is unreachable.
* **Planning** picks the cheapest set of extra courses that makes every wanted course reachable (cheapest `or` branch, shared prerequisites counted once, permission costs extra), then list-schedules them term by term, longest downstream chain first, respecting `offered`, `load`, `terms`, corequisite partners and the `by` deadline. It is a greedy heuristic, not an optimal solver.
* **Compilation** emits an ES module with one function per requirement and per group; it exports `canTake(code, taken, concurrent?, permitted?)`, `catalog` and `courseCount`, and imports nothing. The interpreter and the compiled module are tested against each other (below).

All diagnostics are listed with real examples in **[ERRORS.md](ERRORS.md)**.

## CLI

```
req check <file> [--all] [--info] [--json] [--max N]     diagnostics; exit 1 on errors
req fmt <file...> [--write | --check]                    canonical formatting (comments kept)
req plan <file> [--name NAME] [--json]                   schedule a `plan` block
req ask <file> ["can CODE given A, B"]                   run the file's `ask` lines, or one query
req compile <file> --target js|json|dot [--focus CODE] [-o OUT]
req import mit <courses_all.json> [-o catalogs/mit.req]  FireRoad JSON -> .req
req import gt <dir> [-o catalogs/gt.req] [--terms 202502,...]   gt-scheduler JSON -> .req
```

`--all` also reports diagnostics inside files pulled in by `use`; `--info` shows notes (I222, retired courses). Exit status: 0 clean, 1 errors (or an unschedulable plan), 2 usage/I/O.

## Evaluation

Everything below is produced by `scripts/eval.js` (writes `results/*.json`) on the data listed under *Data*; the SHA-256 of each input is recorded in `results/coverage.json`.

```sh
sh scripts/fetch_data.sh                          # ~23 MB into data/raw/ (gitignored)
node bin/req.js import mit data/raw/mit/courses_all.json
node bin/req.js import gt data/raw/gt
node scripts/eval.js                              # or REQ_MIT_JSON=… REQ_GT_DIR=… node scripts/eval.js
node scripts/official_check.js                    # 9 polite requests to MIT's Subject Listing
npm test                                          # 64 tests
```

| What | MIT (FireRoad) | Georgia Tech (gt-scheduler) |
|---|---|---|
| Courses imported | 7,249 | 3,901 (union of 6 terms) |
| Requirement strings/trees parsed by the importer | **4,212 / 4,216** | **1,473 / 1,473** |
| Round trip `print ∘ parse` on generated catalogs | 4,222/4,222 expressions, 7,256/7,256 decls | 1,473/1,473, 3,902/3,902 |
| Compiled JS vs interpreter (200 random histories) | 1,450,000 decisions, **0 mismatches** | 780,400 decisions, **0 mismatches** |
| `check` time, whole catalog (median of 5) | 48.9 ms (parse 16.5, check 30.4, compile 2.5) | 83.6 ms |

Plus a property test: 10,000 random programs survive `parse ∘ print` unchanged and `print` is idempotent.

The 4 MIT strings the importer keeps as `note` are genuinely not formal ("…, based on previous coursework"; "8.044 recommended but not necessary").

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

Georgia Tech caveat: "unknown" means "not listed in any of the six terms imported", which may mean "exists but was not scheduled" rather than a typo. We report what the data shows.

**Official check.** `scripts/official_check.js` fetched 9 MIT Subject Listing pages (all HTTP 200). All 7 active MIT defects above are still in the official text (e.g. 20.490 "(6.041 or 18.600)", 21G.451 "21G.451 or permission of instructor", 18.655 "18.100A, 18.100A"). The 3 retired subjects checked are no longer listed.

**Why a language and not a flat list?** Many tools store prerequisites as a list of codes. We re-ran reachability on the same catalogs reading every requirement as all-AND and as all-OR (`results/baselines.json`):

| Baseline | MIT: courses whose reachability changes | GT |
|---|---|---|
| all-AND | 1,419 / 4,119 (34.5 %) | 847 / 1,473 (57.5 %) |
| all-OR | 164 (4.0 %) | 60 (4.1 %) |

Honest notes on method (also in `results/coverage.json`): the grammar's `grade` and `credit` atoms and decimal `units` were added after inspecting the Georgia Tech data; the first GT import produced 18 E110 errors on `units 1.5` before decimals were allowed. The MIT parser was written against the FireRoad format after inspecting it. The random histories, programs and seeds are in `scripts/lib/gen.js` (seed 20261210).

## Playground

`docs/` is a static page (no framework, no CDN) that imports `src/` unchanged:

* editor with highlighting, line numbers, squiggles, live checking as you type (the full MIT catalog re-checks in under 0.1 s on a laptop);
* diagnostics list with click-to-jump, F8 for next problem and one-click quick fixes;
* Plan tab (term table), Graph tab (requirement tree as SVG, click a course to refocus), Compiled JS tab with download and a "verify against interpreter" button, Ask tab (REPL with history);
* examples: the tour, a plan over the full MIT catalog, both full catalogs, the error gallery, a GT sample with grades and credit placeholders.

Shortcuts: Ctrl/⌘+Enter check · F8 next problem · Shift+Alt+F format · Tab indents.

## Limits

* The planner is greedy: it finds a valid schedule, not the shortest one, and it ignores time-slot clashes, credit-hour minimums and degree audits.
* `note "…"` conditions ("junior standing", "based on previous coursework") are opaque; the checker counts them as needing a human.
* Grade semantics are letter-order only (A > B > C > D); +/− and institution-specific scales are not modelled.
* The two importers cover MIT FireRoad and gt-scheduler. Other catalogs need a new importer (the two here are 106 and 167 lines).
* Catalog data changes daily; the numbers above are for the snapshot whose hashes are in `results/coverage.json`.
* No LSP server yet; the playground is the editor integration.

## Data and licences

* **MIT** subject data from the FireRoad API, https://fireroad.mit.edu/courses/all?full=true (public, no login), maintained by MIT students; derived from MIT's Subject Listing & Schedule. Official spot check against https://student.mit.edu/catalog/.
* **Georgia Tech** course data from gt-scheduler's public crawler output, https://gt-scheduler.github.io/crawler-v2/ (terms 202502–202702), derived from Georgia Tech's Banner course catalog.
* `catalogs/*.req` are derived works (course codes, titles and requirement structure) generated by the importers here; they are included so the checker and playground work offline. Raw downloads are not committed (`data/raw/` is gitignored); `scripts/fetch_data.sh` re-creates them. All rights in the underlying course information remain with the universities.
* Code: MIT licence (`LICENSE`).

## How AI tools were used

The language design, implementation, tests, evaluation scripts, playground and documentation in this repository were written with **Claude Code** (Anthropic), working from the author's specification and instructions, during the hackathon. Every number in this README was produced by running the scripts in this repository; none was estimated or typed by hand. No AI model is used at run time — Requisite is plain JavaScript with zero dependencies.
