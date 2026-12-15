import SwiftUI

/// The target Mac's projects, searchable, and «Senza progetto» (Recenti).
struct ProjectPickerSheet: View {
    @Bindable var model: ComposerModel
    var computer: Computer
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        NavigationStack {
            List {
                if query.isEmpty {
                    Button {
                        model.cwd = nil
                        dismiss()
                    } label: {
                        HStack {
                            Label {
                                VStack(alignment: .leading) {
                                    Text("Senza progetto")
                                    Text("Una chat in Recenti, con una cartella sua").font(.caption).foregroundStyle(.secondary)
                                }
                            } icon: { Image(systemName: "clock") }
                            Spacer()
                            if model.cwd == nil { Image(systemName: "checkmark").foregroundStyle(.tint) }
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
                Section("Progetti su \(computer.name)") {
                    ForEach(projects) { project in
                        Button {
                            model.cwd = project.cwd
                            dismiss()
                        } label: {
                            HStack {
                                Label {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(project.name)
                                        Text(project.cwd).font(.caption2).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
                                    }
                                } icon: { Image(systemName: project.pinned ? "folder.fill" : "folder") }
                                Spacer()
                                if let branch = project.branch { Text(branch).font(.caption2.monospaced()).foregroundStyle(.secondary) }
                                if model.cwd == project.cwd { Image(systemName: "checkmark").foregroundStyle(.tint) }
                            }
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Cerca un progetto")
            .navigationTitle("Progetto")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Fine") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }

    private var projects: [Project] {
        let all = computer.projectChoices
        guard !query.isEmpty else { return all }
        return all.filter { $0.cwd.localizedCaseInsensitiveContains(query) }
    }
}
