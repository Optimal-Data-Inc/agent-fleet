import SwiftUI

/// One agent trying your product like a person would (the server's tests.ts; a script of yours starts them).
struct TestRun: Codable, Hashable, Identifiable {
    let id: String; let path: String; let name: String; let who: String; let list: String; let sim: String; let keep: Bool; let night: String
    let started: Double; let running: Bool; let shots: Int; let lastShot: String; let verdict: String; let report: Bool; let doing: String
    var person: String? = nil; var visit: String? = nil // someone who comes back: their id, and what this visit was
    var when: String { Date(timeIntervalSince1970: started).formatted(.relative(presentation: .named)) }
    func shot(_ name: String) -> String { "/api/files/raw?cwd=&path=" + FleetClient.enc(path + "/screenshots/" + name) }
}
struct TestNight: Codable, Hashable, Identifiable {
    let id: String; let started: Double; let running: Bool; let testers: Int; let fixes: Int; let pr: String; let summary: String
    var day: String { Date(timeIntervalSince1970: started).formatted(.dateTime.weekday(.wide).month().day()) }
}
struct Tests: Codable { let folder: String; let runs: [TestRun]; let nights: [TestNight] }
/// Starting testers (the server's tests_command): the nightly time ("" is off) and who can test.
struct TestSetup: Codable { let command: Bool; var at: String; let people: [Tester] }
struct Tester: Codable, Hashable { let name: String; let note: String }
/// Someone who comes back: every visit they made, newest first.
struct TestPerson: Hashable, Identifiable { let id: String; let runs: [TestRun]; var name: String { runs.first?.name ?? id } }

/// More → Testers: who is testing right now (their phone, live), each night's summary, and every past run.
struct TestersSection: View {
    @Environment(Fleet.self) private var fleet
    @State private var tests: Tests?
    @State private var path: [TestRun] = []
    @State private var setup: TestSetup?
    @State private var runNow = false
    var open = "" // a run to open straight away (checks without a person)
    private var live: [TestRun] { tests?.runs.filter(\.running) ?? [] }
    private var loose: [TestRun] { tests?.runs.filter { !$0.running && $0.night.isEmpty && ($0.person ?? "").isEmpty } ?? [] }
    private var people: [TestPerson] {
        Dictionary(grouping: tests?.runs.filter { !($0.person ?? "").isEmpty } ?? [], by: { $0.person! })
            .map { TestPerson(id: $0.key, runs: $0.value) }.sorted { ($0.runs.first?.started ?? 0) > ($1.runs.first?.started ?? 0) }
    }

