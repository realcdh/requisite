# Requisite diagnostics

Every diagnostic has a stable code. The first letter is the default severity: **E** error, **W** warning, **I** note.
Two adjustments apply everywhere:

* **Retired courses.** A diagnostic whose subject is a `retired` course (FireRoad `is_historical`) is downgraded to a note and tagged `[in retired course …]`. The entry is history; no student can hit it today.
* **E203** is an error when the stale number blocks the requirement and a warning when another alternative still works.

`req check` prints errors and warnings; add `--info` for notes, `--json` for machine-readable output.
Examples marked *MIT* or *GT* are real lines from `catalogs/mit.req` / `catalogs/gt.req` (generated from public data, see README); *MIT degree* examples are real lines from `catalogs/degrees/*.req` (MIT FireRoad requirements lists, fetched 2026-12-12) or from the run over all 162 FireRoad lists in `results/degrees.json`. Where neither catalog contains an instance, the example is a minimal program and says so. Every code also has a golden test in `tests/diagnostics.test.js`.

| Code | Meaning |
|---|---|
| E100 | unexpected character |
| E101 | unterminated string |
| E110 | syntax error |
| E120 | `use` file cannot be loaded |
| E201 | unknown course that blocks the requirement |
| W202 | dead alternative: unknown course next to a live branch |
| E203 | renumbered course: the reference uses an old number |
| E210 | self-requisite |
| E211 | requisite cycle |
| E212 | duplicate declaration |
| E221 | unreachable course |
| I222 | gated by permission, a prose condition or placeholder credit |
| W230 | redundant alternative (absorption) |
| W231 | duplicate operand |
| W240 | never-offered course required by others |
| W241 | retired course required by an active course |
| E250 | unknown course in a plan or ask |
| E260 | plan cannot be completed (`req plan`) |
| W261 | plan misses its deadline (`req plan`) |
| E270 | unknown course in a degree requirement (blocking) |
| W271 | dead option in a degree requirement |
| W272 | degree requires a retired or never-offered course |
| E273 | degree requirement cannot be met from an empty history |
| I274 | degree requirement needs permission or a prose condition |
| E275 | `N of` or `N distinct of` asks for more than its options can give |
| E276 | `units N from` cannot reach N units |
| W277 | one course counts for several options of an `N of` |

---

## E100 unexpected character
A character that is not part of the language (`@`, `;`, `{` …).
*No catalog instance* (importers only emit valid source). Minimal: `units 6 @`.
**Fix:** delete it. Comments start with `#`.

## E101 unterminated string
A `"` string must close on the same line.
*No catalog instance.* Minimal: `course 6.8001 "unterminated`.
**Fix:** add the closing `"`; escape quotes inside a string as `\"`.

## E110 syntax error
The parser expected something else. The message says what was expected and what was found; a hint is added for common slips:
`MATH 2552` (write `MATH-2552`), `6.1 6.2` (join with `and`/`or`), `,` between requirements, `AND`/`OR` (operators are lowercase), unknown term names, a missing `)` (reported at the end of the line where it is missing). The parser recovers at the next line that starts a clause or declaration, so one run reports every syntax error in the file.
*Real instance (GT, first import, since fixed):* `units 1.5` — Georgia Tech lists 1.5-credit courses; `units` originally accepted integers only. The grammar now accepts decimals.
**Fix:** follow the message and hint.

## E120 `use` file cannot be loaded
`use "path"` names a file that does not exist (paths are relative to the file that contains the `use`).
*Minimal:* `use "missing_catalog.req"`.
**Fix:** correct the path, e.g. `use "../catalogs/mit.req"`.

## E201 unknown course (blocking)
A requirement names a course that is not declared, and the requirement cannot be satisfied without it (checked by evaluating the requirement with every declared course held and the unknown course false; permission and notes count as false). The hint names the nearest declared code in the same department (edit distance ≤ 2) and offers it as a quick fix.
*GT:* `course AE-4040 "Computational Fluid Dyn"` / `needs AE-3021 grade D` — AE 3021 is not listed in any of the six Georgia Tech terms imported (Spring 2025 – Spring 2027). Georgia Tech has 213 such references in 141 courses. Note: "not listed in six terms" may also mean "exists but was not scheduled"; the checker reports what the data shows.
**Fix:** correct the number, declare the course, or drop the requirement.

## W202 dead alternative
An unknown course inside an `or` that still has a live alternative. Harmless for students (the other branch works) but it is clutter that hides real requirements, and it is usually an old number. The quick fix deletes the dead branch.
*MIT:* `course CC.110` / `with CC.010 or CC.A10` — CC.A10 is not an MIT subject (6 Concourse subjects list it).
*GT:* `course AE-1601` lists `MATH-1501` and `MATH-1511` next to `MATH-1551` (668 dead alternatives in 329 GT courses).
**Fix:** delete the dead alternative, or replace it with the current number.

