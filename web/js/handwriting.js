// Personal handwriting test and profile.
// Everything runs on this device. The browser's own Handwriting Recognition API reads the test
// lines, and plain word matching learns your fixes (no generative AI). The profile is one entry
// in Labels & Tags (kind "handwriting profile"), so backups carry it to and from the iPad app.
(function (WOW) {
  const { h, store, views: V } = WOW;
  const KIND = "handwriting profile";
  const BASE_LINES = [
    "The quick brown fox jumps over the lazy dog.",
    "Chapter 12: Amara crossed the bridge at 7:45.",
    "a o u v n h r m w e c l t i j f k y g q",
    "1 7 l I 4 9 0 O D 5 S 2 Z 6 b 8 B",
    "Follow up → draft the next scene by Friday.",
  ];
  const NAME_COLS = ["characters", "places", "species", "pets", "cultures", "religions", "languages", "factions", "lineages", "works", "abilities", "gear", "powerSystems"];

  const supported = () => "createHandwritingRecognizer" in navigator;
  const profile = () => store.list("labels").find((l) => l.kind === KIND) || null;
  function saveProfile(patch) {
    const p = profile();
    if (p) store.update("labels", p.id, patch);
    else store.create("labels", { name: "My handwriting", kind: KIND, ...patch });
  }
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const strip = (w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  const isNameWord = (w) => w.length >= 2 && (/^\p{Lu}/u.test(w) || /[^\x00-\x7F]/.test(w));

  // Names from the writer's own world: used as hints so they are read correctly.
  function worldNames() {
    const out = new Set();
    for (const col of NAME_COLS) {
      for (const e of store.list(col)) {
        for (const w of String(store.title(col, e) || "").split(/\s+/)) {
          const s = strip(w);
          if (isNameWord(s)) out.add(s);
        }
        if (out.size > 800) return [...out];
      }
    }
    return [...out];
  }
  const fixPairs = (p = profile()) => (p?.fixes || []).map((f) => f.split(" => ")).filter((f) => f.length === 2 && f[0] && f[1]);
  function knownWords(p = profile()) {
    const s = new Set(worldNames().map((w) => w.toLowerCase()));
    (p?.words || []).forEach((w) => s.add(String(w).toLowerCase()));
    fixPairs(p).forEach(([, to]) => to.split(/\s+/).forEach((w) => s.add(strip(w).toLowerCase())));
    return s;
  }
  // Among the recognizer's alternatives, prefer the one that contains more of your known words.
  function pickBest(cands, known = knownWords()) {
    let best = cands[0] || "", score = -1;
    cands.forEach((c, i) => {
      const n = c.split(/\s+/).filter((w) => known.has(strip(w).toLowerCase())).length;
      if (n > score || (n === score && i === 0)) { best = c; score = n; }
    });
    return best;
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function applyFixes(text, pairs = fixPairs()) {
    let t = text;
    for (const [from, to] of pairs) {
      t = t.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${esc(from)}(?=$|[^\\p{L}\\p{N}])`, "gu"), (m, pre) => pre + to);
    }
    return t;
  }
  // Read strokes [{points:[{x,y,t}]}] with the browser's recognizer; returns its alternatives, best first.
  async function readStrokes(strokes) {
    const ink = strokes.filter((s) => s.points.length > 1);
    if (!ink.length) return [];
    const recognizer = await navigator.createHandwritingRecognizer({ languages: ["en"] });
    try {
      const drawing = recognizer.startDrawing({ recognitionType: "text", inputType: "stylus", alternatives: 4 });
      const t0 = ink[0].points[0].t;
      for (const s of ink) {
        const stroke = new window.HandwritingStroke();
        for (const p of s.points) stroke.addPoint({ x: p.x, y: p.y, t: p.t - t0 });
        drawing.addStroke(stroke);
      }
      const preds = await drawing.getPrediction();
      drawing.clear();
      return (preds || []).map((p) => p.text).filter(Boolean);
    } finally { recognizer.finish(); }
  }
  // Used by Ink Pages: best alternative, then your fixes.
  function finish(cands) {
    const p = profile();
    const raw = pickBest(cands, knownWords(p));
    return applyFixes(raw, fixPairs(p));
  }

  // ---- scoring and learning ------------------------------------------------
  function lev(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[b.length];
  }
  const accuracy = (t, r) => { t = norm(t); r = norm(r); return Math.max(0, 1 - lev([...t], [...r]) / Math.max([...t].length, 1)); };
  // Word alignment: pairs of [target word, read word]; either side may be null.
  function align(tw, rw) {
    const n = tw.length, m = rw.length, d = [];
    for (let i = 0; i <= n; i++) { d[i] = [i]; for (let j = 1; j <= m; j++) d[i][j] = i ? 0 : j; }
    for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (tw[i - 1] === rw[j - 1] ? 0 : 1));
    const out = [];
    let i = n, j = m;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (tw[i - 1] === rw[j - 1] ? 0 : 1)) { out.unshift([tw[i - 1], rw[j - 1]]); i--; j--; }
      else if (i > 0 && d[i][j] === d[i - 1][j] + 1) { out.unshift([tw[i - 1], null]); i--; }
      else { out.unshift([null, rw[j - 1]]); j--; }
    }
    return out;
  }
  function charSwaps(t, r, counts) {
    const a = [...t.toLowerCase()], b = [...r.toLowerCase()];
    if (a.length !== b.length) return;
    a.forEach((c, i) => { if (c !== b[i] && /[\p{L}\p{N}]/u.test(c)) counts.set(`${c}→${b[i]}`, (counts.get(`${c}→${b[i]}`) || 0) + 1); });
  }
  // results: [{target, cands}] → misreads, learned fixes and letter swaps.
  function learn(results) {
    const fixes = new Map(), swaps = new Map(), misreads = [];
    for (const { target, cands } of results) {
      const read = cands[0] || "";
      for (const [t, r] of align(norm(target).split(" "), norm(read).split(" ").filter(Boolean))) {
        if (t && t === r) continue;
        misreads.push([t || "(extra)", r || "(missed)"]);
        if (!t || !r) continue;
        const ts = strip(t), rs = strip(r);
        if (!ts || !rs || ts === rs || rs.length < 2) continue;
        fixes.set(rs, ts);
        charSwaps(ts, rs, swaps);
      }
    }
    return { misreads, fixes: [...fixes].map(([a, b]) => `${a} => ${b}`), swaps: [...swaps].sort((a, b) => b[1] - a[1]).slice(0, 8) };
  }
  function testLines() {
    const names = worldNames().slice(0, 4);
    return [...BASE_LINES, names.length >= 2 ? `Names from my world: ${names.join(", ")}.` : "Siobhán and Joaquín met Zoë in Ōsaka."];
  }

  // ---- a small writing pad for one test line --------------------------------
  function linePad() {
    const canvas = h("canvas.hand-pad", { "aria-label": "Write the line here" });
    const ctx = canvas.getContext("2d");
    let strokes = [], cur = null, sawPen = false;
    function resize() {
      const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(r.width * dpr)); canvas.height = Math.max(1, Math.round(r.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); draw();
    }
    function draw() {
      const r = canvas.getBoundingClientRect();
      ctx.clearRect(0, 0, r.width, r.height);
      ctx.strokeStyle = "rgba(128,128,128,.35)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(12, r.height * 0.72); ctx.lineTo(r.width - 12, r.height * 0.72); ctx.stroke();
      ctx.strokeStyle = getComputedStyle(canvas).color; ctx.lineCap = ctx.lineJoin = "round";
      for (const s of strokes) {
        for (let i = 1; i < s.points.length; i++) {
          const a = s.points[i - 1], b = s.points[i];
          ctx.lineWidth = 1.2 + (b.p || 0.5) * 2.4;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }
    }
    const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, p: e.pressure || 0.5, t: Date.now() }; };
    canvas.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "pen") sawPen = true; else if (e.pointerType === "touch" && sawPen) return;
      canvas.setPointerCapture(e.pointerId); cur = { points: [pos(e)] }; strokes.push(cur); e.preventDefault();
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!cur) return;
      for (const v of e.getCoalescedEvents ? e.getCoalescedEvents() : [e]) cur.points.push(pos(v));
      draw(); e.preventDefault();
    });
    const end = () => { cur = null; canvas.dispatchEvent(new Event("inkchange")); };
    canvas.addEventListener("pointerup", end); canvas.addEventListener("pointercancel", end);
    new ResizeObserver(resize).observe(canvas);
    return { el: canvas, strokes: () => strokes, clear: () => { strokes = []; draw(); canvas.dispatchEvent(new Event("inkchange")); } };
  }

  // ---- the page ------------------------------------------------------------
  V.handtest = () => {
    const root = h("div.stack");
    const pct = (x) => `${Math.round(x * 100)}%`;

    function profileCard() {
      const p = profile();
      const pairs = fixPairs(p);
      const from = h("input", { type: "text", placeholder: "When it reads…", style: { maxWidth: "180px" } });
      const to = h("input", { type: "text", placeholder: "…write", style: { maxWidth: "180px" } });
      const names = worldNames();
      return h("div.card",
        h("h2", "Your handwriting profile"),
        p?.testedAt
          ? h("p", `Tested ${WOW.fmtDate ? WOW.fmtDate(p.testedAt) : p.testedAt.slice(0, 10)}: ${p.before}% read right as written, ${p.after}% with your fixes, on ${p.lines} lines.`)
          : h("p.muted", "No test yet. Take the test above, or add fixes by hand."),
        p?.description ? h("p.small.muted", p.description) : null,
        h("h3", `Fixes · ${pairs.length}`),
        h("p.small.muted", "After every Convert to text, these words are swapped for what you meant. Remove any that would change words you really write."),
        pairs.length ? h("div.row", pairs.map(([a, b], i) => h("span.chip", `${a} → ${b}`,
          h("button", { type: "button", "aria-label": `Remove ${a}`, onclick: () => { const f = p.fixes.slice(); f.splice(i, 1); saveProfile({ fixes: f }); render(); } }, "×")))) : null,
        h("div.row", from, to, h("button.ghost.small", { type: "button", onclick: () => {
          const a = from.value.trim(), b = to.value.trim();
          if (!a || !b) { WOW.toast("Fill in both boxes."); return; }
          saveProfile({ fixes: [...(p?.fixes || []).filter((f) => !f.startsWith(a + " => ")), `${a} => ${b}`] }); render();
        } }, "Add fix")),
        h("h3", "Words to expect"),
        h("p.small.muted", `${names.length} names from your world (characters, places, peoples…) are used as hints automatically. Add other words you write often:`),
        h("textarea", { rows: 2, value: (p?.words || []).join(", "), placeholder: "e.g. Ashfall, skyforge, the Veil",
          oninput: WOW.debounce((e) => saveProfile({ words: e.target.value.split(",").map((w) => w.trim()).filter(Boolean) }), 500) }));
    }

    function testCard() {
      if (!supported()) {
        return h("div.card.accent",
          h("h2", "Take the test"),
          h("p", "This browser can't read handwriting by itself, so the test can't run here. Safari on iPad and iPhone doesn't have it yet."),
          h("p", "Take the test in the WOW iPad app, or in Chrome or Edge on a computer or Android. The profile is saved in your library, so Backups & Data → Export carries it here. You can still add fixes by hand above."));
      }
      const lines = testLines(), results = [];
      let i = 0;
      const card = h("div.card.accent");
      const pad = linePad();
      const step = () => {
        const done = results.length;
        card.replaceChildren(
          h("h2", "Take the test"),
          h("p.small.muted", `Line ${i + 1} of ${lines.length}. Copy it in your everyday handwriting, as you would write notes. Your writing is read on this device; nothing is sent anywhere.`),
          h("p.hand-target", lines[i]),
          pad.el,
          h("div.row",
            h("button.ghost.small", { type: "button", onclick: () => pad.clear() }, "Clear"),
            h("span", { style: { flex: 1 } }),
            h("button.ghost.small", { type: "button", onclick: () => { location.hash = "#/handtest"; render(); } }, "Cancel"),
            i < lines.length - 1 ? h("button.gold.small", { type: "button", onclick: () => next(false) }, "Next line") : null,
            h("button" + (i === lines.length - 1 ? ".gold" : ".ghost") + ".small", { type: "button", disabled: done + 1 < 3 || null, onclick: () => next(true) },
              done + 1 < 3 ? "Check (3 lines needed)" : "Check my handwriting")));
      };
      async function next(check) {
        if (!pad.strokes().length) { WOW.toast("Write the line first."); return; }
        try {
          results.push({ target: lines[i], cands: await readStrokes(pad.strokes()) });
        } catch (e) { console.warn(e); WOW.toast("Handwriting recognition isn't available for this language or device."); return; }
        pad.clear();
        if (check || i === lines.length - 1) showResults(); else { i++; step(); }
      }
      function showResults() {
        const { misreads, fixes, swaps } = learn(results);
        const p = profile(), merged = [...new Map([...(p?.fixes || []), ...fixes].map((f) => [f.split(" => ")[0], f])).values()];
        const pairs = merged.map((f) => f.split(" => ")), known = knownWords(p);
        fixes.forEach((f) => known.add(f.split(" => ")[1].toLowerCase()));
        const avg = (fn) => results.reduce((s, r) => s + accuracy(r.target, fn(r)), 0) / results.length;
        const before = avg((r) => r.cands[0] || ""), after = avg((r) => applyFixes(pickBest(r.cands, known), pairs));
        const summary = swaps.length ? `Letters it mixes up in your writing: ${swaps.map(([k, n]) => `${k.replace("→", " read as ")}${n > 1 ? ` (${n}×)` : ""}`).join(", ")}.` : "No letter mix-ups stood out.";
        card.replaceChildren(
          h("h2", "Your results"),
          h("p", "Read right as written: ", h("strong", pct(before)), " · with your fixes: ", h("strong", pct(after))),
          h("p.small.muted", "The second score uses fixes learned from these same lines, so it shows the most they can do. Real notes will land in between."),
          misreads.length ? h("div", h("h3", "Misread"), h("ul", misreads.slice(0, 16).map(([t, r]) => h("li", `${t} → ${r}`)))) : h("p", "Every word was read right."),
          h("p", summary),
          fixes.length ? h("div", h("h3", `New fixes · ${fixes.length}`), h("div.row", fixes.map((f) => h("span.chip", f.replace(" => ", " → "))))) : null,
          h("div.row",
            h("button.gold", { type: "button", onclick: () => {
              saveProfile({ fixes: merged, description: summary, before: Math.round(before * 100), after: Math.round(after * 100), lines: results.length, testedAt: new Date().toISOString() });
              WOW.toast("Profile saved. Convert to text now uses it."); render();
            } }, "Keep profile"),
            h("button.ghost", { type: "button", onclick: () => { WOW.toast("Results discarded."); render(); } }, "Discard")));
      }
      step();
      return card;
    }

    function render() {
      root.replaceChildren(
        h("div.page-head", h("div", h("div.eyebrow", "Write"), h("h1", "Handwriting test"),
          h("p.muted", "Copy six short lines. Your device's own handwriting reader reads them, shows what it gets wrong, and learns fixes for your writing. No AI: it's character recognition plus word matching you can see and edit."))),
        testCard(),
        profileCard());
    }
    render();
    return root;
  };

  WOW.hand = { supported, profile, readStrokes, finish, applyFixes, pickBest, learn, accuracy, worldNames, testLines };
})(window.WOW);
