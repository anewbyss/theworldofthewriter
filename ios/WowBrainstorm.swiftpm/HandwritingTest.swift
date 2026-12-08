import SwiftUI
import PencilKit
import Vision

/// Personal handwriting profile, shared with the web app through backups: one
/// Labels & Tags entry with kind "handwriting profile". Apple's on-device Vision
/// reads the test lines, and plain word matching learns fixes. No generative AI.
enum Handwriting {
    static let kind = "handwriting profile"
    static let baseLines = [
        "The quick brown fox jumps over the lazy dog.",
        "Chapter 12: Amara crossed the bridge at 7:45.",
        "a o u v n h r m w e c l t i j f k y g q",
        "1 7 l I 4 9 0 O D 5 S 2 Z 6 b 8 B",
        "Follow up → draft the next scene by Friday.",
    ]
    static let nameCols = ["characters", "places", "species", "pets", "cultures", "religions", "languages", "factions", "lineages", "works", "abilities", "gear", "powerSystems"]

    static func profile(_ store: Store) -> Entity? {
        store.list("labels").first { $0.string("kind") == kind }
    }

    static func save(_ store: Store, _ patch: [String: JSONValue]) {
        if let p = profile(store) {
            for (k, v) in patch { store.update("labels", p.id, k, v) }
        } else {
            var f = patch
            f["name"] = .string("My handwriting")
            f["kind"] = .string(kind)
            store.create("labels", f)
        }
    }

    static func strip(_ w: String) -> String {
        w.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
    }

    static func isNameWord(_ w: String) -> Bool {
        guard w.count >= 2, let first = w.first else { return false }
        return first.isUppercase || w.unicodeScalars.contains { !$0.isASCII }
    }