## E203 renumbered course
The reference uses a number that a declared course lists under `was` — the subject was renumbered. The message names the current number; the quick fix rewrites the reference. Error when the stale number blocks the requirement, warning when another alternative still works.
*MIT:* `course 20.490 "Computational Systems Biology: Deep Learning in the Life Sciences"` / `needs GIR.BIOL and (6.041 or 18.600)` → `6.041 no longer exists: renumbered — did you mean 6.3700 (was 6.041)?`. Also `16.391` lists `6.431` (now 6.3702). Both are still printed that way in MIT's official Subject Listing (see `results/official_check.json`). In total 41 references to 14 renumbered numbers; 39 of them sit in retired FireRoad entries (e.g. `10.402` needs `6.0001`, now 6.100A), which are notes, not errors.
**Fix:** replace the old number with the new one.

## E210 self-requisite
A course lists itself as a prerequisite (or corequisite). Nobody can take it before taking it.
*MIT:* `course 21G.451 "German I"` / `needs 21G.451 or permission` — still in the official listing as "Prereq: 21G.451 or permission of instructor". The quick fix deletes the self-reference.
**Fix:** remove it (probably meant 21G.401, the other "German I").

## E211 requisite cycle
A cycle in the graph of prerequisite (`needs`) and corequisite (`with`) edges that contains at least one prerequisite edge. Corequisites alone may point at each other (they are taken together); "A before B" inside a cycle can never be satisfied. The message prints the path.
*MIT:* `course 1.C01` / `needs 6.C01 and (...)`, while `course 6.C01` / `with 1.C01 or 2.C01 or 3.C01 or 6.C011 or 7.C01 or 15.C01 or 22.C01` → `requisite cycle: 1.C01 needs 6.C01; 6.C01 with 1.C01 (a prerequisite and a corequisite point at each other)`. Every module in 6.C01's corequisite list needs 6.C01 *first*, so 6.C01 and the whole family (and the 6.C51 family) can never be taken without permission. The official listing prints the same requirements.
**Fix:** if the modules are meant to be taken together with 6.C01, make 6.C01 a corequisite of the module (`with 6.C01`) instead of a prerequisite.

## E212 duplicate declaration
A course or group is declared twice, or a name is used for both a course and a group.
*No catalog instance.* Minimal: two `course 6.1200` blocks.
**Fix:** merge the declarations.

## E221 unreachable course
There is no permission-free path to the course from an empty history: even if a student takes every takeable course, term after term (corequisites together), this course never becomes takeable — even when permission, prose notes and credit placeholders are granted. The message follows the chain to the blocking atom.
*MIT:* `10.C01 is unreachable … 10.C01 needs 6.C01 with 1.C01 — cycle back to 1.C01` (23 active MIT courses, all caused by the two E211 cycles).
*GT:* `AE-4040 … needs AE-3021 — AE-3021 is not in the catalog` (223 GT courses).
**Fix:** fix the blocking atom the message names.

## I222 gated by permission or prose
The course is reachable only if instructor permission, a prose condition (`note "…"`) or a credit placeholder is granted. This is a property, not a defect; it is reported as a note so planners can see which courses need a conversation with a person.
*MIT:* `course 1.013 "Senior Civil and Environmental Engineering Design"` / `needs permission` (1,940 MIT courses).

## W230 redundant alternative (absorption)
`A or (A and B)` is just `A`; `A and (A or B)` is just `A`. The longer operand never changes the answer and misleads readers about what is required. The hint shows the simplified requirement.
*No catalog instance* — neither generated catalog contains one (reported honestly in `results/census_*.json`). Minimal: `needs 6.1210 or (6.1210 and 18.01)`.
**Fix:** use the simplified form.

## W231 duplicate operand
The same requirement appears twice in one `and`/`or`.
*MIT:* `course 18.655 "Mathematical Statistics"` / `needs (18.650 and (18.100A or 18.100A or 18.100P or 18.100Q)) or permission` — the official listing prints "18.100A, 18.100A, 18.100P, or 18.100Q" too (probably meant 18.100B).
*GT:* `BIOS-3754`, `BIOS-4510`.
**Fix:** delete the repeat (or fix the typo it hides).

## W240 never-offered course required by others
A course declared `offered none` is a prerequisite of other courses.
*No catalog instance* (no MIT subject without offering flags is required by another). Minimal: `course 6.5000 … offered none` required by `6.5010`.
**Fix:** offer it, or change the dependants.

## W241 retired course required by an active course
An active course requires a course marked `retired` (FireRoad `is_historical`, last offered in the given term).
*MIT:* `course 1.066 "Fluid Physics"` / `needs 5.60 or 8.044 or permission` — 5.60 was last offered spring 2024 (85 references in 68 active MIT courses).
**Fix:** point at the successor course, or drop the alternative.

## E250 unknown course in a plan or ask
A `plan` or `ask` names a course that is not in the catalog. Renumbered courses get the same "did you mean … (was …)" fix as E203.
*Minimal:* `want 6.9999`.

