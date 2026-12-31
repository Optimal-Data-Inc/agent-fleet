#if DEBUG
import AppKit

/// For checking the app without a person at the screen: FLEET_SNAPSHOT=/path/out.png makes the app save a picture of
/// its own window a few seconds after launch, then quit. FLEET_SELECT=<agent> opens that agent first.
enum Snapshot {
    static let path = ProcessInfo.processInfo.environment["FLEET_SNAPSHOT"]
    static let select = ProcessInfo.processInfo.environment["FLEET_SELECT"].flatMap { $0.isEmpty ? nil : $0 }
    /// A snapshot or a test run: nobody is meant to see or touch this copy, and it must not take the screen from the person at the Mac.
    static let unattended = path != nil || ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    @MainActor static func hide() {
        guard unattended else { return }
        NSApp.setActivationPolicy(.accessory) // no Dock icon, never comes to the front
        for w in NSApp.windows { w.alphaValue = 0; w.ignoresMouseEvents = true; w.orderBack(nil) } // still laid out and drawn into its layers
    }
    @MainActor static func run() async {
        hide()
        guard let path else { return }
        try? await Task.sleep(for: .seconds(Double(ProcessInfo.processInfo.environment["FLEET_SNAPSHOT_WAIT"] ?? "") ?? 6))
        guard let window = NSApp.windows.first(where: { $0.contentView != nil && $0.isVisible }) ?? NSApp.windows.first, let view = window.contentView?.superview ?? window.contentView,
              let layer = view.layer else { exit(2) }
        // the layer tree, not cacheDisplay: lists and sidebars are layer-backed and come out blank or clipped otherwise
        let scale: CGFloat = 2, size = view.bounds.size
        guard let ctx = CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale), bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { exit(2) }
        ctx.setFillColor(NSColor.windowBackgroundColor.cgColor); ctx.fill(CGRect(x: 0, y: 0, width: ctx.width, height: ctx.height))
        ctx.scaleBy(x: scale, y: scale)
        if !layer.isGeometryFlipped && view.isFlipped { ctx.translateBy(x: 0, y: size.height); ctx.scaleBy(x: 1, y: -1) }
        layer.render(in: ctx)
        guard let image = ctx.makeImage() else { exit(2) }
        try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
        exit(0)
    }
}
#endif
