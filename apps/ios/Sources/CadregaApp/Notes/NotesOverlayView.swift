import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Full-screen frosted-blur overlay showing unified Notes (Cadrega Stash) as tactile visual cards.
///
/// Tap any card to insert its text + photos directly into the active composer (Home, open chat, or Bot),
/// or tap `+` to compose a new mobile note (with text, photos, camera, or files) that saves locally
/// immediately and syncs to every connected Mac.
struct NotesOverlayView: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @Environment(\.colorScheme) private var scheme

    private enum SourceFilter: Hashable {
        case all
        case iphone
        case computer(String)
    }

    @State private var filter: SourceFilter = .all
    @State private var editorContext: EditorContext?
    @State private var insertingID: String?
    @State private var insertTrigger = 0

    private struct EditorContext: Identifiable {
        let id = UUID()
        let editing: NoteItem?
    }

    private var target: AppRouter.ComposerTarget? {
        router.activeComposerTarget(in: hub)
    }

    private var filteredNotes: [NoteItem] {
        hub.notes.items.filter { note in
            switch filter {
            case .all:
                return true
            case .iphone:
                return note.isLocal
            case .computer(let id):
                return note.computerIDs.contains(id)
            }
        }
    }

    private var showsFilterRow: Bool {
        let hasLocal = hub.notes.items.contains(where: \.isLocal)
        let macsWithNotes = Set(hub.notes.items.flatMap(\.computerIDs))
        let totalSources = (hasLocal ? 1 : 0) + max(macsWithNotes.count, hub.computers.count)
        return totalSources > 1 && !hub.notes.items.isEmpty
    }

    var body: some View {
        ZStack {
            backdrop
                .ignoresSafeArea()
                .onTapGesture { router.closeNotes() }

            VStack(spacing: 0) {
                header
                    .padding(.horizontal, 18)
                    .padding(.top, 10)
                    .padding(.bottom, 12)

                if showsFilterRow {
                    filterRow
                        .padding(.bottom, 10)
                }

                if let error = hub.notes.lastError {
                    errorBanner(error)
                        .padding(.horizontal, 18)
                        .padding(.bottom, 10)
                }

                if filteredNotes.isEmpty {
                    emptyState
                } else {
                    ScrollView {
                        LazyVStack(spacing: 14) {
                            ForEach(filteredNotes) { note in
                                NoteCardView(
                                    note: note,
                                    computers: hub.computers,
                                    isInserting: insertingID == note.id,
                                    canInsert: target != nil,
                                    onTap: { insert(note) },
                                    onEdit: { editorContext = EditorContext(editing: note) },
                                    onCopy: { UIPasteboard.general.string = note.text },
                                    onDelete: {
                                        Task { await hub.notes.deleteNote(id: note.id, hub: hub) }
                                    }
                                )
                            }
                        }
                        .padding(.horizontal, 18)
                        .padding(.top, 4)
                        .padding(.bottom, 36)
                    }
                    .scrollIndicators(.hidden)
                    .refreshable {
                        await hub.notes.refresh(from: hub)
                    }
                }
            }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: insertTrigger)
        .task {
            await hub.notes.refresh(from: hub)
        }
        .sheet(item: $editorContext) { ctx in
            NoteEditorSheet(editing: ctx.editing)
        }
    }

    // MARK: Backdrop & Header

    private var backdrop: some View {
        ZStack {
            Rectangle().fill(.ultraThinMaterial)
            Color.canvas.opacity(scheme == .dark ? 0.54 : 0.60)
        }
        .contentShape(.rect)
    }

    private var header: some View {
        HStack(spacing: 12) {
            Button {
                router.closeNotes()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .frame(width: 42, height: 42)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .circle)
            .accessibilityLabel("Chiudi note")

            VStack(spacing: 2) {
                HStack(spacing: 6) {
                    Text("Note")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(Color.ink)
                    if hub.notes.syncing {
                        ProgressView()
                            .controlSize(.mini)
                    }
                }
                Text(subtitleText)
                    .font(.system(size: 12.5))
                    .foregroundStyle(Color.inkSecondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)

            Button {
                editorContext = EditorContext(editing: nil)
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .frame(width: 42, height: 42)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .circle)
            .accessibilityLabel("Nuova nota")
        }
    }

    private var subtitleText: String {
        if let target {
            return "Tocca una card per inserirla in \(target.label)"
        }
        let count = hub.notes.items.count
        if count == 0 { return "Appunti e foto sincronizzati" }
        return count == 1 ? "1 nota salvata" : "\(count) note salvate"
    }

    private var filterRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                FilterPill(title: "Tutte", selected: filter == .all) {
                    withAnimation(.snappy) { filter = .all }
                }
                FilterPill(title: "iPhone", symbol: "iphone", selected: filter == .iphone) {
                    withAnimation(.snappy) { filter = .iphone }
                }
                ForEach(hub.computers) { computer in
                    FilterPill(
                        title: computer.name,
                        symbol: computer.symbol,
                        dot: LinkDot(link: computer.link, reach: computer.reach).color,
                        selected: filter == .computer(computer.id)
                    ) {
                        withAnimation(.snappy) { filter = .computer(computer.id) }
                    }
                }
            }
            .padding(.horizontal, 18)
        }
        .scrollClipDisabled()
        .sensoryFeedback(.selection, trigger: filter)
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.caption)
                .foregroundStyle(Color.amber)
            Text(message)
                .font(.caption)
                .foregroundStyle(Color.ink)
                .lineLimit(2)
            Spacer(minLength: 4)
            Button {
                hub.notes.lastError = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(Color.inkSecondary)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color.tile, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var emptyState: some View {
        VStack(spacing: 16) {
            Spacer()
            Image(systemName: "note.text")
                .font(.system(size: 38, weight: .light))
                .foregroundStyle(Color.inkSecondary)
                .frame(width: 72, height: 72)
                .background(Color.tile.opacity(0.85), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            VStack(spacing: 6) {
                Text(filter == .all ? "Nessuna nota" : "Nessuna nota in questo filtro")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Color.ink)
                Text("Salva bozze, prompt e foto qui: le trovi su iPhone e Mac, pronte da inserire in qualsiasi chat.")
                    .font(.system(size: 14.5))
                    .foregroundStyle(Color.inkSecondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 36)
            }
            Button {
                editorContext = EditorContext(editing: nil)
            } label: {
                Label("Nuova nota", systemImage: "plus")
                    .font(.system(size: 15.5, weight: .semibold))
                    .foregroundStyle(Color.onInkFill)
                    .padding(.horizontal, 20)
                    .frame(height: 44)
                    .background(Color.inkFill, in: .capsule)
            }
            .buttonStyle(.plain)
            .padding(.top, 4)
            Spacer()
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: Insertion

    private func insert(_ note: NoteItem) {
        guard let target, insertingID == nil else { return }
        insertingID = note.id
        insertTrigger += 1
        Task {
            await target.composer.insertNote(note, notes: hub.notes, on: target.computer, in: hub)
            insertingID = nil
            if target.switchesToHome {
                router.tab = .home
                router.homePath = NavigationPath()
            }
            router.closeNotes()
        }
    }
}

// MARK: - Note Card

private struct NoteCardView: View {
    let note: NoteItem
    let computers: [Computer]
    let isInserting: Bool
    let canInsert: Bool
    let onTap: () -> Void
    let onEdit: () -> Void
    let onCopy: () -> Void
    let onDelete: () -> Void

    @Environment(\.colorScheme) private var scheme

    private var images: [NoteAttachment] { note.imageAttachments }
    private var files: [NoteAttachment] { note.fileAttachments }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !note.trimmedText.isEmpty {
                Text(note.trimmedText)
                    .font(.system(size: 15.5, weight: .regular))
                    .lineSpacing(2.5)
                    .foregroundStyle(Color.ink)
                    .lineLimit(5)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            if !images.isEmpty {
                imageGallery
            }

            if !files.isEmpty {
                fileChips
            }

            footer
        }
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(Color.tile.opacity(scheme == .dark ? 0.88 : 0.96))
        )
        .overlay {
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(Color.hairline, lineWidth: 1)
        }
        .shadow(color: .black.opacity(scheme == .dark ? 0.28 : 0.07), radius: 12, x: 0, y: 5)
        .contentShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .onTapGesture {
            if canInsert { onTap() } else { onEdit() }
        }
        .contextMenu {
            if canInsert {
                Button { onTap() } label: {
                    Label("Inserisci nella chat", systemImage: "arrow.down.doc")
                }
            }
            Button { onEdit() } label: {
                Label("Modifica", systemImage: "pencil")
            }
            if !note.trimmedText.isEmpty {
                Button { onCopy() } label: {
                    Label("Copia testo", systemImage: "doc.on.doc")
                }
            }
            Divider()
            Button(role: .destructive) { onDelete() } label: {
                Label("Elimina", systemImage: "trash")
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(canInsert ? "Tocca per inserire testo e allegati nella chat attiva" : "Tocca per modificare la nota")
    }

    @ViewBuilder
    private var imageGallery: some View {
        if images.count == 1, let only = images.first {
            NoteThumbnailView(attachment: only)
                .frame(maxWidth: .infinity)
                .frame(height: 176)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(Color.hairline, lineWidth: 0.75)
                }
        } else if images.count == 2 {
            HStack(spacing: 8) {
                ForEach(images) { img in
                    NoteThumbnailView(attachment: img)
                        .frame(maxWidth: .infinity)
                        .frame(height: 144)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay {
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .strokeBorder(Color.hairline, lineWidth: 0.75)
                        }
                }
            }
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(images) { img in
                        NoteThumbnailView(attachment: img)
                            .frame(width: 132, height: 132)
                            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .overlay {
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .strokeBorder(Color.hairline, lineWidth: 0.75)
                            }
                    }
                }
            }
            .overlay(alignment: .topTrailing) {
                Text("\(images.count) foto")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(.black.opacity(0.55), in: .capsule)
                    .padding(8)
                    .allowsHitTesting(false)
            }
        }
    }

    private var fileChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(files) { file in
                    HStack(spacing: 5) {
                        Image(systemName: "doc.fill")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(Color.inkSecondary)
                        Text(file.name)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Color.ink)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.tileRaised, in: .capsule)
                }
            }
        }
    }

    private var footer: some View {
        HStack(spacing: 8) {
            Text(note.savedAtDate.shortRelative)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Color.inkSecondary)

            sourcePill

            Spacer(minLength: 6)

            if isInserting {
                ProgressView()
                    .controlSize(.mini)
            } else if canInsert {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.down.doc")
                        .font(.system(size: 11.5, weight: .semibold))
                    Text("Inserisci")
                        .font(.system(size: 12.5, weight: .semibold))
                }
                .foregroundStyle(Color.ink)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(Color.tileRaised, in: .capsule)
            }

            Menu {
                if canInsert {
                    Button { onTap() } label: {
                        Label("Inserisci nella chat", systemImage: "arrow.down.doc")
                    }
                }
                Button { onEdit() } label: {
                    Label("Modifica", systemImage: "pencil")
                }
                if !note.trimmedText.isEmpty {
                    Button { onCopy() } label: {
                        Label("Copia testo", systemImage: "doc.on.doc")
                    }
                }
                Divider()
                Button(role: .destructive) { onDelete() } label: {
                    Label("Elimina", systemImage: "trash")
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.inkSecondary)
                    .frame(width: 28, height: 28)
                    .background(Color.tileRaised.opacity(0.7), in: .circle)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Azioni nota")
        }
    }

    @ViewBuilder
    private var sourcePill: some View {
        let info = sourceDescriptor
        HStack(spacing: 4) {
            Image(systemName: info.symbol)
                .font(.system(size: 10.5, weight: .medium))
            Text(info.label)
                .font(.system(size: 11.5, weight: .medium))
                .lineLimit(1)
        }
        .foregroundStyle(Color.inkSecondary)
        .padding(.horizontal, 8)
        .padding(.vertical, 3.5)
        .background(Color.tileRaised.opacity(0.65), in: .capsule)
    }

    private var sourceDescriptor: (symbol: String, label: String) {
        let names = note.computerIDs.compactMap { id in computers.first(where: { $0.id == id }) }
        if note.isLocal && !names.isEmpty {
            if names.count == 1, let only = names.first {
                return ("arrow.triangle.2.circlepath", only.name)
            }
            return ("arrow.triangle.2.circlepath", "Sincronizzata")
        }
        if note.isLocal {
            return ("iphone", note.pendingSync ? "Solo iPhone" : "iPhone")
        }
        if let first = names.first {
            return (first.symbol, names.count > 1 ? "\(first.name) +\(names.count - 1)" : first.name)
        }
        return ("macbook", "Mac")
    }
}

