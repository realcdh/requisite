#!/usr/bin/env node
// Official-source spot check: for 10 MIT defects found by `req check`, fetch the official MIT
// Subject Listing page (the course's FireRoad `url` field, http://student.mit.edu/catalog/m<dept><letter>.html)
// and record whether the official text still contains the stale / self / cyclic reference.
// Polite: one request per distinct page (at most 15), 2 s apart, browser User-Agent.
//   REQ_MIT_JSON=data/raw/mit/courses_all.json node scripts/official_check.js

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIT_JSON = process.env.REQ_MIT_JSON || path.join(ROOT, 'data/raw/mit/courses_all.json');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAX_REQUESTS = 15;

// The defects come from results/census_mit.json; this list fixes which 10 are checked and what to look for.
const CASES = [
  { course: '20.490', defect: 'E203 renumbered', look: '6.041', expectNew: '6.3700' },
  { course: '16.391', defect: 'E203 renumbered', look: '6.431', expectNew: '6.3702' },
  { course: '21G.451', defect: 'E210 self-requisite', look: '21G.451' },
  { course: 'CC.110', defect: 'W202 dead alternative (corequisite)', look: 'CC.A10' },
  { course: '1.C01', defect: 'E211 prerequisite/corequisite cycle', look: '6.C01' },
  { course: '6.C01', defect: 'E211 prerequisite/corequisite cycle', look: '1.C01' },
  { course: '18.655', defect: 'W231 duplicate operand', look: '18.100A' },
  { course: '10.402', defect: 'E203 renumbered (retired course)', look: '6.0001' },
  { course: '20.301', defect: 'E203 renumbered (retired course)', look: '6.0001' },
  { course: '18.0002', defect: 'E203 renumbered (retired course)', look: '6.0001' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const text = (html) => decode(html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, ' $1 ').replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ');

function section(pageText, id) {
  // the subject's block: from "<id> " heading to the next subject heading on the page
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|\\n)\\s*${esc}(\\s*\\[J\\])? [^\\n]*`, 'm');
  const m = re.exec(pageText);
  if (!m) return null;
  const rest = pageText.slice(m.index);
  const next = /\n\s*[0-9A-Z]{1,4}\.[0-9A-Z]{2,6}(\[J\])? [A-Z]/.exec(rest.slice(m[0].length));
  return rest.slice(0, next ? m[0].length + next.index : 2500).trim();
}

const courses = JSON.parse(fs.readFileSync(MIT_JSON, 'utf8'));
const byId = new Map(courses.map((c) => [c.subject_id, c]));
const pages = new Map();
let requests = 0;
const results = [];
for (const k of CASES) {
  const c = byId.get(k.course);
  const fireroad = c ? { prerequisites: c.prerequisites || null, corequisites: c.corequisites || null, url: c.url, is_historical: !!c.is_historical, source_semester: c.source_semester || null } : null;
  const url = c && c.url ? c.url.split('#')[0] : null;
  const rec = { course: k.course, defect: k.defect, lookingFor: k.look, fireroad, url: c && c.url };
  if (!url) { results.push({ ...rec, outcome: 'no url in FireRoad' }); continue; }
  if (!pages.has(url)) {
    if (requests >= MAX_REQUESTS) { results.push({ ...rec, outcome: 'skipped (request budget)' }); continue; }
    if (requests) await sleep(2000);
    requests++;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html' } });
      const body = res.ok ? await res.text() : null;
      pages.set(url, { status: res.status, body });
    } catch (e) {
      pages.set(url, { status: null, error: String(e.message || e) });
    }
  }
  const page = pages.get(url);
  if (!page.body) { results.push({ ...rec, outcome: `fetch failed (${page.status ?? page.error})` }); continue; }
  const sec = section(text(page.body), k.course);
  if (!sec) { results.push({ ...rec, httpStatus: page.status, outcome: 'subject not listed on the official page (no longer in the current Subject Listing)' }); continue; }
  const req = /(Prereq|Coreq)[^\n]*/g;
  const lines = sec.match(req) || [];
  const reqText = lines.join(' | ').replace(/\s+/g, ' ').trim();
  const still = reqText.includes(k.look) && (k.look !== k.course || (reqText.match(new RegExp(k.look.replace('.', '\\.'), 'g')) || []).length >= 1);
  let count = 0; for (const _ of reqText.matchAll(new RegExp(k.look.replace(/\./g, '\\.'), 'g'))) count++;
  results.push({
    ...rec, httpStatus: page.status,
    officialRequisiteText: reqText.slice(0, 400) || null,
    officialStillContains: still,
    occurrencesInOfficialText: count,
    outcome: !reqText ? 'listed, but no Prereq/Coreq line found' : still ? 'official text still contains the reference' : 'official text no longer contains the reference',
  });
}
const out = {
  fetchedAt: new Date().toISOString(),
  requests, userAgent: 'desktop browser string', politeness: '2 s between requests, one request per distinct page',
  summary: {
    checked: results.length,
    stillInOfficialText: results.filter((r) => r.officialStillContains === true).length,
    notInOfficialText: results.filter((r) => r.officialStillContains === false).length,
    notListed: results.filter((r) => /not listed/.test(r.outcome)).length,
    fetchFailed: results.filter((r) => /fetch failed/.test(r.outcome)).length,
  },
  results,
};
fs.mkdirSync(path.join(ROOT, 'results'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'results/official_check.json'), JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify(out.summary));
for (const r of results) console.log(`${r.course.padEnd(8)} ${r.defect.padEnd(38)} ${r.outcome}${r.officialRequisiteText ? ' :: ' + r.officialRequisiteText.slice(0, 160) : ''}`);
