import Foundation
import Security
import SwiftUI

// What the watch knows about the agents: the list the iPhone last sent, kept so the app opens on something and the
// watch-face complications (WatchWidgets/) can read it. This file is in both the Watch app and its complications.

struct WatchAgent: Identifiable, Hashable {
    var id: String { name }
    let name: String; let status: String; let line: String; let since: Double; let age: String; let tool: String
    let replies: [[String]] // [key, label]
    init?(_ d: [String: Any]) {
        guard let name = d["name"] as? String else { return nil }
        self.name = name; status = d["status"] as? String ?? ""; line = d["line"] as? String ?? ""; since = d["since"] as? Double ?? 0
        age = d["age"] as? String ?? ""; tool = d["tool"] as? String ?? ""; replies = (d["replies"] as? [[String]] ?? []).filter { $0.count == 2 }
    }
    var needsYou: Bool { status == "needs_you" || status == "crashed" }
    var working: Bool { status == "working" || status == "waiting" }
    var finished: Bool { status == "done" || status == "ready" }
    var statusText: String { ["needs_you": "Needs you", "crashed": "Crashed", "working": "Working", "waiting": "Waiting on a job", "done": "Finished", "ready": "Ready"][status] ?? "Running" }
    var color: Color { status == "crashed" ? .red : needsYou ? .fleetAmber : working ? .fleetGreen : .fleetBlue }
    var url: URL { URL(string: "fleet://agent/\(name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? name)")! }
}

extension Color {
    static let fleetGreen = Color(red: 0x22 / 255, green: 0xc5 / 255, blue: 0x5e / 255)
    static let fleetAmber = Color(red: 0xf5 / 255, green: 0x9e / 255, blue: 0x0b / 255)
    static let fleetBlue = Color(red: 0x60 / 255, green: 0xa5 / 255, blue: 0xfa / 255)
}

struct WatchSnapshot {
    var agents: [WatchAgent] = []
    var at = Date.distantPast
    var needs: [WatchAgent] { agents.filter(\.needsYou) }
    var working: [WatchAgent] { agents.filter(\.working) }
    var finished: [WatchAgent] { agents.filter(\.finished) }
    var summary: String { needs.isEmpty ? "All clear" : needs.count == 1 ? "1 needs you" : "\(needs.count) need you" }
    var workingText: String { working.isEmpty ? "Nothing running" : "\(working.count) working" }

    init() {}
    /// From what the iPhone sends: {"at": seconds, "agents": [...]}.
    init(_ payload: [String: Any]) {
        agents = (payload["agents"] as? [[String: Any]] ?? []).compactMap(WatchAgent.init)
        at = (payload["at"] as? Double).map(Date.init(timeIntervalSince1970:)) ?? .now
    }

    static let sample = WatchSnapshot([
        "at": Date.now.timeIntervalSince1970,
        "agents": [
            ["name": "shopping-search", "status": "needs_you", "line": "Run the search migration now?", "replies": [["1", "Yes"], ["2", "No"]], "age": "40m", "tool": "Claude"],
            ["name": "meal-plans", "status": "working", "line": "Editing MealPlan.swift", "replies": [], "age": "15m", "tool": "Claude"],
            ["name": "nightly-run", "status": "waiting", "line": "Waiting on: importer run", "replies": [], "age": "2h", "tool": "Codex"],
            ["name": "clerk", "status": "done", "line": "Filed the weekly update", "replies": [], "age": "3h", "tool": "Claude"],
        ] as [[String: Any]],
    ])
}

/// The last list, on the watch. The app keeps its own copy; the complications read the keychain one, which the app and
/// its complications share through a keychain group (no App Group to register).
enum WatchStore {
    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "org.optimaldata.fleet.watch", kSecAttrAccount as String: "snapshot"]

    static func save(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        UserDefaults.standard.set(data, forKey: "snapshot")
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock // the watch face draws while the watch is locked on the wrist
        SecItemAdd(q as CFDictionary, nil)
    }

    static func load() -> WatchSnapshot? {
        var q = query; q[kSecReturnData as String] = true
        var out: CFTypeRef?
        let data = SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? out as? Data : UserDefaults.standard.data(forKey: "snapshot")
        guard let data, let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return WatchSnapshot(payload)
    }
}