    var body: some View {
        list.onChange(of: tests?.runs.count) { if let r = tests?.runs.first(where: { $0.id == open }), path.isEmpty { path = [r] } }
            .sheet(isPresented: .constant(!path.isEmpty && !open.isEmpty)) { NavigationStack { RunView(run: path[0]) } }
    }
    private var list: some View {
        List {
            if let s = setup, s.command {
                Section {
                    Toggle("Every night at \(s.at.isEmpty ? "01:00" : s.at)", isOn: Binding(get: { !(setup?.at ?? "").isEmpty }, set: { on in
                        let at = on ? "01:00" : ""
                        setup?.at = at
                        Task { try? await fleet.client?.run("PUT", "/api/tests/setup", ["at": at]) }
                    }))
                    Button { runNow = true } label: { Label("Run testers now", systemImage: "play.circle") }.disabled(!live.isEmpty)
                } footer: { if !live.isEmpty { Text("Testers are running. Run now opens again when they finish.") } }
            }
            if !live.isEmpty {
                Section("Testing now") {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(alignment: .top, spacing: 12) {
                            ForEach(live) { r in
                                NavigationLink(value: r) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Group { if r.lastShot.isEmpty { ProgressView().frame(width: 120, height: 240) } else { RemoteImage(path: r.shot(r.lastShot)).frame(width: 120, height: 240) } }
                                            .background(Color.secondary.opacity(0.12)).clipShape(RoundedRectangle(cornerRadius: 10))
                                        Text(r.name + (r.keep ? " ↺" : "")).font(.subheadline.weight(.semibold))
                                        Text(r.doing.isEmpty ? "Starting…" : r.doing).font(.caption).foregroundStyle(.secondary).lineLimit(3).frame(width: 120, alignment: .leading)
                                    }
                                }.buttonStyle(.plain)
                            }
                        }.padding(.vertical, 4)
                    }
                }
            }
            if let nights = tests?.nights, !nights.isEmpty {
                Section("Nights") {
                    ForEach(nights) { n in
                        NavigationLink(value: n) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(n.day)
                                Text(n.running ? "Running now" : "\(n.testers) testers · \(n.fixes == 0 ? "nothing fixed" : "\(n.fixes) fixed, waiting for you")").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            if !people.isEmpty {
                Section("People who come back") {
                    ForEach(people) { p in
                        NavigationLink(value: p) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.name).fontWeight(.semibold)
                                Text("\(p.runs.count) visit\(p.runs.count == 1 ? "" : "s") · last \(p.runs[0].when)").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            if !loose.isEmpty { Section("Single runs") { ForEach(loose) { RunRow(run: $0) } } }
            if let t = tests, t.runs.isEmpty, t.nights.isEmpty {
                ContentUnavailableView("No test runs yet", systemImage: "iphone", description: Text(t.folder.isEmpty
                    ? "Testers are agents that try your product like a new person. Set tests_folder in ~/.fleet/config.json to the folder your test script writes its runs to."
                    : "Nothing in \(t.folder) has a run.json yet."))
            }
        }
        .overlay { if tests == nil { ProgressView() } }
        .navigationTitle("Testers")
        .sheet(isPresented: $runNow) { NavigationStack { RunNowView(people: setup?.people ?? []) } }
        .navigationDestination(for: TestRun.self) { RunView(run: $0) }
        .navigationDestination(for: TestPerson.self) { PersonView(person: $0) }
        .navigationDestination(for: TestNight.self) { n in NightView(night: n, runs: (tests?.runs.filter { $0.night == n.id } ?? []).sorted { ($0.name, $0.started) < ($1.name, $1.started) }) }
        .task { // the server has no feed; a look every few seconds keeps the live phones moving
            while !Task.isCancelled {
                if let t: Tests = try? await fleet.client?.get("/api/tests") { tests = t }
                if setup == nil { setup = try? await fleet.client?.get("/api/tests/setup") } // until it answers: a first try can come before the Mac is reached
                try? await Task.sleep(for: .seconds(live.isEmpty ? 30 : 6))
            }
        }
    }
}

private struct RunRow: View {
    let run: TestRun
    var body: some View {
        NavigationLink(value: run) {
            VStack(alignment: .leading, spacing: 2) {
                HStack { Text(run.name).fontWeight(.semibold); if let v = run.visit, !v.isEmpty { Text(v).font(.caption) }; if run.keep { Text("returning").font(.caption2).padding(.horizontal, 6).padding(.vertical, 1).background(Color.secondary.opacity(0.15), in: Capsule()) }; Spacer(); Text(run.when).font(.caption).foregroundStyle(.secondary) }
                Text(run.running ? (run.doing.isEmpty ? "Testing now" : run.doing) : run.report ? run.verdict : "Stopped without a report (\(run.shots) screenshots)").font(.caption).foregroundStyle(.secondary).lineLimit(3)
            }
        }
    }
}

/// One night: what the fixer did and left, then the people who tested.
private struct NightView: View {
    let night: TestNight; let runs: [TestRun]
    var body: some View {
        List {
            if let url = URL(string: night.pr), !night.pr.isEmpty { Section { Link(destination: url) { Label("\(night.fixes) fixed: review and merge", systemImage: "arrow.triangle.pull") } } }
            Section("Testers") { ForEach(runs) { RunRow(run: $0) }; if runs.isEmpty { Text("None recorded.").foregroundStyle(.secondary) } }
            Section("Morning summary") {
                if night.summary.isEmpty { Text(night.running ? "Still running. The summary comes when the fixer is done." : "No summary was written.").foregroundStyle(.secondary) }
                else { MarkdownText(night.summary).textSelection(.enabled) }
            }
        }
        .navigationTitle(night.day)
    }
}

/// Someone who comes back: who they are, each visit they made, and what they remember of it all.
private struct PersonView: View {
    @Environment(Fleet.self) private var fleet
    let person: TestPerson
    struct Memory: Codable { let memory: String }
    @State private var memory: String?
    var body: some View {
        List {
            if let who = person.runs.first?.who, !who.isEmpty { Section { Text(who).font(.callout) } }
            Section("Visits") { ForEach(person.runs) { RunRow(run: $0) } }
            Section("What they remember") {
                if let m = memory, !m.isEmpty { MarkdownText(m).textSelection(.enabled) }
                else { Text(memory == nil ? "Loading…" : "Nothing yet.").foregroundStyle(.secondary) }
            }
        }
        .navigationTitle(person.name)
        .task { memory = ((try? await fleet.client?.get("/api/tests/person?id=\(FleetClient.enc(person.id))")) as Memory?)?.memory ?? "" }
    }
}

/// One tester: who they are, their phone screen by screen, their report and their diary.
private struct RunView: View {
    @Environment(Fleet.self) private var fleet
    let run: TestRun
    struct Full: Codable { let reportText: String; let notes: String; let shotNames: [String]; let running: Bool; let doing: String }
    struct Shot: Identifiable { let id: String }
    @State private var full: Full?
    @State private var diary = false
    @State private var big: Shot?

    var body: some View {
        List {
            Section {
                if !run.who.isEmpty { Text(run.who).font(.callout) }
                if !run.list.isEmpty { LabeledContent("List") { Text(run.list).font(.callout) } }
                if !run.sim.isEmpty { LabeledContent("Phone", value: run.sim) }
                if full?.running == true { Label(full?.doing.isEmpty == false ? full!.doing : "Testing now", systemImage: "dot.radiowaves.left.and.right") }
            }
            if let shots = full?.shotNames, !shots.isEmpty {
                Section("\(shots.count) screens") {
                    ScrollView(.horizontal) {
                        LazyHStack(spacing: 8) {
                            ForEach(shots.reversed(), id: \.self) { s in // newest first: a live run shows where they are
                                Button { big = Shot(id: s) } label: {
                                    VStack(spacing: 2) { RemoteImage(path: run.shot(s)).frame(width: 130, height: 270); Text(s.replacing(#/\.\w+$/#, with: "")).font(.caption2).foregroundStyle(.secondary) }
                                }.buttonStyle(.plain)
                            }
                        }
                    }.frame(height: 295)
                }
            }
            Section {
                Picker("", selection: $diary) { Text("Report").tag(false); Text("Diary").tag(true) }.pickerStyle(.segmented)
                let text = (diary ? full?.notes : full?.reportText) ?? ""
                if text.isEmpty { Text(full == nil ? "Loading…" : diary ? "No diary." : "No report yet.").foregroundStyle(.secondary) }
                else { MarkdownText(text).textSelection(.enabled) }
            }
        }
        .navigationTitle(run.name + ((run.visit ?? "").isEmpty ? (run.keep ? " (returning)" : "") : ": " + run.visit!))
        .sheet(item: $big) { s in ScrollView { RemoteImage(path: run.shot(s.id)) }.presentationDragIndicator(.visible) }
        .task {
            repeat {
                if let f: Full = try? await fleet.client?.get("/api/tests/run?id=\(FleetClient.enc(run.id))") { full = f }
                try? await Task.sleep(for: .seconds(8))
            } while !Task.isCancelled && full?.running == true
        }
    }
}

/// Run now: pick who tests (none picked: the script's usual random mix) and whether the fixer runs after.
private struct RunNowView: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let people: [Tester]
    @State private var picked: Set<String> = []
    @State private var fix = true
    @State private var error = ""
    @State private var starting = false
    var body: some View {
        List {
            Section { Toggle("Fix what they find", isOn: $fix) } footer: { Text("The fixer opens a draft pull request. Nothing is merged or shipped.") }
            Section {
                ForEach(people, id: \.name) { p in
                    Button { if picked.contains(p.name) { picked.remove(p.name) } else { picked.insert(p.name) } } label: {
                        HStack {
                            VStack(alignment: .leading) { Text(p.name); if !p.note.isEmpty { Text(p.note).font(.caption).foregroundStyle(.secondary) } }
                            Spacer()
                            if picked.contains(p.name) { Image(systemName: "checkmark").foregroundStyle(.tint) }
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            } header: { Text("Who") } footer: { Text(picked.isEmpty ? "None picked: the usual mix, chosen at random." : "\(picked.count) picked.") }
            if !error.isEmpty { Section { Text(error).foregroundStyle(.red) } }
        }
        .navigationTitle("Run testers now")
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Start") {
                    starting = true
                    Task {
                        do { try await fleet.client?.run("POST", "/api/tests/start", ["testers": Array(picked), "fix": fix]); dismiss() }
                        catch { self.error = error.localizedDescription }
                        starting = false
                    }
                }.disabled(starting)
            }
        }
    }
}
