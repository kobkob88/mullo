import Foundation
import UserNotifications

final class Reminders: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Reminders()

    private static let max = 64
    private static let category = "mullo.reminder"
    private static let prefix = "mullo-reminder-"
    private static let listKey = "reminders"
    private static let tapsKey = "reminderTaps"
    private let lock = NSLock()
    private let store = UserDefaults.standard

    var onTap: (@MainActor () -> Void)?
    var openWaiting: String?
    var morningWaiting = false
    var hashWaiting: String?
    var onOpen: (@MainActor () -> Void)?

    func start() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories([UNNotificationCategory(
            identifier: Self.category,
            actions: [
                UNNotificationAction(identifier: "done", title: "Done", options: []),
                UNNotificationAction(identifier: "hour", title: "1 hour", options: []),
                UNNotificationAction(identifier: "tomorrow", title: "Tomorrow", options: []),
            ],
            intentIdentifiers: [], options: []), Afternoon.actions])
    }

    private static func othersInUse() -> Int {
        Morning.slotsInUse() + Evening.slotsInUse() + Afternoon.slotsInUse()
    }

    func save(_ json: String) {
        guard let raw = Self.object(json) else { return }
        let on = raw["on"] as? Bool ?? true
        lock.lock()
        let waiting = taps()
        lock.unlock()
        Morning.save(raw["morning"] as? [String: Any], pending: waiting)
        Evening.save(raw["evening"] as? [String: Any])
        for tap in waiting { Evening.tapped(tap) }
        Afternoon.save(raw["afternoon"] as? [String: Any])
        let room = Swift.max(0, Self.max - Self.othersInUse())
        lock.lock()
        var pending: [String: [String: Any]] = [:]
        for tap in taps() { if let id = tap["id"] as? String { pending[id] = tap } }
        var clean: [[String: Any]] = []
        for item in ((raw["items"] as? [[String: Any]]) ?? []).prefix(room) {
            guard let id = item["id"] as? String, Self.validId(id) else { continue }
            let tap = pending[id]
            if tap?["act"] as? String == "done" { continue }
            let at = (tap?["date"] as? String).map { "\($0)T\(tap?["time"] as? String ?? "")" } ?? (item["at"] as? String ?? "")
            guard Self.components(at) != nil else { continue }
            var out: [String: Any] = ["id": id, "at": at, "text": String((item["text"] as? String ?? "").prefix(300))]
            if let from = item["from"] as? String { out["from"] = String(from.prefix(200)) }
            clean.append(out)
        }
        let sent = Set(clean.compactMap { $0["id"] as? String })
        if on {
            for var item in items() {
                guard let id = item["id"] as? String, !sent.contains(id), let tap = pending[id],
                      let date = tap["date"] as? String, let time = tap["time"] as? String else { continue }
                item["at"] = "\(date)T\(time)"
                clean.append(item)
            }
        }
        let hide = raw["hideOnLock"] as? Bool ?? false
        writeList(["on": on, "hideOnLock": hide, "items": clean])
        lock.unlock()
        if !clean.isEmpty || Self.othersInUse() > 0 { askOnce() }
        scheduleAll()
    }

    func patch(_ change: ([[String: Any]]) -> [[String: Any]]) async {
        patchList(change)
        await withCheckedContinuation { done in scheduleAll { done.resume() } }
    }

    private func patchList(_ change: ([[String: Any]]) -> [[String: Any]]) {
        let room = Swift.max(0, Self.max - Self.othersInUse())
        lock.lock(); defer { lock.unlock() }
        guard var list = Self.object(store.string(forKey: Self.listKey) ?? "") else { return }
        let was = (list["items"] as? [[String: Any]]) ?? []
        guard list["on"] as? Bool ?? !was.isEmpty else { return }
        list["items"] = Array(change(was).filter { Self.validId($0["id"] as? String ?? "") && Self.components($0["at"] as? String ?? "") != nil }.prefix(room))
        writeList(list)
    }

    func waitingTasks() -> Set<String> {
        lock.lock(); defer { lock.unlock() }
        return Set(taps().compactMap { ($0["id"] as? String).map(Self.taskOf) })
    }

    func tapsJSON() -> String {
        lock.lock(); defer { lock.unlock() }
        return Self.json(taps()) ?? "[]"
    }

    func tapsDone(_ json: String) {
        guard let data = json.data(using: .utf8), let keys = try? JSONSerialization.jsonObject(with: data) as? [String] else { return }
        let done = Set(keys)
        lock.lock()
        store.set(Self.json(taps().filter { !done.contains($0["key"] as? String ?? "") }), forKey: Self.tapsKey)
        lock.unlock()
    }

    private func askOnce() {
        UNUserNotificationCenter.current().getNotificationSettings { s in
            guard s.authorizationStatus == .notDetermined else { return }
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { ok, _ in
                if ok { self.scheduleAll() }
            }
        }
    }

    private func scheduleAll(_ done: (() -> Void)? = nil) {
        lock.lock()
        let list = Self.object(store.string(forKey: Self.listKey) ?? "") ?? [:]
        lock.unlock()
        let hide = list["hideOnLock"] as? Bool ?? false
        let center = UNUserNotificationCenter.current()
        center.getPendingNotificationRequests { requests in
            let ours = requests.map(\.identifier).filter { $0.hasPrefix(Self.prefix) }
            center.removePendingNotificationRequests(withIdentifiers: ours)
            Morning.schedule(center, pending: requests.map(\.identifier), hide: hide)
            Evening.schedule(center, pending: requests.map(\.identifier))
            Afternoon.schedule(center, pending: requests.map(\.identifier), hide: hide)
            for item in ((list["items"] as? [[String: Any]]) ?? []).prefix(Swift.max(0, Self.max - Self.othersInUse())) {
                guard let id = item["id"] as? String, let at = item["at"] as? String, let when = Self.components(at) else { continue }
                let content = UNMutableNotificationContent()
                let text = (item["text"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "A task is due"
                content.title = hide ? "A task is due" : text
                if !hide, let from = item["from"] as? String, !from.isEmpty { content.body = "from \(from)" }
                content.sound = .default
                content.categoryIdentifier = Self.category
                content.threadIdentifier = "reminders"
                content.userInfo = ["id": id, "at": at]
                let trigger = UNCalendarNotificationTrigger(dateMatching: when, repeats: false)
                center.add(UNNotificationRequest(identifier: Self.prefix + id, content: content, trigger: trigger))
            }
            if let done { center.getPendingNotificationRequests { _ in done() } }
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        if Push.isNoteReady(notification.request.content.userInfo) { done([]); return }
        done([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler done: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let action = response.actionIdentifier
        if Push.isNoteReady(info) {
            if action == UNNotificationDefaultActionIdentifier { Push.shared.tapped(info) }
            done()
            return
        }
        if let note = info["watchNote"] as? String {
            if action == UNNotificationDefaultActionIdentifier { Push.shared.open(note: note) }
            done()
            return
        }
        if info["morning"] != nil {
            if action == UNNotificationDefaultActionIdentifier {
                Task { @MainActor in
                    self.morningWaiting = true
                    self.onOpen?()
                }
            }
            done()
            return
        }
        if info["evening"] != nil || info["afternoon"] != nil {
            if info["afternoon"] != nil, ["received", "not_yet"].contains(action), let task = info["task"] as? String {
                Afternoon.answered(task: task, answer: action)
                scheduleAll()
                Task { @MainActor in self.onTap?() }
            } else if action == UNNotificationDefaultActionIdentifier {
                let hash = info["evening"] != nil ? "#/ai/wrapup" : "#/ai/waiting"
                Task { @MainActor in
                    self.hashWaiting = hash
                    self.onOpen?()
                }
            }
            done()
            return
        }
        if let id = info["id"] as? String, Self.validId(id) {
            if ["done", "hour", "tomorrow"].contains(action) {
                tapped(action, id: id)
            } else if action == UNNotificationDefaultActionIdentifier {
                Task { @MainActor in
                    self.openWaiting = Self.taskOf(id)
                    self.onOpen?()
                }
            }
        }
        done()
    }

    private func tapped(_ action: String, id: String) {
        var tap: [String: Any] = ["key": "\(Int(Date().timeIntervalSince1970 * 1000))-\(id)", "id": id,
                                  "act": action == "done" ? "done" : "snooze"]
        lock.lock()
        var list = Self.object(store.string(forKey: Self.listKey) ?? "") ?? [:]
        var kept: [[String: Any]] = []
        for var item in (list["items"] as? [[String: Any]]) ?? [] {
            guard item["id"] as? String == id else { kept.append(item); continue }
            if action == "done" { continue }
            let cal = Calendar.current
            let was = Self.components(item["at"] as? String ?? "")
            var next: Date
            if action == "hour" {
                next = Date().addingTimeInterval(3600)
            } else {
                let tomorrow = cal.date(byAdding: .day, value: 1, to: Date()) ?? Date()
                next = cal.date(bySettingHour: was?.hour ?? 9, minute: was?.minute ?? 0, second: 0, of: tomorrow) ?? tomorrow
            }
            let c = cal.dateComponents([.year, .month, .day, .hour, .minute], from: next)
            let date = String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
            let time = String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
            item["at"] = "\(date)T\(time)"
            tap["date"] = date
            tap["time"] = time
            kept.append(item)
        }
        list["items"] = kept
        writeList(list)
        var all = taps()
        if all.count < 200 { all.append(tap) }
        store.set(Self.json(all), forKey: Self.tapsKey)
        lock.unlock()
        Morning.tapped(tap)
        Evening.tapped(tap)
        scheduleAll()
        Task { @MainActor in self.onTap?() }
    }

    private func items() -> [[String: Any]] {
        (Self.object(store.string(forKey: Self.listKey) ?? "")?["items"] as? [[String: Any]]) ?? []
    }

    private func taps() -> [[String: Any]] {
        guard let data = store.string(forKey: Self.tapsKey)?.data(using: .utf8) else { return [] }
        return (try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]) ?? []
    }

    private func writeList(_ list: [String: Any]) { store.set(Self.json(list), forKey: Self.listKey) }

    private static func validId(_ id: String) -> Bool {
        id.range(of: "^[A-Za-z0-9_-]{1,64}(@[0-9]{4}-[0-9]{2}-[0-9]{2})?$", options: .regularExpression) != nil
    }

    private static func taskOf(_ id: String) -> String {
        String(id.split(separator: "@", maxSplits: 1).first ?? Substring(id))
    }

    private static func components(_ at: String) -> DateComponents? {
        let p = at.split(whereSeparator: { $0 == "-" || $0 == "T" || $0 == ":" }).compactMap { Int($0) }
        guard at.count == 16, p.count == 5, (1...12).contains(p[1]), (1...31).contains(p[2]),
              (0...23).contains(p[3]), (0...59).contains(p[4]) else { return nil }
        return DateComponents(year: p[0], month: p[1], day: p[2], hour: p[3], minute: p[4])
    }

    private static func object(_ json: String) -> [String: Any]? {
        guard let data = json.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private static func json(_ value: Any) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
