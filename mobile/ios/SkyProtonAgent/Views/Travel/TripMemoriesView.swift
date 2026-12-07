import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

// MARK: – Store

@MainActor
final class TripMemoriesStore: ObservableObject {
    let tripId: String
    @Published var memories: [TravelMemory] = []
    @Published var loading = true
    @Published var error: String?
    @Published var progress: (done: Int, total: Int, name: String)?

    /// True on a trip shared with me without edit permission: browse and save only.
    let readOnly: Bool

    private let service = TravelMediaService.shared

    init(tripId: String, readOnly: Bool = false) {
        self.tripId = tripId
        self.readOnly = readOnly
    }

    var sorted: [TravelMemory] { memories.sorted(by: TravelMemory.albumOrder) }

    func search(_ q: String) -> [TravelMemory] {
        let q = q.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return sorted }
        return sorted.filter { m in
            [m.caption, m.location, m.filename].contains { $0?.lowercased().contains(q) == true }
        }
    }

    func locationSuggestions(stops: [TravelStop]) -> [String] {
        var seen = Set<String>(), out: [String] = []
        for s in stops.map({ "\($0.city), \($0.country)" }) + memories.compactMap(\.location) where seen.insert(s).inserted {
            out.append(s)
        }
        return out
    }

    func load() async {
        do { memories = try await service.listMemories(tripId: tripId) }
        catch { if (error as? APIError)?.isCancellation != true { self.error = message(error) } }
        loading = false
    }

    func upload(_ items: [PreparedPhoto], location: String?, takenDate: String?) async {
        var problems: [String] = []
        for (i, item) in items.enumerated() {
            progress = (i, items.count, item.picked.filename)
            let p = TravelMediaService.NewPhoto(
                filename: item.picked.filename, original: item.picked.original,
                thumb: item.renditions.thumb, preview: item.renditions.preview,
                width: item.renditions.width, height: item.renditions.height,
                liveVideo: item.picked.liveVideo)
            do {
                let (m, issues) = try await service.uploadPhoto(tripId: tripId, p, location: location, takenDate: takenDate)
                memories.append(m)
                problems += issues.map { "\(item.picked.filename): uploaded, but \($0)" }
            } catch {
                problems.append("\(item.picked.filename): \(message(error))")
            }
        }
        progress = nil
        if !problems.isEmpty { error = problems.joined(separator: "\n") }
    }

    func update(_ m: TravelMemory, caption: String, location: String, date: String?, time: String?) async -> Bool {
        do {
            replace(try await service.updateMemory(tripId: tripId, memoryId: m.id, caption: caption,
                                                   location: location, takenDate: date, takenTime: time))
            return true
        } catch { self.error = message(error); return false }
    }

    func attachVideo(_ m: TravelMemory, data: Data) async {
        do { replace(try await service.attachLiveVideo(tripId: tripId, memoryId: m.id, data: data)) }
        catch { self.error = message(error) }
    }

    func removeVideo(_ m: TravelMemory) async {
        do { replace(try await service.removeLiveVideo(tripId: tripId, memoryId: m.id)) }
        catch { self.error = message(error) }
    }

    func delete(_ m: TravelMemory) async {
        do {
            try await service.deleteMemory(tripId: tripId, memoryId: m.id)
            service.forget(memoryId: m.id)
            memories.removeAll { $0.id == m.id }
        } catch { self.error = message(error) }
    }

    private func replace(_ m: TravelMemory) {
        if let i = memories.firstIndex(where: { $0.id == m.id }) { memories[i] = m }
    }

    private func message(_ e: Error) -> String { (e as? APIError)?.userMessage ?? e.localizedDescription }
}

/// A picked photo plus its on-device thumb/preview renditions.
struct PreparedPhoto: Identifiable {
    var id: UUID { picked.id }
    let picked: PickedPhoto
    let renditions: PhotoImport.Renditions
    var thumbImage: UIImage? { renditions.thumb.flatMap(UIImage.init(data:)) }

    static func prepare(_ photos: [PickedPhoto]) async -> [PreparedPhoto] {
        await Task.detached(priority: .userInitiated) {
            photos.map { PreparedPhoto(picked: $0, renditions: PhotoImport.renditions(for: $0.original)) }
        }.value
    }
}

