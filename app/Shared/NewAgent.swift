import SwiftUI

/// What a New agent sheet opens with (a leftover message, the folder you're in).
struct NewAgentSeed: Identifiable { let id = UUID(); var prompt = ""; var folderId: Int?; var idea: Idea?; var cwd: String? }

/// Start an agent: a saved profile, or pick the tool, model and effort yourself. Improve tidies the prompt; Suggest picks a model.
struct NewAgentSheet: View {
    @Environment(Fleet.self) private var fleet
    @Environment(\.dismiss) private var dismiss
    let seed: NewAgentSeed
    var startInterview = false
    let onStart: (String) -> Void

    static let tools = ["claude", "codex", "cursor", "copilot", "agy"]
    static let labels = ["claude": "Claude", "codex": "Codex", "cursor": "Cursor", "copilot": "Copilot", "agy": "Antigravity"]

    @State private var profiles: [Profile] = []
    @State private var models: [String: [[String]]] = [:]
    @State private var profile = "" // "": custom
    @State private var interview = false
    @State private var prompt = ""
    @State private var tool = "claude"
    @State private var model = ""
    @State private var effort = ""
    @State private var name = ""
    @State private var folderId: Int?
    @State private var cwd = "" // for this one agent: empty starts it at the top of its project
    @State private var saveAs = ""
    @State private var makeDefault = false
    @State private var busy = ""
    @State private var error = ""
    @State private var route: Route?
    @State private var improved: Improved?
    @State private var before = ""

