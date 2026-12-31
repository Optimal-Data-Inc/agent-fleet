import SwiftUI
import WebKit

// Small screens agents build to ask you things faster than chat (fleet tool open; server side: dashboard/server/tools.ts).

/// The card on an agent's page: open its tool, or, once you've answered, keep the tool for every agent.
struct ToolBox: View {
    @Environment(Fleet.self) private var fleet
    let ask: ToolAsk
    let agent: String
    @State private var open = false
    @State private var busy = false
    @State private var error = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label(ask.answered ? "Sent. Keep this tool?" : ask.count > 0 ? "\(ask.count) to answer" : "Needs your answers", systemImage: ask.answered ? "checkmark.circle.fill" : "hand.tap.fill").font(.subheadline.weight(.semibold))
                Spacer()
                Button(ask.answered ? "No thanks" : "Not now") { send("DELETE", "/api/tool-asks/\(ask.id)") }.font(.footnote).disabled(busy)
            }
            Text(ask.answered ? (ask.kept ? "This is a changed version of “\(ask.name)”. Keep replaces the one agents use now." : "Agents can use “\(ask.name)” again if you keep it.") : ask.why).font(.footnote).foregroundStyle(.secondary)
            Button(ask.answered ? "Keep" : ask.started ? "Continue" : "Open") { if ask.answered { send("POST", "/api/tool-asks/\(ask.id)/keep") } else { open = true } }
                .buttonStyle(.borderedProminent).tint(.fleetGreen).disabled(busy)
            if !error.isEmpty { Text(error).font(.footnote).foregroundStyle(.red) }
        }
        .padding().frame(maxWidth: .infinity, alignment: .leading).background(.bar)
        #if os(iOS)
        .fullScreenCover(isPresented: $open) { ToolScreen(ask: ask, agent: agent) }
        #else
        .sheet(isPresented: $open) { ToolScreen(ask: ask, agent: agent).frame(minWidth: 460, minHeight: 680) }
        #endif
    }

    private func send(_ method: String, _ path: String) {
        guard let client = fleet.client else { return }
        busy = true; error = ""
        Task {
            do { try await client.run(method, path); await fleet.refresh(all: false) } catch let e { error = e.localizedDescription }
            busy = false
        }
    }
}

/// Carries what a tool sends to the Mac: progress one save at a time (only the newest matters), then the answer.
@MainActor @Observable final class ToolLink {
    let id: String
    let client: FleetClient?
    var problem = ""
    var unsent: Any? // the answer, until the Mac has it
    var done = false
    @ObservationIgnored private var newest: Any?
    @ObservationIgnored private var saving = false

    init(id: String, client: FleetClient?) { self.id = id; self.client = client }

    func got(_ kind: String, _ json: String) {
        guard let value = try? JSONSerialization.jsonObject(with: Data(json.utf8), options: .fragmentsAllowed) else { return }
        if kind == "answer" { unsent = value; answer() } else if kind == "save", unsent == nil { newest = value; save() }
    }
    private func save() {
        guard !saving, let client else { return }
        saving = true
        Task { // keeps going after the screen closes, so the last tap is saved too
            var tries = 0
            while let v = newest, unsent == nil, tries < 20 {
                newest = nil
                do { try await client.run("PUT", "/api/tool-asks/\(id)/state", ["value": v]); problem = ""; tries = 0
                } catch FleetError.server(let m, _) { problem = m; break
                } catch {
                    problem = "Can't reach your Mac. Your last answers aren't saved yet."
                    if newest == nil { newest = v }
                    tries += 1
                    try? await Task.sleep(for: .seconds(3))
                }
            }
            saving = false
        }
    }
    func answer() {
        guard let client, let v = unsent else { return }
        problem = ""
        Task {
            do { try await client.run("POST", "/api/tool-asks/\(id)/answer", ["value": v]); done = true } catch { problem = error.localizedDescription }
        }
    }
}

