import SwiftUI
import SwiftTerm

/// An agent's screen drawn by SwiftTerm, fed from the server's two sockets (dashboard/server/ws.ts):
/// .screen is the read-only live view (/ws/screen), .pty a real terminal attached to its tmux session (/ws/pty).
struct TermPane: View {
    enum Mode { case screen, pty }
    @Environment(Fleet.self) private var fleet
    let name: String
    let mode: Mode
    @State private var link = TermLink()
    @State private var attempt = 0

    var body: some View {
        TermHost(link: link)
            .padding(4).background(Color.fleetScreen)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if mode == .pty { TerminalControls(link: link) }
            }
            .overlay(alignment: .center) {
                if let ended = link.ended {
                    VStack(spacing: 8) {
                        Text(ended).font(.footnote)
                        Button("Reconnect") { attempt += 1 }.buttonStyle(.borderedProminent)
                    }.padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if mode == .screen {
                    VStack(spacing: 6) {
                        Button("Scroll up", systemImage: "chevron.up") { link.send(json: ["scroll": "up"]) }
                        Button("Scroll down", systemImage: "chevron.down") { link.send(json: ["scroll": "down"]) }
                    }.labelStyle(.iconOnly).buttonStyle(.bordered).buttonBorderShape(.circle).tint(.white).padding(10)
                }
            }
            .task(id: "\(name):\(attempt)") {
                guard let client = fleet.client else { return }
                await link.run(client: client, name: name, mode: mode) // returns when the socket closes or the view goes away
            }
    }
}

@MainActor @Observable
final class TermLink: NSObject, TerminalViewDelegate {
    #if os(iOS)
    @ObservationIgnored let view = TouchTerminalView(frame: .init(x: 0, y: 0, width: 600, height: 400))
    #else
    @ObservationIgnored let view = TerminalView(frame: .init(x: 0, y: 0, width: 600, height: 400))
    #endif
    @ObservationIgnored private var task: URLSessionWebSocketTask?
    @ObservationIgnored private var mode = TermPane.Mode.screen
    // SwiftTerm doesn't expose its terminal's size, so keep what sizeChanged last reported
    @ObservationIgnored private var cols = 80
    @ObservationIgnored private var rows = 24
    var ended: String?
    var connected = false
    var fontSize: CGFloat = 14

    override init() {
        super.init()
        view.terminalDelegate = self
        view.nativeBackgroundColor = .init(hex: 0x16171a)
        view.nativeForegroundColor = .init(hex: 0xe6e6e6)
        setFont(12)
    }

    private func setFont(_ size: CGFloat) {
        #if os(macOS)
        view.font = NSFont.monospacedSystemFont(ofSize: size, weight: .regular)
        #else
        view.font = UIFont.monospacedSystemFont(ofSize: size, weight: .regular)
        #endif
    }

    func zoom(_ delta: CGFloat) {
        fontSize = min(24, max(10, fontSize + delta))
        setFont(fontSize)
    }

    func type(_ text: String) {
        guard mode == .pty, connected else { return }
        switch text {
        case "\u{1b}[A": view.sendKeyUp()
        case "\u{1b}[B": view.sendKeyDown()
        case "\u{1b}[C": view.sendKeyRight()
        case "\u{1b}[D": view.sendKeyLeft()
        default: view.send(txt: text)
        }
    }

    func insert(_ text: String) {
        guard mode == .pty, connected else { return }
        view.pasteText(text) // honors bracketed paste; inserting never adds Return
    }

    func output() -> String {
        guard let snapshot = view.terminalContentSnapshot(region: .all) else { return "" }
        return Self.outputText(snapshot.rows.enumerated().map { i, row in
            // Keep spaces at a soft-wrap boundary; the row's display text trims them.
            let continues = i + 1 < snapshot.rows.count && snapshot.rows[i + 1].isWrapped
            let text = continues ? row.cells.filter { $0.width > 0 }.map { $0.isBlank ? " " : $0.text }.joined() : row.text
            return (text, row.isWrapped)
        })
    }

    /// A soft wrap is part of the same line, including long OAuth URLs on a narrow phone.
    static func outputText(_ rows: [(text: String, wrapped: Bool)]) -> String {
        var text = ""
        for (i, row) in rows.enumerated() {
            if i > 0 && !row.wrapped { text += "\n" }
            text += row.text
        }
        return text.trimmingCharacters(in: .newlines)
    }

    static func webURL(_ text: String) -> URL? {
        guard let url = URL(string: text), ["https", "http"].contains(url.scheme?.lowercased() ?? ""), url.host != nil else { return nil }
        return url
    }

    func hideKeyboard() {
        #if os(iOS)
        view.resignFirstResponder()
        #endif
    }

    func showKeyboard() {
        #if os(iOS)
        view.becomeFirstResponder()
        #else
        view.window?.makeFirstResponder(view)
        #endif
    }

