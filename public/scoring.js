// Fieldbook Canopy — pure, rule-based scoring. No DOM, no network: testable in Node.
//
// Input: 30 days oldest → newest; the last entry is "today" (browser local date).
//   days[i] = { date: 'YYYY-MM-DD', count: number, lab: boolean, note?: string }
//
// Rules
//   1. Active day (count ≥ 1 OR lab) = +1. Public + lab on one day never double-counts.
//   2. Burst cap: count > 15 still +1; excess above 15 is tracked, never scored.
//   3. Gap penalty: a run of consecutive missed days costs 0 for days 1–2,
//      then −2 for each further day: (L − 2) × −2.
//   4. Window boundary: gaps are measured only inside the 30 visible days.
//   5. Today's grace: an empty today earns 0 and is "pending" — never penalized, and it
//      neither extends nor ends a gap until local midnight passes.
//   6. Score = clamp(active − penalty, 0, 30); raw is always reported.

export const WINDOW = 30;
export const BURST_CAP = 15;
export const GAP_FREE_DAYS = 2;
export const GAP_COST = 2;

export const STAGES = [
  { key: 'wilted',   name: 'Wilted',   min: 0,  max: 9,  glyph: '▽', blurb: 'Bowed stem, dry cracked soil, sparse curled foliage.' },
  { key: 'sprout',   name: 'Sprout',   min: 10, max: 19, glyph: '△', blurb: 'Mild droop, recovering leaves with yellow tips, drying soil.' },
  { key: 'healthy',  name: 'Healthy',  min: 20, max: 25, glyph: '◆', blurb: 'Upright stems, vibrant foliage, budding tips, moist soil.' },
  { key: 'blooming', name: 'Blooming', min: 26, max: 30, glyph: '✿', blurb: 'Lush symmetrical canopy, pale cream blossoms, moss tufts.' },
];

export const stageFor = (score) => STAGES.find((s) => score >= s.min && score <= s.max) ?? STAGES[0];

/** Day states, each with a glyph so state is never conveyed by colour alone. */
export const STATE = {
  active:  { label: 'Active',            glyph: '●' },
  burst:   { label: 'Capped burst >15',  glyph: '▲' },
  lab:     { label: 'Private lab',       glyph: '◆' },
  rest:    { label: 'Rest (no penalty)', glyph: '·' },
  gap:     { label: 'Penalized gap',     glyph: '✕' },
  pending: { label: 'Today, still open', glyph: '◌' },
};

export function score(inputDays) {
  if (!Array.isArray(inputDays) || inputDays.length !== WINDOW) {
    throw new Error(`score() expects exactly ${WINDOW} days`);
  }
  const last = WINDOW - 1;
  const days = inputDays.map((d, i) => {
    const count = Math.max(0, Math.floor(Number(d.count) || 0));
    const lab = !!d.lab;
    const isToday = i === last;
    const github = count > 0;
    const active = github || lab;
    const capped = count > BURST_CAP;
    return {
      index: i, dayNumber: i + 1, date: d.date, count, lab, note: d.note || '',
      isToday, github, active, capped,
      excess: capped ? count - BURST_CAP : 0,
      points: active ? 1 : 0,
      penalty: 0,            // 0 or 2 (positive number = cost)
      gapId: null,           // run id if part of a missed-day run
      gapPos: 0,             // 1-based position inside its run
      state: 'rest',
    };
  });

  // Gap runs: consecutive inactive days, excluding a pending (empty) today.
  const gaps = [];
  let run = null;
  for (const d of days) {
    const missed = !d.active && !d.isToday;
    if (missed) {
      if (!run) { run = { id: gaps.length, start: d.index, end: d.index, length: 0 }; gaps.push(run); }
      run.end = d.index; run.length++;
      d.gapId = run.id; d.gapPos = run.length;
      if (d.gapPos > GAP_FREE_DAYS) d.penalty = GAP_COST;
    } else {
      run = null;
    }
  }
  for (const g of gaps) {
    g.penalized = g.length > GAP_FREE_DAYS;
    g.penalty = Math.max(0, g.length - GAP_FREE_DAYS) * GAP_COST;
    g.startsOnDay1 = g.start === 0;
    g.startDate = days[g.start].date;
    g.endDate = days[g.end].date;
  }

  for (const d of days) {
    if (d.active) d.state = d.lab && !d.github ? 'lab' : d.capped ? 'burst' : 'active';
    else if (d.isToday) d.state = 'pending';
    else d.state = d.penalty ? 'gap' : 'rest';
  }

  const activePts = days.reduce((s, d) => s + d.points, 0);
  const penalty = days.reduce((s, d) => s + d.penalty, 0);
  const raw = activePts - penalty;
  const final = Math.min(WINDOW, Math.max(0, raw));
  const githubDays = days.filter((d) => d.github).length;
  const localDays = days.filter((d) => d.lab && !d.github).length; // lab-only days
  const labMarked = days.filter((d) => d.lab).length;
  const cappedDays = days.filter((d) => d.capped);
  const penalizedGaps = gaps.filter((g) => g.penalized);
  const day1Gap = penalizedGaps.find((g) => g.startsOnDay1) || null;
  const longestGap = gaps.reduce((m, g) => Math.max(m, g.length), 0);
  const today = days[last];

  return {
    days, gaps, penalizedGaps, cappedDays,
    activePts, penalty, raw, score: final, clamped: raw < 0,
    githubDays, localDays, labMarked,
    longestGap,
    excessTotal: cappedDays.reduce((s, d) => s + d.excess, 0),
    totalContributions: days.reduce((s, d) => s + d.count, 0),
    day1Gap,                          // penalty eases by +2 tomorrow when present
    todayPending: today.state === 'pending',
    stage: stageFor(final),
  };
}

