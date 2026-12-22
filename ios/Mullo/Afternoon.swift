import Foundation
import UserNotifications

enum Afternoon {
    static let days = 7
    static let category = "mullo.nudge"
    private static let key = "afternoon"
    private static let answersKey = "nudgeAnswers"
    private static let prefix = "mullo-afternoon-"
    private static let max = 20
    private static let answersOk: Set<String> = ["received", "not_yet", "follow_up", "stop"]
    private static let lock = NSLock()

    static func slotsInUse(now: Date = Date()) -> Int { planned(now: now).count }

    static var actions: UNNotificationCategory {
        UNNotificationCategory(identifier: category, actions: [
            UNNotificationAction(identifier: "received", title: "Received", options: []),
            UNNotificationAction(identifier: "not_yet", title: "Not yet", options: []),
        ], intentIdentifiers: [], options: [])
    }

    static func save(_ raw: [String: Any]?) {
        let at = (raw?["at"] as? String).flatMap { DayClock.hhmm($0) != nil ? $0 : nil }
        lock.lock(); defer { lock.unlock() }
        guard let at else { UserDefaults.standard.removeObject(forKey: key); return }
        let answered = Dictionary(answers().compactMap { a in (a["task"] as? String).map { ($0, a["answer"] as? String ?? "") } },
                                  uniquingKeysWith: { _, b in b })
        var clean: [[String: Any]] = []
        for x in ((raw?["items"] as? [[String: Any]]) ?? []).prefix(max) {
            guard let task = x["task"] as? String, DayClock.validId(task),
                  let due = x["due"] as? String, DayClock.ymd(due) else { continue }
            var item: [String: Any] = [
                "task": task, "due": due,
                "title": String((x["title"] as? String ?? "").prefix(120)),
                "today": String((x["today"] as? String ?? "").prefix(200)),
                "late": String((x["late"] as? String ?? "").prefix(200)),
            ]
            if let next = x["next"] as? String, DayClock.ymd(next) { item["next"] = next }
            switch answered[task] {
            case nil: break
            case "not_yet"?: item["next"] = tomorrow()
            default: continue
            }
            clean.append(item)
        }
        UserDefaults.standard.set(DayClock.json(["at": at, "items": clean]), forKey: key)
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

    static func dueOn(_ items: [[String: Any]], today: String) -> [[String: Any]] {
        items.compactMap { x in
            guard let due = x["due"] as? String, due <= today else { return nil }
            if let next = x["next"] as? String, !next.isEmpty, next > today { return nil }
            var out = x
            out["text"] = due == today ? (x["today"] as? String ?? "") : (x["late"] as? String ?? "")
            return out
        }
    }

    static func linesFor(_ due: [[String: Any]]) -> (String, String)? {
        switch due.count {
        case 0: return nil
        case 1:
            let title = (due[0]["title"] as? String).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 } ?? "Mullo"
            return (title, due[0]["text"] as? String ?? "")
        default:
            return ("\(due.count) things you're waiting on", due.map { $0["text"] as? String ?? "" }.joined(separator: "\n"))
        }
    }

    private static func planned(now: Date) -> [(day: String, when: DateComponents, due: [[String: Any]])] {
        guard let m = kept(), let at = m["at"] as? String, let hm = DayClock.hhmm(at) else { return [] }
        let items = (m["items"] as? [[String: Any]]) ?? []
        return DayClock.days(days, at: hm, now: now).compactMap { d in
            let due = dueOn(items, today: d.day)
            return due.isEmpty ? nil : (d.day, d.when, due)
        }
    }

    static func schedule(_ center: UNUserNotificationCenter, pending: [String], hide: Bool) {
        center.removePendingNotificationRequests(withIdentifiers: pending.filter { $0.hasPrefix(prefix) })
        for p in planned(now: Date()) {
            guard let (title, body) = linesFor(p.due) else { continue }
            let content = UNMutableNotificationContent()
            if hide {
                content.title = p.due.count == 1 ? "1 thing you're waiting on" : "\(p.due.count) things you're waiting on"
            } else {
                content.title = title
                content.body = body
            }
            content.sound = .default
            content.threadIdentifier = "afternoon"
            var info: [String: Any] = ["afternoon": p.day]
            if p.due.count == 1, let task = p.due[0]["task"] as? String {
                info["task"] = task
                content.categoryIdentifier = category
            }
            content.userInfo = info
            center.add(UNNotificationRequest(identifier: prefix + p.day, content: content,
                                             trigger: UNCalendarNotificationTrigger(dateMatching: p.when, repeats: false)))
        }
    }

    static func answered(task: String, answer: String) {
        guard DayClock.validId(task), answersOk.contains(answer) else { return }
        lock.lock(); defer { lock.unlock() }
        var list = answers()
        if list.count < 100 {
            list.append(["key": "\(task)@\(Int(Date().timeIntervalSince1970 * 1000))", "task": task, "answer": answer])
        }
        UserDefaults.standard.set(DayClock.json(list), forKey: answersKey)
        guard var m = DayClock.object(UserDefaults.standard.string(forKey: key)) else { return }
        m["items"] = ((m["items"] as? [[String: Any]]) ?? []).compactMap { x -> [String: Any]? in
            guard x["task"] as? String == task else { return x }
            if answer != "not_yet" { return nil }
            var out = x
            out["next"] = tomorrow()
            return out
        }
        UserDefaults.standard.set(DayClock.json(m), forKey: key)
    }

    static func askAnswered(_ o: [String: Any]) -> Bool {
        guard let note = o["note"] as? String, DayClock.validId(note),
              let ask = o["ask"] as? String, ask.range(of: "^[cru]:[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil,
              let answer = o["answer"] as? String, answer == "yes" || answer == "no" else { return false }
        lock.lock(); defer { lock.unlock() }
        var list = answers()
        guard list.count < 100 else { return false }
        list.append(["key": "\(note):\(ask)@\(Int(Date().timeIntervalSince1970 * 1000))", "note": note, "ask": ask, "answer": answer])
        UserDefaults.standard.set(DayClock.json(list), forKey: answersKey)
        return true
    }

    static func answersJSON() -> String {
        lock.lock(); defer { lock.unlock() }
        return DayClock.json(answers()) ?? "[]"
    }

    static func answersDone(_ json: String) {
        guard let data = json.data(using: .utf8), let keys = try? JSONSerialization.jsonObject(with: data) as? [String] else { return }
        let done = Set(keys)
        lock.lock(); defer { lock.unlock() }
        UserDefaults.standard.set(DayClock.json(answers().filter { !done.contains($0["key"] as? String ?? "") }), forKey: answersKey)
    }

    private static func answers() -> [[String: Any]] {
        guard let data = UserDefaults.standard.string(forKey: answersKey)?.data(using: .utf8) else { return [] }
        return (try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]) ?? []
    }

    private static func tomorrow() -> String {
        DayClock.today(Calendar.current.date(byAdding: .day, value: 1, to: Date()) ?? Date())
    }
}