// MARK: – Album grid

struct TripMemoriesView: View {
    @ObservedObject var store: TripMemoriesStore
    let stops: [TravelStop]
    @State private var query = ""
    @State private var adding = false
    @State private var viewing: ViewerTarget?

    struct ViewerTarget: Identifiable { let id: String }

    var body: some View {
        let list = store.search(query)
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                if let e = store.error { MediaErrorBanner(message: e) { store.error = nil }.padding(.horizontal, 16) }
                if let p = store.progress {
                    VStack(alignment: .leading, spacing: 4) {
                        ProgressView(value: Double(p.done), total: Double(max(p.total, 1))).tint(Theme.travel)
                        Text("Uploading \(p.done + 1) of \(p.total) · \(p.name)").font(.caption).foregroundStyle(Theme.inkSoft)
                    }
                    .padding(.horizontal, 16)
                }
                if !store.memories.isEmpty {
                    let liveCount = store.memories.filter(\.live).count
                    Text("\(store.memories.count) photos\(liveCount > 0 ? " · \(liveCount) Live" : "")")
                        .font(.footnote).foregroundStyle(Theme.inkSoft).padding(.horizontal, 16)
                }

                if store.loading {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                } else if store.memories.isEmpty {
                    emptyState
                } else if list.isEmpty {
                    Text("No photos match \u{201C}\(query)\u{201D}.").font(.subheadline).foregroundStyle(Theme.inkSoft)
                        .frame(maxWidth: .infinity).padding(.top, 30)
                } else {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 3), spacing: 2) {
                        ForEach(list) { m in
                            Button { viewing = ViewerTarget(id: m.id) } label: { MemoryThumb(memory: m) }
                                .buttonStyle(.plain)
                                .accessibilityLabel(m.caption ?? m.filename)
                                .accessibilityHint(m.live ? "Live Photo" : "")
                        }
                    }
                }
            }
            .padding(.vertical, 12)
        }
        .background(Theme.background)
        .tabBarSafeArea()
        .searchable(text: $query, prompt: "Search caption, location or file name")
        .navigationTitle("Memories")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if !store.readOnly {
                    Button { adding = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel("Add photos")
                        .disabled(store.progress != nil)
                }
            }
        }
        .sheet(isPresented: $adding) {
            AddPhotosSheet(store: store, suggestions: store.locationSuggestions(stops: stops))
        }
        .fullScreenCover(item: $viewing) { target in
            PhotoViewer(store: store, list: list, startId: target.id, stops: stops)
        }
        .task { await store.load() }
        .refreshable { await store.load() }
    }

    private var emptyState: some View {
        VStack(spacing: 10) {
            Image(systemName: "photo.on.rectangle.angled").font(.largeTitle).foregroundStyle(Theme.inkFaint)
            Text("No photos yet").font(.headline).foregroundStyle(Theme.ink)
            if store.readOnly {
                Text("No photos have been added to this trip yet.")
                    .font(.subheadline).foregroundStyle(Theme.inkSoft).multilineTextAlignment(.center)
            } else {
                Text("Add the moments from this trip. Live Photos keep their motion.")
                    .font(.subheadline).foregroundStyle(Theme.inkSoft).multilineTextAlignment(.center)
                Button("Add photos") { adding = true }.buttonStyle(.borderedProminent).tint(Theme.graphite)
            }
        }
        .frame(maxWidth: .infinity).padding(.top, 40).padding(.horizontal, 24)
    }
}

/// Square grid cell; loads the server-side JPEG thumb (made on upload) lazily.
struct MemoryThumb: View {
    let memory: TravelMemory
    var cornerRadius: CGFloat = 0
    @State private var image: UIImage?

