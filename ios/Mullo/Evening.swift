import Foundation
import UserNotifications

enum Evening {
    static let days = 7
    private static let key = "evening"
    private static let prefix = "mullo-evening-"
    private static let max = 100
    private static let kinds: Set<String> = ["draft", "update", "repeat", "claude", "answer"]
    private static let lock = NSLock()

    static func slotsInUse(now: Date = Date()) -> Int { planned(now: now).count }

    static func save(_ raw: [String: Any]?) {
        let at = (raw?["at"] as? String).flatMap { DayClock.hhmm($0) != nil ? $0 : nil }
        lock.lock(); defer { lock.unlock() }
        guard let at else { UserDefaults.standard.removeObject(forKey: key); return }
        var clean: [[String: Any]] = []
        for x in ((raw?["items"] as? [[String: Any]]) ?? []).prefix(max) {
            guard let kind = x["kind"] as? String, kinds.contains(kind) else { continue }
            var item: [String: Any] = ["kind": kind]
            if let task = x["task"] as? String, DayClock.validId(task) { item["task"] = task }
            if let from = x["from"] as? String, DayClock.ymd(from) { item["from"] = from }
            clean.append(item)
        }
        UserDefaults.standard.set(DayClock.json(["at": at, "items": clean]), forKey: key)
    }

    static func tapped(_ tap: [String: Any]) {
        lock.lock(); defer { lock.unlock() }
        guard var m = DayClock.object(UserDefaults.standard.string(forKey: key)) else { return }
        m["items"] = ((m["items"] as? [[String: Any]]) ?? []).compactMap { afterTap($0, tap: tap) }
        UserDefaults.standard.set(DayClock.json(m), forKey: key)
    }

    static func afterTap(_ item: [String: Any], tap: [String: Any]) -> [String: Any]? {
        let id = tap["id"] as? String ?? ""
        let base = id.split(separator: "@", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? ""
        guard !base.isEmpty, item["task"] as? String == base else { return item }
        switch tap["act"] as? String {
        case "done"?: return nil
        case "snooze"?:
            guard let date = tap["date"] as? String, DayClock.ymd(date) else { return item }
            var out = item
            out["from"] = date
            return out
        default: return item
        }
    }

    static func dropTasks(_ gone: Set<String>) {
        lock.lock(); defer { lock.unlock() }
        guard var m = DayClock.object(UserDefaults.standard.string(forKey: key)) else { return }
        m["items"] = ((m["items"] as? [[String: Any]]) ?? []).filter { !gone.contains($0["task"] as? String ?? "") }
        UserDefaults.standard.set(DayClock.json(m), forKey: key)
    }

    private static func kept() -> [String: Any]? {
        lock.lock(); defer { lock.unlock() }
        return DayClock.object(UserDefaults.standard.string(forKey: key))
    }

    private static func planned(now: Date) -> [(day: String, when: DateComponents, title: String, counts: String)] {
        guard let m = kept(), let at = m["at"] as? String, let hm = DayClock.hhmm(at) else { return [] }
        let items = (m["items"] as? [[String: Any]]) ?? []
        return DayClock.days(days, at: hm, now: now).compactMap { d in
            guard let (title, counts) = linesFor(items, today: d.day) else { return nil }
            return (d.day, d.when, title, counts)
        }
    }

    static func schedule(_ center: UNUserNotificationCenter, pending: [String]) {
        center.removePendingNotificationRequests(withIdentifiers: pending.filter { $0.hasPrefix(prefix) })
        for p in planned(now: Date()) {
            let content = UNMutableNotificationContent()
            content.title = p.title
            content.body = p.counts
            content.sound = .default
            content.threadIdentifier = "evening"
            content.userInfo = ["evening": p.day]
            center.add(UNNotificationRequest(identifier: prefix + p.day, content: content,
                                             trigger: UNCalendarNotificationTrigger(dateMatching: p.when, repeats: false)))
        }
    }

    static func linesFor(_ items: [[String: Any]], today: String) -> (String, String)? {
        var n: [String: Int] = [:]
        var total = 0
        for x in items {
            if let from = x["from"] as? String, !from.isEmpty, from > today { continue }
            let kind = x["kind"] as? String ?? ""
            n[kind, default: 0] += 1
            total += 1
        }
        if total == 0 { return nil }
        func part(_ kind: String, _ one: String, _ many: String) -> String? {
            n[kind].map { "\($0) \($0 == 1 ? one : many)" }
        }
        let counts = [
            part("draft", "draft", "drafts"),
            part("update", "update", "updates"),
            part("repeat", "repeat", "repeats"),
            part("claude", "Claude answer", "Claude answers"),
            part("answer", "answer", "answers"),
        ].compactMap { $0 }.joined(separator: " · ")
        return ("\(total) waiting for you today", counts)
    }
}

enum DayClock {
    static func hhmm(_ s: String) -> (Int, Int)? {
        guard s.range(of: "^([01][0-9]|2[0-3]):[0-5][0-9]$", options: .regularExpression) != nil else { return nil }
        let p = s.split(separator: ":").compactMap { Int($0) }
        return (p[0], p[1])
    }

    static func ymd(_ s: String) -> Bool {
        s.range(of: "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$", options: .regularExpression) != nil
    }

    static func validId(_ id: String) -> Bool {
        id.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil
    }

    static func days(_ count: Int, at hm: (Int, Int), now: Date) -> [(day: String, when: DateComponents)] {
        let cal = Calendar.current
        var out: [(day: String, when: DateComponents)] = []
        for offset in 0..<count {
            guard let date = cal.date(byAdding: .day, value: offset, to: now),
                  let when = cal.date(bySettingHour: hm.0, minute: hm.1, second: 0, of: date), when > now else { continue }
            let c = cal.dateComponents([.year, .month, .day], from: when)
            let day = String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
            out.append((day, DateComponents(year: c.year, month: c.month, day: c.day, hour: hm.0, minute: hm.1)))
        }
        return out
    }

    static func today(_ now: Date = Date()) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: now)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    static func object(_ json: String?) -> [String: Any]? {
        guard let data = json?.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    static func json(_ value: Any) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
