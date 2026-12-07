import SwiftUI
import UniformTypeIdentifiers

// MARK: – Store

@MainActor
final class TripFilesStore: ObservableObject {
    let tripId: String
    @Published var files: [TravelFile] = []
    @Published var allCategories: [String] = []
    @Published var loading = true
    @Published var uploading = false
    @Published var error: String?

    /// True on a trip shared with me without edit permission: browse, preview and save only.
    let readOnly: Bool

    private let service = TravelMediaService.shared

    init(tripId: String, readOnly: Bool = false) {
        self.tripId = tripId
        self.readOnly = readOnly
    }

    struct Folder: Identifiable, Hashable {
        var id: String { name }
        let name: String
        let files: [TravelFile]
    }

    private static func byName(_ a: TravelFile, _ b: TravelFile) -> Bool {
        a.filename.localizedStandardCompare(b.filename) == .orderedAscending
    }

    var folders: [Folder] {
        Dictionary(grouping: files.filter { $0.category != nil }, by: { $0.category! })
            .map { Folder(name: $0.key, files: $0.value.sorted(by: Self.byName)) }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    var looseFiles: [TravelFile] { files.filter { $0.category == nil }.sorted(by: Self.byName) }

    func files(in folder: String) -> [TravelFile] {
        files.filter { $0.category == folder }.sorted(by: Self.byName)
    }

    func search(_ q: String, in folder: String? = nil) -> [TravelFile] {
        let q = q.trimmingCharacters(in: .whitespaces).lowercased()
        return files.filter { f in
            (folder == nil || f.category == folder) &&
            (f.filename.lowercased().contains(q) || (f.category ?? "").lowercased().contains(q))
        }.sorted(by: Self.byName)
    }

    /// Category suggestions: everything used on any trip, plus this trip's folders.
    var categorySuggestions: [String] {
        Array(Set(allCategories + folders.map(\.name))).sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
    }

    func load() async {
        do {
            async let f = service.listFiles(tripId: tripId)
            async let c = service.fileCategories()
            files = try await f
            allCategories = (try? await c) ?? allCategories
        } catch {
            if (error as? APIError)?.isCancellation != true { self.error = message(error) }
        }
        loading = false
    }

    static let allowedExtensions: Set<String> = ["pdf", "html", "htm", "md", "markdown", "txt"]
    static let importTypes: [UTType] = [.pdf, .html, .plainText, UTType(filenameExtension: "md") ?? .plainText,
                                        UTType(filenameExtension: "markdown") ?? .plainText]

    func upload(_ urls: [URL], category: String?) async {
        uploading = true
        var problems: [String] = []
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let name = url.lastPathComponent
            guard Self.allowedExtensions.contains(url.pathExtension.lowercased()) else {
                problems.append("\(name): only PDF, HTML, Markdown, TXT"); continue
            }
            guard let data = try? Data(contentsOf: url) else { problems.append("\(name): could not read file"); continue }
            guard data.count <= TravelMediaLimits.maxFileBytes else { problems.append("\(name): larger than 8 MB"); continue }
            guard !data.isEmpty else { problems.append("\(name): empty file"); continue }
            do {
                _ = try await service.uploadFile(tripId: tripId, filename: name, data: data, category: category)
            } catch {
                problems.append("\(name): \(message(error))")
            }
        }
        uploading = false
        if !problems.isEmpty { error = problems.joined(separator: "\n") }
        await load()
    }

    func move(_ file: TravelFile, to category: String?) async {
        let c = category?.trimmingCharacters(in: .whitespacesAndNewlines)
        let target = (c?.isEmpty ?? true) ? nil : c
        guard target != file.category else { return }
        do { replace(try await service.updateFile(tripId: tripId, fileId: file.id, category: .some(target))) }
        catch { self.error = message(error) }
    }

    func rename(_ file: TravelFile, base: String) async {
        let trimmed = base.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let name = "\(trimmed).\(file.fileExtension)"   // the server keeps the type fixed
        guard name != file.filename else { return }
        do { replace(try await service.updateFile(tripId: tripId, fileId: file.id, filename: name)) }
        catch { self.error = message(error) }
    }

