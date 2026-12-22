import Foundation
import UserNotifications

enum Morning {
    static let days = 7
    private static let key = "morning"
    private static let prefix = "mullo-morning-"
    private static let max = 100
    private static let names = 3
    private static let lock = NSLock()

    static func slotsInUse(now: Date = Date()) -> Int { planned(now: now).count }

    static func save(_ raw: [String: Any]?, pending: [[String: Any]] = []) {
        let at = (raw?["at"] as? String).flatMap { hhmm($0) != nil ? $0 : nil }
        lock.lock()
        if let at {
            var clean: [[String: Any]] = []
            for t in ((raw?["tasks"] as? [[String: Any]]) ?? []).prefix(max) {
                guard let day = t["day"] as? String, ymd(day) != nil else { continue }
                let text = String((t["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
                guard !text.isEmpty else { continue }
                var out: [String: Any] = ["text": text, "day": day]
                if let time = t["time"] as? String, hhmm(time) != nil { out["time"] = time }
                if let id = t["id"] as? String, validId(id) {
                    out["id"] = id
                    var task: [String: Any]? = out
                    for tap in pending { task = task.flatMap { afterTap($0, tap: tap) } }
                    if let task { clean.append(task) }
                } else {
                    clean.append(out)
                }
            }
            UserDefaults.standard.set(json(["at": at, "tasks": clean]), forKey: key)
        } else {
            UserDefaults.standard.removeObject(forKey: key)
        }
        lock.unlock()
    }

    static func tapped(_ tap: [String: Any]) {
        lock.lock(); defer { lock.unlock() }
        guard let s = UserDefaults.standard.string(forKey: key), let data = s.data(using: .utf8),
              var m = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        m["tasks"] = ((m["tasks"] as? [[String: Any]]) ?? []).compactMap { afterTap($0, tap: tap) }
        UserDefaults.standard.set(json(m), forKey: key)
    }

    static func afterTap(_ task: [String: Any], tap: [String: Any]) -> [String: Any]? {
        let tapId = tap["id"] as? String ?? ""
        let base = tapId.split(separator: "@", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? ""
        guard !base.isEmpty, task["id"] as? String == base else { return task }
        let act = tap["act"] as? String
        if act == "done" { return nil }
        guard act == "snooze", !tapId.contains("@"), let date = tap["date"] as? String, ymd(date) != nil,
              let time = tap["time"] as? String, hhmm(time) != nil else { return task }
        var out = task
        out["day"] = date
        out["time"] = time
        return out
    }

    static func patch(_ change: ([[String: Any]]) -> [[String: Any]]) {
        lock.lock(); defer { lock.unlock() }
        guard var m = DayClock.object(UserDefaults.standard.string(forKey: key)) else { return }
        m["tasks"] = Array(change((m["tasks"] as? [[String: Any]]) ?? []).prefix(max))
        UserDefaults.standard.set(json(m), forKey: key)
    }

    private static func kept() -> [String: Any]? {
        lock.lock(); defer { lock.unlock() }
        guard let s = UserDefaults.standard.string(forKey: key), let data = s.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private static func planned(now: Date) -> [(day: String, when: DateComponents, lines: [String], counts: String)] {
        guard let m = kept(), let at = m["at"] as? String, let hm = hhmm(at) else { return [] }
        let (hour, minute) = hm
        let tasks = (m["tasks"] as? [[String: Any]]) ?? []
        let cal = Calendar.current
        var out: [(day: String, when: DateComponents, lines: [String], counts: String)] = []
        for offset in 0..<days {
            guard let date = cal.date(byAdding: .day, value: offset, to: now),
                  let when = cal.date(bySettingHour: hour, minute: minute, second: 0, of: date), when > now else { continue }
            let c = cal.dateComponents([.year, .month, .day], from: when)
            let day = String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
            guard let lines = linesFor(tasks, today: day), let counts = countsFor(tasks, today: day) else { continue }
            out.append((day, DateComponents(year: c.year, month: c.month, day: c.day, hour: hour, minute: minute), lines, counts))
        }
        return out
    }

    static func schedule(_ center: UNUserNotificationCenter, pending: [String], hide: Bool = false) {
        center.removePendingNotificationRequests(withIdentifiers: pending.filter { $0.hasPrefix(prefix) })
        for p in planned(now: Date()) {
            let day = p.day
            let content = UNMutableNotificationContent()
            content.title = "Good morning"
            content.body = hide ? p.counts : p.lines.joined(separator: "\n")
            content.threadIdentifier = "morning"
            content.interruptionLevel = .passive
            content.userInfo = ["morning": day]
            let trigger = UNCalendarNotificationTrigger(dateMatching: p.when, repeats: false)
            center.add(UNNotificationRequest(identifier: prefix + day, content: content, trigger: trigger))
        }
    }

    static func countsFor(_ tasks: [[String: Any]], today: String) -> String? {
        var due = 0, late = 0
        for t in tasks {
            guard let day = t["day"] as? String, !day.isEmpty else { continue }
            if day == today { due += 1 } else if day < today { late += 1 }
        }
        if due == 0 && late == 0 { return nil }
        return [due > 0 ? "\(due) today" : nil, late > 0 ? "\(late) overdue" : nil].compactMap { $0 }.joined(separator: " · ")
    }

    static func linesFor(_ tasks: [[String: Any]], today: String) -> [String]? {
        var due: [[String: Any]] = []
        var late: [[String: Any]] = []
        for t in tasks {
            guard let day = t["day"] as? String, !day.isEmpty else { continue }
            if day == today { due.append(t) } else if day < today { late.append(t) }
        }
        if due.isEmpty && late.isEmpty { return nil }
        var lines: [String] = []
        if !due.isEmpty {
            let sorted = due.enumerated().sorted { a, b in
                let x = a.element["time"] as? String ?? "99:99", y = b.element["time"] as? String ?? "99:99"
                return x == y ? a.offset < b.offset : x < y
            }.map(\.element)
            lines.append("\(due.count) today: " + named(sorted, withTime: true))
        }
        if !late.isEmpty {
            let sorted = late.enumerated().sorted { a, b in
                let x = a.element["day"] as? String ?? "", y = b.element["day"] as? String ?? ""
                return x == y ? a.offset < b.offset : x < y
            }.map(\.element)
            lines.append("\(late.count) overdue: " + named(sorted, withTime: false))
        }
        return lines
    }

    static func clock(_ time: String) -> String {
        let p = time.split(separator: ":").compactMap { Int($0) }
        guard p.count == 2, let d = Calendar.current.date(from: DateComponents(year: 2000, month: 1, day: 1, hour: p[0], minute: p[1])) else { return time }
        let f = DateFormatter()
        f.dateStyle = .none
        f.timeStyle = .short
        return f.string(from: d)
    }

    private static func named(_ tasks: [[String: Any]], withTime: Bool) -> String {
        let shown = tasks.prefix(names).map { t -> String in
            let text = t["text"] as? String ?? ""
            if withTime, let time = t["time"] as? String { return "\(text) (\(clock(time)))" }
            return text
        }.joined(separator: ", ")
        return tasks.count > names ? "\(shown), +\(tasks.count - names) more" : shown
    }

    private static func hhmm(_ s: String) -> (Int, Int)? {
        guard s.range(of: "^([01][0-9]|2[0-3]):[0-5][0-9]$", options: .regularExpression) != nil else { return nil }
        let p = s.split(separator: ":").compactMap { Int($0) }
        return (p[0], p[1])
    }

    private static func validId(_ id: String) -> Bool {
        id.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil
    }

    private static func ymd(_ s: String) -> String? {
        guard s.range(of: "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$", options: .regularExpression) != nil else { return nil }
        return s
    }

    private static func json(_ value: Any) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