struct ToolScreen: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let ask: ToolAsk
    let agent: String
    @State private var page: String?
    @State private var link: ToolLink?
    @State private var error = ""

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let link, !link.problem.isEmpty {
                    HStack {
                        Text(link.problem).font(.footnote)
                        Spacer()
                        if link.unsent != nil { Button("Send again") { link.answer() }.buttonStyle(.bordered) }
                    }.padding(10).background(Color.fleetAmber.opacity(0.18))
                }
                if let page, let link { ToolWeb(page: page, got: link.got).ignoresSafeArea(edges: .bottom).disabled(link.unsent != nil)
                } else if !error.isEmpty { ContentUnavailableView(error, systemImage: "exclamationmark.triangle")
                } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            }
            .background(Color.fleetBack)
            .navigationTitle("From \(agent)")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
        .task {
            guard page == nil, let client = fleet.client else { return }
            struct Page: Decodable { let page: String }
            link = ToolLink(id: ask.id, client: client)
            do { let p: Page = try await client.get("/api/tool-asks/\(ask.id)"); page = p.page } catch let e { error = e.localizedDescription }
        }
        .onChange(of: link?.done) { if link?.done == true { dismiss(); Task { await fleet.refresh(all: false) } } }
    }
}

/// The tool's page on its own: no cookies, no Fleet key, and it can't go anywhere else. All it can do is post to `got`.
struct ToolWeb {
    let page: String
    let got: (String, String) -> Void

    final class Guard: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        let got: (String, String) -> Void
        private var loaded = false
        init(got: @escaping (String, String) -> Void) { self.got = got }
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            let first = !loaded && action.request.url?.absoluteString == "about:blank" // the page itself
            loaded = true
            decisionHandler(first ? .allow : .cancel)
        }
        func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
            if let b = m.body as? [String: Any], let kind = b["kind"] as? String, let value = b["value"] as? String { got(kind, value) }
        }
    }
    func makeCoordinator() -> Guard { Guard(got: got) }
    @MainActor static func view(_ page: String, _ keeper: Guard) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(keeper, name: "fleet")
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = keeper
        web.loadHTMLString(page, baseURL: nil)
        return web
    }
}
#if os(macOS)
extension ToolWeb: NSViewRepresentable {
    func makeNSView(context: Context) -> WKWebView { Self.view(page, context.coordinator) }
    func updateNSView(_ v: WKWebView, context: Context) {}
    static func dismantleNSView(_ v: WKWebView, coordinator: Guard) { v.configuration.userContentController.removeAllScriptMessageHandlers() }
}
#else
extension ToolWeb: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView {
        let v = Self.view(page, context.coordinator)
        v.scrollView.bounces = false; v.isOpaque = false; v.backgroundColor = .clear
        v.scrollView.contentInsetAdjustmentBehavior = .never // the page leaves room for the home bar itself
        return v
    }
    func updateUIView(_ v: WKWebView, context: Context) {}
    static func dismantleUIView(_ v: WKWebView, coordinator: Guard) { v.configuration.userContentController.removeAllScriptMessageHandlers() }
}
#endif

/// More → Tools: the ones you kept, which any agent can open.
struct ToolsPage: View {
    @Environment(Fleet.self) private var fleet
    struct Kept: Decodable, Identifiable { var id: String { name }; let name: String; let about: String }
    @State private var tools: [Kept]?

    var body: some View {
        List {
            ForEach(tools ?? []) { t in
                VStack(alignment: .leading, spacing: 2) { Text(t.name).fontWeight(.medium); Text(t.about).font(.footnote).foregroundStyle(.secondary) }
                    .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { delete(t) } }
                    .contextMenu { Button("Delete", systemImage: "trash", role: .destructive) { delete(t) } }
            }
        }
        .overlay {
            if let tools { if tools.isEmpty { ContentUnavailableView("No tools yet", systemImage: "hand.tap", description: Text("When an agent builds a small screen to ask you something, tap Keep on it and every agent can use it.")) } } else { ProgressView() }
        }
        .navigationTitle("Tools")
        .task { await load() }
    }
    private func load() async { do { tools = try await fleet.client?.get("/api/tools") } catch { fleet.toast = error.localizedDescription; tools = tools ?? [] } }
    private func delete(_ t: Kept) { fleet.act { try await $0.run("DELETE", "/api/tools/\(t.name)"); await load() } }
}
