import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// "Save to Fleet" in the share sheet. Whatever was shared goes to the Mac as a note: a link lands in Team → Shared,
/// anything else in Brain Dump (the server's file()). It reads the pairing the app saved, through the shared keychain group.
final class ShareViewController: UIViewController {
    private let state = ShareState()

    override func viewDidLoad() {
        super.viewDidLoad()
        let host = UIHostingController(rootView: ShareStatus(state: state) { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) })
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        Task { @MainActor in
            do {
                let text = await Self.text(from: items)
                guard !text.isEmpty else { throw FleetError.server("There's nothing here Fleet can save.", 0) }
                guard let conn = Pairing.load() else { throw FleetError.server("Open Fleet and pair it with your Mac first.", 0) }
                state.queued = !(try await FleetClient(conn: conn).note(["text": text]))
                state.phase = .saved
                try? await Task.sleep(for: .seconds(0.9))
                extensionContext?.completeRequest(returningItems: nil)
            } catch { state.phase = .failed(error.localizedDescription) }
        }
    }

    /// The page title or selected text, then any links, each once.
    static func text(from items: [NSExtensionItem]) async -> String {
        var parts: [String] = []
        func add(_ s: String?) { if let s = s?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty, !parts.contains(s) { parts.append(s) } }
        for item in items {
            add(item.attributedContentText?.string)
            for p in item.attachments ?? [] {
                if p.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    add(((try? await p.loadItem(forTypeIdentifier: UTType.url.identifier)) as? URL).flatMap { $0.isFileURL ? nil : $0.absoluteString })
                } else if p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    add((try? await p.loadItem(forTypeIdentifier: UTType.plainText.identifier)) as? String)
                }
            }
        }
        return String(parts.joined(separator: "\n\n").prefix(10_000)) // the server's limit for one note
    }
}

@Observable final class ShareState {
    enum Phase: Equatable { case saving, saved, failed(String) }
    var phase = Phase.saving
    var queued = false
}

struct ShareStatus: View {
    let state: ShareState
    let close: () -> Void
    var body: some View {
        VStack(spacing: 14) {
            switch state.phase {
            case .saving: ProgressView(); Text("Saving to Fleet…")
            case .saved: Image(systemName: "checkmark.circle.fill").font(.largeTitle).foregroundStyle(.green); Text("Saved to Fleet")
                if state.queued { Text("Your Mac is off. It goes there when it's back.").font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center) }
            case .failed(let why):
                Image(systemName: "exclamationmark.triangle.fill").font(.largeTitle).foregroundStyle(.orange)
                Text("Not saved").font(.headline)
                Text(why).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                Button("Close", action: close).buttonStyle(.borderedProminent).tint(.green)
            }
        }
        .padding(28).frame(maxWidth: .infinity, maxHeight: .infinity).background(.regularMaterial)
    }
}
