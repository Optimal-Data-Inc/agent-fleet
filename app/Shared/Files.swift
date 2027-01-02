import AVKit
import PDFKit
import SwiftUI

/// A file an agent mentioned, to open from the folder its conversation runs in.
struct FileRef: Identifiable, Hashable { var id: String { cwd + "|" + path }; let cwd: String; let path: String }

enum FilePaths {
    // a/b/c.md, ./x.ts, ~/notes/y.txt, /abs/z.py, README.md, optionally :12 or :12-30 (CODE_PATH in the web's files.tsx)
    static let path = #/^(?:~\/|\.{1,2}\/|\/)?(?:[^\s`\/]+\/)*[^\s`\/]+\.[A-Za-z]\w{0,7}(?::\d+(?:-\d+)?)?$/#
    static func isPath(_ s: String) -> Bool { s.first?.isNumber != true && s.wholeMatch(of: path) != nil }
    /// Inline `code` that is a file name becomes a link the chat opens in the file viewer.
    // ponytail: only `code` spans, not bare paths in plain text; add a scan of plain runs if those matter
    static func link(_ a: AttributedString) -> AttributedString {
        var a = a
        for run in a.runs where run.inlinePresentationIntent?.contains(.code) == true && run.link == nil {
            let s = String(a[run.range].characters)
            if isPath(s) { a[run.range].link = URL(string: "fleetfile:///?p=" + FleetClient.enc(s)) }
        }
        return a
    }
    static func ref(_ url: URL, cwd: String?) -> FileRef? {
        guard url.scheme == "fleetfile", let cwd, let p = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "p" })?.value else { return nil }
        return FileRef(cwd: cwd, path: p)
    }
}

/// A picture on the Mac, fetched with the access key (the server's own uploads, or a file in an agent's folder).
struct RemoteImage: View {
    @Environment(Fleet.self) private var fleet
    let path: String
    @State private var image: Image?
    @State private var failed = false
    var body: some View {
        Group {
            if let image { image.resizable().scaledToFit() }
            else if failed { Label("Picture not available", systemImage: "photo").font(.footnote) }
            else { ProgressView().frame(height: 80) }
        }
        .task(id: path) {
            guard let c = fleet.client, let d = try? await c.data(c.request("GET", path)) else { failed = true; return }
            #if os(macOS)
            if let i = NSImage(data: d) { image = Image(nsImage: i) } else { failed = true }
            #else
            if let i = UIImage(data: d) { image = Image(uiImage: i) } else { failed = true }
            #endif
        }
    }
}

/// A PDF on the Mac, fetched with the access key and shown page by page.
struct RemotePDF: View {
    @Environment(Fleet.self) private var fleet
    let path: String
    @State private var document: PDFDocument?
    @State private var error = ""
    var body: some View {
        Group {
            if let document { PDFPages(document: document) }
            else if !error.isEmpty { ContentUnavailableView("PDF not available", systemImage: "doc", description: Text(error)) }
            else { ProgressView() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: path) {
            document = nil; error = ""
            guard let c = fleet.client else { return }
            do {
                document = PDFDocument(data: try await c.data(c.request("GET", path)))
                if document == nil { error = "It isn't a readable PDF." }
            } catch is CancellationError {} catch let e { error = e.localizedDescription }
        }
    }
}

#if os(macOS)
private struct PDFPages: NSViewRepresentable {
    let document: PDFDocument
    func makeNSView(context: Context) -> PDFView { let v = PDFView(); v.autoScales = true; return v }
    func updateNSView(_ v: PDFView, context: Context) { if v.document !== document { v.document = document } }
}
#else
private struct PDFPages: UIViewRepresentable {
    let document: PDFDocument
    func makeUIView(context: Context) -> PDFView { let v = PDFView(); v.autoScales = true; return v }
    func updateUIView(_ v: PDFView, context: Context) { if v.document !== document { v.document = document } }
}
#endif

/// A video on the Mac, played as it streams; Save or share fetches the whole file (to Photos, or straight to an app).
struct RemoteVideo: View {
    @Environment(Fleet.self) private var fleet
    let path: String
    let name: String
    @State private var player: AVPlayer?
    @State private var saved: URL?
    @State private var busy = false
    var body: some View {
        VStack(spacing: 14) {
            VideoPlayer(player: player)
            if let saved { ShareLink(item: saved) { Label("Save or share", systemImage: "square.and.arrow.up") }.buttonStyle(.borderedProminent) }
            else { Button(busy ? "Getting the video…" : "Get it to save or share", systemImage: "arrow.down.circle", action: fetch).buttonStyle(.bordered).disabled(busy) }
        }
        .padding(.bottom)
        .task(id: path) {
            guard let c = fleet.client, let url = URL(string: path, relativeTo: c.conn.base) else { return }
            #if os(iOS)
            try? AVAudioSession.sharedInstance().setCategory(.playback) // heard with the silent switch on
            #endif
            player = AVPlayer(playerItem: AVPlayerItem(asset: AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": ["x-fleet-key": c.conn.key]])))
        }
        .onDisappear { player?.pause(); if let saved { try? FileManager.default.removeItem(at: saved.deletingLastPathComponent()) } }
    }
    private func fetch() {
        guard let c = fleet.client else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let (tmp, res) = try await c.session.download(for: c.request("GET", path))
                guard (res as? HTTPURLResponse)?.statusCode == 200 else { throw FleetError.server("Couldn't get the video", 0) }
                let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let to = dir.appendingPathComponent(name)
                try FileManager.default.moveItem(at: tmp, to: to)
                saved = to
            } catch { fleet.toast = error.localizedDescription }
        }
    }
}

/// Read one file: text with line numbers, markdown formatted, pictures and PDFs shown. A name that isn't where the agent said offers the matches.
struct FileViewer: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let ref: FileRef
    struct Loaded: Decodable { let path: String; let rel: String; let text: String }
    @State private var path = ""
    @State private var file: Loaded?
    @State private var error = ""
    @State private var choices: [String] = []
    @State private var binary = false
    @State private var raw = false

