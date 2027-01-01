import SwiftUI

/// A conversation as chat bubbles, read from the tool's own log. Live views poll and stay at the bottom.
struct ChatView: View {
    @Environment(Fleet.self) private var fleet
    let tool: String
    let id: String
    var agent: String?
    var cwd: String?
    var live = false
    var waiting = ""
    var working = ""
    @Binding var pending: String
    var peek = false

    @State private var messages: [Message]?
    @State private var status: ChatStatus?
    @State private var error = ""
    @State private var shown = 40
    @State private var file: FileRef?
    @State private var todos: Plan?

    @MainActor static var cache: [String: (version: String, messages: [Message], status: ChatStatus?)] = [:]

    /// Runs of tool calls collapse into one line.
    enum Block: Identifiable {
        case message(Int, Message), tools(Int, [Message])
        var id: Int { switch self { case .message(let i, _), .tools(let i, _): i } }
    }
    static func blocks(_ messages: [Message]) -> [Block] {
        var out: [Block] = []
        for (i, m) in messages.enumerated() {
            if m.role == "tool", case .tools(let at, let run)? = out.last { out[out.count - 1] = .tools(at, run + [m]) }
            else { out.append(m.role == "tool" ? .tools(i, [m]) : .message(i, m)) }
        }
        return out
    }
    static func norm(_ t: String) -> String { t.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
    /// What you just sent shows right away, until it appears in the agent's own log.
    private var seen: Bool {
        guard !pending.isEmpty, let messages else { return false }
        let head = String(Self.norm(pending).prefix(60))
        return messages.contains { $0.role == "user" && Self.norm($0.text).contains(head) }
    }

    var body: some View {
        Group {
            if !error.isEmpty && messages == nil { ContentUnavailableView(error, systemImage: "exclamationmark.triangle")
            } else if let messages {
                ScrollView {
                    // ponytail: a plain stack of the latest blocks. A lazy stack pinned to the bottom drew nothing for a few
                    // seconds whenever the content grew (a new answer, or your own message). Earlier ones load on tap.
                    let blocks = Self.blocks(messages)
                    VStack(alignment: .leading, spacing: 10) {
                        if blocks.count > shown { Button("Show earlier messages") { shown += 40 }.font(.footnote).frame(maxWidth: .infinity) }
                        ForEach(blocks.suffix(shown)) { b in
                            switch b {
                            case .message(_, let m):
                                Bubble(m: m)
                                // a reply that is a list of steps can become a checklist
                                if m.role == "assistant", m.text.contains("\n"), case let plan = Plan.of(m.text), plan.steps.count > 1 {
                                    Button("Add \(plan.steps.count) to-dos", systemImage: "plus") { todos = plan }.font(.caption).buttonStyle(.bordered).controlSize(.small)
                                }
                            case .tools(_, let run): ToolRun(tools: run)
                            }
                        }
                        if !pending.isEmpty && !seen { Bubble(m: Message(role: "user", text: pending)).opacity(0.6) }
                        if !working.isEmpty {
                            Label(working, systemImage: "ellipsis").symbolEffect(.variableColor.iterative, options: .repeating)
                                .font(.footnote).foregroundStyle(.secondary).padding(.horizontal, 12).padding(.vertical, 8).background(Color.fleetChip, in: Capsule())
                            if peek, let agent { LivePeek(name: agent) }
                        }
                        if !waiting.isEmpty {
                            Text("Waiting for you: \(waiting)").font(.subheadline).padding(10)
                                .background(Color.fleetAmber.opacity(0.18), in: RoundedRectangle(cornerRadius: 14))
                        }
                        if messages.isEmpty { Text("No messages yet.").foregroundStyle(.secondary).frame(maxWidth: .infinity).padding(.top, 40) }
                    }.padding()
                }
                .defaultScrollAnchor(.bottom)
                // always in view: which model, effort and how full its context is
                .safeAreaInset(edge: .top, spacing: 0) { if let status { StatusLine(s: status).padding(.vertical, 4).background(.bar) } }
                .scrollDismissesKeyboard(.interactively)
            } else { ProgressView() }
        }
        .task(id: "\(tool)/\(id)") {
            var version = "" // what's on screen stays until the new answer lands, so a restart never blanks the chat
            // a chat you opened before shows at once, then catches up: no spinner on the way back in
            if let c = Self.cache["\(tool)/\(id)"] { version = c.version; messages = c.messages; status = c.status }
            while !Task.isCancelled {
                do {
                    let q = "tool=\(tool)&id=\(FleetClient.enc(id))&v=\(FleetClient.enc(version))" + (agent.map { "&agent=\(FleetClient.enc($0))" } ?? "")
                    if let t: Transcript = try await fleet.client?.get("/api/transcript?\(q)"), t.same != true, let m = t.messages {
                        version = t.version; messages = m; status = t.status
                        Self.cache["\(tool)/\(id)"] = (t.version, m, t.status)
                        if Self.cache.count > 12, let drop = Self.cache.keys.first(where: { $0 != "\(tool)/\(id)" }) { Self.cache[drop] = nil } // ponytail: drops any other one, not the oldest
                    }
                    error = ""
                } catch is CancellationError {} catch let e { error = e.localizedDescription }
                if !live { break }
                try? await Task.sleep(for: .seconds(2))
            }
        }
        .onChange(of: seen) { if seen { pending = "" } }
        // a file name in `code` opens in the viewer, from the folder this conversation runs in
        .environment(\.openURL, OpenURLAction { url in
            guard url.scheme == "fleetfile" else { return .systemAction }
            file = FilePaths.ref(url, cwd: cwd); return .handled
        })
        .sheet(item: $file) { FileViewer(ref: $0) }
        .sheet(item: $todos) { AddTodos(plan: $0, agent: agent) }
    }
}

/// Model · effort · context used; the bar turns amber past 70% and red past 90%.
struct StatusLine: View {
    let s: ChatStatus
    private func k(_ n: Int) -> String { n >= 1_000_000 ? String(format: "%.1fM", Double(n) / 1_000_000) : "\(Int((Double(n) / 1000).rounded()))k" }
    var body: some View {
        let pct = s.window > 0 ? min(100, Int((Double(s.context) / Double(s.window) * 100).rounded())) : 0
        HStack(spacing: 8) {
            Text(s.model.replacingOccurrences(of: #"^claude-|-\d{8}$"#, with: "", options: .regularExpression))
            if !s.effort.isEmpty { Text(s.effort) }
            if s.context > 0 {
                if s.window > 0 { ProgressView(value: Double(pct), total: 100).frame(width: 44).tint(pct > 90 ? .red : pct > 70 ? .fleetAmber : .fleetGreen) }
                Text(k(s.context) + (s.window > 0 ? " / \(k(s.window)) · \(pct)%" : ""))
            }
        }.font(.caption.monospacedDigit()).foregroundStyle(.secondary).frame(maxWidth: .infinity)
    }
}

struct Bubble: View {
    let m: Message
    // a very long message of yours (a paste) is laid out and parsed on every redraw of the chat, which blanked the list and made it slow to open
    static let fold = 4000
    @State private var whole = false
    // a photo sent from the reply box, as it appears in the agent's log
    static let photo = #/\[Photo: [^\]]*\/\.fleet\/uploads\/([\w-]+\.jpg)\]/#
    var body: some View {
        let mine = m.role == "user"
        let photos = mine ? m.text.matches(of: Self.photo).map { String($0.1) } : []
        // the agent keeps the opening "[from my phone …]" tag; you don't need to see it (untag() in the web version)
        let text = mine ? m.text.replacing(Self.photo, with: "").replacing(#/^\[from my [^\]\n]*\] ?/#, with: "").trimmingCharacters(in: .whitespacesAndNewlines) : m.text
        VStack(alignment: .leading, spacing: 6) {
            if !text.isEmpty { MarkdownText(whole || !mine || text.count <= Self.fold ? text : String(text.prefix(Self.fold)) + "…") }
            if mine, !whole, text.count > Self.fold { Button("Show all \(text.count.formatted()) characters") { whole = true }.font(.caption).buttonStyle(.plain).underline() }
            ForEach(photos, id: \.self) { RemoteImage(path: "/api/uploads/\($0)").frame(maxWidth: 220, maxHeight: 220).clipShape(RoundedRectangle(cornerRadius: 10)) }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .foregroundStyle(mine ? .white : .primary)
        .background(mine ? Color.fleetNavy : Color.fleetCard, in: RoundedRectangle(cornerRadius: 16))
        .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
        .padding(mine ? .leading : .trailing, 28)
        .textSelection(.enabled)
    }
}

struct ToolRun: View {
    let tools: [Message]
    @State private var open = false
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if tools.count == 1 { Label(tools[0].text, systemImage: "gearshape").lineLimit(2) } else {
                Button { open.toggle() } label: {
                    Label("\(tools.count) tool calls · \(tools.last!.text.components(separatedBy: " · ")[0])\(open ? "" : "…")", systemImage: "gearshape").lineLimit(1)
                }.buttonStyle(.plain)
                if open { ForEach(Array(tools.enumerated()), id: \.offset) { Text($1.text).lineLimit(2).padding(.leading, 22) } }
            }
        }.font(.caption).foregroundStyle(.secondary)
    }
}

/// The last lines of the agent's screen while it works.
struct LivePeek: View {
    @Environment(Fleet.self) private var fleet
    let name: String
    @State private var lines: [String] = []
    @State private var open = false
    var body: some View {
        Group {
            if !lines.isEmpty {
                Button { open.toggle() } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("LIVE").font(.caption2.weight(.bold)).foregroundStyle(Color.fleetGreen)
                        Text(lines.suffix(open ? 20 : 5).joined(separator: "\n")).font(.system(size: 10, design: .monospaced)).foregroundStyle(.white.opacity(0.85))
                            .lineLimit(open ? 20 : 5).frame(maxWidth: .infinity, alignment: .leading)
                    }.padding(10).background(Color.fleetScreen, in: RoundedRectangle(cornerRadius: 12))
                }.buttonStyle(.plain).accessibilityLabel(open ? "Show less" : "Show more of the live screen")
            }
        }
        .task(id: name) {
            while !Task.isCancelled {
                if let p: Peek = try? await fleet.client?.get("/api/agents/\(FleetClient.enc(name))/peek") { lines = p.lines }
                try? await Task.sleep(for: .seconds(1.5))
            }
        }
    }
}

/// Just enough markdown for agent replies: code blocks with Copy, headings, lists, tables, and inline bold, code and links.
struct MarkdownText: View {
    let text: String
    init(_ text: String) { self.text = text }

