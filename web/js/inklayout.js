// Finds the parts of a handwritten page that are not plain text, on this device, with simple geometry (no AI):
// ruled tables (drawn grid lines), checkboxes (small closed squares, ticked or not) and drawings (large sketches).
// WOW.inkLayout.analyse(strokes) returns blocks in reading order; WOW.inkLayout.read(strokes, readFn) turns them
// into text, reading each table cell on its own, and writes tables as Markdown.
// Strokes are [{points:[{x,y,t}]}] in page pixels.
(function (WOW) {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function box(pts) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) { if (p.x < x0) x0 = p.x; if (p.y < y0) y0 = p.y; if (p.x > x1) x1 = p.x; if (p.y > y1) y1 = p.y; }
    return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
  }
  const pathLen = (pts) => pts.reduce((a, p, i) => (i ? a + dist(pts[i - 1], p) : 0), 0);
  // Ramer–Douglas–Peucker: corner points of a stroke.
  function simplify(pts, eps) {
    if (pts.length < 3) return pts.slice();
    const a = pts[0], b = pts[pts.length - 1], L = dist(a, b) || 1;
    let idx = 0, max = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = Math.abs((b.x - a.x) * (a.y - pts[i].y) - (a.x - pts[i].x) * (b.y - a.y)) / L;
      if (d > max) { max = d; idx = i; }
    }
    if (max <= eps) return [a, b];
    return simplify(pts.slice(0, idx + 1), eps).slice(0, -1).concat(simplify(pts.slice(idx), eps));
  }
  const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
  // Merge values closer than tol into one (their mean).
  function cluster(vals, tol) {
    const s = vals.slice().sort((a, b) => a - b), out = [];
    for (const v of s) { const g = out[out.length - 1]; if (g && v - g.v[g.v.length - 1] <= tol) g.v.push(v); else out.push({ v: [v] }); }
    return out.map((g) => g.v.reduce((a, b) => a + b, 0) / g.v.length);
  }

  function analyse(strokesIn) {
    const strokes = strokesIn.filter((s) => s.points && s.points.length > 1).map((s, i) => ({ s, i, b: box(s.points), len: pathLen(s.points) }));
    if (!strokes.length) return { blocks: [], found: {} };
    // Typical letter size: median height of the smaller strokes.
    const small = strokes.filter((k) => Math.max(k.b.w, k.b.h) < 120).map((k) => Math.max(k.b.h, 8));
    const xh = Math.max(14, median(small.length ? small : strokes.map((k) => Math.min(k.b.h, 60))));
    const minRule = Math.max(60, xh * 2.6);

    // 1. Rules: strokes made only of long, straight, level or upright segments (a one-stroke box counts too).
    const H = [], V = [], ruleIds = new Set();
    for (const k of strokes) {
      const seg = simplify(k.s.points, Math.max(3, xh * 0.18));
      const parts = [];
      let ok = seg.length >= 2;
      for (let i = 1; i < seg.length && ok; i++) {
        const a = seg[i - 1], b = seg[i], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
        if (L < xh * 0.6) continue; // tiny wobble at a corner
        const ang = Math.abs(Math.atan2(dy, dx) * 180 / Math.PI), level = ang < 12 || ang > 168, upright = Math.abs(ang - 90) < 12;
        if (L < minRule * (parts.length ? 0.55 : 1) || !(level || upright)) { ok = false; break; }
        parts.push(level ? { o: "h", y: (a.y + b.y) / 2, a: Math.min(a.x, b.x), b: Math.max(a.x, b.x) } : { o: "v", x: (a.x + b.x) / 2, a: Math.min(a.y, b.y), b: Math.max(a.y, b.y) });
      }
      if (ok && parts.length) { ruleIds.add(k.i); parts.forEach((p) => (p.o === "h" ? H : V).push({ ...p, id: k.i })); }
    }

    // 2. Tables: groups of crossing rules with at least 2 level and 1 upright line (or 1 level and 2 upright).
    const tol = Math.max(14, xh * 0.8), lines = H.map((l) => ({ ...l })).concat(V.map((l) => ({ ...l })));
    const cross = (h, v) => v.x >= h.a - tol && v.x <= h.b + tol && h.y >= v.a - tol && h.y <= v.b + tol;
    const parent = lines.map((_, i) => i), find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    lines.forEach((l, i) => lines.forEach((m, j) => { if (j > i && l.o !== m.o && cross(l.o === "h" ? l : m, l.o === "h" ? m : l)) parent[find(i)] = find(j); }));
    const groups = {};
    lines.forEach((l, i) => (groups[find(i)] = groups[find(i)] || []).push(l));
    const tables = [];
    for (const g of Object.values(groups)) {
      const hs = g.filter((l) => l.o === "h"), vs = g.filter((l) => l.o === "v");
      if (!(hs.length >= 2 && vs.length >= 1) && !(hs.length >= 1 && vs.length >= 2)) continue;
      const x0 = Math.min(...hs.map((l) => l.a), ...vs.map((l) => l.x)), x1 = Math.max(...hs.map((l) => l.b), ...vs.map((l) => l.x));
      const y0 = Math.min(...vs.map((l) => l.a), ...hs.map((l) => l.y)), y1 = Math.max(...vs.map((l) => l.b), ...hs.map((l) => l.y));
      const ys = cluster(hs.map((l) => l.y).concat([y0, y1]), tol), xs = cluster(vs.map((l) => l.x).concat([x0, x1]), tol);
      if (ys.length < 2 || xs.length < 2 || (ys.length - 1) * (xs.length - 1) < 2) continue;
      tables.push({ x0, y0, x1, y1, xs, ys, ids: new Set(g.map((l) => l.id)), cells: Array.from({ length: ys.length - 1 }, () => Array.from({ length: xs.length - 1 }, () => [])) });
    }
    // Rule strokes that are not part of a table are just underlines or dividers: keep them out of the reading.
    const tableRule = new Set(tables.flatMap((t) => [...t.ids]));

    // 3. Checkboxes: small closed, squarish shapes; a mark inside ticks them.
    const boxes = [];
    for (const k of strokes) {
      if (ruleIds.has(k.i)) continue;
      const { w, h } = k.b, size = Math.max(w, h), pts = k.s.points;
      const closed = dist(pts[0], pts[pts.length - 1]) < size * 0.35, square = w > 0 && h > 0 && w / h > 0.6 && w / h < 1.6;
      const corners = simplify(pts, Math.max(2, size * 0.08)).length;
      if (closed && square && size >= xh * 0.6 && size <= xh * 2.6 && corners >= 4 && corners <= 7 && k.len > size * 3.2) boxes.push({ k, b: k.b, on: false });
    }
    const boxIds = new Set(boxes.map((x) => x.k.i));

    // 4. Drawings: large shapes that are neither rules nor writing.
    const drawIds = new Set();
    for (const k of strokes) {
      if (ruleIds.has(k.i) || boxIds.has(k.i)) continue;
      if (k.b.w > xh * 7 && k.b.h > xh * 4 && !tables.some((t) => k.b.cx > t.x0 && k.b.cx < t.x1 && k.b.cy > t.y0 && k.b.cy < t.y1)) drawIds.add(k.i);
    }
    // Strokes that touch a drawing's box belong to it (labels and small details are kept with the picture).
    const drawings = [];
    for (const id of drawIds) {
      const b = strokes.find((k) => k.i === id).b;
      const d = drawings.find((x) => !(b.x0 > x.x1 + tol || b.x1 < x.x0 - tol || b.y0 > x.y1 + tol || b.y1 < x.y0 - tol));
      if (d) { d.x0 = Math.min(d.x0, b.x0); d.y0 = Math.min(d.y0, b.y0); d.x1 = Math.max(d.x1, b.x1); d.y1 = Math.max(d.y1, b.y1); d.ids.add(id); }
      else drawings.push({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, ids: new Set([id]) });
    }

    // 5. Everything else is writing: into table cells, inside a checkbox (a tick), inside a drawing, or a text line.
    const text = [];
    for (const k of strokes) {
      if (ruleIds.has(k.i) || boxIds.has(k.i) || drawIds.has(k.i)) continue;
      const { cx, cy } = k.b;
      const t = tables.find((t) => cx > t.x0 && cx < t.x1 && cy > t.y0 && cy < t.y1);
      if (t) {
        const r = t.ys.findIndex((y, i) => i < t.ys.length - 1 && cy >= y && cy < t.ys[i + 1]), c = t.xs.findIndex((x, i) => i < t.xs.length - 1 && cx >= x && cx < t.xs[i + 1]);
        if (r >= 0 && c >= 0) { t.cells[r][c].push(k.s); continue; }
      }
      const bx = boxes.find((x) => cx > x.b.x0 - 4 && cx < x.b.x1 + 4 && cy > x.b.y0 - xh * 0.6 && cy < x.b.y1 + 4 && k.b.w < x.b.w * 2.2);
      if (bx) { bx.on = true; continue; }
      const d = drawings.find((d) => cx > d.x0 && cx < d.x1 && cy > d.y0 && cy < d.y1);
      if (d) { d.ids.add(k.i); continue; }
      text.push(k);
    }

    // 6. Text lines (by vertical overlap), each starting with its checkbox if it has one.
    const lineList = [];
    for (const k of text.slice().sort((a, b) => a.b.cy - b.b.cy)) {
      const l = lineList.find((l) => Math.abs(l.cy - k.b.cy) < Math.max(xh * 0.7, Math.min(l.h, k.b.h) * 0.5));
      if (l) { l.ks.push(k); l.y0 = Math.min(l.y0, k.b.y0); l.y1 = Math.max(l.y1, k.b.y1); l.x0 = Math.min(l.x0, k.b.x0); l.cy = (l.y0 + l.y1) / 2; l.h = l.y1 - l.y0; }
      else lineList.push({ ks: [k], y0: k.b.y0, y1: k.b.y1, x0: k.b.x0, cy: k.b.cy, h: k.b.h });
    }
    const blocks = [];
    for (const b of boxes) {
      const l = lineList.find((l) => b.b.cy > l.y0 - xh * 0.5 && b.b.cy < l.y1 + xh * 0.5 && b.b.x1 <= l.x0 + xh);
      if (l && !l.box) l.box = b; else blocks.push({ kind: "check", on: b.on, y: b.b.cy, strokes: [] });
    }
    lineList.forEach((l) => blocks.push({ kind: l.box ? "check" : "text", on: l.box ? l.box.on : false, y: l.box ? Math.min(l.cy, l.box.b.cy) : l.cy, strokes: l.ks.sort((a, b) => a.b.x0 - b.b.x0).map((k) => k.s) }));
    tables.forEach((t) => blocks.push({ kind: "table", y: t.y0, rows: t.cells }));
    drawings.forEach((d) => blocks.push({ kind: "drawing", y: d.y0, box: { x: d.x0, y: d.y0, w: d.x1 - d.x0, h: d.y1 - d.y0 } }));
    blocks.sort((a, b) => a.y - b.y);
    // Neighbouring plain text lines are read together, as before, so paragraphs keep their context.
    const merged = [];
    for (const b of blocks) { const p = merged[merged.length - 1]; if (b.kind === "text" && p && p.kind === "text") p.strokes = p.strokes.concat(b.strokes); else merged.push(b); }
    const found = { tables: tables.length, checkboxes: boxes.length, drawings: drawings.length };
    return { blocks: merged, found, special: !!(tables.length || boxes.length || drawings.length) };
  }

  // readFn(strokes) -> Promise<string>. Returns Markdown: text, "- [ ] " / "- [x] " items, tables and "[drawing]" lines.
  async function read(strokes, readFn) {
    const { blocks, found, special } = analyse(strokes);
    if (!special) return { text: (await readFn(strokes)).trim(), found, special };
    // Read each group in the order it was written, so the recognizer sees the strokes' real timing.
    const order = new Map(strokes.map((s, i) => [s, i])), inOrder = (ss) => ss.slice().sort((a, b) => order.get(a) - order.get(b));
    const rf = readFn;
    readFn = (ss) => rf(inOrder(ss));
    const out = [];
    for (const b of blocks) {
      if (b.kind === "text") out.push((await readFn(b.strokes)).trim());
      else if (b.kind === "check") out.push(`- [${b.on ? "x" : " "}] ` + (b.strokes.length ? (await readFn(b.strokes)).trim() : ""));
      else if (b.kind === "drawing") out.push("[drawing]");
      else if (b.kind === "table") {
        const rows = [];
        for (const r of b.rows) { const row = []; for (const c of r) row.push(c.length ? (await readFn(c)).replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim() : ""); rows.push(row); }
        const md = rows.map((r) => "| " + r.join(" | ") + " |");
        md.splice(1, 0, "|" + rows[0].map(() => "---").join("|") + "|");
        out.push((out.length ? "\n" : "") + md.join("\n") + "\n");
      }
    }
    return { text: out.filter((x) => x !== "").join("\n").replace(/\n{3,}/g, "\n\n").trim(), found, special };
  }
  function describe(found) {
    const w = [];
    const n = (c, one, many) => c && w.push(c + " " + (c > 1 ? many : one));
    n(found.tables, "table", "tables"); n(found.checkboxes, "checkbox", "checkboxes"); n(found.drawings, "drawing", "drawings");
    return w.length > 1 ? w.slice(0, -1).join(", ") + " and " + w[w.length - 1] : w[0] || "";
  }
  WOW.inkLayout = { analyse, read, describe };
})(window.WOW);