    private var bare: String { path.replacing(#/:\d+(-\d+)?$/#, with: "") }
    private var lines: ClosedRange<Int>? {
        guard let m = path.firstMatch(of: #/:(\d+)(?:-(\d+))?$/#), let a = Int(m.1) else { return nil }
        return a...max(a, m.2.flatMap { Int($0) } ?? a)
    }
    private var isImage: Bool { ["png", "jpg", "jpeg", "gif", "webp", "heic"].contains(bare.split(separator: ".").last?.lowercased() ?? "") }
    private var isVideo: Bool { ["mp4", "m4v", "mov"].contains(bare.split(separator: ".").last?.lowercased() ?? "") }
    private var isPDF: Bool { bare.lowercased().hasSuffix(".pdf") }
    private func q(_ extra: String) -> String { "cwd=\(FleetClient.enc(ref.cwd))&\(extra)" }

    var body: some View {
        NavigationStack {
            Group {
                if binary {
                    if isImage { ScrollView { RemoteImage(path: "/api/files/raw?" + q("path=\(FleetClient.enc(bare))")).padding() } }
                    else if isPDF { RemotePDF(path: "/api/files/raw?" + q("path=\(FleetClient.enc(bare))")) }
                    else if isVideo { RemoteVideo(path: "/api/files/raw?" + q("path=\(FleetClient.enc(bare))"), name: bare.split(separator: "/").last.map(String.init) ?? "video.mp4") }
                    else { ContentUnavailableView("Can't show this file here", systemImage: "doc", description: Text("It isn't text, a picture or a PDF. Open it on your Mac.")) }
                } else if !error.isEmpty {
                    List {
                        Text(choices.isEmpty ? error : "Which \(bare.split(separator: "/").last.map(String.init) ?? bare)?")
                        ForEach(choices, id: \.self) { c in
                            Button { path = c } label: { VStack(alignment: .leading) { Text(c.split(separator: "/").last.map(String.init) ?? c).fontWeight(.semibold); Text(c).font(.caption).foregroundStyle(.secondary) } }
                        }
                    }
                } else if let file {
                    if file.path.contains(#/\.(md|markdown|mdx)$/#) && lines == nil && !raw {
                        ScrollView { MarkdownText(file.text).padding().frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled) }
                    } else { code(file.text) }
                } else { ProgressView() }
            }
            .navigationTitle(file?.rel ?? bare)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                if let file {
                    ToolbarItem(placement: .primaryAction) {
                        Menu("More", systemImage: "ellipsis.circle") {
                            Button("Copy path") { Clipboard.copy(file.path) }
                            Button("Copy text") { Clipboard.copy(file.text) }
                            if file.path.contains(#/\.(md|markdown|mdx)$/#) { Button(raw ? "Formatted" : "Plain text") { raw.toggle() } }
                        }
                    }
                }
            }
        }
        .task(id: path) { await load() }
        .onAppear { if path.isEmpty { path = ref.path } }
        #if os(macOS)
        .frame(minWidth: 720, minHeight: 560)
        #endif
    }

    private func code(_ text: String) -> some View {
        let all = text.split(separator: "\n", omittingEmptySubsequences: false)
        return ScrollViewReader { proxy in
            ScrollView([.vertical, .horizontal]) {
                // ponytail: every line is a view; files are capped at 2 MB by the server, fine until someone opens a 50,000-line log
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(all.enumerated()), id: \.offset) { i, l in
                        HStack(alignment: .top, spacing: 8) {
                            Text("\(i + 1)").foregroundStyle(.secondary).frame(width: 36, alignment: .trailing)
                            Text(l.isEmpty ? " " : String(l))
                        }
                        .background(lines?.contains(i + 1) == true ? Color.fleetAmber.opacity(0.25) : .clear).id(i + 1)
                    }
                }.font(.system(size: 12, design: .monospaced)).padding(8).textSelection(.enabled)
            }
            .onAppear { if let first = lines?.lowerBound { proxy.scrollTo(first, anchor: .center) } }
        }
    }