    enum Part: Hashable { case code(String), heading(String), list([String]), table([[String]]), para(String) }
    /// The cells of a table row; \| is a pipe inside a cell.
    private static func cells(_ line: String) -> [String] {
        var l = line.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "\\|", with: "\u{0}")
        if l.hasPrefix("|") { l.removeFirst() }
        if l.hasSuffix("|") { l.removeLast() }
        return l.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "\u{0}", with: "|") }
    }
    /// A table starting at this line: a row with pipes, then a |---|---| line (splitTable in the web's table.ts). Header first, every row as wide as it.
    private static func table(_ lines: [String], at i: Int) -> (rows: [[String]], end: Int)? {
        guard i + 1 < lines.count, lines[i].contains("|"), lines[i + 1].contains("|"), lines[i + 1].contains(#/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/#) else { return nil }
        let head = cells(lines[i])
        guard cells(lines[i + 1]).count == head.count else { return nil }
        let body = lines[(i + 2)...].prefix { $0.contains("|") }
        return ([head] + body.map { let c = cells($0); return head.indices.map { $0 < c.count ? c[$0] : "" } }, body.endIndex)
    }
    static func parts(_ text: String) -> [Part] {
        var out: [Part] = []
        for (i, chunk) in text.split(separator: #/```[^\n]*\n?/#, omittingEmptySubsequences: false).enumerated() {
            if i % 2 == 1 { out.append(.code(chunk.hasSuffix("\n") ? String(chunk.dropLast()) : String(chunk))); continue }
            for para in String(chunk).split(separator: #/\n{2,}/#) where !para.allSatisfy(\.isWhitespace) {
                // line by line, so a list right under a "**Heading**" line (no blank line between) still gets bullets
                let bullet = #/^\s*([-*•]|\d+\.)\s/#
                var text: [String] = [], items: [String] = []
                func flush() {
                    if !text.isEmpty { out.append(.para(text.joined(separator: "\n"))); text = [] }
                    if !items.isEmpty { out.append(.list(items)); items = [] }
                }
                let lines = para.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
                var past = 0 // lines a table already took
                for (i, line) in lines.enumerated() where i >= past {
                    if let t = table(lines, at: i) { flush(); out.append(.table(t.rows)); past = t.end; continue }
                    if line.contains(bullet) { if !text.isEmpty { flush() }; items.append(line.replacing(bullet, with: "")) }
                    else if let h = line.firstMatch(of: #/^#{1,4}\s+(.*)$/#) { flush(); out.append(.heading(String(h.1))) }
                    else if !items.isEmpty, line.hasPrefix(" ") { items[items.count - 1] += " " + line.trimmingCharacters(in: .whitespaces) } // a wrapped item
                    else { if !items.isEmpty { flush() }; text.append(line) }
                }
                flush()
            }
        }
        return out
    }
    static func inline(_ s: String) -> AttributedString {
        FilePaths.link((try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(Self.parts(text).enumerated()), id: \.offset) { _, part in
                switch part {
                case .code(let code): CodeBlock(code: code)
                case .heading(let h): Text(Self.inline(h)).fontWeight(.bold)
                case .para(let p): Text(Self.inline(p))
                case .table(let rows): ScrollView(.horizontal) { TableGrid(rows: rows) }
                case .list(let items):
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                            HStack(alignment: .firstTextBaseline, spacing: 6) { Text("•"); Text(Self.inline(item)) }
                        }
                    }
                }
            }
        }.tint(.fleetGreen)
    }
}