    var body: some View {
        Theme.chipFill
            .aspectRatio(1, contentMode: .fit)
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else if !memory.hasThumb {
                    VStack(spacing: 4) {
                        Text(memory.formatLabel).font(.caption2.weight(.bold))
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(lineWidth: 1.2))
                        Text(memory.filename).font(.system(size: 9)).lineLimit(2).multilineTextAlignment(.center)
                    }
                    .foregroundStyle(Theme.inkSoft).padding(6)
                }
            }
            .clipped()
            .overlay(alignment: .topLeading) { if memory.live { LiveBadge().padding(5) } }
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .task(id: memory.id) {
                guard memory.hasThumb, image == nil else { return }
                if let d = try? await TravelMediaService.shared.memoryAsset(tripId: memory.tripId, memoryId: memory.id, .thumb) {
                    image = UIImage(data: d)
                }
            }
    }
}

// MARK: – Add photos

struct AddPhotosSheet: View {
    @ObservedObject var store: TripMemoriesStore
    let suggestions: [String]
    @State private var prepared: [PreparedPhoto] = []
    @State private var problems: [String] = []
    @State private var preparing = false
    @State private var showLibrary = false
    @State private var showFiles = false
    @State private var location = ""
    @State private var useDate = false
    @State private var date = Date()
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 10) {
                        sourceButton("From Photos", "Live Photos keep their motion", "photo.on.rectangle") { showLibrary = true }
                        sourceButton("From Files", "RAW / DNG from your camera", "folder") { showFiles = true }
                    }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }

                if preparing { Section { ProgressView("Preparing photos…") } }

                if !prepared.isEmpty {
                    Section {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(prepared) { p in
                                    ZStack(alignment: .topLeading) {
                                        Group {
                                            if let img = p.thumbImage { Image(uiImage: img).resizable().scaledToFill() }
                                            else { Text("RAW").font(.caption2.bold()).foregroundStyle(Theme.inkSoft) }
                                        }
                                        .frame(width: 64, height: 64)
                                        .background(Theme.chipFill)
                                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                        if p.picked.liveVideo != nil { LiveBadge().scaleEffect(0.75, anchor: .topLeading).padding(3) }
                                    }
                                }
                            }
                        }
                    } header: {
                        HStack {
                            Text("Selected · \(prepared.count)")
                            Spacer()
                            Button("Clear") { prepared = []; problems = [] }.font(.footnote)
                        }
                    }
                }

                if !problems.isEmpty {
                    Section { Text(problems.joined(separator: "\n")).font(.footnote).foregroundStyle(Theme.negative) }
                }

                Section {
                    TextField("Location", text: $location)
                    if !suggestions.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(suggestions, id: \.self) { s in
                                    Button(s) { location = s }
                                        .font(.footnote).buttonStyle(.bordered).tint(Theme.inkSoft)
                                }
                            }
                        }
                    }
                    Toggle("Date", isOn: $useDate.animation())
                    if useDate { DatePicker("Taken on", selection: $date, displayedComponents: .date) }
                } header: {
                    Text("Apply to all (optional)")
                } footer: {
                    Text("JPEG, PNG, HEIC/HEIF, RAW/DNG · max 8 MB per file. Thumbnails are made on this iPhone without location data. Captions are added per photo afterwards. Private — chat can never see them.")
                }
            }
            .navigationTitle("Add Photos")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(prepared.isEmpty ? "Upload" : "Upload \(prepared.count)") { upload() }
                        .disabled(prepared.isEmpty || preparing)
                }
            }
            .sheet(isPresented: $showLibrary) {
                PhotoLibraryPicker { results in
                    guard !results.isEmpty else { return }
                    Task {
                        preparing = true
                        let (photos, issues) = await PhotoImport.load(results)
                        prepared += await PreparedPhoto.prepare(photos)
                        problems += issues
                        preparing = false
                    }
                }
                .ignoresSafeArea()
            }
            .fileImporter(isPresented: $showFiles, allowedContentTypes: PhotoImport.fileImporterTypes,
                          allowsMultipleSelection: true) { result in
                guard case .success(let urls) = result else { return }
                Task {
                    preparing = true
                    let (photos, issues) = PhotoImport.load(fileURLs: urls)
                    prepared += await PreparedPhoto.prepare(photos)
                    problems += issues
                    preparing = false
                }
            }
        }
    }

    private func sourceButton(_ title: String, _ sub: String, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                Image(systemName: icon).font(.title3).foregroundStyle(Theme.travel)
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                Text(sub).font(.caption).foregroundStyle(Theme.inkSoft)
            }
            .frame(maxWidth: .infinity, minHeight: 84, alignment: .leading)
            .padding(.horizontal, 14)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func upload() {
        let items = prepared
        let loc = location
        let day = useDate ? DayFormat.string(from: date) : nil
        dismiss()   // progress shows on the album screen
        Task { await store.upload(items, location: loc, takenDate: day) }
    }
}

