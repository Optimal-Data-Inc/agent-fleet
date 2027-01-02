import SwiftUI

// Optimal's colors (the spec's Look table). Everything on screen takes its color from here.
extension Color {
    init(light: UInt32, dark: UInt32) {
        #if os(macOS)
        self.init(nsColor: NSColor(name: nil) { $0.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(hex: dark) : NSColor(hex: light) })
        #else
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
        #endif
    }
    static let fleetGreen = Color(light: 0x16a34a, dark: 0x22c55e)
    static let fleetNavy = Color(light: 0x1a2744, dark: 0x243352)
    static let fleetTitle = Color(light: 0x1a2744, dark: 0xf0f0f0)
    static let fleetAmber = Color(light: 0xd97706, dark: 0xd97706)
    static let fleetBack = Color(light: 0xf3f4f6, dark: 0x050505)
    static let fleetCard = Color(light: 0xffffff, dark: 0x111418)
    static let fleetChip = Color(light: 0xeef0f3, dark: 0x1e2228)
    static let fleetScreen = Color(light: 0x16171a, dark: 0x16171a)
}

#if os(macOS)
extension NSColor { convenience init(hex: UInt32) { self.init(srgbRed: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1) } }
#else
extension UIColor { convenience init(hex: UInt32) { self.init(red: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1) } }
#endif

extension Status {
    var label: String {
        switch self {
        case .needsYou: "Needs you"; case .working: "Working"; case .waiting: "Waiting on a job"; case .ready: "Ready"
        case .done: "Done"; case .crashed: "Crashed"; case .unknown: "Outside Fleet"
        }
    }
    var color: Color {
        switch self {
        case .needsYou: .fleetAmber; case .crashed: .red; case .working, .waiting: .fleetGreen
        case .ready, .done: Color(light: 0x3b82f6, dark: 0x60a5fa); case .unknown: .gray
        }
    }
}

/// The rounded square in front of every agent: its tool's logo on the tool's color, with a dot for its status.
struct AgentTile: View {
    let tool: String
    var status: Status?
    var size: CGFloat = 32

    static let colors: [String: Color] = ["claude": Color(light: 0xd97757, dark: 0xd97757), "codex": Color(light: 0x111111, dark: 0x2a2a2a),
                                          "cursor": Color(light: 0x2b2b2b, dark: 0x3a3a3a), "copilot": Color(light: 0x6e40c9, dark: 0x6e40c9), "agy": Color(light: 0x4285f4, dark: 0x4285f4)]
    var body: some View {
        Group {
            if Self.colors[tool] != nil { Image("tool-\(tool)").resizable().scaledToFit().padding(size * 0.19) } else { Text("?").font(.system(size: size * 0.45, weight: .bold)) }
        }
        .foregroundStyle(.white)
        .frame(width: size, height: size)
        .background(Self.colors[tool] ?? .gray, in: RoundedRectangle(cornerRadius: size * 0.28))
        .overlay(alignment: .bottomTrailing) {
            if let status {
                Circle().fill(status.color).frame(width: size * 0.34, height: size * 0.34)
                    .overlay(Circle().stroke(Color.fleetCard, lineWidth: 2)).offset(x: 3, y: 3)
                    .accessibilityLabel(status.label)
            }
        }
    }
}

/// A text box in a Form. On the Mac a Form shows a TextField's title as a fixed label to its left and pushes what you type
/// to the right; this puts the hint inside the box, where it clears as you type, as on the iPhone.
struct FormField: View {
    let hint: String
    @Binding var text: String
    var axis: Axis = .horizontal
    init(_ hint: String, text: Binding<String>, axis: Axis = .horizontal) { self.hint = hint; _text = text; self.axis = axis }
    var body: some View { TextField(hint, text: $text, prompt: Text(hint), axis: axis).labelsHidden() }
}

/// How wide the Mac's list column may be: never gone, never most of the window.
enum ListWidth {
    static func clamp(_ width: Double) -> Double { min(max(width, 220), 520) }
}

/// A list beside what's picked in it, inside a tab.
struct ListDetail<L: View, D: View>: View {
    @ViewBuilder var list: L
    @ViewBuilder var detail: D
    #if os(macOS)
    @AppStorage("listWidth") private var saved = 300.0
    @State private var dragStart: Double?
    private var width: Double { ListWidth.clamp(saved) }
    #endif
    var body: some View {
        #if os(macOS)
        // Not a NavigationSplitView on the Mac: inside the tab sidebar (itself a split view) macOS 27 inset the detail twice,
        // which pushed a whole chat to the right, and a saved "collapsed" layout could hide the list with no way back.
        HStack(spacing: 0) {
            NavigationStack { list }.frame(width: width)
            // a hand-made handle for the same reason: HSplitView can't keep one saved width across all three pages
            Divider().overlay {
                Color.clear.frame(width: 8).contentShape(Rectangle())
                    .pointerStyle(.columnResize)
                    // global: the handle moves with the width, so its own coordinates would make the drag jitter
                    .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global)
                        .onChanged {
                            let start = dragStart ?? width
                            dragStart = start
                            saved = ListWidth.clamp(start + $0.translation.width)
                        }
                        .onEnded { _ in dragStart = nil })
                    .accessibilityElement()
                    .accessibilityLabel("Resize list")
                    .accessibilityValue("\(Int(width)) points")
                    .accessibilityAdjustableAction { saved = ListWidth.clamp(width + ($0 == .increment ? 20 : -20)) }
            }
            .zIndex(1) // the grab area overlaps the detail, which would otherwise take its clicks
            detail.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        #else
        NavigationSplitView { list } detail: { detail }
        #endif
    }
}