struct TableGrid: View {
    let rows: [[String]]
    var body: some View {
        Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 6) {
            ForEach(Array(rows.enumerated()), id: \.offset) { r, row in
                if r > 0 { Divider().gridCellUnsizedAxes(.horizontal) }
                GridRow {
                    ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                        // nothing wraps by itself in a sideways scroll, so a long cell gets a set width
                        Text(MarkdownText.inline(cell)).fontWeight(r == 0 ? .bold : nil).frame(width: cell.count > 32 ? 220 : nil, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }.font(.subheadline)
    }
}

/// Agents put the commands you have to run in these, so each has a Copy button.
struct CodeBlock: View {
    let code: String
    @State private var copied = false
    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            ScrollView(.horizontal) { Text(code).font(.system(size: 12, design: .monospaced)).foregroundStyle(.white.opacity(0.9)).frame(maxWidth: .infinity, alignment: .leading) }
            Button(copied ? "Copied" : "Copy") {
                #if os(macOS)
                NSPasteboard.general.clearContents(); NSPasteboard.general.setString(code, forType: .string)
                #else
                UIPasteboard.general.string = code
                #endif
                copied = true
            }.font(.caption).buttonStyle(.bordered).controlSize(.mini).tint(.white)
        }.padding(10).background(Color.fleetScreen, in: RoundedRectangle(cornerRadius: 10))
    }
}
