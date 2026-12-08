import Foundation

// Coupons found by the scraper on the home PC (GET /v1/coupons). The list is the same for everyone;
// which ones are "for you" is worked out here from the purchases. Port of the coupons part of js/logic.js.

public struct CouponCategory: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var emoji: String
}

public struct Coupon: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var store: String
    public var category: String
    public var kind: String // code | offer
    public var title: String
    public var details: String
    public var code: String
    public var discount: String
    public var expires: String // yyyy-MM-dd or ""
    public var url: String
    public var source: String
    public var seen: Double // ms since 1970, when the scraper first saw it

    public init(id: String, store: String, category: String = "", kind: String = "offer", title: String = "", details: String = "",
                code: String = "", discount: String = "", expires: String = "", url: String = "", source: String = "", seen: Double = 0) {
        (self.id, self.store, self.category, self.kind, self.title, self.details) = (id, store, category, kind, title, details)
        (self.code, self.discount, self.expires, self.url, self.source, self.seen) = (code, discount, expires, url, source, seen)
    }

    // Tolerates fields a newer server adds or an older one leaves out.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func s(_ k: CodingKeys) -> String { (try? c.decode(String.self, forKey: k)) ?? "" }
        self.init(id: s(.id), store: s(.store), category: s(.category), kind: s(.kind), title: s(.title), details: s(.details),
                  code: s(.code), discount: s(.discount), expires: s(.expires), url: s(.url), source: s(.source),
                  seen: (try? c.decode(Double.self, forKey: .seen)) ?? 0)
    }
}

public struct CouponFeed: Codable, Sendable {
    public var updated: Double
    public var categories: [CouponCategory]
    public var items: [Coupon]
    public init(updated: Double = 0, categories: [CouponCategory] = [], items: [Coupon] = []) {
        (self.updated, self.categories, self.items) = (updated, categories, items)
    }
}

public struct RankedCoupon: Identifiable, Hashable, Sendable {
    public let coupon: Coupon
    public let mine: Bool
    public let visits: Int
    public var id: String { coupon.id }
}

public enum Coupons {
    private static let greeklish: [Character: String] = [
        "α": "a", "β": "v", "γ": "g", "δ": "d", "ε": "e", "ζ": "z", "η": "i", "θ": "th", "ι": "i", "κ": "k", "λ": "l", "μ": "m", "ν": "n",
        "ξ": "x", "ο": "o", "π": "p", "ρ": "r", "σ": "s", "ς": "s", "τ": "t", "υ": "y", "φ": "f", "χ": "ch", "ψ": "ps", "ω": "o",
    ]
    /// Words that say nothing about which shop it is.
    private static let noise: Set<String> = ["market", "super", "supermarket", "shop", "store", "stores", "eshop", "gr", "com", "www",
                                             "hellas", "ellas", "ellada", "greece", "athina", "athens", "thessaloniki", "cafe", "kafe", "the", "and", "kai"]

    /// Words of a shop name, transliterated so "Σκλαβενίτης" and "SKLAVENITIS 0421 ATHINA" meet.
    public static func storeWords(_ s: String) -> [String] {
        var t = s.folding(options: [.diacriticInsensitive], locale: nil).lowercased().replacingOccurrences(of: "ου", with: "ou")
        t = String(t.flatMap { greeklish[$0] ?? String($0) })
        t = t.replacingOccurrences(of: "ph", with: "f")
            .replacingOccurrences(of: "b", with: "v").replacingOccurrences(of: "w", with: "v").replacingOccurrences(of: "y", with: "i")
        return t.split { !($0.isASCII && ($0.isLetter || $0.isNumber)) }.map(String.init).filter { !noise.contains($0) }
    }

    /// True when a coupon's shop is the same as a shop the user wrote down.
    public static func sameStore(_ couponStore: String, _ userStore: String) -> Bool {
        let a = storeWords(couponStore), b = storeWords(userStore)
        guard let a0 = a.first, let b0 = b.first else { return false }
        if a.joined() == b.joined() { return true }
        if a0 == b0 && a0.count >= 2 { return true }
        return a.contains { $0.count >= 4 && b.contains($0) }
    }

    /// The user's shops from the last `days` days, most visited first.
    public static func frequentStores(_ purchases: [Purchase], today: String, days: Int = 120) -> [(name: String, n: Int)] {
        let from = Days.add(today, -days)
        var counts: [String: (name: String, n: Int)] = [:]
        var order: [String] = []
        for p in purchases where !p.store.isEmpty && p.date >= from {
            let k = storeWords(p.store).joined(separator: " ")
            guard !k.isEmpty else { continue }
            if counts[k] == nil { order.append(k) }
            counts[k] = (counts[k]?.name ?? p.store, (counts[k]?.n ?? 0) + 1)
        }
        return order.compactMap { counts[$0] }.enumerated().sorted { $0.element.n != $1.element.n ? $0.element.n > $1.element.n : $0.offset < $1.offset }.map(\.element)
    }

    /// Coupons still valid on `today`, the ones for the user's shops first.
    public static func rank(_ items: [Coupon], purchases: [Purchase], today: String) -> [RankedCoupon] {
        let stores = frequentStores(purchases, today: today)
        return items.filter { $0.expires.isEmpty || $0.expires >= today }.enumerated().map { idx, c in
            let s = stores.first { sameStore(c.store, $0.name) }
            return (idx, RankedCoupon(coupon: c, mine: s != nil, visits: s?.n ?? 0))
        }.sorted { a, b in
            if a.1.visits != b.1.visits { return a.1.visits > b.1.visits }
            if a.1.coupon.seen != b.1.coupon.seen { return a.1.coupon.seen > b.1.coupon.seen }
            return a.0 < b.0
        }.map(\.1)
    }
}