## E260 plan cannot be completed / W261 plan misses its deadline
Reported by `req plan` (and the Plan tab): a wanted course is unknown, unreachable, never offered, offered only in terms the plan does not use, or not schedulable within 16 terms (E260); or the schedule finishes after `by <term> <year>` (W261). `req plan` exits with status 1.

## E270 unknown course in a degree requirement (blocking)
A `require` line names a course that is not declared, and the line cannot be met without it (checked like E201: every declared course held, the unknown one not; prose `note` conditions count as met, since a person judges them). A renumbered course gets the "did you mean … (was …)" fix.
*MIT degree:* none of the 83 subject numbers missing from the catalog blocks a line on its own (they are all dead options, W271). The 8 instances in the 162 FireRoad lists are attribute names the catalog has no group for: list `girs` (`GIR:LAB`, `HASS-A`, `HASS-S`, `HASS-H`, `CI-H`, `CI-HW`) and list `prehealth` (`CI-H`, `CI-HW`). The generated catalog only builds the `GIR.*` groups that some prerequisite uses and has no HASS/CI attributes, so this is a gap in the catalog, not in FireRoad.
*Minimal:* `require "Core" 6.100A and 6.9998`.
**Fix:** correct the number, or declare the course or group.

## W271 dead option in a degree requirement
An unknown course in a line that can still be met by its other options. Students are not blocked, but the list advertises a subject that does not exist.
*MIT degree:* `catalogs/degrees/major6-3.req`, `require "Electives"` lists `6.5890`, `6.5490`, `5.5430`, `6.4580` and `6.7370`, and `"Independent Inquiry"` lists `6.C01.6.S052` (two numbers run together in FireRoad's data). None is in the catalog, and FireRoad's own course lookup answered 404 for all six on 2026-12-12 (`results/degrees.json`, `fireroadLookup`). 6-4 shares four of them.
**Fix:** delete the option or replace it with the current number.

## W272 degree requires a retired or never-offered course
A line lists a course marked `retired` (FireRoad `is_historical`) or `offered none`. Usually an alternative still works; the warning keeps the list honest.
*MIT degree:* 6-3 `"Communication-Intensive"` lists 6.9030, last offered spring 2026; 6-3 and 6-4 list 6.7201, last offered spring 2024.
**Fix:** drop the option or point at its successor.

## E273 degree requirement cannot be met from an empty history
The line would hold if every catalog course were taken, but not with the courses that are reachable (E221 fixpoint, even with permission). The message lists the unreachable courses the line names.
*No instance in the 162 MIT lists* (every line that names an E221 course, such as 6.C01, has another way to be met). Minimal: `require "Stuck" 6.1220` where 6.1220 needs an unknown course.
**Fix:** fix the unreachable course (see its E221), or add an alternative.

## I274 degree requirement needs permission or a prose condition
The line can only be met if instructor permission, a prose condition (`note "…"`) or credit is granted, because every way to meet it goes through such a course or condition (I222 fixpoint). A note, not a defect.
*MIT degree:* FireRoad list `major10`, `"Advanced Subjects"`: one of 10.492A, 10.492B, 10.493, 10.494A, 10.494B is required, and each `needs … and permission`. 109 lines in the 162 lists, most of them because the line contains a prose item ("One subject of at least 6 units in Chemical Engineering").
**Fix:** none needed; the planner and the audit treat such a line as needing a person.

## E275 `N of` or `N distinct of` asks for more than its options can give
`3 of (A, B)` can never hold. Neither can `2 distinct of (A, A or A)`: both options need the same course. Applies to `N of` anywhere (`needs`, groups, degree lines).
*No instance in the MIT lists after import.* A first version of the FireRoad importer produced 4 of these, where FireRoad counts prose items ("Anthropology subjects", at most 8) as several subjects; the importer now drops such counts and records the line as approximate. Minimal: `require "Too many" 3 of (18.01, 6.100A)`.
**Fix:** lower N or add options.

## E276 `units N from` cannot reach N units
Even taking every option, the distinct courses the options mention have fewer than N units in total (a course without `units` counts 0). Not checked when an option mentions no course (prose has unknown units).
*No instance in the MIT lists after import;* the first importer version produced 4 (e.g. FireRoad `major21WSci`: "60 units" over three prose items), fixed as for E275. Minimal: `units 48 from (18.01, 6.100A)` with 12 + 6 units.
**Fix:** lower N, add options, or add the missing `units` clauses.

## W277 one course counts for several options of an `N of`
A course is mentioned by two or more different options of the same `N of`, so one subject can fill two slots. If the program means "N different subjects", the result is too generous: `2 of (18.01 or 18.02, 18.01 or 18.03)` holds with 18.01 alone.
*MIT degree:* 6-4 `"Centers"` reads "5 subjects from at least 5 categories", and 6.4110, 6.4400 and 6.7201 each appear in two of the five categories. The importer first wrote such lines as `N of`, which gave 13 W277 warnings in the 162 lists; it now writes `N distinct of` and the count is 0 (`results/degrees.json`).
**Fix:** write `N distinct of` (offered as a quick fix), or keep `N of` if one course may count twice.
