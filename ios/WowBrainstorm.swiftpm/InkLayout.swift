import UIKit
import PencilKit

/// Finds the parts of a handwritten page that are not plain text, on this device, with simple geometry (no AI):
/// ruled tables (drawn grid lines), checkboxes (small closed squares, ticked or not) and drawings (large sketches).
/// Tables come out as Markdown with each cell read on its own. Same rules as web/js/inklayout.js.
enum InkLayout {
    struct Found {
        var tables = 0, checkboxes = 0, drawings = 0
        var any: Bool { tables + checkboxes + drawings > 0 }
        var description: String {
            var w: [String] = []
            func add(_ n: Int, _ one: String, _ many: String) { if n > 0 { w.append("\(n) \(n > 1 ? many : one)") } }
            add(tables, "table", "tables"); add(checkboxes, "checkbox", "checkboxes"); add(drawings, "drawing", "drawings")
            if w.count > 1 { return w.dropLast().joined(separator: ", ") + " and " + w.last! }
            return w.first ?? ""
        }
    }
    enum Block {
        case text([Int])
        case check(Bool, [Int])
        case table([[[Int]]])
        case drawing
    }

    private struct Box {
        var x0: CGFloat, y0: CGFloat, x1: CGFloat, y1: CGFloat
        var w: CGFloat { x1 - x0 }
        var h: CGFloat { y1 - y0 }
        var cx: CGFloat { (x0 + x1) / 2 }
        var cy: CGFloat { (y0 + y1) / 2 }
        init(_ p: [CGPoint]) {
            x0 = p.map(\.x).min() ?? 0; y0 = p.map(\.y).min() ?? 0
            x1 = p.map(\.x).max() ?? 0; y1 = p.map(\.y).max() ?? 0
        }
        init(x0: CGFloat, y0: CGFloat, x1: CGFloat, y1: CGFloat) { self.x0 = x0; self.y0 = y0; self.x1 = x1; self.y1 = y1 }
        func contains(_ x: CGFloat, _ y: CGFloat) -> Bool { x > x0 && x < x1 && y > y0 && y < y1 }
    }
    private struct Rule { var level: Bool; var pos: CGFloat; var a: CGFloat; var b: CGFloat; var id: Int }
    private struct Table { var box: Box; var xs: [CGFloat]; var ys: [CGFloat]; var cells: [[[Int]]] }

    private static func dist(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot(a.x - b.x, a.y - b.y) }
    private static func pathLen(_ p: [CGPoint]) -> CGFloat { zip(p, p.dropFirst()).reduce(0) { $0 + dist($1.0, $1.1) } }
    private static func median(_ xs: [CGFloat]) -> CGFloat { let s = xs.sorted(); return s.isEmpty ? 0 : s[s.count / 2] }
    /// Ramer–Douglas–Peucker: the corner points of a stroke.
    private static func simplify(_ p: [CGPoint], _ eps: CGFloat) -> [CGPoint] {
        guard p.count >= 3, let a = p.first, let b = p.last else { return p }
        let L = max(dist(a, b), 1)
        var idx = 0, mx: CGFloat = 0
        for i in 1..<(p.count - 1) {
            let d = abs((b.x - a.x) * (a.y - p[i].y) - (a.x - p[i].x) * (b.y - a.y)) / L
            if d > mx { mx = d; idx = i }
        }
        if mx <= eps { return [a, b] }
        return Array(simplify(Array(p[0...idx]), eps).dropLast()) + simplify(Array(p[idx...]), eps)
    }
    private static func cluster(_ vals: [CGFloat], _ tol: CGFloat) -> [CGFloat] {
        var groups: [[CGFloat]] = []
        for v in vals.sorted() {
            if let last = groups.last?.last, v - last <= tol { groups[groups.count - 1].append(v) } else { groups.append([v]) }
        }
        return groups.map { $0.reduce(0, +) / CGFloat($0.count) }
    }

