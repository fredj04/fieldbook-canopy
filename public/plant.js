// Botanical specimen renderer: a potted herb with three stems in glazed sage stoneware.
// Day i (0 = oldest) sits on stem i % 3 at height step floor(i / 3), so the canopy fills
// chronologically from the soil line to the tips.

const NS = 'http://www.w3.org/2000/svg';
const BASE = { x: 210, y: 402 };

// Stem curves per stage: [control point, end point] for left, centre, right.
const STEMS = {
  blooming: [[[176, 262], [128, 104]], [[206, 232], [212, 58]], [[246, 262], [294, 104]]],
  healthy:  [[[180, 268], [136, 122]], [[207, 240], [214, 78]], [[242, 268], [288, 124]]],
  sprout:   [[[168, 262], [104, 168]], [[214, 236], [246, 112]], [[252, 270], [312, 178]]],
  wilted:   [[[160, 252], [ 88, 290]], [[226, 132], [312, 232]], [[262, 238], [336, 318]]],
};

const LOOK = {
  blooming: { leaf: ['#2D6A4F', '#3B7D5C'], size: 1.12, spread: 52, curl: 1,    soil: '#4A3A2A', stroke: '#2F4A3A' },
  healthy:  { leaf: ['#2D6A4F', '#3F8060'], size: 1.0,  spread: 55, curl: 1,    soil: '#5A4632', stroke: '#34503F' },
  sprout:   { leaf: ['#4C7A57', '#5E8A60'], size: 0.9,  spread: 72, curl: 0.85, soil: '#8A7257', stroke: '#506650' },
  wilted:   { leaf: ['#6E7A4E', '#7D8451'], size: 0.74, spread: 112, curl: 0.55, soil: '#B9A68A', stroke: '#6A6A4C' },
};

const C = { ink: '#1B2A22', moss: '#4E5D55', leaf: '#2D6A4F', ochre: '#B07D2B', rust: '#9B4A38', cream: '#F3ECD6', paper: '#FCFBF8' };

const el = (name, attrs = {}, parent) => {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === 'style') n.style.cssText = v; // CSSOM, allowed under strict CSP
    else n.setAttribute(k, v);
  }
  if (parent) parent.appendChild(n);
  return n;
};

const bez = (p0, p1, p2, t) => {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
    tx: 2 * u * (p1.x - p0.x) + 2 * t * (p2.x - p1.x),
    ty: 2 * u * (p1.y - p0.y) + 2 * t * (p2.y - p1.y),
  };
};

const leafPath = (L, W) => `M0 0 C${L * 0.28} ${-W} ${L * 0.72} ${-W * 0.9} ${L} 0 C${L * 0.72} ${W * 0.9} ${L * 0.28} ${W} 0 0Z`;
const tipPath = (L, W) => `M${L * 0.62} ${-W * 0.78} C${L * 0.8} ${-W * 0.6} ${L * 0.93} ${-W * 0.25} ${L} 0 C${L * 0.93} ${W * 0.25} ${L * 0.8} ${W * 0.6} ${L * 0.62} ${W * 0.78} C${L * 0.68} ${W * 0.3} ${L * 0.68} ${-W * 0.3} ${L * 0.62} ${-W * 0.78}Z`;