// MARK: - Async Card Thumbnail

private struct NoteThumbnailView: View {
    let attachment: NoteAttachment
    @Environment(ComputerHub.self) private var hub
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        GeometryReader { geo in
            ZStack {
                Color.tileRaised
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                        .frame(width: geo.size.width, height: geo.size.height)
                        .clipped()
                } else if failed {
                    VStack(spacing: 4) {
                        Image(systemName: "photo")
                            .font(.system(size: 18, weight: .regular))
                            .foregroundStyle(Color.inkTertiary)
                        Text(attachment.name)
                            .font(.system(size: 10))
                            .foregroundStyle(Color.inkTertiary)
                            .lineLimit(1)
                            .padding(.horizontal, 6)
                    }
                } else {
                    ProgressView()
                        .controlSize(.small)
                }
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
        .onAppear {
            if image == nil, let cached = hub.notes.cachedImageData(for: attachment), let decoded = UIImage(data: cached) {
                image = decoded
            }
        }
        .task(id: attachment.id) {
            if image != nil { return }
            if let data = await hub.notes.thumbnailData(for: attachment, hub: hub),
               let decoded = UIImage(data: data) {
                image = decoded
            } else {
                failed = true
            }
        }
    }
}

// MARK: - Create / Edit Note Sheet

struct NoteEditorSheet: View {
    let editing: NoteItem?

