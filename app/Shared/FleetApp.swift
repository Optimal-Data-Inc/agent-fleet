import SwiftUI

@main
struct FleetApp: App {
    @State private var fleet = Fleet()
    #if os(macOS) && DEBUG
    init() { if Snapshot.unattended { NSApplication.shared.setActivationPolicy(.accessory) } } // before the first window, so it never takes focus
    #endif
    #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    #endif
    var body: some Scene {
        WindowGroup {
            #if DEBUG && os(iOS)
            if ProcessInfo.processInfo.environment["FLEET_TERMINAL_TOUCH_TEST"] == "1" {
                TerminalTouchFixture()
            } else {
                RootView().environment(fleet)
            }
            #elseif os(macOS)
            RootView().environment(fleet).handlesExternalEvents(preferring: ["*"], allowing: ["*"]) // a fleet:// link goes to the open window, not a new one
            #else
            RootView().environment(fleet)
            #endif
        }
        #if os(macOS)
        .defaultSize(width: 1180, height: 760)
        #endif
    }
}
