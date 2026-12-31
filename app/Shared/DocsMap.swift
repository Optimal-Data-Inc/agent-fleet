import SwiftUI

/// Notes that link to each other, drawn as a map: drag to move, pinch to zoom, tap a dot to light up its links.
struct DocsMap: View {
    @Environment(Fleet.self) private var fleet
    struct Graph: Decodable { let nodes: [Doc]; let edges: [[Int]]; let unlinked: Int }
    @State private var g: Graph?
    @State private var pos: [CGPoint] = []
    @State private var adj: [Set<Int>] = []
    @State private var zoom: CGFloat = 1
    @State private var zoomStart: CGFloat = 1
    @State private var pan: CGSize = .zero
    @State private var panStart: CGSize = .zero
    @State private var sel: Int?
    @State private var only = ""
    @State private var error = ""

    /// Spring layout: linked notes pull together, every note pushes the others away, a light pull to the middle keeps clusters on screen (layout() in the web's docs.tsx).
    // ponytail: all pairs every step, fine for a few hundred notes; a quadtree past that
    nonisolated static func layout(_ n: Int, _ edges: [[Int]]) -> [CGPoint] {
        let k = 40.0
        var p = (0..<n).map { i in (cos(Double(i) * 2.4) * 8 * Double(i + 1).squareRoot(), sin(Double(i) * 2.4) * 8 * Double(i + 1).squareRoot()) }
        var t = 40.0
        for _ in 0..<300 {
            var d = Array(repeating: (0.0, 0.0), count: n)
            for i in 0..<n { for j in (i + 1)..<max(n, i + 1) {
                let x = p[i].0 - p[j].0, y = p[i].1 - p[j].1, f = (k * k) / max(x * x + y * y, 0.01)
                d[i].0 += x * f; d[i].1 += y * f; d[j].0 -= x * f; d[j].1 -= y * f
            } }
            for e in edges where e.count == 2 && e[0] < n && e[1] < n {
                let x = p[e[0]].0 - p[e[1]].0, y = p[e[0]].1 - p[e[1]].1, f = 0.1 * hypot(x, y) / k
                d[e[0]].0 -= x * f; d[e[0]].1 -= y * f; d[e[1]].0 += x * f; d[e[1]].1 += y * f
            }
            for i in 0..<n {
                d[i].0 -= p[i].0 * 0.5; d[i].1 -= p[i].1 * 0.5
                let m = max(hypot(d[i].0, d[i].1), 0.0001), s = min(m, t) / m
                p[i].0 += d[i].0 * s; p[i].1 += d[i].1 * s
            }
            t *= 0.985
        }
        return p.map { CGPoint(x: $0.0, y: $0.1) }
    }

    private func key(_ d: Doc) -> String { d.place.split(separator: "/").first.map(String.init) ?? d.place }
    private var tops: [String] { var seen: [String] = []; for n in g?.nodes ?? [] where !seen.contains(key(n)) { seen.append(key(n)) }; return seen }
    private func color(_ i: Int, _ tops: [String]) -> Color {
        let c = IdeasHome.colors; let at = tops.firstIndex(of: key(g!.nodes[i])) ?? 0
        return Color(hex: c[1 + at % (c.count - 1)].1)
    }
    private func lit(_ i: Int) -> Bool { (sel == nil || i == sel || adj[sel!].contains(i)) && (only.isEmpty || key(g!.nodes[i]) == only) }

    var body: some View {
        Group {
            if let g, pos.count == g.nodes.count, !g.nodes.isEmpty { map(g) }
            else if let g, g.nodes.isEmpty { ContentUnavailableView("No linked notes yet", systemImage: "point.3.connected.trianglepath.dotted", description: Text("When a note mentions another note's file name or path, they're joined here.")) }
            else if !error.isEmpty { ContentUnavailableView(error, systemImage: "exclamationmark.triangle") }
            else { ProgressView("Drawing the map…") }
        }
        .navigationTitle("Map")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task {
            do {
                guard let got: Graph = try await fleet.client?.get("/api/docs/graph") else { return }
                var a = got.nodes.map { _ in Set<Int>() }
                for e in got.edges where e.count == 2 && e[0] < a.count && e[1] < a.count { a[e[0]].insert(e[1]); a[e[1]].insert(e[0]) }
                let n = got.nodes.count, edges = got.edges
                let p = await Task.detached { Self.layout(n, edges) }.value
                adj = a; pos = p; g = got
            } catch let e { error = e.localizedDescription }
        }
    }

