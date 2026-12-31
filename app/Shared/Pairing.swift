import Foundation
import Security

/// Where this device keeps its connection. The Mac reads Fleet's own config; the phone keeps the scanned link in the Keychain.
enum Pairing {
    #if os(macOS)
    static func load() -> Connection? {
        let file = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".fleet/config.json")
        guard let data = try? Data(contentsOf: file), let c = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let key = c["key"] as? String, let port = c["port"] as? Int else { return nil }
        return Connection(base: URL(string: "http://127.0.0.1:\(port)")!, key: key)
    }

    /// This Mac's address on the tailnet, which is how the phone reaches it (ts_host() in the fleet CLI).
    static func tailnetHost() -> String? {
        let app = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
        guard let bin = ["/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale", app].first(where: FileManager.default.isExecutableFile) else { return nil }
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: bin); p.arguments = ["status", "--json"]; p.standardOutput = out; p.standardError = Pipe()
        guard (try? p.run()) != nil else { return nil }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        guard let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let me = j["Self"] as? [String: Any],
              let dns = me["DNSName"] as? String, !dns.isEmpty else { return nil }
        return dns.hasSuffix(".") ? String(dns.dropLast()) : dns
    }
    #else
    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "org.optimaldata.fleet", kSecAttrAccount as String: "connection"]

    static func load() -> Connection? {
        #if DEBUG
        // for the simulator, where nobody can scan a code: SIMCTL_CHILD_FLEET_LINK=<pairing link> xcrun simctl launch …
        if let link = ProcessInfo.processInfo.environment["FLEET_LINK"], let c = Connection(link: link) { return c }
        #endif
        var q = query; q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(Connection.self, from: data)
    }

    static func save(_ conn: Connection?) {
        SecItemDelete(query as CFDictionary)
        guard let conn, let data = try? JSONEncoder().encode(conn) else { return }
        var q = query
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock // push actions answer while the phone is locked
        SecItemAdd(q as CFDictionary, nil)
    }
    #endif
}

/// Notes written while the Mac was off (asleep, in a bag): kept on this device, sent in order the next time it answers.
/// In the keychain because that's the one store the app, the share extension and Siri already share.
enum Outbox {
    typealias Note = [String: String] // the POST /api/ideas body: text, maybe list and area
    #if os(iOS)
    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "org.optimaldata.fleet", kSecAttrAccount as String: "outbox"]
    static func load() -> [Note] {
        var q = query; q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return [] }
        return (try? JSONDecoder().decode([Note].self, from: data)) ?? []
    }
    static func save(_ notes: [Note]) {
        SecItemDelete(query as CFDictionary)
        guard !notes.isEmpty, let data = try? JSONEncoder().encode(notes) else { return }
        var q = query
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(q as CFDictionary, nil)
    }
    #else
    // the Mac app talks to its own Mac, so this only matters to the tests
    static func load() -> [Note] { (UserDefaults.standard.data(forKey: "outbox")).flatMap { try? JSONDecoder().decode([Note].self, from: $0) } ?? [] }
    static func save(_ notes: [Note]) { UserDefaults.standard.set(try? JSONEncoder().encode(notes), forKey: "outbox") }
    #endif
    static func add(_ note: Note) { save(load() + [note]) }

    /// Send what's waiting, oldest first; stop at the first one the Mac doesn't take.
    // ponytail: two processes flushing at the same instant (app + share extension) could send a note twice; add ids and a server dedupe if that ever shows up
    static func flush(_ client: FleetClient) async {
        while let next = load().first {
            do { try await client.run("POST", "/api/ideas", next) } catch FleetError.unreachable { return } catch is CancellationError { return } catch {}
            save(Array(load().dropFirst())) // a note the server refuses outright is dropped, or it would block the rest for ever
        }
    }
}