    func send(json: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: json), let s = String(data: data, encoding: .utf8) else { return }
        task?.send(.string(s)) { _ in }
    }

    func run(client: FleetClient, name: String, mode: TermPane.Mode) async {
        self.mode = mode
        #if os(iOS)
        view.acceptsInput = mode == .pty
        #endif
        ended = nil
        connected = false
        setFont(mode == .pty ? fontSize : 12)
        try? await Task.sleep(for: .milliseconds(150)) // let the view take its size, so the first cols and rows are real
        let socket = mode == .pty ? client.socket("/ws/pty", ["name": name, "cols": "\(max(cols, 20))", "rows": "\(max(rows, 20))"]) : client.socket("/ws/screen", ["name": name])
        task = socket
        socket.resume()
        if mode == .screen { send(json: ["size": [cols, rows]]) } // a pane nobody has open grows to fill this view
        defer { socket.cancel(with: .goingAway, reason: nil); task = nil; connected = false }
        while !Task.isCancelled {
            guard let message = try? await socket.receive() else {
                if !Task.isCancelled { ended = socket.closeCode.rawValue == 4404 ? "The session has ended." : "Lost the terminal connection." }
                return
            }
            let text: String
            switch message {
            case .string(let s): text = s
            case .data(let d): text = String(decoding: d, as: UTF8.self)
            @unknown default: continue
            }
            if mode == .pty { connected = true; view.feed(text: text); continue }
            if text.hasPrefix("{\"cols\":"), let j = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any], let cols = j["cols"] as? Int {
                fit(cols: cols)
            } else {
                // a whole frame each time: home, clear, draw
                view.feed(text: "\u{1b}[H\u{1b}[2J" + text.trimmingCharacters(in: .newlines).replacingOccurrences(of: "\n", with: "\r\n"))
            }
        }
    }

    /// The pane is wider than this view (it's attached somewhere else): shrink the type until its columns fit.
    private func fit(cols: Int) {
        guard cols > self.cols else { return }
        setFont(max(6, floor(view.font.pointSize * CGFloat(self.cols) / CGFloat(cols) * 10) / 10))
    }

    // MARK: TerminalViewDelegate
    nonisolated func send(source: TerminalView, data: ArraySlice<UInt8>) {
        let text = String(decoding: data, as: UTF8.self)
        Task { @MainActor in if self.mode == .pty { self.task?.send(.string(text)) { _ in } } } // the Screen view never types
    }
    nonisolated func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
        Task { @MainActor in
            self.cols = newCols; self.rows = newRows
            if self.mode == .pty { self.send(json: ["resize": [newCols, newRows]]) }
        }
    }
    nonisolated func setTerminalTitle(source: TerminalView, title: String) {}
    nonisolated func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    nonisolated func scrolled(source: TerminalView, position: Double) {}
    nonisolated func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
    func requestOpenLink(source: TerminalView, request: TerminalLinkRequest) {
        guard let url = Self.webURL(request.link) else { return }
        #if os(iOS)
        UIApplication.shared.open(url)
        #else
        NSWorkspace.shared.open(url)
        #endif
    }
}

#if os(macOS)
struct TermHost: NSViewRepresentable {
    let link: TermLink
    func makeNSView(context: Context) -> TerminalView { link.view }
    func updateNSView(_ view: TerminalView, context: Context) {}
}
#else
struct TermHost: UIViewRepresentable {
    let link: TermLink
    func makeUIView(context: Context) -> TerminalView { link.view }
    func updateUIView(_ view: TerminalView, context: Context) {}
}
#endif