    /// strokes: the points of each stroke, in page coordinates, in the order written.
    static func analyse(_ strokes: [[CGPoint]]) -> (blocks: [Block], found: Found) {
        let ids = strokes.indices.filter { strokes[$0].count > 1 }
        if ids.isEmpty { return ([], Found()) }
        let B = Dictionary(uniqueKeysWithValues: ids.map { ($0, Box(strokes[$0])) })
        let small = ids.compactMap { i -> CGFloat? in let b = B[i]!; return max(b.w, b.h) < 120 ? max(b.h, 8) : nil }
        let xh = max(14, median(small.isEmpty ? ids.map { min(B[$0]!.h, 60) } : small))
        let minRule = max(60, xh * 2.6)

        // 1. Rules: strokes made only of long, straight, level or upright segments (a one-stroke box counts too).
        var H: [Rule] = [], V: [Rule] = [], ruleIDs = Set<Int>()
        for i in ids {
            let seg = simplify(strokes[i], max(3, xh * 0.18))
            var parts: [Rule] = []
            var ok = seg.count >= 2
            if ok {
                for k in 1..<seg.count {
                    let a = seg[k - 1], b = seg[k], dx = b.x - a.x, dy = b.y - a.y, L = hypot(dx, dy)
                    if L < xh * 0.6 { continue }
                    let ang = abs(atan2(dy, dx) * 180 / .pi), level = ang < 12 || ang > 168, upright = abs(ang - 90) < 12
                    if L < minRule * (parts.isEmpty ? 1 : 0.55) || !(level || upright) { ok = false; break }
                    parts.append(level ? Rule(level: true, pos: (a.y + b.y) / 2, a: min(a.x, b.x), b: max(a.x, b.x), id: i)
                                       : Rule(level: false, pos: (a.x + b.x) / 2, a: min(a.y, b.y), b: max(a.y, b.y), id: i))
                }
            }
            if ok && !parts.isEmpty {
                ruleIDs.insert(i)
                for p in parts { if p.level { H.append(p) } else { V.append(p) } }
            }
        }

        // 2. Tables: crossing rules with at least 2 level and 1 upright line (or 1 and 2).
        let tol = max(14, xh * 0.8)
        let lines = H + V
        var parent = Array(lines.indices)
        func find(_ i: Int) -> Int { var i = i; while parent[i] != i { parent[i] = parent[parent[i]]; i = parent[i] }; return i }
        func cross(_ h: Rule, _ v: Rule) -> Bool { v.pos >= h.a - tol && v.pos <= h.b + tol && h.pos >= v.a - tol && h.pos <= v.b + tol }
        for i in lines.indices {
            for j in lines.indices where j > i && lines[i].level != lines[j].level {
                let (h, v) = lines[i].level ? (lines[i], lines[j]) : (lines[j], lines[i])
                if cross(h, v) { let a = find(i), b = find(j); parent[a] = b }
            }
        }
        var groups: [Int: [Rule]] = [:]
        for i in lines.indices { groups[find(i), default: []].append(lines[i]) }
        var tables: [Table] = []
        for g in groups.values {
            let hs = g.filter(\.level), vs = g.filter { !$0.level }
            guard (hs.count >= 2 && vs.count >= 1) || (hs.count >= 1 && vs.count >= 2) else { continue }
            let x0 = min(hs.map(\.a).min()!, vs.map(\.pos).min()!), x1 = max(hs.map(\.b).max()!, vs.map(\.pos).max()!)
            let y0 = min(vs.map(\.a).min()!, hs.map(\.pos).min()!), y1 = max(vs.map(\.b).max()!, hs.map(\.pos).max()!)
            let ys = cluster(hs.map(\.pos) + [y0, y1], tol), xs = cluster(vs.map(\.pos) + [x0, x1], tol)
            guard ys.count >= 2, xs.count >= 2, (ys.count - 1) * (xs.count - 1) >= 2 else { continue }
            tables.append(Table(box: Box(x0: x0, y0: y0, x1: x1, y1: y1), xs: xs, ys: ys,
                                cells: Array(repeating: Array(repeating: [], count: xs.count - 1), count: ys.count - 1)))
        }

        // 3. Checkboxes: small closed, squarish shapes; a mark inside ticks them.
        var boxes: [(id: Int, b: Box, on: Bool)] = []
        for i in ids where !ruleIDs.contains(i) {
            let b = B[i]!, p = strokes[i], size = max(b.w, b.h)
            let closed = dist(p.first!, p.last!) < size * 0.35, square = b.w > 0 && b.h > 0 && b.w / b.h > 0.6 && b.w / b.h < 1.6
            let corners = simplify(p, max(2, size * 0.08)).count
            if closed && square && size >= xh * 0.6 && size <= xh * 2.6 && corners >= 4 && corners <= 7 && pathLen(p) > size * 3.2 {
                boxes.append((i, b, false))
            }
        }
        let boxIDs = Set(boxes.map(\.id))

        // 4. Drawings: large shapes that are neither rules nor writing.
        var drawings: [Box] = []
        var drawIDs = Set<Int>()
        for i in ids where !ruleIDs.contains(i) && !boxIDs.contains(i) {
            let b = B[i]!
            if b.w > xh * 7 && b.h > xh * 4 && !tables.contains(where: { $0.box.contains(b.cx, b.cy) }) {
                drawIDs.insert(i)
                if let k = drawings.firstIndex(where: { !(b.x0 > $0.x1 + tol || b.x1 < $0.x0 - tol || b.y0 > $0.y1 + tol || b.y1 < $0.y0 - tol) }) {
                    drawings[k] = Box(x0: min(drawings[k].x0, b.x0), y0: min(drawings[k].y0, b.y0), x1: max(drawings[k].x1, b.x1), y1: max(drawings[k].y1, b.y1))
                } else { drawings.append(b) }
            }
        }

        // 5. Everything else is writing: into table cells, inside a checkbox (a tick), inside a drawing, or a text line.
        var text: [Int] = []
        for i in ids where !ruleIDs.contains(i) && !boxIDs.contains(i) && !drawIDs.contains(i) {
            let b = B[i]!
            if let t = tables.firstIndex(where: { $0.box.contains(b.cx, b.cy) }) {
                let T = tables[t]
                if let r = T.ys.indices.dropLast().first(where: { b.cy >= T.ys[$0] && b.cy < T.ys[$0 + 1] }),
                   let c = T.xs.indices.dropLast().first(where: { b.cx >= T.xs[$0] && b.cx < T.xs[$0 + 1] }) {
                    tables[t].cells[r][c].append(i); continue
                }
            }
            if let k = boxes.firstIndex(where: { b.cx > $0.b.x0 - 4 && b.cx < $0.b.x1 + 4 && b.cy > $0.b.y0 - xh * 0.6 && b.cy < $0.b.y1 + 4 && b.w < $0.b.w * 2.2 }) {
                boxes[k].on = true; continue
            }
            if drawings.contains(where: { $0.contains(b.cx, b.cy) }) { continue }
            text.append(i)
        }

        // 6. Text lines (by vertical overlap), each starting with its checkbox if it has one.
        struct Line { var ids: [Int]; var y0: CGFloat; var y1: CGFloat; var x0: CGFloat; var box: Int? = nil
            var cy: CGFloat { (y0 + y1) / 2 }; var h: CGFloat { y1 - y0 } }
        var lineList: [Line] = []
        for i in text.sorted(by: { B[$0]!.cy < B[$1]!.cy }) {
            let b = B[i]!
            if let k = lineList.firstIndex(where: { abs($0.cy - b.cy) < max(xh * 0.7, min($0.h, b.h) * 0.5) }) {
                lineList[k].ids.append(i); lineList[k].y0 = min(lineList[k].y0, b.y0); lineList[k].y1 = max(lineList[k].y1, b.y1); lineList[k].x0 = min(lineList[k].x0, b.x0)
            } else { lineList.append(Line(ids: [i], y0: b.y0, y1: b.y1, x0: b.x0)) }
        }
        var placed: [(y: CGFloat, block: Block)] = []
        for (k, bx) in boxes.enumerated() {
            if let l = lineList.firstIndex(where: { bx.b.cy > $0.y0 - xh * 0.5 && bx.b.cy < $0.y1 + xh * 0.5 && bx.b.x1 <= $0.x0 + xh && $0.box == nil }) {
                lineList[l].box = k
            } else { placed.append((bx.b.cy, .check(bx.on, []))) }
        }
        for l in lineList {
            if let k = l.box { placed.append((min(l.cy, boxes[k].b.cy), .check(boxes[k].on, l.ids.sorted()))) }
            else { placed.append((l.cy, .text(l.ids.sorted()))) }
        }
        for t in tables { placed.append((t.box.y0, .table(t.cells))) }
        for d in drawings { placed.append((d.y0, .drawing)) }
        placed.sort { $0.y < $1.y }
        // Neighbouring plain text lines are read together, so paragraphs keep their context.
        var blocks: [Block] = []
        for p in placed {
            if case .text(let a) = p.block, let last = blocks.last, case .text(let b) = last {
                blocks[blocks.count - 1] = .text((b + a).sorted())
            } else { blocks.append(p.block) }
        }
        return (blocks, Found(tables: tables.count, checkboxes: boxes.count, drawings: drawings.count))
    }