    private func map(_ g: Graph) -> some View {
        let tops = tops
        return GeometryReader { geo in
            // fit: the whole map inside the view at zoom 1
            let xs = pos.map(\.x), ys = pos.map(\.y)
            let w = max((xs.max()! - xs.min()!) + 120, 1), h = max((ys.max()! - ys.min()!) + 120, 1)
            let fit = min(geo.size.width / w, geo.size.height / h), s = fit * zoom
            let mid = CGPoint(x: (xs.max()! + xs.min()!) / 2, y: (ys.max()! + ys.min()!) / 2)
            let at: (Int) -> CGPoint = { i in CGPoint(x: geo.size.width / 2 + (pos[i].x - mid.x) * s + pan.width, y: geo.size.height / 2 + (pos[i].y - mid.y) * s + pan.height) }
            Canvas { ctx, _ in
                for e in g.edges where e.count == 2 {
                    let on = e[0] == sel || e[1] == sel
                    var path = Path(); path.move(to: at(e[0])); path.addLine(to: at(e[1]))
                    ctx.stroke(path, with: .color(.secondary.opacity(on ? 0.9 : sel == nil && lit(e[0]) && lit(e[1]) ? 0.35 : 0.08)), lineWidth: on ? 2 : 1)
                }
                for i in g.nodes.indices {
                    let p = at(i), r = max(4, (4 + Double(adj[i].count).squareRoot() * 2.2) * zoom.squareRoot()), c = color(i, tops).opacity(lit(i) ? 1 : 0.15)
                    if i == sel { ctx.stroke(Path(ellipseIn: CGRect(x: p.x - r - 4, y: p.y - r - 4, width: (r + 4) * 2, height: (r + 4) * 2)), with: .color(c), lineWidth: 1.5) }
                    ctx.fill(Path(ellipseIn: CGRect(x: p.x - r, y: p.y - r, width: r * 2, height: r * 2)), with: .color(c))
                    let named = i == sel || (sel != nil && adj[sel!].contains(i)) || (sel == nil && (zoom > 3.5 || (zoom > 1.8 && adj[i].count > 2)))
                    if named {
                        let t = g.nodes[i].title
                        ctx.draw(Text(t.count > 34 ? t.prefix(32) + "…" : t).font(.caption2), at: CGPoint(x: p.x, y: p.y - r - 8))
                    }
                }
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 4).onChanged { pan = CGSize(width: panStart.width + $0.translation.width, height: panStart.height + $0.translation.height) }.onEnded { _ in panStart = pan })
            .simultaneousGesture(MagnifyGesture().onChanged { zoom = min(15, max(0.6, zoomStart * $0.magnification)) }.onEnded { _ in zoomStart = zoom })
            .onTapGesture { p in
                // the nearest dot within a finger's width
                let near = g.nodes.indices.map { ($0, hypot(at($0).x - p.x, at($0).y - p.y)) }.filter { $0.1 < 26 }.min { $0.1 < $1.1 }
                withAnimation { sel = near?.0 }
            }
        }
        .background(Color.fleetBack)
        .safeAreaInset(edge: .top, spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack {
                    ForEach(tops, id: \.self) { t in
                        Button { only = only == t ? "" : t } label: {
                            HStack(spacing: 5) { Circle().fill(Color(hex: IdeasHome.colors[1 + (tops.firstIndex(of: t) ?? 0) % (IdeasHome.colors.count - 1)].1)).frame(width: 8, height: 8); Text(t).font(.caption) }
                        }.buttonStyle(.bordered).controlSize(.small).tint(only == t ? .fleetGreen : .secondary)
                    }
                }.padding(.horizontal).padding(.vertical, 6)
            }.background(.bar)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let sel, g.nodes.indices.contains(sel) {
                let d = g.nodes[sel]
                VStack(alignment: .leading, spacing: 6) {
                    Text(d.title).font(.headline).lineLimit(2)
                    Text("\(d.place) · \(adj[sel].count) link\(adj[sel].count == 1 ? "" : "s") · \(d.changed)").font(.caption).foregroundStyle(.secondary)
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack { ForEach(adj[sel].sorted(), id: \.self) { j in Button(g.nodes[j].title) { self.sel = j }.buttonStyle(.bordered).controlSize(.small).lineLimit(1) } }
                    }
                    NavigationLink("Open note", value: d).buttonStyle(.borderedProminent).tint(.fleetGreen)
                }.padding().frame(maxWidth: .infinity, alignment: .leading).background(.bar)
            } else {
                Text("\(g.nodes.count) linked notes · \(g.unlinked) with no links. Tap a dot.").font(.caption).foregroundStyle(.secondary).padding(8).frame(maxWidth: .infinity).background(.bar)
            }
        }
        .toolbar { ToolbarItem(placement: .primaryAction) { Button("Fit") { withAnimation { zoom = 1; zoomStart = 1; pan = .zero; panStart = .zero; sel = nil } } } }
    }
}