    func delete(_ file: TravelFile) async {
        do {
            try await service.deleteFile(tripId: tripId, fileId: file.id)
            files.removeAll { $0.id == file.id }
        } catch { self.error = message(error) }
    }

    private func replace(_ f: TravelFile) {
        if let i = files.firstIndex(where: { $0.id == f.id }) { files[i] = f }
    }

    private func message(_ e: Error) -> String { (e as? APIError)?.userMessage ?? e.localizedDescription }
}

// MARK: – Root screen

struct TripFilesView: View {
    @ObservedObject var store: TripFilesStore
    @AppStorage("travelFilesViewMode") private var mode = "grid"
    @State private var query = ""
    @State private var importing = false
    @State private var actions = FileActions()
    @State private var expanded: Set<String> = []

    private var searching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        Group {
            if mode == "list" && !searching && !store.files.isEmpty {
                listScreen      // a real List, so rows get native swipe actions
            } else {
                scrollScreen
            }
        }
        .background(Theme.background)
        .tabBarSafeArea()
        .searchable(text: $query, prompt: "Search file name or category")
        .navigationTitle("Files")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if !store.readOnly {
                    Button { importing = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel("Upload files")
                        .disabled(store.uploading)
                }
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: TripFilesStore.importTypes,
                      allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { Task { await store.upload(urls, category: nil) } }
        }
        .fileActions(store: store, actions: $actions)
        .task { await store.load() }
        .refreshable { await store.load() }
    }

    private var modePicker: some View {
        Picker("View", selection: $mode) {
            Label("Icons", systemImage: "square.grid.2x2").tag("grid")
            Label("List", systemImage: "list.bullet").tag("list")
        }
        .pickerStyle(.segmented)
    }

    @ViewBuilder private var status: some View {
        if let e = store.error { MediaErrorBanner(message: e) { store.error = nil } }
        if store.uploading { ProgressView("Uploading…").frame(maxWidth: .infinity) }
    }

    private var footer: some View {
        Text(store.readOnly
             ? "\(store.files.count) files · View only — tap a file to preview or save a copy. Chat can never read these."
             : "\(store.files.count) files · Touch and hold to move, rename or delete. Drag a file onto a folder to move it. Chat can never read these.")
            .font(.footnote).foregroundStyle(Theme.inkSoft)
    }

    private var scrollScreen: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                modePicker
                status
                if store.loading {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                } else if store.files.isEmpty {
                    emptyState
                } else if searching {
                    FileRowsList(store: store, files: store.search(query), actions: $actions, showCategory: true)
                } else {
                    gridContent
                }
                if !store.files.isEmpty { footer }
            }
            .padding(16)
        }
    }

    private var listScreen: some View {
        List {
            Section {
                modePicker.listRowBackground(Color.clear).listRowInsets(EdgeInsets())
                status
            }
            Section {
                ForEach(store.folders) { folder in
                    DisclosureGroup(isExpanded: Binding(
                        get: { expanded.contains(folder.name) },
                        set: { if $0 { expanded.insert(folder.name) } else { expanded.remove(folder.name) } })
                    ) {
                        ForEach(folder.files) { f in
                            FileRow(file: f, showCategory: false, readOnly: store.readOnly, actions: $actions)
                                .listRowInsets(EdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 0))
                        }
                    } label: {
                        HStack(spacing: 10) {
                            FolderGlyph(size: 24)
                            Text(folder.name).font(.body.weight(.medium)).foregroundStyle(Theme.ink)
                            Spacer()
                            Text("\(folder.files.count)").font(.subheadline).foregroundStyle(Theme.inkSoft)
                        }
                    }
                    .dropDestination(for: String.self) { ids, _ in !store.readOnly && moveDropped(ids, to: folder.name) }
                }
                ForEach(store.looseFiles) { f in
                    FileRow(file: f, showCategory: false, readOnly: store.readOnly, actions: $actions)
                        .listRowInsets(EdgeInsets())
                }
            } footer: { footer }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .tint(Theme.inkSoft)
    }

    private var emptyState: some View {
        VStack(spacing: 10) {
            Image(systemName: "doc.on.doc").font(.largeTitle).foregroundStyle(Theme.inkFaint)
            Text("No files yet").font(.headline).foregroundStyle(Theme.ink)
            if store.readOnly {
                Text("Nothing has been added to this trip yet.")
                    .font(.subheadline).foregroundStyle(Theme.inkSoft).multilineTextAlignment(.center)
            } else {
                Text("Upload tickets, bookings or itineraries — PDF, HTML, Markdown or TXT, up to 8 MB each. Give them a folder to group them.")
                    .font(.subheadline).foregroundStyle(Theme.inkSoft).multilineTextAlignment(.center)
                Button("Upload files") { importing = true }.buttonStyle(.borderedProminent).tint(Theme.graphite)
            }
        }
        .frame(maxWidth: .infinity).padding(.top, 40)
    }

    private var gridContent: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8, alignment: .top), count: 3), spacing: 20) {
            ForEach(store.folders) { folder in
                NavigationLink {
                    TripFolderView(store: store, folder: folder.name)
                } label: {
                    FolderTile(name: folder.name, count: folder.files.count)
                }
                .buttonStyle(.plain)
                .dropDestination(for: String.self) { ids, _ in
                    !store.readOnly && moveDropped(ids, to: folder.name)
                }
            }
            ForEach(store.looseFiles) { file in
                FileTile(file: file, readOnly: store.readOnly, actions: $actions)
            }
        }
    }

    private func moveDropped(_ ids: [String], to folder: String) -> Bool {
        let targets = store.files.filter { ids.contains($0.id) }
        guard !targets.isEmpty else { return false }
        Task { for f in targets { await store.move(f, to: folder) } }
        return true
    }
}