    /// The points of each stroke in canvas coordinates.
    static func points(_ d: PKDrawing) -> [[CGPoint]] {
        d.strokes.map { s in s.path.interpolatedPoints(by: .distance(4)).map { $0.location.applying(s.transform) } }
    }

    /// Black ink on white, for Vision.
    static func image(_ strokes: [PKStroke]) -> CGImage? {
        let d = PKDrawing(strokes: strokes)
        let r = d.bounds.insetBy(dx: -16, dy: -16)
        if r.isNull || r.isEmpty { return nil }
        var ink = UIImage()
        UITraitCollection(userInterfaceStyle: .light).performAsCurrent { ink = d.image(from: r, scale: 2) }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        return UIGraphicsImageRenderer(size: r.size, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: r.size))
            ink.draw(at: .zero)
        }.cgImage
    }

    /// Reads a page in layout order. Returns nil when the page is plain writing (read it whole, as before).
    /// reader turns one group of strokes into text.
    static func read(_ d: PKDrawing, reader: ([PKStroke]) -> String) -> (text: String, found: Found)? {
        let (blocks, found) = analyse(points(d))
        guard found.any else { return nil }
        let S = d.strokes
        func readIDs(_ ids: [Int]) -> String { ids.isEmpty ? "" : reader(ids.map { S[$0] }).trimmingCharacters(in: .whitespacesAndNewlines) }
        var out: [String] = []
        for b in blocks {
            switch b {
            case .text(let ids): out.append(readIDs(ids))
            case .check(let on, let ids): out.append("- [\(on ? "x" : " ")] " + readIDs(ids))
            case .drawing: out.append("[drawing]")
            case .table(let rows):
                let cells = rows.map { $0.map { readIDs($0).replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "|", with: "\\|") } }
                guard let first = cells.first else { continue }
                var md = cells.map { "| " + $0.joined(separator: " | ") + " |" }
                md.insert("|" + first.map { _ in "---" }.joined(separator: "|") + "|", at: 1)
                out.append("\n" + md.joined(separator: "\n") + "\n")
            }
        }
        let text = out.filter { !$0.isEmpty }.joined(separator: "\n")
            .replacingOccurrences(of: "\n{3,}", with: "\n\n", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return (text, found)
    }
}
