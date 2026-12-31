import SwiftUI

// MARK: - Sort Brain Dump one note at a time

/// One note at a time: send it to a list, accept the suggestion, skip, delete, or start an agent on it (SortMode in the web's ideas.tsx).
struct SortMode: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let items: [Idea]
    let lists: [IdeaList]
    let onStart: (Idea) -> Void
    @State private var gone: Set<Int> = []
    @State private var skipped = 0
    @State private var drag: CGFloat = 0

    private var queue: [Idea] { items.filter { !$0.isDone && !$0.isHeading && !gone.contains($0.id) } }
    private func suggestion(_ i: Idea) -> String? { i.suggestion.flatMap { $0 == "Brain Dump" || $0.isEmpty ? nil : $0 } }

    private func move(_ i: Idea, _ list: String) { gone.insert(i.id); fleet.act { try await $0.run("PATCH", "/api/ideas/\(i.id)", ["list": list]) } }
    private func move(_ i: Idea, _ to: Spot) { gone.insert(i.id); fleet.act { try await $0.move([i.id], to) } }
    private func skip(_ i: Idea) { gone.insert(i.id); skipped += 1 }
    private func accept(_ i: Idea) { if let s = suggestion(i) { move(i, s) } else { skip(i) } }

    var body: some View {
        NavigationStack {
            Group {
                if let cur = queue.first {
                    ScrollView {
                        VStack(spacing: 16) {
                            VStack(alignment: .leading, spacing: 10) {
                                Text(cur.text).font(.title3).frame(maxWidth: .infinity, alignment: .leading)
                                if let a = cur.area, !a.isEmpty { Text(a).font(.caption).foregroundStyle(.secondary) }
                                if let s = suggestion(cur) { Label("Claude thinks: \(s)", systemImage: "sparkles").font(.subheadline).foregroundStyle(Color.fleetGreen) }
                                else { Text("No suggestion. Pick a list.").font(.subheadline).foregroundStyle(.secondary) }
                            }
                            .padding().background(Color.fleetCard, in: RoundedRectangle(cornerRadius: 16))
                            .offset(x: drag).rotationEffect(.degrees(Double(drag) / 30))
                            .gesture(DragGesture().onChanged { drag = $0.translation.width }.onEnded { _ in
                                if drag > 90 { accept(cur) } else if drag < -90 { skip(cur) }
                                withAnimation { drag = 0 }
                            })
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 130))], spacing: 8) {
                                ForEach(lists.filter { $0.name != "Brain Dump" && $0.kind != "checklist" }) { l in
                                    Button { move(cur, l.name) } label: {
                                        HStack { Circle().fill(Color(hex: l.color)).frame(width: 9, height: 9); Text(l.name).lineLimit(1) }.frame(maxWidth: .infinity)
                                    }.buttonStyle(.bordered).tint(suggestion(cur) == l.name ? .fleetGreen : .secondary)
                                }
                            }
                            if fleet.spots.count > 1 {
                                Text("Or send it to another project").font(.subheadline).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                                LazyVGrid(columns: [GridItem(.adaptive(minimum: 130))], spacing: 8) {
                                    ForEach(fleet.spots.filter { $0.id != fleet.spot(of: cur) }) { s in
                                        Button { move(cur, s) } label: { Label(s.name, systemImage: "folder").lineLimit(1).frame(maxWidth: .infinity) }.buttonStyle(.bordered)
                                    }
                                }
                            }
                            HStack {
                                Button("Delete", role: .destructive) { gone.insert(cur.id); fleet.act { try await $0.run("DELETE", "/api/ideas/\(cur.id)") } }
                                Button("Start agent") { onStart(cur); skip(cur) }
                                Button("Skip") { skip(cur) }
                                Button("Accept") { accept(cur) }.buttonStyle(.borderedProminent).tint(.fleetGreen).disabled(suggestion(cur) == nil)
                            }.buttonStyle(.bordered)
                            Text("Swipe the note right to accept, left to skip.").font(.caption).foregroundStyle(.secondary)
                        }.padding()
                    }
                } else {
                    ContentUnavailableView(skipped > 0 ? "Done" : "Inbox zero", systemImage: "tray", description: Text(skipped > 0 ? "\(skipped) skipped \(skipped == 1 ? "note stays" : "notes stay") in Brain Dump." : "Nothing left to sort."))
                }
            }
            .background(Color.fleetBack)
            .navigationTitle(queue.isEmpty ? "Brain Dump sorted" : "Sorting · \(queue.count) left")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        #if os(macOS)
        .frame(minWidth: 560, minHeight: 520)
        #endif
    }
}

// MARK: - Import from Apple Notes

struct ImportNotes: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let onDone: () -> Void
    @State private var state = "idle" // idle | busy | ok | error
    @State private var output = ""
    var body: some View {
        NavigationStack {
            Form {
                Text("Copies your numbered checklist notes (000 Brain Dump, 001 PRIORITY, …) into Ideas, one list per note. Checked items go to each list's Done. Running it again only adds new items. Apple Notes isn't changed.")
                if !output.isEmpty { Text(output).font(.footnote.monospaced()).foregroundStyle(state == "error" ? .red : .primary) }
                if state == "error" { Text("macOS lets only apps with Full Disk Access read Notes. Give it to the program running Fleet's server (System Settings → Privacy & Security → Full Disk Access), or run fleet idea import in a terminal that has it.").font(.footnote).foregroundStyle(.secondary) }
            }
            .formStyle(.grouped)
            .navigationTitle("Import from Apple Notes")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(state == "ok" ? "Close" : "Cancel") { dismiss() } }
                if state != "ok" {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(state == "busy" ? "Importing…" : state == "error" ? "Try again" : "Import") {
                            guard let c = fleet.client else { return }
                            state = "busy"
                            Task {
                                struct Out: Decodable { let output: String }
                                do { let r: Out = try await c.post("/api/ideas/import"); output = r.output; state = "ok"; onDone() } catch { output = error.localizedDescription; state = "error" }
                            }
                        }.disabled(state == "busy")
                    }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 480, minHeight: 320)
        #endif
    }
}