// MARK: – Folder screen (icon view drill-in)

struct TripFolderView: View {
    @ObservedObject var store: TripFilesStore
    let folder: String
    @State private var query = ""
    @State private var importing = false
    @State private var actions = FileActions()
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let list = query.isEmpty ? store.files(in: folder) : store.search(query, in: folder)
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let e = store.error { MediaErrorBanner(message: e) { store.error = nil } }
                if store.uploading { ProgressView("Uploading…").frame(maxWidth: .infinity) }
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8, alignment: .top), count: 3), spacing: 20) {
                    ForEach(list) { file in FileTile(file: file, readOnly: store.readOnly, actions: $actions) }
                }
                if list.isEmpty && !query.isEmpty {
                    Text("No files match.").font(.subheadline).foregroundStyle(Theme.inkSoft).frame(maxWidth: .infinity)
                }
            }
            .padding(16)
        }
        .background(Theme.background)
        .tabBarSafeArea()
        .searchable(text: $query, prompt: "Search in \(folder)")
        .navigationTitle(folder)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if !store.readOnly {
                    Button { importing = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel("Upload into \(folder)")
                        .disabled(store.uploading)
                }
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: TripFilesStore.importTypes,
                      allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { Task { await store.upload(urls, category: folder) } }
        }
        .fileActions(store: store, actions: $actions)
        // A folder exists only while it holds files — leave once it's empty.
        .onChange(of: store.files(in: folder).isEmpty) { _, empty in if empty && !store.loading { dismiss() } }
    }
}

// MARK: – Pieces

private struct FolderTile: View {
    let name: String
    let count: Int
    var body: some View {
        VStack(spacing: 4) {
            FolderGlyph(size: 64)
            Text(name).font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink).lineLimit(2)
            Text("\(count) item\(count == 1 ? "" : "s")").font(.caption).foregroundStyle(Theme.inkSoft)
        }
        .frame(maxWidth: .infinity)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

private struct FileTile: View {
    let file: TravelFile
    var readOnly = false
    @Binding var actions: FileActions
    var body: some View {
        Button { actions.preview = file } label: {
            VStack(spacing: 4) {
                DocGlyph(badge: file.badge, width: 44)
                Text(file.filename).font(.caption).foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.center).lineLimit(3)
                Text(formatBytes(file.sizeBytes)).font(.caption2).foregroundStyle(Theme.inkSoft)
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .draggable(file.id)
        .contextMenu { FileMenu(file: file, readOnly: readOnly, actions: $actions) }
    }
}

private struct FileRow: View {
    let file: TravelFile
    let showCategory: Bool
    var readOnly = false
    var indent: CGFloat = 0
    @Binding var actions: FileActions

