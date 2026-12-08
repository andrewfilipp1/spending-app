import SpendingCore
import SwiftUI

/// Loads the public coupon list from the sync server and keeps the last copy on disk.
@MainActor @Observable
final class CouponsModel {
    static let shared = CouponsModel()

    private(set) var feed: CouponFeed?
    private(set) var loading = false
    private(set) var failed = false
    private var fetchedAt: Date?

    private static let file = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("coupons.json")

    private init() {
        if let data = try? Data(contentsOf: Self.file), let f = try? JSONDecoder().decode(CouponFeed.self, from: data) {
            feed = f
            fetchedAt = (try? Self.file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
        }
    }

    var enabled: Bool { SyncConfig.url != nil }

    func refresh(force: Bool = false) async {
        guard let base = SyncConfig.url, !loading else { return }
        if !force, feed != nil, let at = fetchedAt, Date().timeIntervalSince(at) < 3600 { return }
        loading = true
        defer { loading = false }
        do {
            var req = URLRequest(url: base.appendingPathComponent("v1/coupons"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            req.httpMethod = "GET"
            let (data, res) = try await URLSession.shared.data(for: req)
            guard (res as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
            feed = try JSONDecoder().decode(CouponFeed.self, from: data)
            fetchedAt = Date()
            failed = false
            try? data.write(to: Self.file, options: .atomic)
        } catch {
            failed = true
        }
    }

    func category(_ id: String) -> CouponCategory? { feed?.categories.first { $0.id == id } }
}

/// Home screen card: offers for the shops the user buys from (or the newest ones).
struct CouponsCard: View {
    @Environment(Store.self) private var store
    private let model = CouponsModel.shared

    var body: some View {
        let all = Coupons.rank(model.feed?.items ?? [], purchases: store.data.purchases, today: store.today)
        let mine = all.filter(\.mine)
        Group {
            if model.enabled && !all.isEmpty {
                Card {
                    HStack {
                        Text(mine.isEmpty ? "🏷️ Κουπόνια & προσφορές" : "🏷️ Προσφορές για τα μαγαζιά σου").font(.headline)
                        Spacer()
                        NavigationLink("Όλα (\(all.count))") { CouponsView() }.font(.subheadline)
                    }
                    ForEach((mine.isEmpty ? all : mine).prefix(3)) { c in
                        CouponRow(item: c, compact: true)
                        if c.id != (mine.isEmpty ? all : mine).prefix(3).last?.id { Divider() }
                    }
                }
            }
        }
        .task { await model.refresh() }
    }
}

struct CouponsView: View {
    @Environment(Store.self) private var store
    private let model = CouponsModel.shared
    @State private var query = ""
    @State private var category = ""
    @State private var mineOnly = false

    var body: some View {
        let ranked = Coupons.rank(model.feed?.items ?? [], purchases: store.data.purchases, today: store.today)
        let mineCount = ranked.filter(\.mine).count
        let cats = (model.feed?.categories ?? []).filter { cat in ranked.contains { $0.coupon.category == cat.id } }
        let q = query.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
        let list = ranked.filter { r in
            (category.isEmpty || r.coupon.category == category) && (!mineOnly || r.mine)
                && (q.isEmpty || "\(r.coupon.store) \(r.coupon.title) \(r.coupon.details) \(r.coupon.code)"
                    .folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil).contains(q))
        }

        List {
            Section {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if mineCount > 0 {
                            FilterChip(title: "⭐ Για μένα (\(mineCount))", on: mineOnly) { mineOnly.toggle() }
                        }
                        ForEach(cats) { cat in
                            FilterChip(title: "\(cat.emoji) \(cat.name)", on: category == cat.id) { category = category == cat.id ? "" : cat.id }
                        }
                    }
                    .padding(.horizontal, 16)
                }
                .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                .listRowBackground(Color.clear)
            }
            if model.feed == nil {
                ContentUnavailableView(model.loading ? "Φόρτωση…" : "Δεν υπάρχουν ακόμη προσφορές", systemImage: "tag")
            } else if list.isEmpty {
                ContentUnavailableView.search(text: query)
            } else {
                Section {
                    ForEach(list.prefix(300)) { CouponRow(item: $0) }
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        if model.failed {
                            Text("Δεν ήταν δυνατή η ενημέρωση — εμφανίζονται οι αποθηκευμένες.")
                        } else if let u = model.feed?.updated, u > 0 {
                            Text("Τελευταίος έλεγχος: \(Date(timeIntervalSince1970: u / 1000).formatted(.dateTime.day().month().hour().minute()))")
                        }
                        Text("Οι προσφορές μαζεύονται αυτόματα από τα sites των καταστημάτων και από το Picodi· έλεγξε τους όρους πριν τις χρησιμοποιήσεις. Η αντιστοίχιση με τα μαγαζιά σου γίνεται μόνο σε αυτό το iPhone.")
                    }
                }
            }
        }
        .navigationTitle("Κουπόνια")
        .searchable(text: $query, prompt: "Κατάστημα ή προσφορά")
        .refreshable { await model.refresh(force: true) }
        .task { await model.refresh() }
    }
}

private struct FilterChip: View {
    let title: String
    let on: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title).font(.subheadline.weight(.semibold))
                .padding(.horizontal, 12).padding(.vertical, 7)
                .background(on ? Color.brand : Color(.secondarySystemGroupedBackground), in: Capsule())
                .foregroundStyle(on ? .white : .primary)
        }
        .buttonStyle(.plain)
    }
}

struct CouponRow: View {
    let item: RankedCoupon
    var compact = false
    @State private var copied = false

    var body: some View {
        let c = item.coupon
        let isNew = c.seen > 0 && Date().timeIntervalSince1970 * 1000 - c.seen < 2 * 86_400_000
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text("\(CouponsModel.shared.category(c.category)?.emoji ?? "🏷️") \(c.store)")
                    .font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                if item.mine { Badge(text: "ψωνίζεις εδώ", color: .brand) }
                if isNew { Badge(text: "νέο", color: .orange) }
                Spacer()
                if !c.discount.isEmpty { Text(c.discount).font(.subheadline.weight(.heavy)).foregroundStyle(.green) }
            }
            Text(c.title).font(.subheadline.weight(.semibold))
            if !compact && !c.details.isEmpty { Text(c.details).font(.footnote).foregroundStyle(.secondary) }
            HStack {
                if !c.expires.isEmpty { Text("έως \(Days.short(c.expires))").font(.caption).foregroundStyle(.secondary) }
                Spacer()
                if !c.code.isEmpty {
                    Button {
                        UIPasteboard.general.string = c.code
                        copied = true
                    } label: {
                        Label(copied ? "Αντιγράφηκε" : c.code, systemImage: copied ? "checkmark" : "doc.on.doc")
                            .font(.footnote.weight(.semibold).monospaced())
                    }
                    .buttonStyle(.borderedProminent).controlSize(.small)
                } else if let url = URL(string: c.url), url.scheme == "https" {
                    Link(destination: url) {
                        Label(c.kind == "code" ? "Δες τον κωδικό" : "Άνοιγμα", systemImage: "arrow.up.right")
                            .font(.footnote.weight(.semibold))
                    }
                    .buttonStyle(.bordered).controlSize(.small)
                }
            }
        }
        .padding(.vertical, 2)
    }
}

private struct Badge: View {
    let text: String
    let color: Color
    var body: some View {
        Text(text).font(.caption2.weight(.bold)).foregroundStyle(color)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(color.opacity(0.15), in: Capsule())
    }
}
