import SwiftUI
import VisionKit

/// First run on the phone: scan the code the Mac shows (Fleet → More → Pair an iPhone), or paste the link.
struct PairView: View {
    @Environment(Fleet.self) private var fleet
    @State private var link = ""
    @State private var scanning = false
    @State private var busy = false
    @State private var error = ""

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            Image(systemName: "rectangle.stack.fill").font(.system(size: 54)).foregroundStyle(Color.fleetGreen)
            Text("Fleet").font(.largeTitle.bold()).foregroundStyle(Color.fleetTitle)
            Text(fleet.locked ? "This iPhone isn't paired with your Mac any more." : "Pair this iPhone with the Mac that runs your agents.")
                .multilineTextAlignment(.center).foregroundStyle(.secondary)
            Text("On the Mac, open Fleet → More → Pair an iPhone.").font(.footnote).foregroundStyle(.secondary)
            if DataScannerViewController.isSupported {
                Button("Scan the code", systemImage: "qrcode.viewfinder") { scanning = true }.buttonStyle(.borderedProminent).controlSize(.large)
            }
            HStack {
                TextField("Or paste the link", text: $link).textFieldStyle(.roundedBorder).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                Button("Pair") { pair(link) }.disabled(link.isEmpty || busy)
            }
            if busy { ProgressView() }
            if !error.isEmpty { Text(error).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }
            Spacer(); Spacer()
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.fleetBack)
        .sheet(isPresented: $scanning) { Scanner { scanning = false; pair($0) }.ignoresSafeArea() }
    }

    private func pair(_ text: String) {
        guard Connection(link: text) != nil || Connection.pairCode(link: text) != nil else { error = "That isn't a Fleet pairing link. It looks like https://your-mac…/?pair=…"; return }
        busy = true; error = ""
        Task {
            do {
                guard let conn = try await Connection.from(link: text) else { return }
                try await fleet.pair(conn)
            } catch FleetError.locked { error = "The Mac refused that key. Make a new pairing link and try again."
            } catch FleetError.unreachable { error = "Can't reach your Mac. Is Tailscale on, on this iPhone?"
            } catch let e { error = e.localizedDescription }
            busy = false
        }
    }
}

struct Scanner: UIViewControllerRepresentable {
    let found: (String) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(found: found) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let c = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        c.delegate = context.coordinator
        try? c.startScanning()
        return c
    }
    func updateUIViewController(_ c: DataScannerViewController, context: Context) {}
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: (String) -> Void
        var done = false
        init(found: @escaping (String) -> Void) { self.found = found }
        func dataScanner(_ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]) {
            for case .barcode(let code) in added where !done {
                if let s = code.payloadStringValue, Connection(link: s) != nil || Connection.pairCode(link: s) != nil { done = true; scanner.stopScanning(); found(s) }
            }
        }
    }
}