    var body: some View {
        Button { actions.preview = file } label: {
            HStack(spacing: 12) {
                DocGlyph(badge: file.badge, width: 24)
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.filename).font(.subheadline).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    HStack(spacing: 6) {
                        if showCategory, let c = file.category {
                            Text(c).font(.caption.weight(.medium)).foregroundStyle(Theme.travel)
                        }
                        Text(formatBytes(file.sizeBytes)).font(.caption).foregroundStyle(Theme.inkSoft)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 10).padding(.leading, 14 + indent).padding(.trailing, 14)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .draggable(file.id)
        .contextMenu { FileMenu(file: file, readOnly: readOnly, actions: $actions) }
        .swipeActions(edge: .trailing) {
            if !readOnly {
                Button(role: .destructive) { actions.confirmDelete = file } label: { Label("Delete", systemImage: "trash") }
                Button { actions.move = file } label: { Label("Move", systemImage: "folder") }.tint(Theme.graphite)
            }
        }
    }
}

/// Search results: a flat card of rows (touch and hold for Move / Rename / Delete).
private struct FileRowsList: View {
    @ObservedObject var store: TripFilesStore
    let files: [TravelFile]
    @Binding var actions: FileActions
    let showCategory: Bool

    var body: some View {
        if files.isEmpty {
            Text("No files match.").font(.subheadline).foregroundStyle(Theme.inkSoft).frame(maxWidth: .infinity).padding(.top, 20)
        } else {
            VStack(spacing: 0) {
                ForEach(files) { f in
                    FileRow(file: f, showCategory: showCategory, readOnly: store.readOnly, actions: $actions)
                    Divider().overlay(Theme.hairline)
                }
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
    }
}

// MARK: – Actions (menu, move, rename, delete, preview)

struct FileActions {
    var preview: TravelFile?
    var move: TravelFile?
    var rename: TravelFile?
    var confirmDelete: TravelFile?
}

private struct FileMenu: View {
    let file: TravelFile
    var readOnly = false
    @Binding var actions: FileActions
    var body: some View {
        Button { actions.preview = file } label: { Label("Preview", systemImage: "eye") }
        if !readOnly {
            Button { actions.move = file } label: { Label("Move to Folder…", systemImage: "folder") }
            Button { actions.rename = file } label: { Label("Rename", systemImage: "pencil") }
            Button(role: .destructive) { actions.confirmDelete = file } label: { Label("Delete", systemImage: "trash") }
        }
    }
}

private struct FileActionsModifier: ViewModifier {
    @ObservedObject var store: TripFilesStore
    @Binding var actions: FileActions
    @State private var renameText = ""

    func body(content: Content) -> some View {
        content
            .sheet(item: $actions.preview) { f in FilePreviewSheet(store: store, file: f) }
            .sheet(item: $actions.move) { f in MoveToFolderSheet(store: store, file: f) }
            .alert("Rename", isPresented: Binding(get: { actions.rename != nil }, set: { if !$0 { actions.rename = nil } })) {
                TextField("Name", text: $renameText)
                Button("Cancel", role: .cancel) {}
                Button("Save") {
                    if let f = actions.rename { Task { await store.rename(f, base: renameText) } }
                }
            } message: {
                Text("The .\(actions.rename?.fileExtension ?? "") extension stays the same.")
            }
            .onChange(of: actions.rename) { _, f in
                if let f { renameText = (f.filename as NSString).deletingPathExtension }
            }
            .confirmationDialog("Delete this file?", isPresented: Binding(
                get: { actions.confirmDelete != nil }, set: { if !$0 { actions.confirmDelete = nil } }),
                titleVisibility: .visible, presenting: actions.confirmDelete) { f in
                Button("Delete \(f.filename)", role: .destructive) { Task { await store.delete(f) } }
            } message: { _ in Text("This cannot be undone.") }
    }
}

extension View {
    func fileActions(store: TripFilesStore, actions: Binding<FileActions>) -> some View {
        modifier(FileActionsModifier(store: store, actions: actions))
    }
}

struct MoveToFolderSheet: View {
    @ObservedObject var store: TripFilesStore
    let file: TravelFile
    @State private var newFolder = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack {
                        TextField("New folder name", text: $newFolder)
                            .textInputAutocapitalization(.words)
                            .submitLabel(.done)
                            .onSubmit(createAndMove)
                        Button("Create", action: createAndMove)
                            .disabled(newFolder.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
                Section("Folders") {
                    ForEach(store.categorySuggestions, id: \.self) { name in
                        Button { go(name) } label: {
                            HStack {
                                FolderGlyph(size: 22)
                                Text(name).foregroundStyle(Theme.ink)
                                Spacer()
                                if name == file.category { Image(systemName: "checkmark").foregroundStyle(Theme.travel) }
                            }
                        }
                    }
                }
                if file.category != nil {
                    Section {
                        Button("Remove from folder") { go(nil) }
                    }
                }
            }
            .navigationTitle("Move \u{201C}\(file.filename)\u{201D}")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }

    private func createAndMove() {
        let name = newFolder.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        go(String(name.prefix(64)))
    }

    private func go(_ folder: String?) {
        Task { await store.move(file, to: folder) }
        dismiss()
    }
}

// MARK: – Preview sheet

struct FilePreviewSheet: View {
    @ObservedObject var store: TripFilesStore
    let file: TravelFile
    @State private var content: Data?
    @State private var tempURL: URL?
    @State private var error: String?
    @State private var showMove = false
    @State private var confirmDelete = false
    @Environment(\.dismiss) private var dismiss

    private var current: TravelFile { store.files.first { $0.id == file.id } ?? file }

    var body: some View {
        NavigationStack {
            Group {
                if let error {
                    Text(error).foregroundStyle(Theme.negative).padding()
                } else if let content {
                    switch file.fileType {
                    case "pdf":
                        if let tempURL { QuickLookView(url: tempURL) } else { ProgressView() }
                    case "html":
                        SafeHTMLView(html: String(decoding: content, as: UTF8.self))
                    case "markdown":
                        MarkdownDocView(text: String(decoding: content, as: UTF8.self))
                    default:
                        PlainTextDocView(text: String(decoding: content, as: UTF8.self))
                    }
                } else {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.background)
            .navigationTitle(current.filename)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    if let tempURL {
                        ShareLink(item: tempURL) { Image(systemName: "square.and.arrow.up") }
                            .accessibilityLabel("Save a copy")
                    }
                }
                if !store.readOnly {
                ToolbarItemGroup(placement: .bottomBar) {
                    Button { showMove = true } label: {
                        Label(current.category ?? "Add to folder", systemImage: "folder")
                            .labelStyle(.titleAndIcon)
                    }
                    .tint(Theme.travel)
                    Spacer()
                    Button(role: .destructive) { confirmDelete = true } label: { Image(systemName: "trash") }
                        .tint(Theme.negative)
                        .accessibilityLabel("Delete file")
                }
                }
            }
            .sheet(isPresented: $showMove) { MoveToFolderSheet(store: store, file: current) }
            .confirmationDialog("Delete this file?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    Task { await store.delete(file); dismiss() }
                }
            } message: { Text("This cannot be undone.") }
        }
        .task { await load() }
        .onDisappear { if let tempURL { try? FileManager.default.removeItem(at: tempURL.deletingLastPathComponent()) } }
    }

    private func load() async {
        do {
            let data = try await TravelMediaService.shared.fileContent(tripId: file.tripId, fileId: file.id)
            tempURL = try TempMedia.write(data, filename: file.filename)
            content = data
        } catch {
            self.error = (error as? APIError)?.userMessage ?? "Could not load file"
        }
    }
}