// MARK: - To-dos from a plan in chat

/// An agent's reply as checklist steps: each top-level list item is a step and what sits under it is that step's notes (planSteps in the web's steps.ts).
struct Plan: Identifiable, Hashable {
    struct Step: Hashable { var text: String; var notes: String }
    var id: String { title + "\(steps.count)" + (steps.first?.text ?? "") }
    var title = ""
    var steps: [Step] = []

    static func of(_ text: String) -> Plan {
        let item = #/^(\s*)(?:[-*•+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/#
        let heading = #/^\s*(?:#{1,6}\s+(.+?)\s*#*|\*\*([^*]+)\*\*:?)\s*$/#
        var plan = Plan(), notes: [[String]] = []
        var base = -1, fence = false, blank = false, open = false
        func strip(_ l: String) -> String { var l = Substring(l), n = base + 3; while n > 0, l.first == " " { l = l.dropFirst(); n -= 1 }; return String(l) }
        for line in text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init) {
            let isFence = line.trimmingCharacters(in: .whitespaces).hasPrefix("```")
            if fence || isFence {
                if isFence { fence.toggle() }
                if open { notes[notes.count - 1].append(strip(line)) }
                continue
            }
            if line.trimmingCharacters(in: .whitespaces).isEmpty { blank = true; if open { notes[notes.count - 1].append("") }; continue }
            if let h = line.wholeMatch(of: heading) {
                if plan.title.isEmpty { plan.title = String(h.1 ?? h.2 ?? "").replacing(#/[:.]$/#, with: "") }
                open = false
            } else if let m = line.wholeMatch(of: item), base < 0 || m.1.count <= base + 1 {
                if base < 0 { base = m.1.count }
                plan.steps.append(Step(text: String(m.2).replacing(#/\*\*|__/#, with: "").trimmingCharacters(in: .whitespaces), notes: "")); notes.append([]); open = true
            } else if open, !blank || line.first?.isWhitespace == true { notes[notes.count - 1].append(strip(line)) }
            else { open = false }
            blank = false
        }
        for i in plan.steps.indices { plan.steps[i].notes = notes[i].joined(separator: "\n").replacing(#/\n{3,}/#, with: "\n\n").trimmingCharacters(in: .whitespacesAndNewlines) }
        return plan
    }
}

struct AddTodos: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let plan: Plan
    var agent: String?
    @State private var keep: Set<Int> = []
    @State private var list = ""
    @State private var asChecklist = true
    @State private var state = "idle"
    @State private var error = ""
    var body: some View {
        NavigationStack {
            Form {
                if state == "done" {
                    Text("\(keep.count) to-do\(keep.count == 1 ? "" : "s") in \(list)\(agent.map { ", each linked back to \($0)" } ?? ""). Find \(asChecklist ? "the checklist under More → Checklists" : "the list in Ideas").")
                } else {
                    Section {
                        ForEach(Array(plan.steps.enumerated()), id: \.offset) { n, s in
                            Toggle(isOn: Binding(get: { keep.contains(n) }, set: { if $0 { keep.insert(n) } else { keep.remove(n) } })) {
                                Text(s.text) + Text(s.notes.isEmpty ? "" : " · with notes").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    Section {
                        Toggle("As a checklist (keeps the steps in order)", isOn: $asChecklist)
                        FormField(asChecklist ? "Checklist name" : "List name", text: $list)
                    }
                    if !error.isEmpty { Text(error).foregroundStyle(.red) }
                }
            }
            .formStyle(.grouped)
            .navigationTitle(state == "done" ? "Added" : "Add to-dos")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(state == "done" ? "Close" : "Cancel") { dismiss() } }
                if state != "done" {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Add \(keep.count)") {
                            guard let c = fleet.client else { return }
                            if list.trimmingCharacters(in: .whitespaces).isEmpty { list = "For you" }
                            state = "busy"
                            var body: [String: Any] = ["list": list.trimmingCharacters(in: .whitespaces), "checklist": asChecklist,
                                                       "items": plan.steps.enumerated().filter { keep.contains($0.offset) }.map { ["text": $0.element.text, "notes": $0.element.notes] }]
                            if let agent { body["agent"] = agent }
                            Task { do { try await c.run("POST", "/api/ideas/many", body); state = "done" } catch let e { error = e.localizedDescription; state = "idle" } }
                        }.disabled(keep.isEmpty || state == "busy")
                    }
                }
            }
            .onAppear { keep = Set(plan.steps.indices); list = String(plan.title.prefix(60)).isEmpty ? "For you" : String(plan.title.prefix(60)) }
        }
        #if os(macOS)
        .frame(minWidth: 480, minHeight: 460)
        #endif
    }
}