/** Same window with all lab check-ins removed — used to compare like with like. */
export function publicOnlyScore(days) {
  return score(days.map((d) => ({ ...d, lab: false }))).score;
}

/** Human-readable rule explanation for one scored day. */
export function explainDay(d, result) {
  switch (d.state) {
    case 'active':
      return d.lab
        ? `${d.count} public contribution${d.count === 1 ? '' : 's'} plus a lab check-in — still +1 pt; same-day activity never double-counts.`
        : `${d.count} public contribution${d.count === 1 ? '' : 's'} → active day, +1 pt.`;
    case 'burst':
      return `${d.count} contributions is above the 15/day cap. It counts as a normal active day (+1 pt); the extra ${d.excess} are noted, not scored.`;
    case 'lab':
      return `No public contributions, but a local private-lab check-in → +1 pt and it breaks any gap.`;
    case 'pending':
      return `Today has no activity yet. It earns 0 pts for now but cannot be penalized before local midnight. One small rep turns it into +1 pt.`;
    case 'gap': {
      const g = result.gaps[d.gapId];
      return `Day ${d.gapPos} of a ${g.length}-day gap. Days 1–2 of a gap are free; from day 3 on, each missed day costs −2 pts.`;
    }
    default: {
      const g = d.gapId != null ? result.gaps[d.gapId] : null;
      return g
        ? `Day ${d.gapPos} of a ${g.length}-day break. Breaks of 1–2 days cost nothing — rest is part of practice.`
        : `Rest day, 0 pts.`;
    }
  }
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const weekdayOf = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
};

/** Plain-language diagnosis of why the plant looks the way it does. */
export function diagnose(r) {
  const parts = [];
  parts.push(
    `${r.activePts} of the last 30 days had practice` +
    (r.localDays ? ` (${r.githubDays} on GitHub, ${r.localDays} logged as local labs)` : '') + '.'
  );
  if (r.penalizedGaps.length) {
    const g = r.penalizedGaps.slice().sort((a, b) => b.length - a.length)[0];
    parts.push(`The longest stretch without practice ran ${g.length} days, which left dry scars on the stem and cost ${r.penalty} pts in total.`);
  } else if (r.longestGap) {
    parts.push(`Your breaks never ran past 2 days, so no gap penalty applied.`);
  }
  if (r.cappedDays.length) {
    parts.push(`${r.cappedDays.length} burst day${r.cappedDays.length === 1 ? '' : 's'} went over 15 contributions; the ${r.excessTotal} extra contributions grew heavy ochre-tipped leaves but added nothing to the score.`);
  }
  if (r.clamped) parts.push(`Gap penalties pushed the raw total to ${fmtSigned(r.raw)}, so the score rests at the 0 floor.`);
  if (r.todayPending) parts.push(`Today is still open — it can't hurt you before midnight.`);
  parts.push(`${r.stage.name}: ${r.stage.blurb}`);
  return parts.join(' ');
}