    /// Names from the writer's own world, used as hints so they are read correctly.
    static func worldNames(_ store: Store) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for col in nameCols {
            for e in store.list(col) {
                for w in store.title(col, e).split(separator: " ") {
                    let s = strip(String(w))
                    if isNameWord(s) && !seen.contains(s) {
                        seen.insert(s)
                        out.append(s)
                    }
                }
                if out.count > 800 { return out }
            }
        }
        return out
    }

    static func fixPairs(_ p: Entity?) -> [(String, String)] {
        (p?.strings("fixes") ?? []).compactMap { f in
            let parts = f.components(separatedBy: " => ")
            guard parts.count == 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
            return (parts[0], parts[1])
        }
    }

    /// Words to expect: world names, the writer's own list and the targets of their fixes.
    static func vocabulary(_ store: Store, _ p: Entity?) -> [String] {
        var words = worldNames(store) + (p?.strings("words") ?? [])
        for (_, to) in fixPairs(p) { words += to.split(separator: " ").map { strip(String($0)) } }
        var seen = Set<String>()
        return words.filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    /// Among the recognizer's alternatives, prefer the one with more known words.
    static func pickBest(_ cands: [String], _ known: Set<String>) -> String {
        var best = cands.first ?? ""
        var score = -1
        for c in cands {
            let n = c.split(whereSeparator: { $0 == " " || $0 == "\n" }).filter { known.contains(strip(String($0)).lowercased()) }.count
            if n > score { best = c; score = n }
        }
        return best
    }

    static func applyFixes(_ text: String, _ pairs: [(String, String)]) -> String {
        var t = text
        for (from, to) in pairs {
            let pattern = "(^|[^\\p{L}\\p{N}])" + NSRegularExpression.escapedPattern(for: from) + "(?=$|[^\\p{L}\\p{N}])"
            guard let re = try? NSRegularExpression(pattern: pattern, options: [.anchorsMatchLines]) else { continue }
            t = re.stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: "$1" + NSRegularExpression.escapedTemplate(for: to))
        }
        return t
    }

    /// Reads an image with Vision. Returns up to 3 whole-text alternatives, best first.
    static func read(_ cg: CGImage, language: String, customWords: [String]) -> [String] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = [language]
        request.customWords = Array(customWords.prefix(500))
        let handler = VNImageRequestHandler(cgImage: cg, options: [:])
        do { try handler.perform([request]) } catch { return [] }
        let lines = ((request.results as? [VNRecognizedTextObservation]) ?? []).map { $0.topCandidates(3).map { $0.string } }.filter { !$0.isEmpty }
        if lines.isEmpty { return [] }
        return (0..<3).map { k in lines.map { $0.indices.contains(k) ? $0[k] : $0[0] }.joined(separator: "\n") }
            .reduce(into: [String]()) { acc, s in if !acc.contains(s) { acc.append(s) } }
    }

    /// Used by Ink Pages: best alternative, then the writer's fixes.
    static func finish(_ cands: [String], known: Set<String>, pairs: [(String, String)]) -> String {
        applyFixes(pickBest(cands, known), pairs)
    }

    // MARK: Scoring and learning

    static func norm(_ s: String) -> String {
        s.split(whereSeparator: { $0 == " " || $0 == "\n" || $0 == "\t" }).joined(separator: " ")
    }

    static func lev<T: Equatable>(_ a: [T], _ b: [T]) -> Int {
        if a.isEmpty { return b.count }
        if b.isEmpty { return a.count }
        var prev = Array(0...b.count)
        for i in 1...a.count {
            var cur = [i] + Array(repeating: 0, count: b.count)
            for j in 1...b.count {
                cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1))
            }
            prev = cur
        }
        return prev[b.count]
    }

    static func accuracy(_ t: String, _ r: String) -> Double {
        let a = Array(norm(t)), b = Array(norm(r))
        return max(0, 1 - Double(lev(a, b)) / Double(max(a.count, 1)))
    }

    /// Word alignment: pairs of (target word, read word); either may be nil.
    static func align(_ tw: [String], _ rw: [String]) -> [(String?, String?)] {
        let n = tw.count, m = rw.count
        var d = Array(repeating: Array(repeating: 0, count: m + 1), count: n + 1)
        for i in 0...n { d[i][0] = i }
        for j in 0...m { d[0][j] = j }
        if n > 0 && m > 0 {
            for i in 1...n { for j in 1...m {
                d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (tw[i - 1] == rw[j - 1] ? 0 : 1))
            } }
        }
        var out: [(String?, String?)] = []
        var i = n, j = m
        while i > 0 || j > 0 {
            if i > 0 && j > 0 && d[i][j] == d[i - 1][j - 1] + (tw[i - 1] == rw[j - 1] ? 0 : 1) {
                out.insert((tw[i - 1], rw[j - 1]), at: 0); i -= 1; j -= 1
            } else if i > 0 && d[i][j] == d[i - 1][j] + 1 {
                out.insert((tw[i - 1], nil), at: 0); i -= 1
            } else {
                out.insert((nil, rw[j - 1]), at: 0); j -= 1
            }
        }
        return out
    }

    struct Learned {
        var misreads: [(String, String)] = []
        var fixes: [String] = []
        var swaps: [(String, Int)] = []
    }

    static func learn(_ results: [TestResult]) -> Learned {
        var out = Learned()
        var fixes: [String: String] = [:]
        var order: [String] = []
        var swaps: [String: Int] = [:]
        for r in results {
            let read = r.cands.first ?? ""
            let tw = norm(r.target).split(separator: " ").map(String.init)
            let rw = norm(read).split(separator: " ").map(String.init)
            for (t, rd) in align(tw, rw) {
                if let t = t, let rd = rd, t == rd { continue }
                out.misreads.append((t ?? "(extra)", rd ?? "(missed)"))
                guard let t = t, let rd = rd else { continue }
                let ts = strip(t), rs = strip(rd)
                guard !ts.isEmpty, rs.count >= 2, ts != rs else { continue }
                if fixes[rs] == nil { order.append(rs) }
                fixes[rs] = ts
                let a = Array(ts.lowercased()), b = Array(rs.lowercased())
                if a.count == b.count {
                    for k in a.indices where a[k] != b[k] && (a[k].isLetter || a[k].isNumber) {
                        swaps["\(a[k]) read as \(b[k])", default: 0] += 1
                    }
                }
            }
        }
        out.fixes = order.map { "\($0) => \(fixes[$0]!)" }
        out.swaps = swaps.sorted { $0.value > $1.value }.prefix(8).map { ($0.key, $0.value) }
        return out
    }

    static func testLines(_ store: Store) -> [String] {
        let names = Array(worldNames(store).prefix(4))
        return baseLines + [names.count >= 2 ? "Names from my world: \(names.joined(separator: ", "))." : "Siobhán and Joaquín met Zoë in Ōsaka."]
    }

    /// Pencil drawing as black ink on white, cropped to the writing.
    static func image(_ d: PKDrawing) -> CGImage? {
        let b = d.bounds
        if b.isNull || b.isEmpty { return nil }
        let rect = b.insetBy(dx: -24, dy: -24)
        var ink = UIImage()
        UITraitCollection(userInterfaceStyle: .light).performAsCurrent { ink = d.image(from: rect, scale: 2) }
        let renderer = UIGraphicsImageRenderer(size: rect.size)
        let out = renderer.image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: rect.size))
            ink.draw(at: .zero)
        }
        return out.cgImage
    }
}

struct TestResult {
    let target: String
    let cands: [String]
}

