import {
  score, STAGES, STATE, explainDay, diagnose, suggestions, publicOnlyScore,
  fmtSigned, fmtShort, localISO, windowDates, weekdayOf, PRESETS, WINDOW,
} from './scoring.js';
import { renderPlant } from './plant.js';

const USERNAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const KEY = { pinned: 'canopy.pinned', labs: 'canopy.labs', history: 'canopy.history' };
const HISTORY_MAX = 20;

const $ = (id) => document.getElementById(id);
const h = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'style') n.style.cssText = v; // CSSOM, allowed under strict CSP
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c);
  return n;
};

// ---------- storage ----------
const store = {
  get(k, fallback) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
const labsFor = (user) => store.get(KEY.labs, {})[user.toLowerCase()] || {};
function setLab(user, date, entry) {
  const all = store.get(KEY.labs, {});
  const key = user.toLowerCase();
  const mine = all[key] || {};
  if (entry) mine[date] = entry; else delete mine[date];
  if (Object.keys(mine).length) all[key] = mine; else delete all[key];
  store.set(KEY.labs, all);
}

// ---------- state ----------
const S = {
  mode: 'none',          // 'live' | 'preset' | 'snapshot'
  username: '', fetchedAt: '', estimated: false,
  base: [],              // [{date, count}]
  presetKey: '', presetLabs: {},
  snapshot: null,
  selected: WINDOW - 1,
  filter: 'all',
  result: null,
  loading: false,
};

function currentDays() {
  if (S.mode === 'snapshot') return S.snapshot.days.map((d) => ({ ...d }));
  const labs = S.mode === 'live' ? labsFor(S.username) : S.presetLabs;
  return S.base.map((d) => ({ date: d.date, count: d.count, lab: !!labs[d.date], note: labs[d.date]?.note || '' }));
}

// ---------- lookup ----------
function showError(msg) {
  const e = $('lookup-error');
  e.textContent = msg ? `⚠ ${msg}` : '';
  e.hidden = !msg;
  $('username').setAttribute('aria-invalid', msg ? 'true' : 'false');
}

async function analyze(raw) {
  const username = String(raw || '').trim().replace(/^@/, '');
  if (!username) return showError('Enter a GitHub username to analyze.');
  if (!USERNAME_RE.test(username)) return showError('That is not a valid GitHub username. Use letters, numbers and single hyphens (max 39 characters).');
  showError('');
  S.loading = true;
  const btn = $('analyze');
  btn.disabled = true; btn.textContent = 'Reading…';
  $('context-line').textContent = `Reading @${username}'s public calendar…`;
  try {
    const today = localISO();
    const res = await fetch(`/api/github/contributions/${encodeURIComponent(username)}?today=${today}`, { headers: { Accept: 'application/json' } });
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON */ }
    if (!res.ok) throw new Error(body?.error || `Request failed (${res.status}).`);
    if (!body || !Array.isArray(body.days) || body.days.length !== WINDOW) throw new Error('The server returned an unexpected response.');
    Object.assign(S, {
      mode: 'live', username: body.username, fetchedAt: body.fetchedAt, estimated: !!body.estimated,
      base: body.days.map((d) => ({ date: d.date, count: Math.max(0, Number(d.count) || 0) })),
      snapshot: null, selected: WINDOW - 1,
    });
    $('username').value = body.username;
    renderAll();
  } catch (err) {
    showError(err.message === 'Failed to fetch' ? 'Could not reach the Fieldbook server. Is it running?' : err.message);
    renderContext();
  } finally {
    S.loading = false;
    btn.disabled = false; btn.textContent = 'Analyze';
  }
}

function loadPreset(key) {
  const dates = windowDates(localISO());
  Object.assign(S, {
    mode: 'preset', presetKey: key, presetLabs: {}, username: '', estimated: false, snapshot: null,
    base: PRESETS[key].map((count, i) => ({ date: dates[i], count })), selected: WINDOW - 1,
  });
  showError('');
  renderAll();
}