    static func noteText(_ i: Idea) -> String { i.text + (i.notes.isEmpty ? "" : "\n\n" + i.notes) }
    private var hasPrompt: Bool { !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Start with", selection: $profile) {
                        ForEach(profiles) { p in Text(p.name + (p.isDefault == 1 ? " (default)" : "")).tag(p.name) }
                        Text("Custom").tag("")
                    }
                    Toggle("Interview me about an idea", isOn: $interview)
                } footer: {
                    if interview { Text("A Claude agent asks you one question at a time, pushes back where it should, and writes up a plan when you're done.") }
                }
                Section(interview ? "The idea, as rough as you like" : "What should it do?") {
                    FormField(interview ? "The idea" : "Optional. The agent starts on this right away.", text: $prompt, axis: .vertical).lineLimit(4...12)
                    if !interview {
                        HStack {
                            Button(busy == "improve" ? "Improving…" : "Improve prompt", systemImage: "sparkles", action: improve)
                            Button(busy == "suggest" ? "Thinking…" : "Suggest model", systemImage: "wand.and.stars", action: suggest)
                            if improved != nil { Button("Undo") { prompt = before; improved = nil } }
                        }.buttonStyle(.bordered).controlSize(.small).disabled(!hasPrompt || !busy.isEmpty)
                        if let improved, !(improved.changes.isEmpty && improved.questions.isEmpty) {
                            DisclosureGroup(improved.questions.isEmpty ? "What changed" : "\(improved.questions.count) question\(improved.questions.count > 1 ? "s" : "") worth answering in the prompt") {
                                ForEach(improved.questions, id: \.self) { Text("• \($0)").font(.footnote) }
                                ForEach(improved.changes, id: \.self) { Text("• \($0)").font(.footnote).foregroundStyle(.secondary) }
                            }
                        }
                        if let route {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("\(Self.labels[route.tool] ?? route.tool)\(route.model.isEmpty ? "" : " · \(route.model)")\(route.effort.isEmpty ? "" : " · \(route.effort)")").fontWeight(.semibold)
                                Text(route.why).font(.footnote)
                                if let alt = route.alternative {
                                    Button("Or \(Self.labels[alt.tool] ?? alt.tool) · \(alt.model)") { profile = ""; tool = alt.tool; model = alt.model; effort = "" }.font(.footnote)
                                    Text(alt.why).font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
                if profile.isEmpty && !interview {
                    Section("Agent") {
                        Picker("Tool", selection: $tool) { ForEach(Self.tools, id: \.self) { Text(Self.labels[$0] ?? $0).tag($0) } }
                        Picker("Model", selection: $model) {
                            Text("Tool default").tag("")
                            ForEach(models[tool] ?? [], id: \.self) { m in if m.count == 2 { Text(m[1]).tag(m[0]) } }
                            if !model.isEmpty && !(models[tool] ?? []).contains(where: { $0.first == model }) { Text(model).tag(model) }
                        }
                        FormField("Or an exact model id", text: $model).autocorrectionDisabled()
                        Picker("Effort", selection: $effort) { ForEach(["", "low", "medium", "high", "xhigh", "max"], id: \.self) { Text($0.isEmpty ? "Default" : $0).tag($0) } }
                    }
                }
                Section("Where") {
                    FormField("Name (auto)", text: $name).autocorrectionDisabled()
                    Picker("Folder", selection: $folderId) {
                        Text("None").tag(Int?.none)
                        ForEach(fleet.folders) { Text($0.name).tag(Int?.some($0.id)) }
                    }
                    if profile.isEmpty { FormField("Runs in (your project folder)", text: $cwd).autocorrectionDisabled() }
                }
                if profile.isEmpty && !interview {
                    Section("Save as profile") {
                        FormField("Optional name", text: $saveAs)
                        Toggle("Make default", isOn: $makeDefault).disabled(saveAs.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
                if !error.isEmpty { Section { Text(error).foregroundStyle(.red) } }
            }
            .formStyle(.grouped)
            #if os(iOS)
            .textInputAutocapitalization(.sentences)
            #endif
            .navigationTitle(interview ? "Interview" : "New agent")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy == "start" ? "Starting…" : "Start", action: start).disabled(!busy.isEmpty || (interview && !hasPrompt))
                }
            }
            .onChange(of: tool) { if !(models[tool] ?? []).contains(where: { $0.first == model }) { model = "" } }
            .task {
                interview = startInterview
                let startIn = seed.cwd
                prompt = seed.prompt; folderId = seed.folderId
                if let idea = seed.idea { prompt = Self.noteText(idea) } // the note itself, ready to edit
                profiles = (try? await fleet.client?.get("/api/profiles")) ?? []
                profile = profiles.first { $0.isDefault == 1 }?.name ?? ""
                if let startIn { profile = ""; cwd = startIn } // a plan runs in its own project, whatever the default profile says
                models = (try? await fleet.client?.get("/api/models")) ?? [:]
            }
        }
        #if os(macOS)
        .frame(minWidth: 520, minHeight: 560)
        #endif
    }

    private func ai(_ kind: String, _ work: @escaping (FleetClient) async throws -> Void) {
        guard let client = fleet.client else { return }
        busy = kind; error = ""
        Task {
            do { try await work(client) } catch let e { error = e.localizedDescription }
            busy = ""
        }
    }
    private func improve() {
        ai("improve") { c in
            let r: Improved = try await c.post("/api/ai/improve", ["text": prompt, "cwd": cwd], timeout: FleetClient.aiTimeout)
            before = prompt; prompt = r.prompt; improved = r
        }
    }
    private func suggest() {
        ai("suggest") { c in
            let r: Route = try await c.post("/api/ai/recommend", ["task": prompt], timeout: FleetClient.aiTimeout)
            route = r; profile = ""; tool = r.tool; model = r.model; effort = r.effort
        }
    }
    private func start() {
        ai("start") { c in
            let started: Started
            if interview {
                var body: [String: Any] = ["topic": prompt, "cwd": cwd]
                if let folderId { body["folder_id"] = folderId }
                if let idea = seed.idea { body["idea_id"] = idea.id }
                started = try await c.post("/api/interview", body)
            } else {
                let save = saveAs.trimmingCharacters(in: .whitespaces)
                if profile.isEmpty && !save.isEmpty {
                    try await c.run("PUT", "/api/profiles/\(FleetClient.enc(save))", ["tool": tool, "model": model, "effort": effort, "cwd": cwd, "is_default": makeDefault])
                }
                // the note left as it was: send nothing, so the server adds its list/area/priority tag (notePrompt)
                let unchanged = seed.idea.map { prompt.trimmingCharacters(in: .whitespacesAndNewlines) == Self.noteText($0).trimmingCharacters(in: .whitespacesAndNewlines) } ?? false
                var body: [String: Any] = ["name": name.trimmingCharacters(in: .whitespaces), "prompt": unchanged ? "" : prompt]
                if profile.isEmpty { body.merge(["tool": tool, "model": model, "effort": effort, "cwd": cwd]) { a, _ in a } } else { body["profile"] = profile }
                if let folderId { body["folder_id"] = folderId }
                // from a note: the server writes the prompt from the note when this one is empty, and checks the note off
                started = try await c.post(seed.idea.map { "/api/ideas/\($0.id)/start" } ?? "/api/agents", body)
            }
            await fleet.refresh()
            dismiss()
            onStart(started.name)
        }
    }
}
