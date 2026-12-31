import test from 'node:test';
import assert from 'node:assert/strict';
import { score, PRESETS, windowDates } from '../public/scoring.js';
import { USERNAME_RE, parseCalendar, sliceWindow } from '../server.js';

const dates = windowDates('2026-12-31');
const mk = (counts, labs = []) => counts.map((count, i) => ({ date: dates[i], count, lab: labs.includes(i) }));
const ones = () => Array(30).fill(1);

test('every active day is +1, max 30', () => {
  assert.equal(score(mk(ones())).score, 30);
});

test('burst days >15 count once and track excess', () => {
  const c = ones(); c[4] = 40;
  const r = score(mk(c));
  assert.equal(r.score, 30);
  assert.equal(r.cappedDays.length, 1);
  assert.equal(r.excessTotal, 25);
  const c2 = ones(); c2[4] = 15;
  assert.equal(score(mk(c2)).cappedDays.length, 0);
});

test('1–2 day gaps are free; 3+ costs (L−2)×2', () => {
  const c = ones(); c[5] = c[6] = 0;
  assert.equal(score(mk(c)).raw, 28);
  const c3 = ones(); c3[5] = c3[6] = c3[7] = c3[8] = c3[9] = 0; // 5-day gap → −6
  const r = score(mk(c3));
  assert.equal(r.activePts, 25); assert.equal(r.penalty, 6); assert.equal(r.score, 19);
});

test('lab check-ins count +1, break gaps, never double-count', () => {
  const c = ones(); c[5] = c[6] = c[7] = 0;
  let r = score(mk(c, [6]));
  assert.equal(r.penalty, 0); assert.equal(r.activePts, 28); assert.equal(r.localDays, 1);
  r = score(mk(ones(), [3]));
  assert.equal(r.score, 30); assert.equal(r.localDays, 0); assert.equal(r.githubDays, 30);
});

test("today's grace: empty today earns 0, never penalized, does not extend a gap", () => {
  const c = ones(); c[27] = c[28] = c[29] = 0;
  const r = score(mk(c));
  assert.equal(r.penalty, 0); assert.equal(r.days[29].state, 'pending'); assert.equal(r.score, 27);
  const c2 = ones(); c2[29] = 2;
  assert.equal(score(mk(c2)).days[29].points, 1);
});

test('day-1 gap flagged and negative raw clamps to 0', () => {
  const r = score(mk(Array(30).fill(0)));
  assert.equal(r.raw, -54); assert.equal(r.score, 0); assert.ok(r.clamped); assert.ok(r.day1Gap);
});

test('presets land in their stages', () => {
  for (const [k, counts] of Object.entries(PRESETS)) {
    const r = score(mk(counts));
    console.log(k, r.score, 'raw', r.raw);
    assert.equal(r.stage.key, k);
  }
});

test('username validation', () => {
  for (const ok of ['a', 'octocat', 'a-b-c', 'x'.repeat(39), 'A1-b2']) assert.ok(USERNAME_RE.test(ok), ok);
  for (const bad of ['', '-a', 'a-', 'a--b', 'x'.repeat(40), 'a_b', 'a.b', '../x', 'a b']) assert.ok(!USERNAME_RE.test(bad), bad);
});

test('calendar parsing reads exact tool-tip counts', () => {
  const html = `
    <td data-date="2026-12-30" id="contribution-day-component-1-1" data-level="2" class="x"></td>
    <td data-date="2026-12-31" id="contribution-day-component-2-1" data-level="0" class="x"></td>
    <td data-date="2026-12-29" id="contribution-day-component-0-1" data-level="4" class="x"></td>
    <tool-tip for="contribution-day-component-1-1" class="sr-only">7 contributions on December 30th.</tool-tip>
    <tool-tip for="contribution-day-component-2-1">No contributions on December 31st.</tool-tip>
    <tool-tip for="contribution-day-component-0-1">1,204 contributions on December 29th.</tool-tip>`;
  const cal = parseCalendar(html);
  assert.equal(cal.get('2026-12-30').count, 7);
  assert.equal(cal.get('2026-12-31').count, 0);
  assert.equal(cal.get('2026-12-29').count, 1204);
  const w = sliceWindow(cal, '2026-12-31');
  assert.equal(w.days.length, 30);
  assert.equal(w.days[29].date, '2026-12-31');
  assert.equal(w.estimated, true); // earlier days missing from this tiny fixture
});