    @Environment(ComputerHub.self) private var hub
    @Environment(\.dismiss) private var dismiss

    @State private var text: String
    @State private var attachments: [NoteDraftAttachment]
    @State private var pickingPhotos = false
    @State private var selectedPhotos: [PhotosPickerItem] = []
    @State private var takingPhoto = false
    @State private var importingFiles = false
    @State private var saving = false
    @State private var cameraUnavailable = false
    @FocusState private var focused: Bool

    init(editing: NoteItem?) {
        self.editing = editing
        _text = State(initialValue: editing?.text ?? "")
        _attachments = State(initialValue: editing?.attachments.map { att in
            NoteDraftAttachment(name: att.name, mimeType: att.mimeType, data: nil, existing: att)
        } ?? [])
    }

    private var canSave: Bool {
        !saving && (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty)
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ZStack(alignment: .topLeading) {
                    TextEditor(text: $text)
                        .font(.system(size: 17))
                        .foregroundStyle(Color.ink)
                        .scrollContentBackground(.hidden)
                        .padding(.horizontal, 14)
                        .padding(.top, 10)
                        .focused($focused)

                    if text.isEmpty {
                        Text("Scrivi una nota, un prompt o allega delle foto…")
                            .font(.system(size: 17))
                            .foregroundStyle(Color.inkTertiary)
                            .padding(.horizontal, 19)
                            .padding(.top, 18)
                            .allowsHitTesting(false)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                if !attachments.isEmpty {
                    attachmentStrip
                        .padding(.vertical, 10)
                }

                Divider().overlay(Color.hairline)

                bottomToolbar
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
            }
            .background(Color.canvas)
            .navigationTitle(editing == nil ? "Nuova nota" : "Modifica nota")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annulla") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        save()
                    } label: {
                        if saving {
                            ProgressView().controlSize(.small)
                        } else {
                            Text("Salva").fontWeight(.semibold)
                        }
                    }
                    .disabled(!canSave)
                }
            }
            .photosPicker(isPresented: $pickingPhotos, selection: $selectedPhotos, maxSelectionCount: 10, matching: .images)
            .onChange(of: selectedPhotos) { _, items in
                guard !items.isEmpty else { return }
                Task { await loadPhotos(items) }
            }
            .fileImporter(isPresented: $importingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                if case .success(let urls) = result { loadFiles(urls) }
            }
            .fullScreenCover(isPresented: $takingPhoto) {
                CameraPicker { image in
                    if let data = image.jpegData(compressionQuality: 0.86) {
                        attachments.append(NoteDraftAttachment(name: "Foto \(attachments.count + 1).jpg", mimeType: "image/jpeg", data: data))
                    }
                }
                .ignoresSafeArea()
            }
            .alert("Fotocamera non disponibile", isPresented: $cameraUnavailable) {
                Button("OK", role: .cancel) {}
            }
            .task {
                // Hydrate thumbnails for existing attachments when editing.
                for idx in attachments.indices {
                    if attachments[idx].data == nil, let existing = attachments[idx].existing, existing.isImage {
                        if let bytes = await hub.notes.thumbnailData(for: existing, hub: hub) {
                            attachments[idx].data = bytes
                        }
                    }
                }
            }
            .onAppear {
                if editing == nil {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { focused = true }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var attachmentStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ForEach(attachments) { att in
                    ZStack(alignment: .topTrailing) {
                        if att.isImage, let data = att.data, let img = UIImage(data: data) {
                            Image(uiImage: img)
                                .resizable()
                                .scaledToFill()
                                .frame(width: 82, height: 82)
                                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                .overlay {
                                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                                        .strokeBorder(Color.hairline, lineWidth: 0.75)
                                }
                        } else {
                            VStack(spacing: 5) {
                                Image(systemName: att.isImage ? "photo" : "doc.fill")
                                    .font(.system(size: 18))
                                    .foregroundStyle(Color.inkSecondary)
                                Text(att.name)
                                    .font(.system(size: 10, weight: .medium))
                                    .foregroundStyle(Color.ink)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.center)
                                    .padding(.horizontal, 4)
                            }
                            .frame(width: 82, height: 82)
                            .background(Color.tile, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }

                        Button {
                            withAnimation(.snappy) {
                                attachments.removeAll { $0.id == att.id }
                            }
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 19))
                                .foregroundStyle(.white, .black.opacity(0.65))
                        }
                        .buttonStyle(.plain)
                        .offset(x: 5, y: -5)
                        .accessibilityLabel("Rimuovi \(att.name)")
                    }
                    .padding(.top, 6)
                }
            }
            .padding(.horizontal, 16)
        }
    }

    private var bottomToolbar: some View {
        HStack(spacing: 10) {
            Button { pickingPhotos = true } label: {
                Label("Foto", systemImage: "photo.on.rectangle")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 13)
                    .frame(height: 36)
                    .background(Color.pill, in: .capsule)
            }
            .buttonStyle(.plain)

            Button {
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    takingPhoto = true
                } else {
                    cameraUnavailable = true
                }
            } label: {
                Image(systemName: "camera")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Color.ink)
                    .frame(width: 36, height: 36)
                    .background(Color.pill, in: .circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Scatta foto")

            Button { importingFiles = true } label: {
                Image(systemName: "paperclip")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Color.ink)
                    .frame(width: 36, height: 36)
                    .background(Color.pill, in: .circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Allega file")

            Spacer()

            let onlineCount = hub.online.count
            HStack(spacing: 4) {
                Image(systemName: onlineCount > 0 ? "arrow.triangle.2.circlepath" : "iphone")
                    .font(.system(size: 11.5))
                Text(onlineCount > 0 ? "Sync Mac" : "Locale")
                    .font(.system(size: 12, weight: .medium))
            }
            .foregroundStyle(Color.inkSecondary)
        }
    }

    private func save() {
        guard canSave else { return }
        saving = true
        let currentText = text
        let currentAttachments = attachments
        Task {
            if let editing {
                await hub.notes.updateNote(id: editing.id, text: currentText, attachments: currentAttachments, hub: hub)
            } else {
                await hub.notes.createNote(text: currentText, attachments: currentAttachments, hub: hub)
            }
            saving = false
            dismiss()
        }
    }

    private func loadPhotos(_ items: [PhotosPickerItem]) async {
        for (index, item) in items.enumerated() {
            guard let data = try? await item.loadTransferable(type: Data.self) else { continue }
            let type = item.supportedContentTypes.first
            let readable: Set<String> = ["public.jpeg", "public.png", "com.compuserve.gif", "org.webmproject.webp"]
            if let type, readable.contains(type.identifier) {
                let ext = type.preferredFilenameExtension ?? "jpg"
                let mime = type.preferredMIMEType ?? "image/jpeg"
                attachments.append(NoteDraftAttachment(name: "Foto \(attachments.count + index + 1).\(ext)", mimeType: mime, data: data))
            } else if let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.86) {
                attachments.append(NoteDraftAttachment(name: "Foto \(attachments.count + index + 1).jpg", mimeType: "image/jpeg", data: jpeg))
            }
        }
        selectedPhotos = []
    }

    private func loadFiles(_ urls: [URL]) {
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { continue }
            let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            attachments.append(NoteDraftAttachment(name: url.lastPathComponent, mimeType: mime, data: data))
        }
    }
}
