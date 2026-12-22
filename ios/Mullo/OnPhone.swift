import AVFoundation
import BackgroundTasks
import Foundation
import Speech
import UIKit
import UserNotifications

@MainActor
final class OnPhone {
    static let shared = OnPhone()
    private static let onKey = "on_phone"
    private static let minBattery: Float = 0.15
    private static let taskPrefix = "app.mullo.transcribe."
    private var registered = false
    private var expired: Set<String> = []

    private var isOn: Bool {
        get { UserDefaults.standard.bool(forKey: Self.onKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.onKey) }
    }
    private var downloads: [String: Task<Void, Never>] = [:]
    private var problems: [String: String] = [:]
    private var jobs: [String: [String: Any]] = [:]

    private static func answer(_ fields: [String: Any]) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: fields)) ?? Data("{}".utf8)
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    private var supported: Bool {
        if #available(iOS 26, *) { return SpeechTranscriber.isAvailable }
        return false
    }

    @available(iOS 26, *)
    private func locale(for language: String?) async -> Locale? {
        guard let lang = language?.trimmingCharacters(in: .whitespaces), !lang.isEmpty, lang != "auto" else { return nil }
        return await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: lang))
    }

    @available(iOS 26, *)
    private func transcriber(_ locale: Locale) -> SpeechTranscriber {
        SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
    }

    @available(iOS 26, *)
    private func languages() async -> [String] {
        Array(Set(await SpeechTranscriber.supportedLocales.compactMap { $0.language.languageCode?.identifier })).sorted()
    }

    @available(iOS 26, *)
    private func files(_ locale: Locale, fetch: Bool) async -> String {
        let id = locale.identifier
        switch await AssetInventory.status(forModules: [transcriber(locale)]) {
        case .installed: return "ready"
        case .unsupported: return "language"
        case .downloading: return "downloading"
        default:
            if problems[id] != nil, downloads[id] == nil { return "failed" }
            return fetch ? startDownload(locale) : "waiting"
        }
    }

    @available(iOS 26, *)
    private func startDownload(_ locale: Locale) -> String {
        let id = locale.identifier
        if downloads[id] != nil { return "downloading" }
        problems[id] = nil
        let module = transcriber(locale)
        downloads[id] = Task { [weak self] in
            do {
                _ = try? await AssetInventory.reserve(locale: locale)
                if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
                    try await request.downloadAndInstall()
                }
            } catch {
                self?.problems[id] = "iOS couldn't download the speech files: \(error.localizedDescription)"
            }
            self?.downloads[id] = nil
        }
        return "downloading"
    }

    func status(language: String?) async -> String {
        var out: [String: Any] = ["supported": supported, "on": isOn && supported, "engine": "apple", "languages": [String]()]
        guard #available(iOS 26, *), supported else { out["state"] = "off"; return Self.answer(out) }
        out["languages"] = await languages()
        guard isOn else { out["state"] = "off"; return Self.answer(out) }
        guard let loc = await locale(for: language) else { out["state"] = "language"; return Self.answer(out) }
        let state = await files(loc, fetch: true)
        out["state"] = state
        if state == "failed", let p = problems[loc.identifier] { out["error"] = p }
        return Self.answer(out)
    }

    func set(on: Bool, language: String?) async -> String {
        isOn = on && supported
        if on { problems = [:] }
        return await status(language: language)
    }

    private var lowBattery: Bool {
        UIDevice.current.isBatteryMonitoringEnabled = true
        let level = UIDevice.current.batteryLevel
        let charging = [.charging, .full].contains(UIDevice.current.batteryState)
        return !charging && level >= 0 && level < Self.minBattery
    }

    private var hot: Bool { ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue }

    func can(language: String?, target: String?) async -> String {
        func no(_ why: String) -> String { Self.answer(["ok": false, "why": why]) }
        guard #available(iOS 26, *), supported else { return no("unsupported") }
        guard isOn else { return no("off") }
        guard let loc = await locale(for: language) else { return no("language") }
        if let t = target, !t.isEmpty, t != "auto", t.split(separator: "-").first != language?.split(separator: "-").first { return no("translation") }
        guard await files(loc, fetch: true) == "ready" else { return no("not downloaded yet") }
        if lowBattery { return no("battery") }
        if hot { return no("hot") }
        return Self.answer(["ok": true])
    }

    private static let jobId = try! NSRegularExpression(pattern: "^[A-Za-z0-9_-]{1,64}$")
    private func validId(_ id: String) -> Bool {
        Self.jobId.firstMatch(in: id, range: NSRange(id.startIndex..., in: id)) != nil
    }
    private func audioURL(_ id: String) -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("on-phone", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("\(id).m4a")
    }

    func put(id: String, base64: String, first: Bool) -> Bool {
        guard validId(id), let bytes = Data(base64Encoded: base64) else { return false }
        let url = audioURL(id)
        if first { return FileManager.default.createFile(atPath: url.path, contents: bytes) }
        guard let handle = try? FileHandle(forWritingTo: url) else { return false }
        defer { try? handle.close() }
        do { try handle.seekToEnd(); try handle.write(contentsOf: bytes); return true } catch { return false }
    }

    func start(id: String, language: String?) async -> String {
        guard validId(id) else { return Self.answer(["state": "failed", "error": "bad id"]) }
        guard #available(iOS 26, *), let loc = await locale(for: language) else { return Self.answer(["state": "failed", "error": "language"]) }
        let url = audioURL(id)
        jobs[id] = ["state": "working", "progress": 0]
        keepGoing(id)
        Task { [weak self] in
            let result: [String: Any]
            do {
                let lines = try await Self.transcribe(url, locale: loc) { percent in
                    if self?.jobs[id]?["state"] as? String == "working" { self?.jobs[id] = ["state": "working", "progress": percent] }
                }
                result = ["state": "done", "segments": lines]
            } catch {
                result = ["state": "failed", "error": error.localizedDescription]
            }
            try? FileManager.default.removeItem(at: url)
            self?.jobs[id] = result
        }
        return Self.answer(jobs[id] ?? [:])
    }

    func result(id: String) -> String {
        guard let job = jobs[id] else { return Self.answer(["state": "unknown"]) }
        if job["state"] as? String != "working" { jobs[id] = nil }
        return Self.answer(job)
    }

    private func keepGoing(_ id: String) {
        guard #available(iOS 26, *) else { return }
        if !registered {
            registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.taskPrefix + "*", using: nil) { task in
                Task { @MainActor in OnPhone.shared.follow(task) }
            }
        }
        guard registered else { return }
        let request = BGContinuedProcessingTaskRequest(identifier: Self.taskPrefix + id,
                                                       title: "Transcribing on this phone", subtitle: "Your voice stays on your phone.")
        request.strategy = .fail
        do { try BGTaskScheduler.shared.submit(request) } catch { NSLog("MulloOnPhone: no background task (%@)", error.localizedDescription) }
    }

    @available(iOS 26, *)
    private func follow(_ task: BGTask) {
        guard let task = task as? BGContinuedProcessingTask else { task.setTaskCompleted(success: false); return }
        let id = String(task.identifier.dropFirst(Self.taskPrefix.count))
        task.progress.totalUnitCount = 100
        task.expirationHandler = { Task { @MainActor in OnPhone.shared.expired.insert(id) } }
        Task { @MainActor in
            while let job = self.jobs[id], job["state"] as? String == "working", !self.expired.contains(id) {
                task.progress.completedUnitCount = Int64(job["progress"] as? Int ?? 0)
                try? await Task.sleep(for: .seconds(1))
            }
            let cut = self.expired.remove(id) != nil
            task.progress.completedUnitCount = 100
            task.setTaskCompleted(success: !cut && (self.jobs[id] == nil || self.jobs[id]?["state"] as? String == "done"))
        }
    }

    func watchNoteArrived(_ id: String, coming: Bool = false) {
        let inbox = WatchInbox.shared
        let from = coming ? "message" : "file"
        if UIApplication.shared.applicationState == .active { inbox.log("banner_skipped", id, "\(from): Mullo on screen"); return }
        if inbox.isRemembered(id) { inbox.log("banner_skipped", id, "\(from): already saved"); return }
        if !coming, !inbox.isWaiting(id) { inbox.log("banner_skipped", id, "\(from): not waiting"); return }
        let content = UNMutableNotificationContent()
        content.title = "New watch note"
        content.body = isOn && supported ? "Open Mullo to transcribe it." : "Open Mullo to finish it."
        content.userInfo = ["watchNote": id]
        let request = UNNotificationRequest(identifier: "mullo-watch-note-\(id)", content: content, trigger: nil)
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral: break
            default:
                inbox.log("banner_skipped", id, "\(from): notifications not allowed")
                return
            }
            center.getDeliveredNotifications { delivered in
                if delivered.contains(where: { $0.request.identifier == request.identifier }) {
                    inbox.log("banner_skipped", id, "\(from): already shown")
                    return
                }
                center.add(request) { error in
                    if let error {
                        inbox.log("banner_failed", id, "\(from): \((error as NSError).domain) \((error as NSError).code)")
                    } else {
                        inbox.log("banner_posted", id, from)
                    }
                }
            }
        }
    }

    @available(iOS 26, *)
    private static func transcribe(_ url: URL, locale: Locale, progress: @escaping (Int) -> Void = { _ in }) async throws -> [[String: Any]] {
        let started = Date()
        let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let file = try AVAudioFile(forReading: url)
        let seconds = Double(file.length) / file.fileFormat.sampleRate
        let collect = Task { () -> [[String: Any]] in
            var lines: [[String: Any]] = []
            for try await r in transcriber.results {
                let text = String(r.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { continue }
                let start = r.range.start.seconds
                let end = r.range.end.seconds
                if end.isFinite, seconds > 0 { progress(min(99, Int(end / seconds * 100))) }
                lines.append([
                    "speaker": NSNull(), "text": text,
                    "start_ms": start.isFinite ? Int((start * 1000).rounded()) : NSNull(),
                    "end_ms": end.isFinite ? Int((end * 1000).rounded()) : NSNull(),
                ])
            }
            return lines
        }
        if let last = try await analyzer.analyzeSequence(from: file) {
            try await analyzer.finalizeAndFinish(through: last)
        } else {
            await analyzer.cancelAndFinishNow()
        }
        let lines = try await collect.value
        NSLog("MulloOnPhone: transcribed %.0f s of audio in %.0f s, %d lines",
              Double(file.length) / file.fileFormat.sampleRate, Date().timeIntervalSince(started), lines.count)
        return lines
    }
}
