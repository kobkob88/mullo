import Foundation
import UIKit
import UserNotifications

final class WatchBackground: @unchecked Sendable {
    static let shared = WatchBackground()

    private static let tokenMinSeconds: TimeInterval = 45 * 60
    private static let maxAudioBytes = 44 * 1024 * 1024
    private static let api = "https://\(mulloHost)"

    private let lock = NSLock()
    private var sending = Set<String>()

    private let prefsURL: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base.appendingPathComponent("watch-prefs.json")
    }()

    func setPrefs(_ json: String) {
        guard !json.isEmpty, json.utf8.count <= 64_000,
              let data = json.data(using: .utf8),
              let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let options = o["options"] as? [String: Any], options["then"] is [String: Any],
              o["headers"] == nil, !json.contains("Bearer ") else {
            try? FileManager.default.removeItem(at: prefsURL)
            return
        }
        try? data.write(to: prefsURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func signedOut() { try? FileManager.default.removeItem(at: prefsURL) }

    private func prefs() -> [String: Any]? {
        guard let data = try? Data(contentsOf: prefsURL) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    var canRun: Bool { prefs() != nil && SessionKeychain.shared.signedIn }

    func send(_ id: String) async -> Bool {
        let inbox = WatchInbox.shared
        guard await MainActor.run(body: { UIApplication.shared.applicationState == .background }) else { return false }
        guard let p = prefs(), let options = p["options"] as? [String: Any], let then = options["then"] as? [String: Any],
              let found = inbox.waitingNote(id) else { return false }
        let entry = found.entry
        let file = found.audio
        if entry["upload"] != nil { return true }
        guard claim(id) else { return true }
        defer { release(id) }
        guard inbox.markWorking(id) else { return false }
        let sent = await sendClaimed(id, prefs: p, options: options, then: then, entry: entry, file: file)
        if !sent { inbox.serverDone(id, quiet: true) }
        return sent
    }

    private func sendClaimed(_ id: String, prefs p: [String: Any], options: [String: Any], then: [String: Any],
                             entry: [String: Any], file: URL) async -> Bool {
        let inbox = WatchInbox.shared
        var options = options
        var then = then

        let task = await MainActor.run { () -> UIBackgroundTaskIdentifier in
            var held = UIBackgroundTaskIdentifier.invalid
            held = UIApplication.shared.beginBackgroundTask(withName: "watch-note") { UIApplication.shared.endBackgroundTask(held) }
            return held
        }
        defer { Task { @MainActor in UIApplication.shared.endBackgroundTask(task) } }

        let durationMs = (entry["duration_ms"] as? NSNumber)?.intValue ?? 0
        if let most = (p["max_ms"] as? NSNumber)?.intValue, most > 0, durationMs > most {
            inbox.log("background_skipped", id, "long")
            return false
        }
        let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard size > 0, size <= Self.maxAudioBytes, let audio = try? Data(contentsOf: file) else {
            inbox.log("background_skipped", id, "size")
            return false
        }
        var check: Any = NSNull()
        var speech: Any = NSNull()
        if durationMs <= 0 || durationMs <= Silence.checkUpToMs {
            var c = Silence.check(file)
            guard c["checked"] as? Bool == true, c["speech"] as? Bool == true,
                  (c["speechMs"] as? Int ?? 0) >= Silence.clearSpeechMs else {
                inbox.log("background_skipped", id, "no clear speech")
                return false
            }
            let ranges = c.removeValue(forKey: "ranges") ?? [[Int]]()
            if let audioMs = c["audioMs"] as? Int, audioMs > 0 { speech = ["ranges": ranges, "duration_ms": audioMs] }
            check = c
        }
        guard let token = await SessionKeychain.shared.accessToken(minSeconds: Self.tokenMinSeconds) else {
            inbox.log("background_skipped", id, "no sign-in")
            return false
        }

        var kept: [String: Any] = ["tz": TimeZone.current.identifier]
        for key in ["started_at", "duration_ms", "battery_start", "battery_end", "pauses"] { if let v = entry[key] { kept[key] = v } }
        if let parent = entry["parent"] as? String, parent != id { kept["parent"] = parent }
        then["today"] = Uploads.localDate()
        if let pauses = entry["pauses"] as? [[String: Any]], !pauses.isEmpty { then["pauses"] = pauses }
        options["then"] = then
        options["duration_ms"] = durationMs > 0 ? durationMs : NSNull()
        options["mime"] = "audio/mp4"
        options["speech"] = speech
        var inboxAsk: [String: Any] = ["id": id, "entry": kept, "template_id": p["template_id"] as? String ?? "general"]
        if let c = check as? [String: Any] { inboxAsk["check"] = c }
        options["inbox"] = inboxAsk

        guard let upload = Uploads.shared.startWatchNote(options: options, token: token, audio: audio) else {
            inbox.log("background_skipped", id, "upload not started")
            return false
        }
        let asked: [String: Any] = ["template": p["template_id"] as? String ?? "general", "write": then["write"] ?? NSNull()]
        guard inbox.markSent(id, upload: ["id": upload, "ref": NSNull(), "check": check, "speech": speech, "then": asked]) else {
            Uploads.shared.cancel(id: upload)
            inbox.log("background_skipped", id, "details not written")
            return false
        }
        inbox.log("background_sent", id)
        later(id)
        rememberTitle(id, nil)
        reply(id, title: nil, kind: "sent", lines: ["Finishing it on Mullo's server"])
        return true
    }

    private static let pendingKey = "watchPendingJobs"
    private static let readiedKey = "watchReadied"

    func uploadStarted(_ uploadId: String, job: String) {
        guard job.range(of: "^[0-9a-f-]{36}$", options: .regularExpression) != nil,
              let note = WatchInbox.shared.noteFor(upload: uploadId) else { return }
        lock.lock()
        var all = (UserDefaults.standard.dictionary(forKey: Self.pendingKey) as? [String: [String: Any]]) ?? [:]
        all[note] = ["job": job, "at": Date().timeIntervalSince1970]
        UserDefaults.standard.set(all, forKey: Self.pendingKey)
        lock.unlock()
        Task { await self.catchUp(tries: 6) }
    }

    func catchUp(tries: Int = 1) async {
        let task = await MainActor.run { () -> UIBackgroundTaskIdentifier in
            var held = UIBackgroundTaskIdentifier.invalid
            held = UIApplication.shared.beginBackgroundTask(withName: "watch-ready") { UIApplication.shared.endBackgroundTask(held) }
            return held
        }
        defer { Task { @MainActor in UIApplication.shared.endBackgroundTask(task) } }
        for n in 0..<max(1, tries) {
            if n > 0 { try? await Task.sleep(nanoseconds: 4_000_000_000) }
            let pending = pendingJobs()
            if pending.isEmpty { return }
            for (note, job) in pending { await ready(note: note, job: job, onlyIfDone: true) }
        }
    }

    private func pendingJobs() -> [(String, String)] {
        lock.lock(); defer { lock.unlock() }
        var all = (UserDefaults.standard.dictionary(forKey: Self.pendingKey) as? [String: [String: Any]]) ?? [:]
        let now = Date().timeIntervalSince1970
        all = all.filter { now - (($0.value["at"] as? Double) ?? 0) < 3600 }
        UserDefaults.standard.set(all, forKey: Self.pendingKey)
        return all.compactMap { note, v in (v["job"] as? String).map { (note, $0) } }
    }

    private func markReadied(_ note: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        var all = (UserDefaults.standard.dictionary(forKey: Self.pendingKey) as? [String: [String: Any]]) ?? [:]
        all[note] = nil
        UserDefaults.standard.set(all, forKey: Self.pendingKey)
        var done = UserDefaults.standard.stringArray(forKey: Self.readiedKey) ?? []
        if done.contains(note) { return false }
        done.append(note)
        UserDefaults.standard.set(Array(done.suffix(50)), forKey: Self.readiedKey)
        return true
    }

    func uploadFailed(_ uploadId: String) {
        guard let note = WatchInbox.shared.noteFor(upload: uploadId) else { return }
        WatchInbox.shared.log("background_failed", note, "upload")
        handBack(note)
    }

    private func handBack(_ note: String) {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [Self.lateId(note)])
        WatchInbox.shared.serverDone(note)
        reply(note, title: nil, kind: "sent", lines: ["Open Mullo on your iPhone to finish it"])
        Task { @MainActor in OnPhone.shared.watchNoteArrived(note) }
    }

    private static func lateId(_ note: String) -> String { "mullo-watch-late-\(note)" }
    private func later(_ note: String) {
        let content = UNMutableNotificationContent()
        content.title = "New watch note"
        content.body = "Open Mullo to finish it."
        content.userInfo = ["watchNote": note]
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 15 * 60, repeats: false)
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: Self.lateId(note), content: content, trigger: trigger))
    }

    private func claim(_ id: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return sending.insert(id).inserted
    }

    private func release(_ id: String) {
        lock.lock(); defer { lock.unlock() }
        sending.remove(id)
    }

    func pushed(_ info: [AnyHashable: Any]) async {
        guard let kind = info["kind"] as? String, let note = info["note"] as? String, WatchInbox.safeId(note) else { return }
        switch kind {
        case "watch_ready":
            let job = (info["job"] as? String).flatMap { $0.range(of: "^[0-9a-f-]{36}$", options: .regularExpression) != nil ? $0 : nil }
            await ready(note: note, job: job)
        case "watch_reply":
            await mulloReply(note: note)
        case "watch_forget":
            _ = WatchInbox.shared.forgetOnWatch(note)
        default:
            break
        }
    }

    private func ready(note: String, job: String?, onlyIfDone: Bool = false) async {
        let inbox = WatchInbox.shared
        guard let job, let token = await SessionKeychain.shared.accessToken(),
              let body = await get("/api/transcribe/jobs/\(job)", token: token) else {
            if onlyIfDone { return }
            inbox.log("background_ready", note, "job not read")
            inbox.serverDone(note)
            return
        }
        let chain = body["chain"] as? [String: Any]
        if onlyIfDone, chain?["state"] as? String != "done" { return }
        guard chain?["state"] as? String == "done", let notes = chain?["result"] as? [String: Any] else {
            inbox.log("background_ready", note, "no summary")
            handBack(note)
            return
        }
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [Self.lateId(note)])
        inbox.serverDone(note)
        guard markReadied(note) else { return }
        let title = (notes["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Watch note"
        let tasks = ((notes["actions"] as? [[String: Any]]) ?? []).compactMap { $0["label"] as? String }.filter { !$0.isEmpty }
        let line = tasks.isEmpty ? "No tasks in it." : "\(tasks.count) task\(tasks.count > 1 ? "s" : ""): \(tasks.joined(separator: " · "))"
        rememberTitle(note, title)
        inbox.log("background_ready", note, "ready")
        let delivered = reply(note, title: title, kind: "ready", lines: [line])
        quietReady(note: note, title: title, line: line, loud: !delivered)
    }

    private func mulloReply(note: String) async {
        guard let token = await SessionKeychain.shared.accessToken(),
              let body = await get("/api/effects/reply?id=\(note)", token: token),
              let r = body["reply"] as? [String: Any],
              let lines = r["lines"] as? [String], !lines.isEmpty else { return }
        reply(note, title: titleOf(note), kind: (r["kind"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "ready", lines: lines, extra: r)
    }

    @discardableResult
    private func reply(_ note: String, title: String?, kind: String, lines: [String], extra: [String: Any] = [:]) -> Bool {
        var o: [String: Any] = ["note": note, "kind": kind, "lines": lines, "at": Int(Date().timeIntervalSince1970 * 1000)]
        if let title { o["title"] = title }
        if let who = extra["who"] as? String { o["who"] = who }
        if let asks = extra["asks"] as? [Any], !asks.isEmpty { o["asks"] = asks }
        if let full = extra["full"] as? String, !full.isEmpty { o["full"] = String(full.prefix(3000)) }
        guard let data = try? JSONSerialization.data(withJSONObject: o), let json = String(data: data, encoding: .utf8) else { return false }
        return WatchInbox.shared.sendReply(json)
    }

    private func quietReady(note: String, title: String, line: String, loud: Bool) {
        let content = UNMutableNotificationContent()
        content.title = "Ready: \(title)"
        content.body = line
        content.userInfo = ["watchNote": note]
        if loud { content.sound = .default } else if #available(iOS 15, *) { content.interruptionLevel = .passive }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "mullo-watch-note-\(note)", content: content, trigger: nil))
    }

    private func get(_ path: String, token: String) async -> [String: Any]? {
        guard let url = URL(string: Self.api + path) else { return nil }
        var req = URLRequest(url: url)
        req.timeoutInterval = 20
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private static let titlesKey = "watchReplyTitles"

    private func rememberTitle(_ note: String, _ title: String?) {
        lock.lock(); defer { lock.unlock() }
        var all = (UserDefaults.standard.array(forKey: Self.titlesKey) as? [[String: String]]) ?? []
        all.removeAll { $0["note"] == note }
        if let title { all.append(["note": note, "title": String(title.prefix(120))]) }
        UserDefaults.standard.set(Array(all.suffix(20)), forKey: Self.titlesKey)
    }

    private func titleOf(_ note: String) -> String {
        lock.lock(); defer { lock.unlock() }
        let all = (UserDefaults.standard.array(forKey: Self.titlesKey) as? [[String: String]]) ?? []
        return all.last { $0["note"] == note }?["title"] ?? "Watch note"
    }
}
