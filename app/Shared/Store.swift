import SwiftUI

/// Everything the screens show, kept fresh by polling the server (it has no status feed; the web page polls too).
@MainActor @Observable
final class Fleet {
    var conn: Connection?
    var agents: [Agent] = []
    /// Opti's own, shown in her chat: usually not in `agents`, since they sit in her project.
    var helpers: [Agent] = []
    var reports: [String: Int] = [:]
    var paused: [Paused] = []
    var folders: [Folder] = []
    /// The projects on the Mac and the one it is working in: lists, folders, the team and Docs follow that one.
    var projects: [Project] = []
    var project: Int?
    var subs: [SubProject] = []
    var sub: Int? // the part of the project that is open; nil: all of it
    var all = false // every project at once
    var openSpot: Spot? { spots.first { $0.id == sub.map { "sub:\($0)" } ?? "\(project ?? 0)" } }
    var spots: [Spot] { Spot.all(projects, subs) }
    func spot(of i: Idea) -> String { i.place ?? Spot.of(area: i.area, project: project, subs) }
    var areas: [Area] = [] { didSet { Areas.all = areas.map { ($0.name, UInt32($0.color.dropFirst(), radix: 16) ?? 0x8e8e93) } } }
    var left: [LeftMessage] = []
    var loaded = false
    /// The Mac didn't answer the last poll: what's on screen is the last known state.
    var stale = false
    var locked = false
    var toast: String?
    /// "sort" or "rank" while an AI works on your notes. Kept here, not in the list's screen: leaving the list and coming back must not offer a second paid run.
    var notesAI = ""
    /// Set by a notification tap; the shell opens that agent and clears it.
    var openAgent: String?
    /// Set by a tap on Opti's notification: the conversation to open in her tab, which clears it.
    var openThread: Int?
    /// Set to open the search palette (the agents list's magnifier).
    var search = false
    /// Set by a widget, a Control Center button or a fleet:// link: "opti" (start listening), "new" (new agent), "note"
    /// (new note), "flow" (start the round), "team/…" or one of More's pages. The screen that owns it acts and clears it.
    var route: String?
    /// Flow is open, over whatever tab is showing.
    var flow = false
    /// Set when Opti opens a screen from inside the app: a fleet:// link without the scheme. The shell goes there and clears it.
    var goTo: String?

    var client: FleetClient? { conn.map { FleetClient(conn: $0) } }
    private var loop: Task<Void, Never>?

    init() {
        conn = Pairing.load()
        #if DEBUG
        openAgent = ProcessInfo.processInfo.environment["FLEET_SELECT"].flatMap { $0.isEmpty ? nil : $0 } // open straight into one agent, for checks without a person
        #endif
    }

    /// The conversation a notification from Opti is about: "/#/opti/thread/12".
    nonisolated static func thread(in url: String?) -> Int? { url.flatMap { $0.contains("#/opti/thread/") ? Int($0.split(separator: "/").last ?? "") : nil } }
    func agent(_ name: String) -> Agent? { agents.first { $0.name == name } ?? helpers.first { $0.name == name } }
    var needsYou: Int { agents.filter { $0.controllable && $0.status == .needsYou }.count }

    /// Poll while the app is on screen: agents every 2 s, the slower lists every 6 s. One request at a time.
    func start() {
        guard loop == nil else { return }
        loop = Task {
            var tick = 0
            while !Task.isCancelled {
                await refresh(all: tick % 3 == 0)
                tick += 1
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }
    func stop() { loop?.cancel(); loop = nil }

    func refresh(all: Bool = true) async {
        guard let client else { return }
        do {
            agents = try await client.get("/api/agents")
            if let l: OptiLive = try? await client.get("/api/opti/live") { helpers = l.helpers; reports = l.reports } // a Mac on an older Fleet has none
            if all {
                paused = try await client.get("/api/paused")
                folders = try await client.get("/api/folders")
                if let p: Projects = try? await client.get("/api/projects") { projects = p.projects; project = p.current; subs = p.subs ?? []; sub = p.sub; self.all = p.all ?? false } // a Mac on an older Fleet has none
                if let a: [Area] = try? await client.get("/api/areas") { areas = a } // a Mac on an older Fleet has none to send
                left = try await client.get("/api/queued/left")
                if !Outbox.load().isEmpty { await Outbox.flush(client) } // notes written while the Mac was off
            }
            loaded = true; stale = false; locked = false
        } catch FleetError.locked { locked = true
        } catch FleetError.unreachable { stale = true
        } catch is CancellationError {
        } catch { toast = error.localizedDescription }
    }

    /// Run a change, then refresh so the screen shows it; a failure becomes the toast.
    func act(_ work: @escaping (FleetClient) async throws -> Void) {
        guard let client else { return }
        Task {
            do { try await work(client); await refresh() } catch { toast = error.localizedDescription }
        }
    }

    func send(_ name: String, key: String) { act { try await $0.run("POST", "/api/agents/\(FleetClient.enc(name))/send", ["key": key]) } }
    func move(_ key: String, to folder: Int?) { act { try await $0.run("PUT", "/api/placements", ["key": key, "folder_id": folder as Any? ?? NSNull()]) } }

    func move(_ keys: [String], to spot: Spot) { act { try await $0.run("PUT", "/api/agents/place", ["keys": keys, "place": spot.id]) } }

    #if os(iOS)
    func pair(_ conn: Connection) async throws {
        let _: [String: AnyDecodable] = try await FleetClient(conn: conn).get("/api/settings") // proves the host and key before saving them
        Pairing.save(conn)
        self.conn = conn
        locked = false
        stop(); start()
    }
    func unpair() { Pairing.save(nil); conn = nil; agents = []; helpers = []; loaded = false; stop() }
    #endif
}

/// Decodes any JSON value and keeps nothing: for answers we only need to arrive.
struct AnyDecodable: Decodable { init(from decoder: Decoder) throws {} }

extension FleetClient {
    /// Move notes to a project or one part of it.
    func move(_ ids: [Int], _ to: Spot) async throws { try await run("POST", "/api/ideas/move", ["ids": ids, to.sub == nil ? "project" : "sub": to.sub ?? to.project]) }
}