/// Local-calendar yyyy-MM-dd / HH:mm strings — what the user picked, no time-zone shifting.
enum DayFormat {
    static func string(from d: Date) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
    static func time(from d: Date) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: d)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }
    static func date(day: String?, time: String?) -> Date? {
        guard let day else { return nil }
        let p = day.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        var c = DateComponents(year: p[0], month: p[1], day: p[2])
        if let t = time?.split(separator: ":").compactMap({ Int($0) }), t.count == 2 { c.hour = t[0]; c.minute = t[1] }
        return Calendar.current.date(from: c)
    }
}

// MARK: – Viewer

struct PhotoViewer: View {
    @ObservedObject var store: TripMemoriesStore
    let list: [TravelMemory]
    let stops: [TravelStop]
    @State private var currentId: String
    @State private var editing: TravelMemory?
    @State private var confirmDelete = false
    @State private var shareURL: URL?
    @State private var liveURL: URL?
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    init(store: TripMemoriesStore, list: [TravelMemory], startId: String, stops: [TravelStop]) {
        self.store = store
        self.list = list
        self.stops = stops
        _currentId = State(initialValue: startId)
    }

    /// Live data from the store (edits show immediately), in the order the grid had.
    private var items: [TravelMemory] {
        list.compactMap { m in store.memories.first { $0.id == m.id } }
    }
    private var current: TravelMemory? { items.first { $0.id == currentId } }
    private var index: Int { items.firstIndex { $0.id == currentId } ?? 0 }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if items.isEmpty {
                Color.clear.onAppear { dismiss() }
            } else {
                VStack(spacing: 0) {
                    topBar
                    TabView(selection: $currentId) {
                        ForEach(items) { m in
                            ViewerPage(memory: m, liveURL: m.id == currentId ? liveURL : nil, onLiveEnd: { liveURL = nil })
                                .tag(m.id)
                                .onLongPressGesture(minimumDuration: 0.25) { Task { await playLive() } }
                        }
                    }
                    .tabViewStyle(.page(indexDisplayMode: .never))
                    .onChange(of: currentId) { _, _ in liveURL = nil }
                    if let m = current { details(m) }
                    bottomBar
                }
            }
        }
        .preferredColorScheme(.dark)
        .onDisappear { TempMedia.cleanup() }   // Live clips / shared originals don't outlive the viewer
        .sheet(item: $editing) { m in PhotoEditSheet(store: store, memory: m, suggestions: store.locationSuggestions(stops: stops)) }
        .sheet(item: Binding(get: { shareURL.map(ShareItem.init) }, set: { if $0 == nil { shareURL = nil } })) { item in
            ActivityView(items: [item.url])
        }
        .confirmationDialog("Delete this photo?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                guard let m = current else { return }
                let next = items.indices.contains(index + 1) ? items[index + 1].id : (index > 0 ? items[index - 1].id : nil)
                Task {
                    await store.delete(m)
                    if let next { currentId = next } else { dismiss() }
                }
            }
        } message: { Text(current?.live == true ? "The photo and its Live video will be deleted." : "This cannot be undone.") }
    }

    private var topBar: some View {
        HStack {
            Button { dismiss() } label: { Image(systemName: "xmark").font(.body.weight(.semibold)) }
                .frame(width: 44, height: 44).accessibilityLabel("Close")
            Spacer()
            Text("\(index + 1) of \(items.count)").font(.subheadline).foregroundStyle(.white.opacity(0.7))
            Spacer()
            if store.readOnly {
                Color.clear.frame(width: 44, height: 44)
            } else {
                Button("Edit") { editing = current }.frame(minWidth: 44, minHeight: 44)
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 8)
        .overlay(alignment: .bottomLeading) {
            if current?.live == true {
                Button { Task { await playLive() } } label: { LiveBadge(active: liveURL != nil) }
                    .padding(.leading, 16).offset(y: 30)
                    .accessibilityLabel("Play Live Photo")
            }
        }
        .zIndex(1)
    }

    private func details(_ m: TravelMemory) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let c = m.caption { Text(c).font(.body).foregroundStyle(.white) }
            if let l = m.location {
                Label(l, systemImage: "mappin.and.ellipse").font(.subheadline).foregroundStyle(.white.opacity(0.75))
            }
            if let t = m.takenLabel { Text(t).font(.subheadline).foregroundStyle(.white.opacity(0.75)) }
            Text("\(m.filename) · \(formatBytes(m.sizeBytes))\(m.live ? " · Live" : "")")
                .font(.caption).foregroundStyle(.white.opacity(0.5))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 18).padding(.top, 12)
    }

    private var bottomBar: some View {
        HStack {
            Button { if index > 0 { currentId = items[index - 1].id } } label: { Image(systemName: "chevron.left") }
                .disabled(index == 0).accessibilityLabel("Previous photo")
            Spacer()
            Button { Task { await shareOriginal() } } label: {
                if busy { ProgressView().tint(.white) } else { Image(systemName: "square.and.arrow.down") }
            }
            .accessibilityLabel("Save original")
            Spacer()
            if !store.readOnly {
                Button { editing = current } label: { Image(systemName: "info.circle") }.accessibilityLabel("Edit details")
                Spacer()
                Button { confirmDelete = true } label: { Image(systemName: "trash") }
                    .foregroundStyle(Color(red: 1, green: 0.54, blue: 0.5)).accessibilityLabel("Delete photo")
                Spacer()
            }
            Button { if index < items.count - 1 { currentId = items[index + 1].id } } label: { Image(systemName: "chevron.right") }
                .disabled(index >= items.count - 1).accessibilityLabel("Next photo")
        }
        .font(.title3)
        .foregroundStyle(.white)
        .frame(height: 44)
        .padding(.horizontal, 24).padding(.vertical, 10)
    }

    private func playLive() async {
        guard let m = current, m.live, liveURL == nil else { return }
        do {
            let data = try await TravelMediaService.shared.memoryAsset(tripId: m.tripId, memoryId: m.id, .video)
            liveURL = try TempMedia.write(data, filename: "live.mov")
        } catch { store.error = "Could not load the Live Photo video" }
    }

    private func shareOriginal() async {
        guard let m = current else { return }
        busy = true
        defer { busy = false }
        do {
            let data = try await TravelMediaService.shared.memoryAsset(tripId: m.tripId, memoryId: m.id, .original)
            shareURL = try TempMedia.write(data, filename: m.filename)
        } catch { store.error = "Could not download the original" }
    }

    private struct ShareItem: Identifiable { let url: URL; var id: String { url.path } }
}

