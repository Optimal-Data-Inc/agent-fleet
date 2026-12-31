#if DEBUG && os(iOS)
import SwiftUI
import SwiftTerm

/// An offline surface for the real iOS touch tests; never contacts a shell.
struct TerminalTouchFixture: View {
    @State private var model = TerminalTouchFixtureModel()
    var body: some View {
        VStack {
            TerminalTouchFixtureHost(view: model.view)
            Text("Received: " + model.received).accessibilityIdentifier("paste-result")
        }.padding()
    }
}

private struct TerminalTouchFixtureHost: UIViewRepresentable {
    let view: TouchTerminalView
    func makeUIView(context: Context) -> TouchTerminalView { view }
    func updateUIView(_ view: TouchTerminalView, context: Context) {}
}

@MainActor @Observable
private final class TerminalTouchFixtureModel: NSObject, TerminalViewDelegate {
    let view = TouchTerminalView(frame: .init(x: 0, y: 0, width: 360, height: 500))
    var received = ""
    override init() {
        super.init()
        view.acceptsInput = true
        view.terminalDelegate = self
        view.font = .monospacedSystemFont(ofSize: 16, weight: .regular)
        view.accessibilityIdentifier = "touch-terminal"
        view.feed(text: "\u{1b}[2 qsample text to select\r\n\r\nPaste here: ")
    }
    nonisolated func send(source: TerminalView, data: ArraySlice<UInt8>) {
        let text = String(decoding: data, as: UTF8.self)
        Task { @MainActor in self.received += text }
    }
    nonisolated func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {}
    nonisolated func setTerminalTitle(source: TerminalView, title: String) {}
    nonisolated func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    nonisolated func scrolled(source: TerminalView, position: Double) {}
    nonisolated func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
}
#endif