    private func load() async {
        guard !path.isEmpty, let c = fleet.client else { return }
        file = nil; error = ""; choices = []; binary = false
        if isImage || isPDF { binary = true; return } // a small PDF would otherwise read as its source
        do { file = try await c.get("/api/files/read?" + q("path=\(FleetClient.enc(path))")) } catch let e {
            let message = e.localizedDescription
            if message.contains("isn't a text file") || message.contains("is over 2 MB") { binary = true; return }
            let name = bare.split(separator: "/").last.map(String.init) ?? bare
            let found: [String] = message.contains("no such file") ? ((try? await c.get("/api/files/search?" + q("q=\(FleetClient.enc(name))"))) ?? []) : []
            let exact = found.filter { $0.split(separator: "/").last.map(String.init) == name }
            if exact.count == 1 { path = exact[0] + (path.firstMatch(of: #/:\d+(-\d+)?$/#).map { String($0.0) } ?? ""); return }
            choices = exact.isEmpty ? found : exact; error = message
        }
    }
}

enum Clipboard {
    #if os(macOS)
    @MainActor static var board = NSPasteboard.general // the tests use their own, so they never touch what you copied
    #endif
    @MainActor static func copy(_ s: String) {
        #if os(macOS)
        board.clearContents(); board.setString(s, forType: .string)
        #else
        UIPasteboard.general.string = s
        #endif
    }
}

/// The Files tab of an agent: search its folder by file name, tap a result to read it.
struct FilesView: View {
    @Environment(Fleet.self) private var fleet
    let cwd: String
    @State private var query = ""
    @State private var hits: [String]?
    @State private var error = ""
    @State private var open: FileRef?
    var body: some View {
        List {
            if !error.isEmpty { Text(error).foregroundStyle(.secondary) }
            ForEach(hits ?? [], id: \.self) { h in
                Button { open = FileRef(cwd: cwd, path: h) } label: {
                    VStack(alignment: .leading) { Text(h.split(separator: "/").last.map(String.init) ?? h).fontWeight(.semibold); Text(h.split(separator: "/").dropLast().joined(separator: "/")).font(.caption).foregroundStyle(.secondary) }
                }.buttonStyle(.plain)
            }
            if let hits, hits.isEmpty { Text("No file names match “\(query)”.").foregroundStyle(.secondary) }
            if hits == nil && error.isEmpty { Text("Searches file names in this agent's folder (skips node_modules, build output and secrets). Files the agent mentions in Chat open with a tap.").font(.footnote).foregroundStyle(.secondary) }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            TextField("Find a file in \(cwd.split(separator: "/").last.map(String.init) ?? "~")… (spec, plan, README)", text: $query)
                .textFieldStyle(.roundedBorder).autocorrectionDisabled().padding(.horizontal).padding(.vertical, 6).background(.bar)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
        }
        .task(id: query) {
            guard !query.trimmingCharacters(in: .whitespaces).isEmpty else { hits = nil; return }
            try? await Task.sleep(for: .milliseconds(250)); if Task.isCancelled { return }
            do { hits = try await fleet.client?.get("/api/files/search?cwd=\(FleetClient.enc(cwd))&q=\(FleetClient.enc(query))"); error = "" } catch is CancellationError {} catch let e { error = e.localizedDescription }
        }
        .sheet(item: $open) { FileViewer(ref: $0) }
    }
}