private struct ViewerPage: View {
    let memory: TravelMemory
    let liveURL: URL?
    let onLiveEnd: () -> Void
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
                    .opacity(liveURL == nil ? 1 : 0)
            } else if !memory.hasPreview && !memory.hasThumb {
                VStack(spacing: 8) {
                    Text(memory.formatLabel).font(.caption.bold()).padding(.horizontal, 6).padding(.vertical, 2)
                        .overlay(RoundedRectangle(cornerRadius: 4).stroke(lineWidth: 1.2))
                    Text("No preview for this file. Save the original to view it.")
                        .font(.subheadline).multilineTextAlignment(.center)
                }
                .foregroundStyle(.white.opacity(0.7)).padding(32)
            } else {
                ProgressView().tint(.white)
            }
            if let liveURL { LiveVideoLayer(url: liveURL, onEnd: onLiveEnd) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: memory.id) {
            let svc = TravelMediaService.shared
            // Show the small thumb immediately, then swap in the full preview.
            if memory.hasThumb, image == nil,
               let d = try? await svc.memoryAsset(tripId: memory.tripId, memoryId: memory.id, .thumb) {
                image = UIImage(data: d)
            }
            if memory.hasPreview,
               let d = try? await svc.memoryAsset(tripId: memory.tripId, memoryId: memory.id, .preview) {
                image = UIImage(data: d)
            }
        }
    }
}

