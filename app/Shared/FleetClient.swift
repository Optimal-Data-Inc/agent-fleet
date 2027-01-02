import Foundation

/// Where the Fleet server is and the key it wants on every request.
struct Connection: Codable, Equatable {
    var base: URL
    var key: String

    /// The link `fleet dash install` prints: https://<mac>.<tailnet>.ts.net/?key=…
    init?(link: String) {
        guard let c = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)), let scheme = c.scheme, ["http", "https"].contains(scheme),
              let host = c.host, !host.isEmpty, let key = c.queryItems?.first(where: { $0.name == "key" })?.value, !key.isEmpty else { return nil }
        var b = URLComponents()
        b.scheme = scheme; b.host = host; b.port = c.port
        guard let url = b.url else { return nil }
        base = url; self.key = key
    }
    init(base: URL, key: String) { self.base = base; self.key = key }

    /// A one-time pairing link (fleet app pair, or the Mac app's QR code): https://<mac>/?pair=CODE. The code is not the key.
    static func pairCode(link: String) -> (base: URL, code: String)? {
        guard let c = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)), let scheme = c.scheme, ["http", "https"].contains(scheme),
              let host = c.host, !host.isEmpty, let code = c.queryItems?.first(where: { $0.name == "pair" })?.value, !code.isEmpty else { return nil }
        var b = URLComponents()
        b.scheme = scheme; b.host = host; b.port = c.port
        return b.url.map { ($0, code) }
    }

    /// Trade a pairing link for a connection: either it already holds the key, or its code buys the key from the Mac, once.
    static func from(link: String, session: URLSession = .shared) async throws -> Connection? {
        if let conn = Connection(link: link) { return conn }
        guard let (base, code) = pairCode(link: link) else { return nil }
        struct Claimed: Decodable { let key: String }
        let asking = FleetClient(conn: Connection(base: base, key: ""), session: session)
        let got = try FleetClient.decoder.decode(Claimed.self, from: try await asking.data(asking.request("POST", "/api/pair/claim", json: ["code": code])))
        return Connection(base: base, key: got.key)
    }
}

enum FleetError: LocalizedError, Equatable {
    case locked
    case unreachable
    case server(String, Int)
    var errorDescription: String? {
        switch self {
        case .locked: "This device isn't paired with your Mac any more. Pair it again."
        case .unreachable: "Can't reach your Mac."
        case .server(let message, _): message
        }
    }
}

/// The only code that talks to the server. Screens call these; none builds a request of its own.
struct FleetClient {
    let conn: Connection
    var session: URLSession = .shared

    static let decoder: JSONDecoder = { let d = JSONDecoder(); d.keyDecodingStrategy = .convertFromSnakeCase; return d }()
    static func enc(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "._-"))) ?? s }

    func request(_ method: String, _ path: String, json: [String: Any]? = nil, raw: Data? = nil, headers: [String: String] = [:]) -> URLRequest {
        var r = URLRequest(url: URL(string: path, relativeTo: conn.base)!)
        r.httpMethod = method
        r.timeoutInterval = 20
        r.setValue(conn.key, forHTTPHeaderField: "x-fleet-key")
        #if os(iOS)
        r.setValue("phone", forHTTPHeaderField: "x-fleet-device") // the server tags what you type so agents know you're away from the Mac
        #endif
        if let json { r.httpBody = try? JSONSerialization.data(withJSONObject: json); r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let raw { r.httpBody = raw }
        for (k, v) in headers { r.setValue(v, forHTTPHeaderField: k) }
        return r
    }

    /// Run a request; 401 → locked, no answer → unreachable, {error} → its message.
    func data(_ req: URLRequest, file: URL? = nil) async throws -> Data {
        let data: Data, res: URLResponse
        do { (data, res) = if let file { try await session.upload(for: req, fromFile: file) } else { try await session.data(for: req) } } catch is CancellationError { throw CancellationError() } catch let e as URLError where e.code == .cancelled { throw CancellationError() } catch { throw FleetError.unreachable }
        let code = (res as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { throw FleetError.locked }
        guard (200..<300).contains(code) else {
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            // tailscale serve answers 502 when the dashboard is down: that's the Mac being unreachable, not a server error
            if message == nil && code >= 502 { throw FleetError.unreachable }
            throw FleetError.server(message ?? "HTTP \(code)", code)
        }
        return data
    }

    func get<T: Decodable>(_ path: String) async throws -> T { try Self.decoder.decode(T.self, from: try await data(request("GET", path))) }
    /// For a button that waits while an AI works: longer than the server's own longest limit (ranking, 240 s in server/ai.ts), so its answer or error arrives.
    static let aiTimeout: TimeInterval = 250
    func post<T: Decodable>(_ path: String, _ body: [String: Any] = [:], timeout: TimeInterval? = nil) async throws -> T {
        var r = request("POST", path, json: body)
        if let timeout { r.timeoutInterval = timeout }
        return try Self.decoder.decode(T.self, from: try await data(r))
    }
    /// A change whose answer doesn't matter.
    func run(_ method: String, _ path: String, _ body: [String: Any] = [:]) async throws { _ = try await data(request(method, path, json: method == "DELETE" ? nil : body)) }

    /// Save a note. With the Mac out of reach it waits on this device (Outbox) instead of being lost; true when it went straight through.
    @discardableResult
    func note(_ body: Outbox.Note) async throws -> Bool {
        do { try await run("POST", "/api/ideas", body) } catch FleetError.unreachable { Outbox.add(body); return false }
        await Outbox.flush(self)
        return true
    }

    /// GET that falls back to the last answer when the Mac is out of reach, so a list still shows (and takes new notes) offline.
    func get<T: Decodable>(_ path: String, offline: Bool) async throws -> T {
        let file = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("fleet-" + Self.enc(path))
        do {
            let d = try await data(request("GET", path))
            try? d.write(to: file)
            return try Self.decoder.decode(T.self, from: d)
        } catch FleetError.unreachable {
            guard let d = try? Data(contentsOf: file) else { throw FleetError.unreachable }
            return try Self.decoder.decode(T.self, from: d)
        }
    }

    /// A photo or file for an agent: it lands on the Mac and the answer is its path there.
    func upload(_ bytes: Data, name: String, image: Bool) async throws -> String {
        struct Up: Decodable { let path: String }
        let headers = image ? ["Content-Type": "image/jpeg"] : ["Content-Type": "application/octet-stream", "X-File-Name": Self.enc(name)]
        return try Self.decoder.decode(Up.self, from: try await data(request("POST", "/api/uploads", raw: bytes, headers: headers))).path
    }

    /// The same for a file on this device, sent from disk: a video is too big to hold in memory.
    func upload(file: URL) async throws -> String {
        struct Up: Decodable { let path: String }
        var r = request("POST", "/api/uploads", headers: ["Content-Type": "application/octet-stream", "X-File-Name": Self.enc(file.lastPathComponent)])
        r.timeoutInterval = 120 // with nothing moving, not in all
        return try Self.decoder.decode(Up.self, from: try await data(r, file: file)).path
    }

    /// /ws/screen or /ws/pty for an agent, carrying the key as a header.
    func socket(_ path: String, _ query: [String: String]) -> URLSessionWebSocketTask {
        var c = URLComponents(url: URL(string: path, relativeTo: conn.base)!, resolvingAgainstBaseURL: true)!
        c.scheme = c.scheme == "https" ? "wss" : "ws"
        c.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        var r = URLRequest(url: c.url!)
        r.setValue(conn.key, forHTTPHeaderField: "x-fleet-key")
        return session.webSocketTask(with: r)
    }
}