export function renderPlant(svg, result, { selected = null, onSelect } = {}) {
  const stage = result.stage.key;
  const look = LOOK[stage];
  svg.replaceChildren();
  svg.dataset.stage = stage;

  const defs = el('defs', {}, svg);
  const glaze = el('linearGradient', { id: 'glaze', x1: 0, y1: 0, x2: 1, y2: 0 }, defs);
  el('stop', { offset: '0', 'stop-color': '#7F9884' }, glaze);
  el('stop', { offset: '0.38', 'stop-color': '#A9BDA9' }, glaze);
  el('stop', { offset: '0.62', 'stop-color': '#98AE99' }, glaze);
  el('stop', { offset: '1', 'stop-color': '#728B77' }, glaze);
  const pat = el('pattern', { id: 'lab-hatch', width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
  el('rect', { width: 4, height: 4, fill: '#D8E6DA' }, pat);
  el('line', { x1: 0, y1: 0, x2: 0, y2: 4, stroke: C.leaf, 'stroke-width': 1.4 }, pat);

  // ground shadow
  el('ellipse', { cx: 210, cy: 502, rx: 104, ry: 8, fill: '#1B2A22', opacity: 0.08 }, svg);

  const plant = el('g', { class: 'plant-body' }, svg);
  const sway = el('g', { class: stage === 'blooming' ? 'sway' : '' }, plant);

  // stems
  const stems = STEMS[stage].map(([c, e]) => ({ p0: BASE, p1: { x: c[0], y: c[1] }, p2: { x: e[0], y: e[1] } }));
  const stemG = el('g', { class: 'stems' }, sway);
  stems.forEach((s, si) => {
    el('path', {
      d: `M${s.p0.x} ${s.p0.y} Q${s.p1.x} ${s.p1.y} ${s.p2.x} ${s.p2.y}`,
      fill: 'none', stroke: look.stroke, 'stroke-width': si === 1 ? 4.2 : 3.4, 'stroke-linecap': 'round',
    }, stemG);
  });

  // nodes
  const nodesG = el('g', { class: 'nodes' }, sway);
  const tipActive = [false, false, false];
  result.days.forEach((d) => {
    const si = d.index % 3;
    const k = Math.floor(d.index / 3);
    const t = 0.16 + k * 0.083;
    const s = stems[si];
    const p = bez(s.p0, s.p1, s.p2, t);
    const ang = Math.atan2(p.ty, p.tx) * 180 / Math.PI;
    const side = (k + si) % 2 === 0 ? 1 : -1;
    const leafAng = ang + side * look.spread;
    if (k >= 8 && d.active) tipActive[si] = true;

    const g = el('g', {
      class: `node state-${d.state}${selected === d.index ? ' is-selected' : ''}`,
      transform: `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`,
      'data-index': d.index,
      style: `--delay:${(d.index * 18)}ms`,
    }, nodesG);
    el('title', {}, g).textContent = `Day ${d.dayNumber} · ${d.date} · ${labelFor(d)}`;

    const scale = look.size * (0.82 + 0.18 * (1 - k / 10));
    const L = 26 * scale, W = 8.5 * scale * look.curl;
    const leafG = el('g', { class: 'leaf', transform: `rotate(${leafAng.toFixed(1)})` }, g);

    switch (d.state) {
      case 'active': {
        const fill = look.leaf[d.index % 2];
        el('path', { d: leafPath(L, W), fill }, leafG);
        el('path', { d: `M1 0 L${L * 0.86} 0`, stroke: '#FCFBF8', 'stroke-opacity': 0.35, 'stroke-width': 0.8 }, leafG);
        if (stage === 'sprout' && d.index % 3 === 0) el('path', { d: tipPath(L, W), fill: '#C8B45A' }, leafG);
        if (stage === 'wilted') el('path', { d: tipPath(L, W), fill: '#9C8A55', opacity: 0.8 }, leafG);
        break;
      }
      case 'burst': {
        const L2 = L * 1.3, W2 = W * 1.3;
        el('path', { d: leafPath(L2, W2), fill: look.leaf[0] }, leafG);
        el('path', { d: tipPath(L2, W2), fill: C.ochre }, leafG);
        el('path', { d: `M1 0 L${L2 * 0.86} 0`, stroke: '#FCFBF8', 'stroke-opacity': 0.35, 'stroke-width': 0.8 }, leafG);
        // small ▲ cap marker at the node
        el('path', { d: 'M0 -4.2 L3.8 2.6 L-3.8 2.6Z', fill: C.ochre, stroke: C.paper, 'stroke-width': 1, transform: 'translate(0 0)' }, g);
        break;
      }
      case 'lab': {
        el('path', { d: leafPath(L, W), fill: 'url(#lab-hatch)', stroke: C.leaf, 'stroke-width': 1.2, 'stroke-dasharray': '2.5 1.8' }, leafG);
        el('rect', { x: -3.4, y: -3.4, width: 6.8, height: 6.8, fill: C.ink, stroke: C.paper, 'stroke-width': 1, transform: 'rotate(45)' }, g);
        break;
      }
      case 'gap': {
        // dry rust scar across the stem
        const n = ang + 90;
        el('path', { d: 'M-6 0 L6 0', stroke: C.rust, 'stroke-width': 2.6, 'stroke-linecap': 'round', transform: `rotate(${n.toFixed(1)})` }, g);
        el('path', { d: 'M-2.6 -2.6 L2.6 2.6 M2.6 -2.6 L-2.6 2.6', stroke: C.rust, 'stroke-width': 1.3, transform: `translate(${(side * 9).toFixed(1)} 0)` }, g);
        break;
      }
      case 'pending':
        el('circle', { r: 4.6, fill: C.paper, stroke: C.moss, 'stroke-width': 1.2, 'stroke-dasharray': '2 2' }, g);
        break;
      default:
        el('circle', { r: 2.2, fill: look.stroke, opacity: 0.7 }, g);
    }
    el('circle', { class: 'sel-ring', r: 14, fill: 'none' }, g);
    el('circle', { class: 'hit', r: 13, fill: 'transparent' }, g);
    if (onSelect) g.addEventListener('click', () => onSelect(d.index));
  });

  // stem tips: blossoms (blooming), buds (healthy)
  const tipsG = el('g', { class: 'tips' }, sway);
  stems.forEach((s, si) => {
    const tip = bez(s.p0, s.p1, s.p2, 1);
    if (stage === 'blooming') {
      blossom(tipsG, tip.x, tip.y - 3, 1);
      const mid = bez(s.p0, s.p1, s.p2, 0.78);
      if (tipActive[si]) blossom(tipsG, mid.x + (si - 1) * 14 + (si === 1 ? 14 : 0), mid.y - 2, 0.7);
    } else if (stage === 'healthy') {
      const a = Math.atan2(tip.ty, tip.tx) * 180 / Math.PI;
      const b = el('g', { transform: `translate(${tip.x} ${tip.y}) rotate(${a + 90})` }, tipsG);
      el('ellipse', { cx: 0, cy: -5, rx: 3.6, ry: 6, fill: '#3F8060' }, b);
      el('path', { d: 'M-2 -9 Q0 -13 2 -9', fill: C.cream, stroke: C.cream }, b);
    } else {
      el('circle', { cx: tip.x, cy: tip.y, r: 2.4, fill: look.stroke }, tipsG);
    }
  });

  // soil
  const soil = el('g', { class: 'soil' }, svg);
  el('ellipse', { cx: 210, cy: 405, rx: 84, ry: 10, fill: look.soil }, soil);
  if (stage === 'wilted') {
    el('path', { d: 'M150 404 l10 2 l6 -3 l9 3 M232 403 l8 3 l7 -2 l9 2 M190 409 l6 -2 l8 2', fill: 'none', stroke: '#7E6A50', 'stroke-width': 1.1 }, soil);
  }
  if (stage === 'sprout') {
    el('path', { d: 'M160 405 l8 2 l6 -2 M240 404 l7 2', fill: 'none', stroke: '#6D5A44', 'stroke-width': 1 }, soil);
  }
  if (stage === 'healthy' || stage === 'blooming') {
    for (const [x, y] of [[166, 403], [244, 404], [196, 408]]) el('ellipse', { cx: x, cy: y, rx: 3, ry: 1.2, fill: '#FCFBF8', opacity: 0.12 }, soil);
  }
  if (stage === 'blooming') {
    for (const [x, y, r] of [[150, 404, 7], [163, 407, 5], [262, 405, 6], [272, 403, 4.5], [228, 409, 4]]) {
      el('ellipse', { cx: x, cy: y, rx: r, ry: r * 0.55, fill: '#5E8A4E' }, soil);
      el('ellipse', { cx: x - 1, cy: y - 1, rx: r * 0.6, ry: r * 0.3, fill: '#7FA266' }, soil);
    }
  }

  // pot
  const pot = el('g', { class: 'pot' }, svg);
  el('path', { d: 'M128 414 L292 414 L272 500 Q210 506 148 500 Z', fill: 'url(#glaze)' }, pot);
  el('path', { d: 'M140 420 C150 446 146 462 150 482', stroke: '#FCFBF8', 'stroke-opacity': 0.28, 'stroke-width': 5, fill: 'none', 'stroke-linecap': 'round' }, pot);
  el('path', { d: 'M135 420 Q175 432 210 428 Q250 433 285 420 L284 425 Q250 440 210 436 Q172 440 136 426Z', fill: '#6C8571', opacity: 0.45 }, pot);
  el('rect', { x: 118, y: 396, width: 184, height: 20, rx: 6, fill: '#7A9580' }, pot);
  el('rect', { x: 118, y: 396, width: 184, height: 6, rx: 3, fill: '#B3C5B1', opacity: 0.55 }, pot);
  const label = `${result.score}/30`;
  el('text', { x: 210, y: 474, 'text-anchor': 'middle', class: 'engrave engrave-light' }, pot).textContent = label;
  el('text', { x: 210, y: 473, 'text-anchor': 'middle', class: 'engrave' }, pot).textContent = label;

  // drifting ochre leaf for wilted
  if (stage === 'wilted') {
    const drift = el('g', { class: 'drift' }, svg);
    const inner = el('g', { transform: 'translate(318 250) rotate(30)' }, drift);
    el('path', { d: leafPath(20, 6.5), fill: C.ochre, opacity: 0.9 }, inner);
  }

  svg.setAttribute('aria-label',
    `Potted herb at the ${result.stage.name} stage, engraved ${label}. ` +
    `${result.activePts} leaves for active days, ${result.cappedDays.length} capped burst, ` +
    `${result.labMarked} private-lab markers, ${result.days.filter((d) => d.state === 'gap').length} gap scars.`);
}

function blossom(parent, x, y, s) {
  const g = el('g', { transform: `translate(${x} ${y}) scale(${s})`, class: 'blossom' }, parent);
  for (let i = 0; i < 5; i++) {
    el('ellipse', { cx: 0, cy: -6.5, rx: 4.2, ry: 6.5, fill: C.cream, stroke: '#D9CFB3', 'stroke-width': 0.6, transform: `rotate(${i * 72})` }, g);
  }
  el('circle', { r: 3, fill: C.ochre }, g);
}

export function labelFor(d) {
  switch (d.state) {
    case 'burst': return `${d.count} contributions · capped, +1`;
    case 'lab': return `private lab · +1`;
    case 'gap': return `missed · −2`;
    case 'pending': return `today, open · 0`;
    case 'rest': return `rest · 0`;
    default: return `${d.count} contribution${d.count === 1 ? '' : 's'}${d.lab ? ' + lab' : ''} · +1`;
  }
}