/** 2–3 concrete cybersecurity habit suggestions tied to the user's real pattern. */
export function suggestions(r) {
  const out = [];
  if (r.todayPending) {
    out.push({ title: 'Close today with one small rep',
      body: 'Before midnight, do a 15-minute warm-up: one TryHackMe task, a single OverTheWire level, or annotate one pcap in Wireshark — then commit your notes or log a lab check-in.' });
  }
  if (r.penalizedGaps.length) {
    const g = r.penalizedGaps.slice().sort((a, b) => b.length - a.length)[0];
    const wd = new Set();
    for (let i = g.start; i <= g.end; i++) wd.add(weekdayOf(r.days[i].date));
    const names = [...wd].slice(0, 3).join(', ');
    out.push({ title: `Protect your ${g.length}-day gap days`,
      body: `Your longest gap (${fmtShort(g.startDate)}–${fmtShort(g.endDate)}) covered ${names}. Put a fixed 20-minute "minimum rep" on those days: one CTF challenge, a Sigma rule read-through, or a CVE write-up summary pushed to a notes repo.` });
  }
  if (r.cappedDays.length) {
    const top = r.cappedDays.slice().sort((a, b) => b.count - a.count)[0];
    const spread = Math.ceil(top.count / 5);
    out.push({ title: 'Spread burst days across the week',
      body: `On ${fmtShort(top.date)} you made ${top.count} contributions — ${top.excess} past the cap. That same effort split into ~5 contributions a day would light up ${spread} days instead of 1. Try queueing a lab write-up and finishing it in daily slices.` });
  }
  if (out.length < 3 && r.longestGap > 0 && !r.penalizedGaps.length) {
    out.push({ title: 'Keep rest days to two',
      body: 'Your breaks stay under the 3-day line — good. Plan rest deliberately (e.g. Sunday + one weekday) so a busy week never stretches it to three.' });
  }
  if (out.length < 3 && r.activePts < 20) {
    out.push({ title: 'Anchor practice to an existing routine',
      body: 'Attach a tiny security rep to something you already do daily — after lunch, read one HackerOne disclosed report and note the bug class in a markdown log you commit.' });
  }
  if (out.length < 3 && r.localDays === 0) {
    out.push({ title: 'Count your off-GitHub labs',
      body: 'If you practise on Hack The Box, TryHackMe or a local packet lab, log it as a private-lab check-in in the timeline inspector so the plant reflects your real habit.' });
  }
  if (out.length < 2) {
    out.push({ title: 'Raise the difficulty, not the volume',
      body: 'Your rhythm is steady. Keep the daily cadence and swap one easy rep a week for a harder box or a deeper write-up.' });
  }
  return out.slice(0, 3);
}

export const fmtSigned = (n) => (n < 0 ? `−${Math.abs(n)}` : n > 0 ? `+${n}` : '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtShort = (iso) => { const [, m, d] = iso.split('-').map(Number); return `${MONTHS[m - 1]} ${d}`; };

/** Local calendar date of a Date as YYYY-MM-DD (browser clock, not UTC). */
export function localISO(dt = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

/** The 30 ISO dates ending on `todayISO`. */
export function windowDates(todayISO) {
  const [y, m, d] = todayISO.split('-').map(Number);
  const end = Date.UTC(y, m - 1, d);
  return Array.from({ length: WINDOW }, (_, i) => new Date(end - (WINDOW - 1 - i) * 86400000).toISOString().slice(0, 10));
}

/** Deterministic preview datasets, one per stage. Each is an array of 30 counts. */
export const PRESETS = {
  //                 Day 1 ……………………………………………………………………… Day 30 (today)
  blooming: [3,5,2,4,0,6,3,2,4,5,1,3,22,4,3,2,0,5,4,3,6,2,3,4,1,5,3,2,4,3],
  healthy:  [2,4,0,3,5,1,0,0,0,4,6,2,3,0,5,3,19,2,4,0,0,3,2,5,4,1,0,3,2,2],
  sprout:   [2,0,3,4,0,0,1,5,18,2,0,3,0,0,0,0,2,4,0,1,3,0,0,5,2,0,3,1,0,2],
  wilted:   [0,0,0,0,0,0,2,0,0,0,0,0,24,1,0,0,0,0,3,0,0,0,0,0,2,0,1,0,0,0],
};