// ---------- render ----------
function renderAll() {
  S.result = score(currentDays());
  renderContext();
  renderPlant($('plant'), S.result, { selected: S.selected, onSelect: selectDay });
  renderDiagnosis();
  renderTimeline();
  renderInspector();
  renderBreakdown();
  renderHistory();
  document.querySelectorAll('[data-preset]').forEach((b) => b.setAttribute('aria-pressed', String(S.mode === 'preset' && b.dataset.preset === S.presetKey)));
}

function renderContext() {
  const line = $('context-line');
  line.replaceChildren();
  const meta = $('plate-meta');
  const r = S.result;
  if (S.mode === 'live') {
    const end = S.base[WINDOW - 1].date;
    line.append(`@${S.username} · 30 days ending ${weekdayOf(end).slice(0, 3)} ${fmtShort(end)} (your local today) · fetched ${new Date(S.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
    meta.textContent = `@${S.username} · ${fmtShort(S.base[0].date)}–${fmtShort(end)}`;
  } else if (S.mode === 'preset') {
    line.append(`Preview · ${capital(S.presetKey)} sample data · enter a handle above to grow your own specimen`);
    meta.textContent = 'sample data';
  } else if (S.mode === 'snapshot') {
    const sn = S.snapshot;
    line.append(`Viewing saved snapshot of @${sn.username} from ${fmtDateTime(sn.savedAt)} · `,
      h('button', { type: 'button', class: 'linkish', text: 'Return to live view', onclick: () => analyze(sn.username) }));
    meta.textContent = `@${sn.username} · snapshot · ${fmtShort(sn.days[0].date)}–${fmtShort(sn.windowEnd)}`;
  }
  if (r) meta.textContent += ` · ${r.stage.glyph} ${r.stage.name}`;
}

function renderDiagnosis() {
  const r = S.result;
  $('score-num').textContent = r.score;
  const rawEl = $('score-raw');
  rawEl.hidden = !r.clamped;
  rawEl.textContent = r.clamped ? `raw ${fmtSigned(r.raw)} · floored at 0` : '';
  $('stage-glyph').textContent = r.stage.glyph;
  $('stage-name').textContent = r.stage.name;
  $('stage-range').textContent = `${r.stage.min}–${r.stage.max}`;
  document.querySelector('.diagnosis').dataset.stage = r.stage.key;
  $('split-counts').textContent = `${r.activePts}/30 active · ${r.githubDays} GitHub · ${r.localDays} local`;

  $('m-active').textContent = `+${r.activePts}`;
  $('m-gap').textContent = `${r.longestGap} day${r.longestGap === 1 ? '' : 's'}`;
  $('m-burst').textContent = r.cappedDays.length ? `▲ ${r.cappedDays.length}` : '0';
  $('m-penalty').textContent = r.penalty ? `−${r.penalty}` : '0';
  $('m-penalty').classList.toggle('neg', r.penalty > 0);

  $('diagnosis-text').textContent = diagnose(r);
  $('suggestions').replaceChildren(...suggestions(r).map((s) => h('li', {}, h('strong', { text: s.title }), h('span', { text: ` ${s.body}` }))));

  const pin = $('pin-btn');
  const pinned = store.get(KEY.pinned, '');
  const live = S.mode === 'live';
  pin.disabled = !live;
  const isPinned = live && pinned.toLowerCase() === S.username.toLowerCase();
  pin.setAttribute('aria-pressed', String(isPinned));
  pin.textContent = isPinned ? '⚲ Pinned' : 'Pin Handle';
  $('pin-note').textContent = isPinned ? 'Loads automatically on your next visit.' : live ? '' : 'Pin is available for a real handle.';
}

function matchesFilter(d) {
  switch (S.filter) {
    case 'active': return d.active;
    case 'rest': return !d.active && d.state !== 'gap' && !(d.gapId != null && S.result.gaps[d.gapId].penalized);
    case 'gap': return d.gapId != null && S.result.gaps[d.gapId].penalized;
    case 'burst': return d.capped;
    default: return true;
  }
}

function renderTimeline() {
  const r = S.result;
  const bars = $('bars');
  const focused = document.activeElement?.closest?.('#bars');
  bars.replaceChildren();
  r.days.forEach((d) => {
    const pct = d.count > 0 ? Math.max(6, (Math.min(d.count, 20) / 20) * 100) : d.lab || d.state === 'pending' ? 30 : 0;
    const label = `Day ${d.dayNumber}, ${weekdayOf(d.date)} ${fmtShort(d.date)}${d.isToday ? ', today' : ''}: ${d.count} contributions${d.lab ? ', private lab' : ''}. ${STATE[d.state].label}, ${pointsText(d)}.`;
    const col = h('div', {
      class: `bar state-${d.state}${d.lab ? ' has-lab' : ''}${matchesFilter(d) ? '' : ' dim'}${S.selected === d.index ? ' is-selected' : ''}`,
      role: 'option', 'aria-selected': String(S.selected === d.index), 'aria-label': label,
      tabindex: S.selected === d.index ? '0' : '-1', 'data-index': d.index,
      onclick: () => selectDay(d.index, { focus: true }),
    });
    const fill = h('span', { class: 'fill', style: `height:${pct}%` });
    if (d.capped) fill.append(h('span', { class: 'over', style: `height:${((Math.min(d.count, 20) - 15) / Math.min(d.count, 20)) * 100}%` }));
    col.append(fill);
    const mark = h('span', { class: 'mark', 'aria-hidden': 'true' });
    if (d.capped) mark.textContent = '▲';
    else if (d.state === 'lab' || (d.lab && d.active)) mark.textContent = '◆';
    else if (d.state === 'gap') mark.textContent = '✕';
    else if (d.state === 'pending') mark.textContent = '◌';
    else if (d.state === 'rest') mark.textContent = '·';
    mark.style.bottom = `calc(${pct}% + 2px)`;
    col.append(mark);
    if (d.state === 'gap') col.append(h('span', { class: 'stamp', 'aria-hidden': 'true', text: '−2' }));
    col.append(h('span', { class: 'num mono', 'aria-hidden': 'true', text: d.count > 0 ? String(d.count) : d.state === 'pending' ? 'today' : '' }));
    bars.append(col);
  });
  $('axis-start').textContent = fmtShort(r.days[0].date);
  $('axis-end').textContent = fmtShort(r.days[WINDOW - 1].date);
  $('estimated-note').hidden = !(S.mode === 'live' && S.estimated);
  if (focused) bars.querySelector(`[data-index="${S.selected}"]`)?.focus();
}

function pointsText(d) {
  if (d.state === 'gap') return '−2 pts';
  if (d.state === 'pending') return '0 pts, grace until midnight';
  return d.points ? '+1 pt' : '0 pts';
}

function renderInspector() {
  const r = S.result;
  const d = r.days[S.selected];
  const dt = new Date(`${d.date}T12:00:00`);
  $('insp-date').textContent = `${dt.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} · Day ${d.dayNumber}${d.isToday ? ' (today)' : ''}`;
  $('insp-facts').textContent = [
    `${STATE[d.state].glyph} ${STATE[d.state].label}`,
    `${d.count} public`,
    d.lab ? `◆ lab${d.note ? ` “${d.note}”` : ''}` : null,
    d.capped ? `${d.excess} over cap, ignored` : null,
    pointsText(d),
  ].filter(Boolean).join(' · ');
  $('insp-rule').textContent = explainDay(d, r);

  const edge = $('insp-edge');
  const inDay1 = r.day1Gap && d.gapId === r.day1Gap.id;
  edge.hidden = !inDay1;
  edge.textContent = inDay1 ? `Window edge: this ${r.day1Gap.length}-day gap starts on Day 1. Earlier days aren't counted, and as Day 1 rolls off tomorrow the gap penalty eases by +2 pts automatically.` : '';

  const toggle = $('lab-toggle'); const note = $('lab-note'); const hint = $('lab-hint');
  const editable = S.mode === 'live' || S.mode === 'preset';
  toggle.disabled = !editable;
  toggle.setAttribute('aria-pressed', String(d.lab));
  toggle.textContent = d.lab ? '◆ Private lab logged' : '◇ Log private lab';
  note.disabled = !editable || !d.lab;
  if (document.activeElement !== note) note.value = d.note || '';
  hint.textContent = S.mode === 'snapshot' ? 'Snapshots are read-only. Return to the live view to edit check-ins.'
    : S.mode === 'preset' ? 'Preview data · check-ins here are not saved.'
    : d.github ? 'This day already has public activity — a check-in won’t add a second point.'
    : 'Stored only in this browser, for this handle.';
}

function renderBreakdown() {
  const r = S.result;
  const missedPenalized = r.days.filter((d) => d.state === 'gap').length;
  const rows = [
    ['Active days', `+1 each · ${r.githubDays} GitHub + ${r.localDays} local`, `+${r.activePts}`],
    ['Burst cap', r.cappedDays.length ? `${r.cappedDays.length} day${r.cappedDays.length === 1 ? '' : 's'} >15 · ${r.excessTotal} extra ignored` : 'no days over 15', '+0'],
    ['Gap penalty', r.penalizedGaps.length ? `${r.penalizedGaps.length} gap${r.penalizedGaps.length === 1 ? '' : 's'} · ${missedPenalized} day${missedPenalized === 1 ? '' : 's'} past day 2 × −2` : 'no gaps of 3+ days', r.penalty ? `−${r.penalty}` : '0'],
    ['Today', r.todayPending ? 'open · grace until local midnight' : 'active · counted above', '±0'],
  ];
  const tbl = $('math');
  tbl.replaceChildren(
    h('caption', { class: 'visually-hidden', text: 'Score arithmetic' }),
    h('tbody', {}, rows.map(([a, b, c]) => h('tr', {}, h('th', { scope: 'row', text: a }), h('td', { text: b }), h('td', { class: 'n', text: c })))),
    h('tfoot', {},
      h('tr', { class: 'total' }, h('th', { scope: 'row', text: 'Raw' }), h('td', { text: `active ${r.activePts} − gap ${r.penalty} = ${fmtSigned(r.raw).replace('+', '')}` }), h('td', { class: 'n', text: fmtSigned(r.raw).replace('+', '') })),
      h('tr', { class: 'total' }, h('th', { scope: 'row', text: 'Score' }), h('td', { text: r.clamped ? 'raw below 0 → clamped to 0–30' : 'clamped to 0–30' }), h('td', { class: 'n strong', text: `${r.score}/30` })),
    ),
  );
  const d1 = $('day1-note');
  d1.hidden = !r.day1Gap;
  d1.textContent = r.day1Gap ? `The ${r.day1Gap.length}-day gap at the start of the window begins on Day 1 (${fmtShort(r.day1Gap.startDate)}). Gaps are only measured inside these 30 days, and as Day 1 rolls off tomorrow this penalty eases by +2 pts automatically.` : '';

  const capped = $('capped-list');
  capped.replaceChildren(...(r.cappedDays.length
    ? r.cappedDays.map((d) => h('li', {}, h('span', { class: 'g burst', 'aria-hidden': 'true', text: '▲ ' }), `${fmtShort(d.date)} · ${d.count} contributions · +1 pt · ${d.excess} ignored`))
    : [h('li', { class: 'muted', text: 'None — no day went past 15.' })]));
  const gaps = $('gaps-list');
  gaps.replaceChildren(...(r.penalizedGaps.length
    ? r.penalizedGaps.map((g) => h('li', {}, h('span', { class: 'g gap', 'aria-hidden': 'true', text: '✕ ' }), `${fmtShort(g.startDate)}–${fmtShort(g.endDate)} · ${g.length} days · (${g.length} − 2) × −2 = −${g.penalty}${g.startsOnDay1 ? ' · starts Day 1' : ''}`))
    : [h('li', { class: 'muted', text: 'None — every break stayed at 2 days or fewer.' })]));

  $('scale').replaceChildren(...STAGES.slice().reverse().map((s) => {
    const cur = s.key === r.stage.key;
    return h('li', { class: `scale-row stage-${s.key}${cur ? ' current' : ''}`, 'aria-current': cur ? 'true' : null },
      h('span', { class: 'scale-glyph', 'aria-hidden': 'true', text: s.glyph }),
      h('span', { class: 'scale-name', text: s.name }),
      h('span', { class: 'mono scale-range', text: `${s.min}–${s.max}` }),
      h('span', { class: 'scale-blurb', text: s.blurb }),
      cur ? h('span', { class: 'mono scale-here', text: '◀ now' }) : null);
  }));
}

// ---------- history ----------
const getHistory = () => {
  const list = store.get(KEY.history, []);
  return Array.isArray(list) ? list.filter(validSnapshot) : [];
};
let clearArmed = false;

function renderHistory() {
  const list = getHistory();
  $('snap-btn').disabled = S.mode !== 'live';
  const ol = $('history-list');
  ol.replaceChildren();
  if (!list.length) ol.append(h('li', { class: 'muted small empty', text: 'No snapshots yet. Analyze a handle, then save a snapshot to track change over time.' }));
  list.forEach((sn, i) => {
    const prev = list.slice(i + 1).find((p) => p.username.toLowerCase() === sn.username.toLowerCase());
    let delta = '';
    if (prev) {
      const sameKind = (sn.localDays > 0) === (prev.localDays > 0);
      delta = sameKind
        ? `Δ ${fmtSigned(sn.score - prev.score)} vs ${fmtShort(prev.windowEnd)}`
        : `Δ public-only ${fmtSigned(sn.publicScore - prev.publicScore)} vs ${fmtShort(prev.windowEnd)} (local check-ins differ, full scores not compared)`;
    }
    ol.append(h('li', { class: 'snap' },
      h('span', { class: 'snap-score mono', text: `${sn.score}/30` }),
      h('span', { class: 'snap-main' },
        h('span', { class: 'snap-who', text: `@${sn.username}` }),
        h('span', { class: 'mono small muted', text: ` · ${sn.githubDays} GitHub · ${sn.localDays} local${sn.raw < 0 ? ` · raw ${fmtSigned(sn.raw)}` : ''} · window to ${fmtShort(sn.windowEnd)} · saved ${fmtDateTime(sn.savedAt)}` }),
        delta ? h('span', { class: 'mono small snap-delta', text: delta }) : null),
      h('span', { class: 'snap-actions' },
        h('button', { type: 'button', class: 'btn btn-quiet btn-sm', text: 'Restore', 'aria-label': `Restore snapshot of @${sn.username} from ${fmtDateTime(sn.savedAt)}`, onclick: () => restoreSnapshot(sn) }),
        h('button', { type: 'button', class: 'btn btn-quiet btn-sm', text: 'Delete', 'aria-label': `Delete snapshot of @${sn.username} from ${fmtDateTime(sn.savedAt)}`, onclick: () => deleteSnapshot(sn.id) }))));
  });

  const zone = $('clear-zone');
  zone.replaceChildren();
  if (!list.length) { clearArmed = false; return; }
  if (!clearArmed) {
    zone.append(h('button', { type: 'button', class: 'btn btn-quiet', text: 'Clear all', onclick: () => { clearArmed = true; renderHistory(); $('clear-confirm')?.focus(); } }));
  } else {
    zone.append(
      h('span', { class: 'small', text: `Delete all ${list.length} snapshot${list.length === 1 ? '' : 's'}? ` }),
      h('button', { type: 'button', class: 'btn btn-danger btn-sm', id: 'clear-confirm', text: 'Yes, clear', onclick: () => { store.del(KEY.history); clearArmed = false; status('History cleared.'); renderHistory(); } }),
      h('button', { type: 'button', class: 'btn btn-quiet btn-sm', text: 'Cancel', onclick: () => { clearArmed = false; renderHistory(); } }));
  }
}

function saveSnapshot() {
  if (S.mode !== 'live') return;
  const r = S.result;
  const days = currentDays();
  const sn = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    username: S.username, savedAt: new Date().toISOString(), windowEnd: days[WINDOW - 1].date,
    score: r.score, raw: r.raw, activePts: r.activePts, githubDays: r.githubDays, localDays: r.localDays,
    publicScore: publicOnlyScore(days),
    days: days.map((d) => ({ date: d.date, count: d.count, lab: d.lab, note: d.note })),
  };
  const list = [sn, ...getHistory()].slice(0, HISTORY_MAX);
  status(store.set(KEY.history, list) ? `Saved snapshot · ${sn.score}/30.` : 'Could not save — browser storage is full or disabled.');
  renderHistory();
}
function deleteSnapshot(id) {
  store.set(KEY.history, getHistory().filter((s) => s.id !== id));
  status('Snapshot deleted.');
  renderHistory();
}
function restoreSnapshot(sn) {
  Object.assign(S, { mode: 'snapshot', snapshot: sn, selected: WINDOW - 1 });
  renderAll();
  status(`Showing snapshot from ${fmtDateTime(sn.savedAt)}.`);
  $('specimen').scrollIntoView({ behavior: prefersReduced() ? 'auto' : 'smooth', block: 'start' });
}
const status = (msg) => { $('history-status').textContent = msg; };

// ---------- export / import ----------
function exportJSON() {
  const data = { app: 'fieldbook-canopy', version: 1, exportedAt: new Date().toISOString(), pinned: store.get(KEY.pinned, ''), labs: store.get(KEY.labs, {}), history: getHistory() };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = h('a', { href: url, download: `fieldbook-canopy-${localISO()}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status('Exported lab check-ins and history.');
}

function validSnapshot(s) {
  return s && typeof s === 'object' && typeof s.id === 'string' && USERNAME_RE.test(s.username || '')
    && Number.isFinite(s.score) && Number.isFinite(s.raw) && Number.isFinite(s.githubDays) && Number.isFinite(s.localDays)
    && Number.isFinite(s.publicScore) && DATE_RE.test(s.windowEnd || '') && Array.isArray(s.days) && s.days.length === WINDOW
    && s.days.every((d) => d && DATE_RE.test(d.date) && Number.isFinite(d.count));
}
const cleanNote = (n) => String(n || '').replace(/[\u0000-\u001f]/g, '').slice(0, 60);

async function importJSON(file) {
  try {
    if (file.size > 2_000_000) throw new Error('File is too large.');
    const data = JSON.parse(await file.text());
    if (data?.app !== 'fieldbook-canopy') throw new Error('This is not a Fieldbook Canopy export.');
    const labs = store.get(KEY.labs, {});
    let added = 0;
    for (const [user, dates] of Object.entries(data.labs || {})) {
      if (!USERNAME_RE.test(user) || typeof dates !== 'object' || !dates) continue;
      const mine = labs[user.toLowerCase()] || {};
      for (const [date, entry] of Object.entries(dates)) {
        if (!DATE_RE.test(date)) continue;
        if (!mine[date]) added++;
        mine[date] = { note: cleanNote(entry?.note) };
      }
      if (Object.keys(mine).length) labs[user.toLowerCase()] = mine;
    }
    store.set(KEY.labs, labs);
    const have = getHistory();
    const ids = new Set(have.map((s) => s.id));
    const incoming = (Array.isArray(data.history) ? data.history : []).filter(validSnapshot).filter((s) => !ids.has(s.id))
      .map((s) => ({ ...s, days: s.days.map((d) => ({ date: d.date, count: Math.max(0, d.count | 0), lab: !!d.lab, note: cleanNote(d.note) })) }));
    const merged = [...have, ...incoming].sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt))).slice(0, HISTORY_MAX);
    store.set(KEY.history, merged);
    status(`Imported ${added} lab check-in${added === 1 ? '' : 's'} and ${incoming.length} snapshot${incoming.length === 1 ? '' : 's'}.`);
    if (S.mode === 'live') renderAll(); else renderHistory();
  } catch (err) {
    status(`Import failed: ${err.message}`);
  }
}

// ---------- interactions ----------
function selectDay(i, { focus = false } = {}) {
  S.selected = Math.max(0, Math.min(WINDOW - 1, i));
  renderPlant($('plant'), S.result, { selected: S.selected, onSelect: (j) => { selectDay(j); $('timeline').scrollIntoView({ behavior: prefersReduced() ? 'auto' : 'smooth', block: 'nearest' }); } });
  renderTimeline();
  renderInspector();
  if (focus) $('bars').querySelector(`[data-index="${S.selected}"]`)?.focus();
}

function toggleLab() {
  const d = S.result.days[S.selected];
  if (S.mode === 'live') setLab(S.username, d.date, d.lab ? null : { note: '' });
  else if (S.mode === 'preset') { if (d.lab) delete S.presetLabs[d.date]; else S.presetLabs[d.date] = { note: '' }; }
  else return;
  renderAll();
  if (!d.lab) $('lab-note').focus(); else $('lab-toggle').focus();
}

let noteTimer;
function saveNote() {
  const d = S.result.days[S.selected];
  if (!d.lab) return;
  const note = cleanNote($('lab-note').value);
  if (S.mode === 'live') setLab(S.username, d.date, { note });
  else if (S.mode === 'preset') S.presetLabs[d.date] = { note };
  S.result = score(currentDays());
  renderInspector();
}

function wire() {
  $('lookup-form').addEventListener('submit', (e) => { e.preventDefault(); analyze($('username').value); });
  $('username').addEventListener('input', () => { if (!$('lookup-error').hidden) showError(''); });
  $('check-handle').addEventListener('click', () => {
    const input = $('username');
    input.scrollIntoView({ behavior: prefersReduced() ? 'auto' : 'smooth', block: 'center' });
    input.focus({ preventScroll: true });
    if (input.value.trim()) analyze(input.value);
  });
  document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => loadPreset(b.dataset.preset)));
  $('pin-btn').addEventListener('click', () => {
    if (S.mode !== 'live') return;
    const pinned = store.get(KEY.pinned, '');
    if (pinned.toLowerCase() === S.username.toLowerCase()) store.del(KEY.pinned); else store.set(KEY.pinned, S.username);
    renderDiagnosis();
  });
  document.querySelectorAll('.filter').forEach((b) => b.addEventListener('click', () => {
    S.filter = b.dataset.filter;
    document.querySelectorAll('.filter').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderTimeline();
  }));
  $('bars').addEventListener('keydown', (e) => {
    const map = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 1, ArrowDown: -1 };
    if (e.key in map) { e.preventDefault(); selectDay(S.selected + map[e.key], { focus: true }); }
    else if (e.key === 'Home') { e.preventDefault(); selectDay(0, { focus: true }); }
    else if (e.key === 'End') { e.preventDefault(); selectDay(WINDOW - 1, { focus: true }); }
    else if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); selectDay(S.selected + (e.key === 'PageUp' ? 7 : -7), { focus: true }); }
  });
  $('lab-toggle').addEventListener('click', toggleLab);
  $('lab-note').addEventListener('input', () => { clearTimeout(noteTimer); noteTimer = setTimeout(saveNote, 350); });
  $('lab-note').addEventListener('change', () => { clearTimeout(noteTimer); saveNote(); });
  $('snap-btn').addEventListener('click', saveSnapshot);
  $('export-btn').addEventListener('click', exportJSON);
  $('import-file').addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) importJSON(f); e.target.value = ''; });
}

// When local midnight passes, today's grace ends: refresh the window.
function scheduleMidnight() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
  setTimeout(() => {
    if (S.mode === 'live') analyze(S.username);
    else if (S.mode === 'preset') loadPreset(S.presetKey);
    scheduleMidnight();
  }, next - now);
}

const prefersReduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const fmtDateTime = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

wire();
scheduleMidnight();
const pinned = store.get(KEY.pinned, '');
if (pinned && USERNAME_RE.test(pinned)) {
  $('username').value = pinned;
  loadPreset('healthy');
  analyze(pinned);
} else {
  loadPreset('healthy');
}
