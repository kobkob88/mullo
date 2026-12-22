import AVFoundation
import Foundation
import UIKit
import UserNotifications
import WatchConnectivity

final class WatchInbox: NSObject, WCSessionDelegate, @unchecked Sendable {
    static let shared = WatchInbox()

    var onNewNote: (() -> Void)?

    private let dir: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("watch-inbox", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    func start() {
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.lastPathComponent.hasSuffix(".raw.json") {
            let id = String(file.lastPathComponent.dropLast(".raw.json".count))
            if Self.safeId(id) { Task { await self.finishRaw(id) } }
        }
        for file in files where file.pathExtension == "aac" {
            let id = file.deletingPathExtension().lastPathComponent
            guard Self.safeId(id), !FileManager.default.fileExists(atPath: rawMetaURL(id).path) else { continue }
            try? Data("{}".utf8).write(to: rawMetaURL(id), options: .atomic)
            Task { await self.finishRaw(id) }
        }
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    static func pauses(_ value: Any?) -> [[String: Any]]? {
        guard let list = value as? [[String: Any]] else { return nil }
        let clean: [[String: Any]] = list.prefix(200).compactMap { p in
            guard let at = p["at_ms"] as? NSNumber, let length = p["length_ms"] as? NSNumber else { return nil }
            let reason = (p["reason"] as? String) == "call" ? "call" : "person"
            return ["at_ms": at, "length_ms": length, "reason": reason]
        }
        return clean.isEmpty ? nil : clean
    }

    static func safeId(_ id: String) -> Bool {
        !id.isEmpty && id.count <= 64 && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    }

    private func audioURL(_ id: String) -> URL { dir.appendingPathComponent("\(id).m4a") }
    private func metaURL(_ id: String) -> URL { dir.appendingPathComponent("\(id).json") }
    private func rawURL(_ id: String) -> URL { dir.appendingPathComponent("\(id).aac") }
    private func rawMetaURL(_ id: String) -> URL { dir.appendingPathComponent("\(id).raw.json") }

    func listJSON() -> String {
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        var entries: [[String: Any]] = []
        for meta in files where meta.pathExtension == "json" {
            let id = meta.deletingPathExtension().lastPathComponent
            guard Self.safeId(id),
                  FileManager.default.fileExists(atPath: audioURL(id).path),
                  let data = try? Data(contentsOf: meta),
                  var entry = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
            entry["id"] = id
            if let at = (entry["server_at"] as? NSNumber)?.doubleValue, Date().timeIntervalSince1970 * 1000 - at < Self.serverWorkingMs {
                entry["ai_state"] = "working"
            }
            entries.append(entry)
        }
        entries.sort { (($0["started_at"] as? NSNumber)?.doubleValue ?? 0) < (($1["started_at"] as? NSNumber)?.doubleValue ?? 0) }
        guard let data = try? JSONSerialization.data(withJSONObject: entries) else { return "[]" }
        return String(data: data, encoding: .utf8) ?? "[]"
    }

    static let serverWorkingMs = 10.0 * 60 * 1000

    func waitingNote(_ id: String) -> (entry: [String: Any], audio: URL)? {
        guard Self.safeId(id), !isRemembered(id), FileManager.default.fileExists(atPath: audioURL(id).path),
              let data = try? Data(contentsOf: metaURL(id)),
              let entry = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        return (entry, audioURL(id))
    }

    @discardableResult
    func markSent(_ id: String, upload: [String: Any]) -> Bool {
        guard var entry = waitingNote(id)?.entry, let uploadId = upload["id"] as? String else { return false }
        entry["upload"] = upload
        entry["upload_id"] = uploadId
        entry["server_at"] = Int(Date().timeIntervalSince1970 * 1000)
        guard let data = try? JSONSerialization.data(withJSONObject: entry) else { return false }
        return (try? data.write(to: metaURL(id), options: .atomic)) != nil
    }

    func markWorking(_ id: String) -> Bool {
        guard var entry = waitingNote(id)?.entry else { return false }
        entry["server_at"] = Int(Date().timeIntervalSince1970 * 1000)
        guard let data = try? JSONSerialization.data(withJSONObject: entry) else { return false }
        return (try? data.write(to: metaURL(id), options: .atomic)) != nil
    }

    func noteFor(upload uploadId: String) -> String? {
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == "json" {
            let id = file.deletingPathExtension().lastPathComponent
            guard Self.safeId(id), let data = try? Data(contentsOf: file),
                  let meta = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
            if meta["upload_id"] as? String == uploadId { return id }
        }
        return nil
    }

    func serverDone(_ id: String, quiet: Bool = false) {
        guard var entry = waitingNote(id)?.entry, entry["server_at"] != nil else { return }
        entry.removeValue(forKey: "server_at")
        if let data = try? JSONSerialization.data(withJSONObject: entry) { try? data.write(to: metaURL(id), options: .atomic) }
        if !quiet { DispatchQueue.main.async { self.onNewNote?() } }
    }

    func audioBase64(_ id: String) -> String? {
        guard Self.safeId(id), let data = try? Data(contentsOf: audioURL(id)) else { return nil }
        return data.base64EncodedString()
    }

    @discardableResult
    func adopt(id: String, audio: URL, meta: [String: Any]) -> Bool {
        guard Self.safeId(id) else { return false }
        try? FileManager.default.removeItem(at: audioURL(id))
        do { try FileManager.default.moveItem(at: audio, to: audioURL(id)) } catch { return false }
        guard let data = try? JSONSerialization.data(withJSONObject: meta),
              (try? data.write(to: metaURL(id), options: .atomic)) != nil else {
            try? FileManager.default.removeItem(at: audioURL(id))
            return false
        }
        DispatchQueue.main.async { self.onNewNote?() }
        return true
    }

    func mentionsUpload(_ uploadId: String) -> Bool {
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == "json" {
            guard let data = try? Data(contentsOf: file),
                  let meta = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
            if meta["upload_id"] as? String == uploadId { return true }
        }
        return false
    }

    func done(_ id: String) {
        guard Self.safeId(id) else { return }
        log("done", id)
        remember(id)
        try? FileManager.default.removeItem(at: audioURL(id))
        try? FileManager.default.removeItem(at: metaURL(id))
    }

    private static let rememberedKey = "watchInboxDoneIds"
    private static let rememberFor: TimeInterval = 30 * 24 * 3600
    private let rememberLock = NSLock()

    private func remembered() -> [String: Double] {
        (UserDefaults.standard.dictionary(forKey: Self.rememberedKey) as? [String: Double]) ?? [:]
    }

    private func remember(_ id: String) {
        rememberLock.lock(); defer { rememberLock.unlock() }
        let now = Date().timeIntervalSince1970
        var all = remembered().filter { now - $0.value < Self.rememberFor }
        all[id] = now
        UserDefaults.standard.set(all, forKey: Self.rememberedKey)
    }

    func isRemembered(_ id: String) -> Bool {
        rememberLock.lock(); defer { rememberLock.unlock() }
        guard let at = remembered()[id] else { return false }
        return Date().timeIntervalSince1970 - at < Self.rememberFor
    }

    private static let pausedBannerId = "mullo-watch-paused"
    private func watchPaused(_ paused: Bool) {
        log(paused ? "watch_paused" : "watch_resumed")
        let center = UNUserNotificationCenter.current()
        guard paused else {
            center.removeDeliveredNotifications(withIdentifiers: [Self.pausedBannerId])
            center.removePendingNotificationRequests(withIdentifiers: [Self.pausedBannerId])
            return
        }
        let content = UNMutableNotificationContent()
        content.title = "Watch recording paused"
        content.body = "A call paused it. Tap Play on your watch to go on."
        content.sound = .default
        center.add(UNNotificationRequest(identifier: Self.pausedBannerId, content: content, trigger: nil))
    }

    func clearBanners() {
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { delivered in
            let ids = delivered.map(\.request.identifier).filter { $0.hasPrefix("mullo-watch-note-") }
            self.log("clear_banners", nil, "\(ids.count) removed")
            if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
        }
    }

    func isWaiting(_ id: String) -> Bool {
        Self.safeId(id) && !isRemembered(id) && FileManager.default.fileExists(atPath: audioURL(id).path)
    }

    private var repackaging = Set<String>()
    private let repackLock = NSLock()

    private func claimRepack(_ id: String) -> Bool {
        repackLock.lock(); defer { repackLock.unlock() }
        return repackaging.insert(id).inserted
    }

    private func releaseRepack(_ id: String) {
        repackLock.lock(); defer { repackLock.unlock() }
        repackaging.remove(id)
    }

    private static let logKey = "watchInboxLog"
    private static let logMax = 50
    private let logLock = NSLock()

    func log(_ event: String, _ id: String? = nil, _ why: String? = nil) {
        logLock.lock(); defer { logLock.unlock() }
        var entry: [String: Any] = ["t": Int(Date().timeIntervalSince1970 * 1000), "e": event]
        if let id, Self.safeId(id) { entry["id"] = id }
        if let why { entry["why"] = String(why.prefix(120)) }
        var all = (UserDefaults.standard.array(forKey: Self.logKey) as? [[String: Any]]) ?? []
        all.append(entry)
        if all.count > Self.logMax { all.removeFirst(all.count - Self.logMax) }
        UserDefaults.standard.set(all, forKey: Self.logKey)
    }

    func logJSON() -> String {
        logLock.lock(); defer { logLock.unlock() }
        let all = (UserDefaults.standard.array(forKey: Self.logKey) as? [[String: Any]]) ?? []
        guard let data = try? JSONSerialization.data(withJSONObject: all) else { return "[]" }
        return String(data: data, encoding: .utf8) ?? "[]"
    }

    func sendReply(_ json: String) -> Bool {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated,
              WCSession.default.isPaired, WCSession.default.isWatchAppInstalled,
              json.utf8.count <= 16_000,
              let data = json.data(using: .utf8),
              let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let note = o["note"] as? String, Self.safeId(note) else { return false }
        WCSession.default.transferUserInfo(["kind": "reply", "reply": json])
        return true
    }

    func forgetOnWatch(_ note: String) -> Bool {
        guard Self.safeId(note), WCSession.isSupported(), WCSession.default.activationState == .activated,
              WCSession.default.isPaired, WCSession.default.isWatchAppInstalled else { return false }
        WCSession.default.transferUserInfo(["kind": "forget", "note": note])
        return true
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {}
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }

    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        guard userInfo["kind"] as? String == "ask_answer", let o = userInfo["answer"] as? [String: Any],
              Afternoon.askAnswered(o) else { return }
        Task { @MainActor in Reminders.shared.onTap?() }
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        noteComing(message)
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        noteComing(message)
        DispatchQueue.main.async {
            let phone: String
            if UIApplication.shared.applicationState != .background { phone = "open" }
            else if WatchBackground.shared.canRun { phone = "background" }
            else { phone = "waits" }
            replyHandler(["ok": true, "phone": phone])
        }
    }

    private func noteComing(_ message: [String: Any]) {
        if (message["kind"] as? String) == "watch_paused" {
            watchPaused(message["paused"] as? Bool ?? false)
            return
        }
        guard (message["kind"] as? String) == "watch_note", let id = message["id"] as? String, Self.safeId(id) else {
            log("message_refused")
            return
        }
        log("message", id)
        if WatchBackground.shared.canRun { log("banner_deferred", id, "message: sent in the background"); return }
        Task { @MainActor in OnPhone.shared.watchNoteArrived(id, coming: true) }
    }

    func session(_ session: WCSession, didReceive file: WCSessionFile) {
        let meta = file.metadata ?? [:]
        guard let id = meta["id"] as? String, Self.safeId(id) else { return }
        let isRaw = (meta["format"] as? String) == "aac"
        log(isRaw ? "file_raw" : "file_m4a", id)
        if isRemembered(id) { log("file_dropped", id, "remembered"); return }
        if FileManager.default.fileExists(atPath: audioURL(id).path) { log("file_dropped", id, "already waiting"); return }
        var entry: [String: Any] = [:]
        for key in ["started_at", "duration_ms", "battery_start", "battery_end"] {
            if let value = meta[key] as? NSNumber { entry[key] = value }
        }
        if let pauses = Self.pauses(meta["pauses"]) { entry["pauses"] = pauses }
        if let parent = meta["parent"] as? String, Self.safeId(parent), parent != id {
            entry["parent"] = parent
            if (meta["parent_claude"] as? Bool) == true { entry["parent_claude"] = true }
        }
        if isRaw {
            guard claimRepack(id) else { log("file_dropped", id, "repackaging"); return }
            if let data = try? JSONSerialization.data(withJSONObject: entry) { try? data.write(to: rawMetaURL(id), options: .atomic) }
            try? FileManager.default.removeItem(at: rawURL(id))
            do { try FileManager.default.moveItem(at: file.fileURL, to: rawURL(id)) } catch {
                try? FileManager.default.removeItem(at: rawMetaURL(id))
                releaseRepack(id)
                log("file_failed", id, "move")
                return
            }
            Task { await self.finishRaw(id, claimed: true) }
            return
        }
        if let data = try? JSONSerialization.data(withJSONObject: entry) { try? data.write(to: metaURL(id), options: .atomic) }
        try? FileManager.default.removeItem(at: audioURL(id))
        do { try FileManager.default.moveItem(at: file.fileURL, to: audioURL(id)) } catch {
            try? FileManager.default.removeItem(at: metaURL(id))
            log("file_failed", id, "move")
            return
        }
        landed(id)
    }

    private func landed(_ id: String) {
        Task {
            if await WatchBackground.shared.send(id) { return }
            DispatchQueue.main.async { self.onNewNote?() }
            await MainActor.run { OnPhone.shared.watchNoteArrived(id) }
        }
    }

    private func finishRaw(_ id: String, claimed: Bool = false) async {
        guard claimed || claimRepack(id) else { return }
        defer { releaseRepack(id) }
        let raw = rawURL(id)
        if isRemembered(id) {
            try? FileManager.default.removeItem(at: raw)
            try? FileManager.default.removeItem(at: rawMetaURL(id))
            log("finish_raw", id, "remembered, dropped")
            return
        }
        guard FileManager.default.fileExists(atPath: raw.path),
              let data = try? Data(contentsOf: rawMetaURL(id)),
              var entry = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            log("finish_raw", id, "no raw file or details")
            return
        }
        guard let m4a = await NativeRecorder.repackage(raw) else {
            let size = (try? raw.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            log("finish_raw", id, "repackage failed, \(size) bytes")
            if size < 4_096 {
                try? FileManager.default.removeItem(at: raw)
                try? FileManager.default.removeItem(at: rawMetaURL(id))
            }
            return
        }
        if entry["duration_ms"] == nil,
           let duration = try? await AVURLAsset(url: m4a).load(.duration), duration.seconds.isFinite {
            entry["duration_ms"] = Int(duration.seconds * 1000)
        }
        guard let json = try? JSONSerialization.data(withJSONObject: entry),
              (try? json.write(to: metaURL(id), options: .atomic)) != nil else {
            log("finish_raw", id, "details not written")
            return
        }
        try? FileManager.default.removeItem(at: raw)
        try? FileManager.default.removeItem(at: rawMetaURL(id))
        log("finish_raw", id, m4a.standardizedFileURL == audioURL(id).standardizedFileURL ? "ok" : "ok, m4a elsewhere")
        landed(id)
    }
}
