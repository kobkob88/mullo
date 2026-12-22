import Foundation

enum AccountChanged {
    private static let maxIds = 40
    private static let most = 200
    private static let markKey = "accountChangedMark"
    private static let draft = "Draft ready: "
    private static let open: Set<String> = ["open", "in_progress"]
    private static let timeout: TimeInterval = 8

    enum Now: Equatable {
        case gone
        case open(label: String, day: String?, time: String?, repeats: Bool, note: String?)
    }

    static func ids(_ csv: Any?) -> [String] {
        var seen = Set<String>()
        let all = ((csv as? String) ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        return Array(all.filter { DayClock.validId($0) && seen.insert($0).inserted }.prefix(maxIds))
    }

    static func pushed(tasks: [String], notes: [String]) async -> Bool {
        guard !(tasks.isEmpty && notes.isEmpty), let token = await SessionKeychain.shared.accessToken() else { return false }
        let store = UserDefaults.standard
        let mark = store.string(forKey: markKey) ?? ISO8601DateFormatter().string(from: Date().addingTimeInterval(-86_400))
        var either = ["updated_at.gte.\"\(mark)\""]
        if !tasks.isEmpty { either.append("id.in.(\(tasks.joined(separator: ",")))") }
        if !notes.isEmpty { either.append("recording_id.in.(\(notes.joined(separator: ",")))") }
        let which = "(\(either.joined(separator: ",")))"
        async let changed = get(token, "action_items?select=id,label,status,due_date,extra,recording_id,updated_at&limit=200", [("or", which), ("order", "updated_at.desc")])
        async let deleted = get(token, "activity?select=record_id,received_at&limit=200", [("action", "eq.delete"), ("table", "eq.action_items"), ("received_at", "gte.\(mark)"), ("order", "received_at.desc")])
        guard let rows = await changed, let gone = await deleted else { return false }
        var now: [String: Now] = [:]
        for r in gone { if let id = r["record_id"] as? String { now[id] = .gone } }
        if rows.count < most { for id in tasks { now[id] = .gone } }
        for r in rows { if let id = r["id"] as? String { now[id] = nowOf(r) } }
        let named = Set(now.values.compactMap { t -> String? in if case let .open(_, _?, _?, _, note?) = t { return note } else { return nil } })
        var titles: [String: String] = [:]
        if !named.isEmpty {
            guard let got = await get(token, "recordings?select=id,title&limit=200", [("id", "in.(\(named.prefix(80).joined(separator: ",")))")]) else { return false }
            for r in got { if let id = r["id"] as? String { titles[id] = r["title"] as? String ?? "" } }
        }
        await apply(settled(now, waiting: Reminders.shared.waitingTasks()), titles)
        store.set(([mark] + rows.prefix(1).compactMap { $0["updated_at"] as? String } + gone.prefix(1).compactMap { $0["received_at"] as? String }).max(by: earlier), forKey: markKey)
        return true
    }

    private static func earlier(_ a: String, _ b: String) -> Bool { a.prefix(19) < b.prefix(19) }

    private static func apply(_ now: [String: Now], _ titles: [String: String]) async {
        let gone = Set(now.filter { $0.value == .gone }.keys)
        Morning.patch { patchMorning($0, now) }
        if !gone.isEmpty {
            Evening.dropTasks(gone)
            Afternoon.dropTasks(gone)
        }
        let nowKey = key(Date())
        await Reminders.shared.patch { patchReminders($0, now, titles, nowKey: nowKey) }
    }

    static func settled(_ now: [String: Now], waiting: Set<String>) -> [String: Now] {
        now.filter { $0.value == .gone || !waiting.contains($0.key) }
    }

    static func nowOf(_ r: [String: Any]) -> Now {
        guard open.contains(r["status"] as? String ?? "") else { return .gone }
        let extra = r["extra"] as? [String: Any]
        let repeats = extra?["repeat"].map { !($0 is NSNull) } ?? false
        return .open(label: r["label"] as? String ?? "",
                     day: (r["due_date"] as? String).flatMap { DayClock.ymd($0) ? $0 : nil },
                     time: (extra?["due_time"] as? String).flatMap { DayClock.hhmm($0) != nil ? $0 : nil },
                     repeats: repeats,
                     note: (r["recording_id"] as? String).flatMap { DayClock.validId($0) ? $0 : nil })
    }

    static func patchReminders(_ items: [[String: Any]], _ now: [String: Now], _ titles: [String: String], nowKey: String) -> [[String: Any]] {
        var out: [[String: Any]] = []
        var seen = Set<String>()
        for item in items {
            let task = taskOf(item["id"] as? String ?? "")
            guard let t = now[task] else { out.append(item); continue }
            seen.insert(task)
            guard case let .open(label, day, time, repeats, note) = t else { continue }
            var copy = item
            copy["text"] = text(old: item["text"] as? String, label)
            if let from = note.flatMap({ titles[$0] }) { copy["from"] = String(from.prefix(200)) }
            if !repeats {
                guard let day, let time, "\(day)T\(time)" >= nowKey else { continue }
                copy["at"] = "\(day)T\(time)"
            }
            out.append(copy)
        }
        for (id, t) in now where !seen.contains(id) {
            guard case let .open(label, day?, time?, false, note) = t, "\(day)T\(time)" >= nowKey else { continue }
            var item: [String: Any] = ["id": id, "at": "\(day)T\(time)", "text": text(old: nil, label)]
            if let from = note.flatMap({ titles[$0] }) { item["from"] = String(from.prefix(200)) }
            out.append(item)
        }
        return sorted(out) { $0["at"] as? String ?? "" }
    }

    static func patchMorning(_ tasks: [[String: Any]], _ now: [String: Now]) -> [[String: Any]] {
        var out: [[String: Any]] = []
        var seen = Set<String>()
        func line(_ id: String, _ t: Now) -> [String: Any]? {
            guard case let .open(label, day?, time, _, _) = t else { return nil }
            let words = String(label.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
            guard !words.isEmpty else { return nil }
            var o: [String: Any] = ["id": id, "text": words, "day": day]
            if let time { o["time"] = time }
            return o
        }
        for task in tasks {
            guard let id = task["id"] as? String, let t = now[id] else { out.append(task); continue }
            seen.insert(id)
            if let o = line(id, t) { out.append(o) }
        }
        for (id, t) in now where !seen.contains(id) { if let o = line(id, t) { out.append(o) } }
        return sorted(out) { "\($0["day"] as? String ?? "")T\($0["time"] as? String ?? "99:99")" }
    }

    static func taskOf(_ id: String) -> String { String(id.prefix { $0 != "@" }) }

    private static func text(old: String?, _ label: String) -> String {
        let words = label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "A task is due" : label
        return String(((old?.hasPrefix(draft) == true ? draft : "") + words).prefix(300))
    }

    private static func sorted(_ items: [[String: Any]], by key: ([String: Any]) -> String) -> [[String: Any]] {
        items.sorted { (key($0), $0["id"] as? String ?? "") < (key($1), $1["id"] as? String ?? "") }
    }

    static func key(_ date: Date) -> String {
        let c = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day, .hour, .minute], from: date)
        return String(format: "%04d-%02d-%02dT%02d:%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0, c.hour ?? 0, c.minute ?? 0)
    }

    private static func get(_ token: String, _ path: String, _ query: [(String, String)]) async -> [[String: Any]]? {
        let safe = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        let q = query.map { "\($0)=\($1.addingPercentEncoding(withAllowedCharacters: safe) ?? "")" }.joined(separator: "&")
        guard let url = URL(string: "\(SessionKeychain.supabaseURL)/rest/v1/\(path)&\(q)") else { return nil }
        var req = URLRequest(url: url)
        req.timeoutInterval = timeout
        req.setValue(SessionKeychain.publishableKey, forHTTPHeaderField: "apikey")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]]
    }
}
