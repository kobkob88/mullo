import { textDir } from './dom.js';
import { formatClock } from '../core/dates.js';
import { oneUnit, sameName } from '../domain/visual.js';

export const WIDTH = 1080;
export const SCALE = 2;
const PAD = 56;
const GAP = 16;
export const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans Hebrew", "Noto Sans", sans-serif';
const C = {
  page: '#ffffff', plum: '#3a1424', wash: '#fbe8ee', accent: '#9e3659', text: '#12181e', muted: '#5b6875',
  warm: '#fff6d6', rule: '#e4a9bb', soft: '#f4a3b6', pale: '#f7d5de', track: '#5a2a3e', person: '#eef1f4',
  parts: ['#f4a3b6', '#c75a80', '#ffd9a8'], white: '#ffffff',
};
const font = (size, weight = 400) => `${weight} ${size}px ${FONT}`;

export function wrap(text, f, max, measure) {
  const out = [];
  let line = '';
  for (const word of String(text ?? '').split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (measure(next, f) <= max) { line = next; continue; }
    if (line) out.push(line);
    line = '';
    let piece = '';
    for (const ch of word) {
      if (measure(piece + ch, f) > max && piece) { out.push(piece); piece = ''; }
      piece += ch;
    }
    line = piece;
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

export function shareLayout(visual, meta, measure) {
  const rtl = textDir(visual.headline ?? visual.blocks[0]?.title ?? meta.title) === 'rtl';
  const ops = [];
  const text = (t, x, y, f, color, align = 'start') => ops.push({ t: 'text', text: String(t), x, y, font: f, color, align });
  const rect = (x, y, w, h, o = {}) => ops.push({ t: 'rect', x, y, w, h, r: 12, ...o });
  const lines = (t, x, y, f, size, color, max, align = 'start') => {
    const ls = wrap(t, f, max, measure);
    ls.forEach((l, i) => text(l, x, y + i * size * 1.35, f, color, align));
    return ls.length * size * 1.35;
  };
  const inner = WIDTH - 2 * PAD;
  let y = 0;

  const headStart = y;
  y += PAD;
  const iso = (t) => (rtl && textDir(t) === 'ltr' ? `⁦${t}⁩` : t);
  if (meta.when) { text(iso(meta.when), PAD, y + 22, font(22, 500), C.soft); y += 40; }
  y += lines(meta.title, PAD, y + 44, font(44, 800), 44, C.white, inner);
  if (visual.headline) { y += 12; y += lines(visual.headline, PAD, y + 26, font(26), 26, C.pale, inner); }
  y += PAD - 8;
  ops.unshift({ t: 'rect', x: 0, y: headStart, w: WIDTH, h: y - headStart, r: 0, fill: C.plum });
  y += 40;

  const timeAt = (ms) => (Number.isFinite(ms) ? formatClock(ms) : null);
  const blockHead = (b, color = C.plum, x = PAD, w = inner) => {
    const t = timeAt(b.at_ms);
    if (t) text(t, x + w, y + 28, font(20, 500), color === C.plum ? C.muted : C.soft, 'end');
    y += lines(b.title, x, y + 30, font(30, 800), 30, color, w - (t ? 90 : 0)) + 14;
  };
  const grid = (items, draw, cols = items.length === 1 ? 1 : 2) => {
    const w = (inner - (cols - 1) * GAP) / cols;
    for (let i = 0; i < items.length; i += cols) {
      const row = items.slice(i, i + cols);
      const wide = row.length < cols;
      const hs = row.map((it) => draw(it, PAD, y, wide ? inner : w, true));
      const h = Math.max(...hs);
      row.forEach((it, k) => draw(it, PAD + k * (w + GAP), y, wide ? inner : w, false, h));
      y += h + GAP;
    }
    y -= GAP;
  };

  const DRAW = {
    items(b) {
      blockHead(b);
      const most = new Map();
      for (const c of b.cards.filter((x) => oneUnit(x.rows))) for (const r of c.rows) most.set(sameName(r.unit), Math.max(most.get(sameName(r.unit)) ?? 1, r.qty));
      grid(b.cards, (c, x, top, w, dry, h) => {
        const keep = ops.length;
        const p = 20;
        let yy = top + p;
        if (!dry) rect(x, top, w, h, { fill: C.wash, r: 18 });
        const t = timeAt(c.at_ms);
        if (t) text(t, x + w - p, yy + 22, font(18, 500), C.accent, 'end');
        yy += lines(c.title, x + p, yy + 24, font(24, 800), 24, C.plum, w - 2 * p - (t ? 80 : 0));
        if (c.sub) yy += 4 + lines(c.sub, x + p, yy + 24, font(19), 19, C.text, w - 2 * p);
        yy += 10;
        if (!dry) ops.push({ t: 'line', x: x + p, y: yy, w: w - 2 * p, color: C.rule, dash: true });
        yy += 14;
        const bars = oneUnit(c.rows);
        for (const r of c.rows) {
          const q = `${r.qty.toLocaleString()}${r.unit ? ` ${r.unit}` : ''}`;
          const qw = measure(q, font(20, 700));
          text(q, x + w - p, yy + 22, font(20, 700), C.text, 'end');
          yy += lines(r.label, x + p, yy + 22, font(20), 20, C.text, w - 2 * p - qw - 12);
          if (bars) {
            if (!dry) {
              rect(x + p, yy + 4, w - 2 * p, 8, { fill: '#f1d3dc', r: 4 });
              rect(x + p, yy + 4, Math.max(6, (w - 2 * p) * (r.qty / (most.get(sameName(r.unit)) ?? 1))), 8, { fill: C.accent, r: 4 });
            }
            yy += 16;
          }
          yy += 8;
        }
        if (c.total) yy += 4 + lines(c.total, x + p, yy + 20, font(19, 600), 19, C.text, w - 2 * p);
        if (dry) ops.length = keep;
        return yy - top + p;
      });
    },
    bar(b) {
      const top = y;
      const keep = ops.length;
      const p = 24;
      y += p;
      const x = PAD + p;
      const w = inner - 2 * p;
      blockHead(b, C.white, x, w);
      rect(x, y, w, 32, { fill: C.track, r: 16 });
      let at = 0;
      b.segments.forEach((s, i) => { rect(x + at, y, w * s.pct / 100, 32, { fill: C.parts[i % 3], r: 0 }); at += w * s.pct / 100; });
      y += 48;
      for (const [i, s] of b.segments.entries()) {
        ops.push({ t: 'dot', x: x + 7, y: y + 13, r: 7, fill: C.parts[i % 3] });
        y += lines(`${s.label} · ${s.pct}%`, x + 22, y + 20, font(20), 20, C.soft, w - 22) + 4;
      }
      if (b.text) y += 6 + lines(b.text, x, y + 22, font(22), 22, C.white, w);
      y += p;
      ops.splice(keep, 0, { t: 'rect', x: PAD, y: top, w: inner, h: y - top, r: 22, fill: C.plum });
    },
    steps(b) {
      blockHead(b);
      b.steps.forEach((s, i) => {
        if (i) { text('↓', WIDTH / 2, y + 24, font(24), C.accent, 'center'); y += 32; }
        const p = 18;
        const dw = s.detail ? Math.min(measure(s.detail, font(19)), inner / 3) : 0;
        const keep = ops.length;
        const h = lines(s.label, PAD + p, y + p + 22, font(22, 700), 22, C.text, inner - 2 * p - dw - 12) + 2 * p;
        if (s.detail) lines(s.detail, PAD + inner - p, y + p + 22, font(19), 19, C.accent, inner / 3, 'end');
        ops.splice(keep, 0, { t: 'rect', x: PAD, y, w: inner, h, r: 16, stroke: C.accent, line: 2 });
        y += h;
      });
      if (b.note) { y += 10; y += lines(b.note, PAD, y + 20, font(19), 19, C.muted, inner); }
    },
    people(b) {
      blockHead(b);
      grid(b.people, (person, x, top, w, dry, h) => {
        const keep = ops.length;
        let yy = top + 18;
        if (!dry) rect(x, top, w, h, { fill: C.person, r: 18 });
        ops.push({ t: 'dot', x: x + w / 2, y: yy + 28, r: 28, fill: C.plum });
        text([...person.name][0] ?? '', x + w / 2, yy + 38, font(26, 800), C.white, 'center');
        yy += 66;
        yy += lines(person.name, x + w / 2, yy + 22, font(22, 800), 22, C.text, w - 32, 'center') + 4;
        for (const j of person.jobs) yy += lines(j, x + w / 2, yy + 20, font(19), 19, C.text, w - 32, 'center') + 2;
        if (dry) ops.length = keep;
        return yy - top + 16;
      });
    },
    numbers(b) {
      blockHead(b);
      grid(b.items, (n, x, top, w, dry, h) => {
        const keep = ops.length;
        let yy = top + 18;
        if (!dry) rect(x, top, w, h, { fill: C.warm, r: 18 });
        yy += lines(/\d/.test(n.value) && rtl ? `⁦${n.value}⁩` : n.value, x + 20, yy + 46, font(48, 800), 48, C.plum, w - 40);
        yy += lines(n.label, x + 20, yy + 22, font(20), 20, C.text, w - 40);
        if (dry) ops.length = keep;
        return yy - top + 18;
      });
    },
    open(b) {
      blockHead(b);
      for (const o of b.items) {
        const p = 18;
        const t = timeAt(o.at_ms);
        const keep = ops.length;
        if (t) text(t, PAD + inner - p, y + p + 20, font(18, 500), C.accent, 'end');
        const h = lines(o.text, PAD + p, y + p + 22, font(21), 21, C.text, inner - 2 * p - (t ? 90 : 0)) + 2 * p;
        ops.splice(keep, 0, { t: 'rect', x: PAD, y, w: inner, h, r: 16, stroke: C.accent, line: 2, dash: true });
        y += h + 10;
      }
      y -= 10;
    },
  };
  for (const b of visual.blocks) {
    DRAW[b.type]?.(b);
    y += 44;
  }
  text('Made with Mullo · mullo.app', WIDTH / 2, y + 10, font(19, 500), C.muted, 'center');
  y += 10 + PAD;
  return { width: WIDTH, height: Math.ceil(y), rtl, ops };
}

export function paint(layout, canvas) {
  const { width, height, rtl, ops } = layout;
  canvas.width = width * SCALE;
  canvas.height = height * SCALE;
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = C.page;
  ctx.fillRect(0, 0, width, height);
  ctx.direction = rtl ? 'rtl' : 'ltr';
  ctx.textBaseline = 'alphabetic';
  const X = (x, w = 0) => (rtl ? width - x - w : x);
  for (const o of ops) {
    if (o.t === 'rect') {
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(X(o.x, o.w), o.y, o.w, o.h, o.r ?? 0);
      else ctx.rect(X(o.x, o.w), o.y, o.w, o.h);
      if (o.fill) { ctx.fillStyle = o.fill; ctx.fill(); }
      if (o.stroke) { ctx.setLineDash(o.dash ? [8, 6] : []); ctx.lineWidth = o.line ?? 1; ctx.strokeStyle = o.stroke; ctx.stroke(); ctx.setLineDash([]); }
    } else if (o.t === 'line') {
      ctx.beginPath();
      ctx.setLineDash(o.dash ? [8, 6] : []);
      ctx.lineWidth = 2;
      ctx.strokeStyle = o.color;
      ctx.moveTo(X(o.x), o.y);
      ctx.lineTo(X(o.x + o.w), o.y);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (o.t === 'dot') {
      ctx.beginPath();
      ctx.arc(X(o.x), o.y, o.r, 0, Math.PI * 2);
      ctx.fillStyle = o.fill;
      ctx.fill();
    } else if (o.t === 'text') {
      ctx.font = o.font;
      ctx.fillStyle = o.color;
      ctx.textAlign = o.align;
      ctx.fillText(o.text, X(o.x), o.y);
    }
  }
  return canvas;
}

const toBlob = (canvas, type, quality) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made.'))), type, quality));

export async function visualCanvas(visual, meta) {
  await document.fonts?.ready;
  const probe = document.createElement('canvas').getContext('2d');
  const measure = (t, f) => { probe.font = f; return probe.measureText(t).width; };
  return paint(shareLayout(visual, meta, measure), document.createElement('canvas'));
}

export const visualPng = async (visual, meta) => toBlob(await visualCanvas(visual, meta), 'image/png');

const A4 = { w: 595.28, h: 841.89 };
export async function visualPdf(visual, meta) {
  const canvas = await visualCanvas(visual, meta);
  const sliceH = Math.floor(canvas.width * (A4.h / A4.w));
  const pages = [];
  for (let top = 0; top < canvas.height; top += sliceH) {
    const h = Math.min(sliceH, canvas.height - top);
    const page = document.createElement('canvas');
    page.width = canvas.width;
    page.height = h;
    const ctx = page.getContext('2d');
    ctx.fillStyle = C.page;
    ctx.fillRect(0, 0, page.width, h);
    ctx.drawImage(canvas, 0, top, canvas.width, h, 0, 0, canvas.width, h);
    pages.push({ jpeg: new Uint8Array(await (await toBlob(page, 'image/jpeg', 0.92)).arrayBuffer()), w: page.width, h });
  }
  return new Blob([buildPdf(pages)], { type: 'application/pdf' });
}

export function buildPdf(pages) {
  const enc = new TextEncoder();
  const chunks = [];
  const offsets = [];
  let length = 0;
  const put = (part) => { const b = typeof part === 'string' ? enc.encode(part) : part; chunks.push(b); length += b.length; };
  const obj = (n, body) => { offsets[n] = length; put(`${n} 0 obj\n`); body(); put('\nendobj\n'); };
  put('%PDF-1.4\n%\xC7\xEC\x8F\xA2\n');
  const pageIds = pages.map((_, i) => 3 + i * 3);
  obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => put(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`));
  pages.forEach((p, i) => {
    const [pid, cid, iid] = [pageIds[i], pageIds[i] + 1, pageIds[i] + 2];
    const drawH = (p.h / p.w) * A4.w;
    const content = `q ${A4.w.toFixed(2)} 0 0 ${drawH.toFixed(2)} 0 ${(A4.h - drawH).toFixed(2)} cm /Im0 Do Q`;
    obj(pid, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /XObject << /Im0 ${iid} 0 R >> >> /Contents ${cid} 0 R >>`));
    obj(cid, () => { put(`<< /Length ${content.length} >>\nstream\n`); put(content); put('\nendstream'); });
    obj(iid, () => {
      put(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
      put(p.jpeg);
      put('\nendstream');
    });
  });
  const count = 3 + pages.length * 3;
  const xref = length;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n += 1) put(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