/// Native text editing and selection work even when the running CLI captures touch gestures.
struct TerminalControls: View {
    let link: TermLink
    @State private var editing = false
    @State private var reading = false
    @State private var draft = ""
    @State private var captured = ""

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button("Type / Paste", systemImage: "text.cursor") { link.hideKeyboard(); editing = true }
                    .disabled(!link.connected)
                Button("Copy / Links", systemImage: "doc.on.doc") {
                    link.hideKeyboard(); captured = link.output(); reading = true
                }
                Spacer(minLength: 0)
                Menu("Terminal options", systemImage: "ellipsis.circle") {
                    Button("Show keyboard", systemImage: "keyboard") { link.showKeyboard() }
                    Button("Hide keyboard", systemImage: "keyboard.chevron.compact.down") { link.hideKeyboard() }
                    Button("Larger text", systemImage: "textformat.size.larger") { link.zoom(1) }
                    Button("Smaller text", systemImage: "textformat.size.smaller") { link.zoom(-1) }
                    Divider()
                    Button("Interrupt (Ctrl-C)") { link.type("\u{3}") }
                    Button("End input (Ctrl-D)") { link.type("\u{4}") }
                }.labelStyle(.iconOnly)
            }
            .font(.subheadline)
            HStack(spacing: 4) {
                key("Esc", value: "\u{1b}", label: "Escape")
                key("Tab", value: "\t", label: "Tab")
                key("←", value: "\u{1b}[D", label: "Left arrow")
                key("↓", value: "\u{1b}[B", label: "Down arrow")
                key("↑", value: "\u{1b}[A", label: "Up arrow")
                key("→", value: "\u{1b}[C", label: "Right arrow")
                key("Return", value: "\r", label: "Return")
            }.disabled(!link.connected)
        }
        .buttonStyle(.bordered)
        .padding(.horizontal, 8).padding(.vertical, 4).background(.bar)
        .sheet(isPresented: $editing) {
            NavigationStack {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Paste a command or login code here, then insert it. Tap Return in the terminal when you're ready to submit.")
                        .font(.callout).foregroundStyle(.secondary)
                    TextEditor(text: $draft)
                        .font(.system(size: 16, design: .monospaced))
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .accessibilityLabel("Terminal text")
                        .overlay { RoundedRectangle(cornerRadius: 8).stroke(.secondary.opacity(0.3)).allowsHitTesting(false) }
                    PasteButton(payloadType: String.self) { strings in draft += strings.joined(separator: "\n") }
                        .buttonStyle(.bordered)
                    if !link.connected { Text(link.ended ?? "Connecting to your Mac…").font(.callout).foregroundStyle(.secondary) }
                }
                .padding()
                .navigationTitle("Type / Paste")
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { editing = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Insert") { link.insert(draft); draft = ""; editing = false }
                            .disabled(draft.isEmpty || !link.connected)
                    }
                }
            }
            .frame(minWidth: 300, minHeight: 300)
        }
        .sheet(isPresented: $reading) {
            NavigationStack {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Select text to copy, or tap a login link to open it. This is a snapshot of the terminal.")
                        .font(.callout).foregroundStyle(.secondary).padding(.horizontal)
                    #if os(iOS)
                    TerminalOutputText(text: captured)
                    #else
                    ScrollView { Text(captured).font(.callout.monospaced()).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding() }
                    #endif
                }
                .navigationTitle("Copy / Links")
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Copy all") {
                            #if os(iOS)
                            UIPasteboard.general.string = captured
                            #else
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(captured, forType: .string)
                            #endif
                        }.disabled(captured.isEmpty)
                    }
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { reading = false } }
                }
            }
            .frame(minWidth: 300, minHeight: 300)
        }
    }

    private func key(_ title: String, value: String, label: String) -> some View {
        Button { link.type(value) } label: { Text(title).frame(maxWidth: .infinity, minHeight: 32) }
            .font(.system(size: 14, design: .monospaced)).accessibilityLabel(label)
    }
}

#if os(iOS)
struct TerminalOutputText: UIViewRepresentable {
    let text: String
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.dataDetectorTypes = .link
        view.font = .monospacedSystemFont(ofSize: 16, weight: .regular)
        view.textContainerInset = .init(top: 12, left: 12, bottom: 12, right: 12)
        view.accessibilityLabel = "Terminal output"
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) { if view.text != text { view.text = text } }
}
#endif

/// The full terminal: type straight into the agent's session. Done only closes the view: whatever is running keeps running on the Mac.
/// For the plain shells (More → Terminal) the menu switches between the open ones and starts another; typing exit ends one.
struct FullTerminal: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let name: String
    @State private var cur = ""
    @State private var shells: [String] = []

    /// "terminal", "terminal-2", … (isShell in the server's ws.ts)
    static func shellNo(_ n: String) -> Int? { n == "terminal" ? 1 : n.hasPrefix("terminal-") ? Int(n.dropFirst(9)) : nil }
    static func next(_ open: [String]) -> String {
        let used = Set(open.compactMap(shellNo)); var n = 1; while used.contains(n) { n += 1 }
        return n == 1 ? "terminal" : "terminal-\(n)"
    }
    private var shown: [String] { Array(Set(shells + [cur])).sorted { (Self.shellNo($0) ?? 0) < (Self.shellNo($1) ?? 0) } }

    var body: some View {
        let isShell = Self.shellNo(name) != nil
        NavigationStack {
            TermPane(name: cur.isEmpty ? name : cur, mode: .pty).id(cur)
                .navigationTitle(isShell ? "Shell \(Self.shellNo(cur.isEmpty ? name : cur) ?? 1)" : name)
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                    if isShell {
                        ToolbarItem(placement: .cancellationAction) {
                            Menu("Shells", systemImage: "rectangle.stack") {
                                Picker("Shell", selection: $cur) { ForEach(shown, id: \.self) { Text("Shell \(Self.shellNo($0) ?? 1)").tag($0) } }
                                Button("New shell", systemImage: "plus") { cur = Self.next(shown) }
                            }
                        }
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if isShell { Text("Done only closes this view. What you started keeps running on your Mac.").font(.caption2).foregroundStyle(.secondary).padding(4).frame(maxWidth: .infinity).background(.bar) }
                }
        }
        .onAppear { if cur.isEmpty { cur = name } }
        .task(id: cur) { if isShell, let s: [String] = try? await fleet.client?.get("/api/shells") { shells = s } }
    }
}