struct ActivityView: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }
    func updateUIViewController(_ vc: UIActivityViewController, context: Context) {}
}

// MARK: – Edit details

struct PhotoEditSheet: View {
    @ObservedObject var store: TripMemoriesStore
    let memory: TravelMemory
    let suggestions: [String]
    @State private var caption: String
    @State private var location: String
    @State private var hasDate: Bool
    @State private var hasTime: Bool
    @State private var date: Date
    @State private var saving = false
    @State private var importingVideo = false
    @State private var confirmRemoveVideo = false
    @Environment(\.dismiss) private var dismiss

    init(store: TripMemoriesStore, memory: TravelMemory, suggestions: [String]) {
        self.store = store
        self.memory = memory
        self.suggestions = suggestions
        _caption = State(initialValue: memory.caption ?? "")
        _location = State(initialValue: memory.location ?? "")
        _hasDate = State(initialValue: memory.takenDate != nil)
        _hasTime = State(initialValue: memory.takenTime != nil)
        _date = State(initialValue: DayFormat.date(day: memory.takenDate, time: memory.takenTime) ?? Date())
    }

    private var live: TravelMemory { store.memories.first { $0.id == memory.id } ?? memory }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 12) {
                        MemoryThumb(memory: live, cornerRadius: 10).frame(width: 56, height: 56)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(live.filename).font(.subheadline.weight(.semibold))
                            Text("\(live.formatLabel)\(live.live ? " · Live" : "") · \(formatBytes(live.sizeBytes))\(live.videoSize.map { " + \(formatBytes($0)) video" } ?? "")")
                                .font(.caption).foregroundStyle(Theme.inkSoft)
                            if let w = live.width, let h = live.height {
                                Text("\(w) × \(h)").font(.caption).foregroundStyle(Theme.inkSoft)
                            }
                        }
                    }
                }

                Section("Caption") {
                    TextField("Add a caption", text: $caption, axis: .vertical).lineLimit(3...8)
                }

                Section("Location") {
                    TextField("Add a location", text: $location)
                    if !suggestions.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(suggestions, id: \.self) { s in
                                    Button(s) { location = s }.font(.footnote).buttonStyle(.bordered).tint(Theme.inkSoft)
                                }
                            }
                        }
                    }
                }

                Section {
                    Toggle("Date", isOn: $hasDate.animation())
                    if hasDate {
                        DatePicker("Day", selection: $date, displayedComponents: .date)
                        Toggle("Time", isOn: $hasTime.animation())
                        if hasTime { DatePicker("Time", selection: $date, displayedComponents: .hourAndMinute) }
                    }
                } header: {
                    Text("When")
                } footer: {
                    Text("Optional. Nothing is filled in for you, not even from the photo itself.")
                }

                Section {
                    Button(live.live ? "Replace Live video (.mov)" : "Add Live video (.mov)") { importingVideo = true }
                    if live.live {
                        Button("Remove Live video, keep photo", role: .destructive) { confirmRemoveVideo = true }
                    }
                }
            }
            .navigationTitle("Edit Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { save() }.disabled(saving)
                }
            }
            .fileImporter(isPresented: $importingVideo, allowedContentTypes: [.quickTimeMovie]) { result in
                guard case .success(let url) = result else { return }
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                guard let data = try? Data(contentsOf: url) else { store.error = "Could not read the video"; return }
                guard data.count <= TravelMediaLimits.maxFileBytes else { store.error = "Live video exceeds 8 MB"; return }
                Task { await store.attachVideo(live, data: data) }
            }
            .confirmationDialog("Remove the Live video?", isPresented: $confirmRemoveVideo, titleVisibility: .visible) {
                Button("Remove", role: .destructive) { Task { await store.removeVideo(live) } }
            } message: { Text("The still photo is kept.") }
        }
    }

    private func save() {
        saving = true
        Task {
            let ok = await store.update(live, caption: caption, location: location,
                                        date: hasDate ? DayFormat.string(from: date) : nil,
                                        time: hasDate && hasTime ? DayFormat.time(from: date) : nil)
            saving = false
            if ok { dismiss() }
        }
    }
}