/// Copy six lines with Apple Pencil; see what Vision misreads; keep fixes for Convert to text.
struct HandwritingTestView: View {
    @EnvironmentObject var store: Store
    @State private var lines: [String] = []
    @State private var index = 0
    @State private var testing = false
    @State private var drawing = PKDrawing()
    @State private var clearToken = 0
    @State private var results: [TestResult] = []
    @State private var reading = false
    @State private var message: String?
    @State private var outcome: Outcome?
    @State private var fixFrom = ""
    @State private var fixTo = ""
    @State private var wordsText = ""
    @State private var language = "en-US"

    struct Outcome {
        var before: Double
        var after: Double
        var learned: Handwriting.Learned
        var merged: [String]
        var summary: String
    }

    var body: some View {
        Group {
            if testing { testPage } else { overview }
        }
        .navigationTitle("Handwriting test")
        .onAppear { wordsText = (Handwriting.profile(store)?.strings("words") ?? []).joined(separator: ", ") }
    }

    // MARK: Writing the lines

    private var testPage: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Line \(index + 1) of \(lines.count). Copy it in your everyday handwriting. It is read on this iPad; nothing leaves it.")
                .font(.callout).foregroundColor(.secondary)
            Text(lines.indices.contains(index) ? lines[index] : "")
                .font(.system(.title2, design: .serif))
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.wowGold.opacity(0.15))
                .clipShape(RoundedRectangle(cornerRadius: 8))
            ZStack {
                Color.wowPaper
                PencilCanvas(drawing: $drawing, pencilOnly: false, clearToken: clearToken) { _ in }
            }
            .frame(height: 240)
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.secondary.opacity(0.3)))
            if let message = message { Text(message).font(.callout).foregroundColor(.red) }
            HStack {
                Button("Clear") { drawing = PKDrawing(); clearToken += 1 }
                Button("Cancel", role: .cancel) { testing = false; results = [] }
                Spacer()
                if reading { ProgressView() }
                if index < lines.count - 1 {
                    Button("Next line") { next(check: false) }.buttonStyle(.bordered).disabled(reading)
                }
                Button(results.count + 1 < 3 ? "Check (3 lines needed)" : "Check my handwriting") { next(check: true) }
                    .buttonStyle(.borderedProminent).tint(.wowGold).foregroundColor(.wowVioletDeep)
                    .disabled(reading || results.count + 1 < 3)
            }
            Spacer()
        }
        .padding()
    }

    private func next(check: Bool) {
        guard let cg = Handwriting.image(drawing) else { message = "Write the line first."; return }
        message = nil
        reading = true
        let target = lines[index], lang = language, words = Handwriting.vocabulary(store, Handwriting.profile(store))
        DispatchQueue.global(qos: .userInitiated).async {
            let cands = Handwriting.read(cg, language: lang, customWords: words)
            DispatchQueue.main.async {
                reading = false
                results.append(TestResult(target: target, cands: cands))
                drawing = PKDrawing()
                clearToken += 1
                if check || index >= lines.count - 1 { finishTest() } else { index += 1 }
            }
        }
    }

    private func finishTest() {
        let learned = Handwriting.learn(results)
        let p = Handwriting.profile(store)
        var mergedDict: [String: String] = [:]
        var order: [String] = []
        for f in (p?.strings("fixes") ?? []) + learned.fixes {
            let key = f.components(separatedBy: " => ").first ?? f
            if mergedDict[key] == nil { order.append(key) }
            mergedDict[key] = f
        }
        let merged = order.compactMap { mergedDict[$0] }
        let pairs: [(String, String)] = merged.compactMap { f in
            let parts = f.components(separatedBy: " => ")
            return parts.count == 2 ? (parts[0], parts[1]) : nil
        }
        var known = Set(Handwriting.vocabulary(store, p).map { $0.lowercased() })
        for (_, to) in pairs { known.insert(to.lowercased()) }
        let n = Double(max(results.count, 1))
        let before = results.reduce(0.0) { $0 + Handwriting.accuracy($1.target, $1.cands.first ?? "") } / n
        let after = results.reduce(0.0) { $0 + Handwriting.accuracy($1.target, Handwriting.finish($1.cands, known: known, pairs: pairs)) } / n
        let summary = learned.swaps.isEmpty ? "No letter mix-ups stood out."
            : "Letters it mixes up in your writing: " + learned.swaps.map { $0.1 > 1 ? "\($0.0) (\($0.1)×)" : $0.0 }.joined(separator: ", ") + "."
        outcome = Outcome(before: before, after: after, learned: learned, merged: merged, summary: summary)
        testing = false
    }

    // MARK: Results and profile

    private var overview: some View {
        let p = Handwriting.profile(store)
        let pairs = Handwriting.fixPairs(p)
        return Form {
            Section {
                Text("Copy six short lines with Apple Pencil. Apple's on-device text recognition reads them, shows what it gets wrong, and learns fixes for your writing. No AI: it's character recognition plus word matching you can see and edit.")
                    .font(.callout)
                Button {
                    lines = Handwriting.testLines(store)
                    index = 0
                    results = []
                    outcome = nil
                    drawing = PKDrawing()
                    clearToken += 1
                    testing = true
                } label: { Label(p == nil ? "Take the test" : "Take the test again", systemImage: "pencil.line") }
            }
            if let o = outcome {
                Section("Your results") {
                    Text("Read right as written: **\(Int((o.before * 100).rounded()))%** · with your fixes: **\(Int((o.after * 100).rounded()))%**")
                    Text("The second score uses fixes learned from these same lines, so it shows the most they can do. Real notes will land in between.")
                        .font(.caption).foregroundColor(.secondary)
                    if o.learned.misreads.isEmpty {
                        Text("Every word was read right.")
                    } else {
                        ForEach(Array(o.learned.misreads.prefix(16).enumerated()), id: \.offset) { _, m in
                            Text("\(m.0) → \(m.1)")
                        }
                    }
                    Text(o.summary).font(.callout)
                    if !o.learned.fixes.isEmpty {
                        Text("New fixes: " + o.learned.fixes.map { $0.replacingOccurrences(of: " => ", with: " → ") }.joined(separator: ", ")).font(.callout)
                    }
                    HStack {
                        Button("Keep profile") {
                            Handwriting.save(store, [
                                "fixes": .strings(o.merged),
                                "description": .string(o.summary),
                                "before": .number((o.before * 100).rounded()),
                                "after": .number((o.after * 100).rounded()),
                                "lines": .number(Double(results.count)),
                                "testedAt": .string(nowISO()),
                            ])
                            outcome = nil
                        }
                        .buttonStyle(.borderedProminent).tint(.wowGold).foregroundColor(.wowVioletDeep)
                        Button("Discard", role: .destructive) { outcome = nil }.buttonStyle(.bordered)
                    }
                }
            }
            Section("Your handwriting profile") {
                if let p = p, !p.string("testedAt").isEmpty {
                    Text("Tested \(String(p.string("testedAt").prefix(10))): \(p.string("before"))% read right as written, \(p.string("after"))% with your fixes, on \(p.string("lines")) lines.")
                    if !p.string("description").isEmpty { Text(p.string("description")).font(.caption).foregroundColor(.secondary) }
                } else {
                    Text("No test yet. Take the test, or add fixes by hand.").foregroundColor(.secondary)
                }
            }
            Section {
                ForEach(Array(pairs.enumerated()), id: \.offset) { i, f in
                    HStack {
                        Text("\(f.0) → \(f.1)")
                        Spacer()
                        Button(role: .destructive) {
                            var all = p?.strings("fixes") ?? []
                            if all.indices.contains(i) { all.remove(at: i) }
                            Handwriting.save(store, ["fixes": .strings(all)])
                        } label: { Image(systemName: "trash") }.buttonStyle(.borderless)
                    }
                }
                HStack {
                    TextField("When it reads…", text: $fixFrom).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("…write", text: $fixTo).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Add") {
                        let a = fixFrom.trimmingCharacters(in: .whitespaces), b = fixTo.trimmingCharacters(in: .whitespaces)
                        guard !a.isEmpty, !b.isEmpty else { return }
                        let kept = (p?.strings("fixes") ?? []).filter { !$0.hasPrefix(a + " => ") }
                        Handwriting.save(store, ["fixes": .strings(kept + ["\(a) => \(b)"])])
                        fixFrom = ""; fixTo = ""
                    }
                }
            } header: { Text("Fixes · \(pairs.count)") } footer: {
                Text("After every Convert to text, these words are swapped for what you meant. Remove any that would change words you really write.")
            }
            Section {
                TextField("e.g. Ashfall, skyforge, the Veil", text: $wordsText, axis: .vertical)
                    .onSubmit(saveWords)
                    .onChange(of: wordsText) { _ in saveWords() }
            } header: { Text("Words to expect") } footer: {
                Text("\(Handwriting.worldNames(store).count) names from your world (characters, places, peoples…) are used as hints automatically. Add other words you write often, separated by commas.")
            }
        }
    }

    private func saveWords() {
        let words = wordsText.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if words == (Handwriting.profile(store)?.strings("words") ?? []) { return }
        Handwriting.save(store, ["words": .strings(words)])
    }
}
