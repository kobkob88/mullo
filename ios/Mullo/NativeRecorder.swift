import AVFoundation
import Foundation
import UIKit

@MainActor
final class NativeRecorder: NSObject, AVAudioRecorderDelegate {
    static let shared = NativeRecorder()

    private var recorder: AVAudioRecorder?
    private var current = ""
    private var open = false
    private var fileMs = 0
    private var lost = false
    private var interruptedNow = false
    private var pausedByPerson = false
    private var recovering = false
    private var recoverAgain = false
    private var handingOver: Set<String> = []
    private var waitingForPage: [String: Date] = [:]
    private static let pageSaveWindow: TimeInterval = 10 * 60

    private nonisolated static let dir: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        var dir = base.appendingPathComponent("recording", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return dir
    }()

    private nonisolated static func audioURL(_ id: String) -> URL { dir.appendingPathComponent("\(id).aac") }
    private nonisolated static func metaURL(_ id: String) -> URL { dir.appendingPathComponent("\(id).json") }

    private nonisolated static let partsDir: URL = {
        let parts = dir.appendingPathComponent("parts", isDirectory: true)
        try? FileManager.default.createDirectory(at: parts, withIntermediateDirectories: true)
        return parts
    }()

    private nonisolated static func partURL(_ id: String) -> URL { partsDir.appendingPathComponent("\(id).aac") }

    private static let settings: [String: Any] = [
        AVFormatIDKey: kAudioFormatMPEG4AAC,
        AVSampleRateKey: 16_000,
        AVNumberOfChannelsKey: 1,
        AVEncoderBitRateKey: 32_000,
    ]

    var isRecording: Bool { open }

    func start(id: String? = nil, _ done: @escaping (String?) -> Void) {
        AVAudioSession.sharedInstance().requestRecordPermission { ok in
            Task { @MainActor in done(ok ? self.begin(id: id) : "denied") }
        }
    }

    private func begin(id wanted: String?) -> String? {
        stopQuietly()
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
            try session.setActive(true)
            var id = UUID().uuidString
            if let wanted, WatchInbox.safeId(wanted), !FileManager.default.fileExists(atPath: Self.audioURL(wanted).path) { id = wanted }
            let meta: [String: Any] = ["started_at": Int(Date().timeIntervalSince1970 * 1000)]
            if let data = try? JSONSerialization.data(withJSONObject: meta) {
                try? data.write(to: Self.metaURL(id), options: .atomic)
            }
            FileManager.default.createFile(atPath: Self.audioURL(id).path, contents: nil)
            current = id
            fileMs = 0
            guard openPart() else { Self.discard(id); return "The microphone didn't start" }
            open = true
            lost = false
            interruptedNow = false
            pausedByPerson = false
            pauses = []
            pauseSince = nil
            LiveRecording.shared.started()
            NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)),
                                                   name: AVAudioSession.interruptionNotification, object: session)
            NotificationCenter.default.addObserver(self, selector: #selector(servicesReset(_:)),
                                                   name: AVAudioSession.mediaServicesWereResetNotification, object: session)
            NotificationCenter.default.addObserver(self, selector: #selector(cameBack(_:)),
                                                   name: UIApplication.didBecomeActiveNotification, object: nil)
            Task { await self.recoverLeftovers() }
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    private func openPart() -> Bool {
        let url = Self.partURL(current)
        Self.joinPart(current)
        try? FileManager.default.removeItem(at: url)
        guard let r = try? AVAudioRecorder(url: url, settings: Self.settings) else { return false }
        r.delegate = self
        r.isMeteringEnabled = true
        guard r.record() else { try? FileManager.default.removeItem(at: url); return false }
        recorder = r
        return true
    }

    private func closePart(stopRecorder: Bool = true) {
        let r = recorder
        recorder = nil
        let fallbackMs = Int((r?.currentTime ?? 0) * 1000)
        if stopRecorder { r?.stop() }
        fileMs += Self.joinPart(current) ?? fallbackMs
    }

    @discardableResult
    private nonisolated static func joinPart(_ id: String) -> Int? {
        let part = partURL(id)
        guard let data = try? Data(contentsOf: part) else { return 0 }
        let scan = ADTS.scan(data)
        let keep = scan.map { data.prefix($0.completeBytes) } ?? data
        if !keep.isEmpty {
            let note = audioURL(id)
            if !FileManager.default.fileExists(atPath: note.path) {
                FileManager.default.createFile(atPath: note.path, contents: nil)
            }
            guard let handle = try? FileHandle(forWritingTo: note) else { return scan?.durationMs ?? 0 }
            do {
                try handle.seekToEnd()
                try handle.write(contentsOf: keep)
                try handle.close()
            } catch {
                try? handle.close()
                return scan?.durationMs ?? 0
            }
        }
        try? FileManager.default.removeItem(at: part)
        return scan?.durationMs
    }

    func poll() -> [String: Any] {
        guard open else { return ["level": 0, "state": "stopped"] }
        if lost { return ["level": 0, "state": "lost"] }
        guard let r = recorder, r.isRecording else { return ["level": 0, "state": "paused"] }
        r.updateMeters()
        let db = r.averagePower(forChannel: 0)
        let level = max(0, min(1, (db + 50) / 50))
        return ["level": level, "state": "recording"]
    }

    func pause() {
        guard open else { return }
        pausedByPerson = true
        if recorder != nil { closePart() }
        openPause("person")
        LiveRecording.shared.paused(byCall: false, elapsedMs: fileMs)
    }

    func resume() {
        guard open else { return }
        pausedByPerson = false
        guard !lost, recorder == nil else { return }
        if (try? AVAudioSession.sharedInstance().setActive(true)) != nil, openPart() {
            closePause()
            LiveRecording.shared.resumed(elapsedMs: fileMs)
        } else {
            lost = true
        }
    }

    private var pauses: [[String: Any]] = []
    private var pauseSince: Date?
    private var pauseAtMs = 0
    private var pauseReason = "person"

    private func openPause(_ reason: String) {
        guard open, pauseSince == nil else { return }
        pauseAtMs = fileMs
        pauseSince = Date()
        pauseReason = reason
    }

    private func closePause() {
        guard let since = pauseSince else { return }
        let length = Int(Date().timeIntervalSince(since) * 1000)
        if length > 0 { pauses.append(["at_ms": pauseAtMs, "length_ms": length, "reason": pauseReason]) }
        pauseSince = nil
    }

    func stop(upload: Bool = false, keep: Bool = false) async -> [String: Any] {
        guard open else { return [:] }
        let id = current
        closePart()
        let durationMs = fileMs
        closePause()
        let paused = pauses
        finish()
        handingOver.insert(id)
        defer {
            handingOver.remove(id)
            if !keep { Self.discard(id) }
        }
        var out: [String: Any] = ["id": id, "duration_ms": durationMs, "pauses": paused]
        if let m4a = await Self.repackage(Self.audioURL(id)), let data = try? Data(contentsOf: m4a) {
            defer { try? FileManager.default.removeItem(at: m4a) }
            out["audio"] = data.base64EncodedString()
            out["mime"] = "audio/mp4"
            if upload, let sent = await Self.sendNow(data, file: m4a, mime: "audio/mp4", durationMs: durationMs, pauses: paused) { out["upload"] = sent }
        } else {
            let raw = Self.audioURL(id)
            let data = (try? Data(contentsOf: raw)) ?? Data()
            out["audio"] = data.base64EncodedString()
            out["mime"] = "audio/aac"
            if upload, !data.isEmpty, let sent = await Self.sendNow(data, file: raw, mime: "audio/aac", durationMs: durationMs, pauses: paused) { out["upload"] = sent }
        }
        if keep { keepForPage(id, durationMs: durationMs, pauses: paused, upload: out["upload"] as? String) }
        return out
    }

    private func keepForPage(_ id: String, durationMs: Int, pauses: [[String: Any]], upload: String?) {
        var meta = Self.readMeta(id)
        meta["stopped_at"] = Int(Date().timeIntervalSince1970 * 1000)
        meta["duration_ms"] = durationMs
        if !pauses.isEmpty { meta["pauses"] = pauses }
        if let upload, let data = upload.data(using: .utf8),
           let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            meta["upload"] = parsed
            if let uploadId = parsed["id"] as? String { meta["upload_id"] = uploadId }
        }
        if let data = try? JSONSerialization.data(withJSONObject: meta) {
            try? data.write(to: Self.metaURL(id), options: .atomic)
        }
        waitingForPage[id] = Date()
    }

    func saved(_ id: String) {
        guard WatchInbox.safeId(id), !(id == current && open), !handingOver.contains(id) else { return }
        waitingForPage[id] = nil
        Self.discard(id)
    }

    nonisolated static func holdsUpload(_ uploadId: String) -> Bool {
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == "json" {
            guard let data = try? Data(contentsOf: file),
                  let meta = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
            if meta["upload_id"] as? String == uploadId { return true }
        }
        return false
    }

    private nonisolated static func readMeta(_ id: String) -> [String: Any] {
        guard let data = try? Data(contentsOf: metaURL(id)),
              let meta = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return [:] }
        return meta
    }

    private nonisolated static func sendNow(_ data: Data, file: URL, mime: String, durationMs: Int, pauses: [[String: Any]]) async -> String? {
        let pausesJSON = (try? JSONSerialization.data(withJSONObject: pauses)) ?? Data("[]".utf8)
        return await Task.detached(priority: .userInitiated) {
            let list = ((try? JSONSerialization.jsonObject(with: pausesJSON)) as? [[String: Any]]) ?? []
            return Uploads.shared.startAtStop(audio: data, file: file, mime: mime, durationMs: durationMs, pauses: list)
        }.value
    }

    func recoverLeftovers() async {
        if recovering { recoverAgain = true; return }
        recovering = true
        defer { recovering = false }
        repeat {
            recoverAgain = false
            let parts = (try? FileManager.default.contentsOfDirectory(at: Self.partsDir, includingPropertiesForKeys: nil)) ?? []
            for part in parts where part.pathExtension == "aac" {
                let id = part.deletingPathExtension().lastPathComponent
                if (id == current && open) || handingOver.contains(id) { continue }
                Self.joinPart(id)
            }
            let files = (try? FileManager.default.contentsOfDirectory(at: Self.dir, includingPropertiesForKeys: nil)) ?? []
            for file in files where file.pathExtension == "aac" {
                let id = file.deletingPathExtension().lastPathComponent
                if (id == current && open) || handingOver.contains(id) { continue }
                if let handed = waitingForPage[id], Date().timeIntervalSince(handed) < Self.pageSaveWindow { continue }
                await recover(id)
            }
        } while recoverAgain
    }

    private func recover(_ id: String) async {
        let audio = Self.audioURL(id)
        guard WatchInbox.safeId(id) else { Self.discard(id); return }
        guard let m4a = await Self.repackage(audio) else {
            let size = (try? audio.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            if size < 4_096 { Self.discard(id) }
            return
        }
        var meta: [String: Any] = ["from": "phone"]
        let saved = Self.readMeta(id)
        if let started = saved["started_at"] as? NSNumber { meta["started_at"] = started }
        if let pauses = WatchInbox.pauses(saved["pauses"]) { meta["pauses"] = pauses }
        if let upload = saved["upload"] as? [String: Any] { meta["upload"] = upload }
        if let uploadId = saved["upload_id"] as? String { meta["upload_id"] = uploadId }
        if let duration = (saved["duration_ms"] as? NSNumber)?.intValue, duration > 0 {
            meta["duration_ms"] = duration
        } else if let duration = try? await AVURLAsset(url: m4a).load(.duration), duration.seconds.isFinite {
            meta["duration_ms"] = Int(duration.seconds * 1000)
        }
        if WatchInbox.shared.adopt(id: id, audio: m4a, meta: meta) {
            waitingForPage[id] = nil
            Self.discard(id)
        } else {
            try? FileManager.default.removeItem(at: m4a)
        }
    }

    nonisolated static func repackage(_ src: URL) async -> URL? {
        let dst = src.deletingPathExtension().appendingPathExtension("m4a")
        try? FileManager.default.removeItem(at: dst)
        guard let session = AVAssetExportSession(asset: AVURLAsset(url: src), presetName: AVAssetExportPresetPassthrough) else {
            return nil
        }
        if #available(iOS 18, *) {
            do { try await session.export(to: dst, as: .m4a) } catch { return nil }
            return dst
        }
        session.outputURL = dst
        session.outputFileType = .m4a
        await session.export()
        return session.status == .completed ? dst : nil
    }

    private static func discard(_ id: String) {
        try? FileManager.default.removeItem(at: audioURL(id))
        try? FileManager.default.removeItem(at: metaURL(id))
        try? FileManager.default.removeItem(at: partURL(id))
    }

    private func stopQuietly() {
        guard open else { return }
        closePart()
        finish()
    }

    private func finish() {
        NotificationCenter.default.removeObserver(self, name: AVAudioSession.interruptionNotification, object: nil)
        NotificationCenter.default.removeObserver(self, name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        NotificationCenter.default.removeObserver(self, name: UIApplication.didBecomeActiveNotification, object: nil)
        stopTrying()
        releaseCallHold()
        recorder = nil
        open = false
        LiveRecording.shared.ended()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    @objc private nonisolated func interrupted(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        let options = (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init)
        Task { @MainActor in
            guard self.open, !self.lost else { return }
            self.interruptedNow = type == .began
            if type == .began {
                if self.recorder != nil { self.closePart() }
                if !self.pausedByPerson { self.openPause("call"); LiveRecording.shared.paused(byCall: true, elapsedMs: self.fileMs) }
                if !self.pausedByPerson { self.holdForCall(); self.keepTrying(firstWait: 3) }
                return
            }
            if self.pausedByPerson { return }
            if self.recorder != nil { self.closePart() }
            if self.goOnAfterCall() { return }
            self.keepTrying(firstWait: 0, thenLost: true)
        }
    }

    private var tryTask: Task<Void, Never>?
    private static let tryGaps: [UInt64] = [1, 2, 3, 5, 10, 15, 20, 30, 30, 60, 60, 60]

    private var pausedForCall: Bool { open && !lost && !pausedByPerson && recorder == nil && pauseSince != nil && pauseReason == "call" }

    private func goOnAfterCall() -> Bool {
        guard pausedForCall else { return false }
        guard (try? AVAudioSession.sharedInstance().setActive(true)) != nil, openPart() else { return false }
        stopTrying()
        releaseCallHold()
        interruptedNow = false
        closePause()
        LiveRecording.shared.resumed(elapsedMs: fileMs)
        return true
    }

    private func keepTrying(firstWait: UInt64, thenLost: Bool = false) {
        tryTask?.cancel()
        tryTask = Task { @MainActor [weak self] in
            if firstWait > 0 { try? await Task.sleep(nanoseconds: firstWait * 1_000_000_000) }
            for gap in Self.tryGaps {
                try? await Task.sleep(nanoseconds: gap * 1_000_000_000)
                guard let self, !Task.isCancelled, self.pausedForCall else { return }
                if self.goOnAfterCall() { return }
            }
            guard let self, !Task.isCancelled, thenLost, self.pausedForCall else { return }
            self.lost = true
        }
    }

    private func stopTrying() {
        tryTask?.cancel()
        tryTask = nil
    }

    private var callHold: UIBackgroundTaskIdentifier = .invalid

    private func holdForCall() {
        guard callHold == .invalid else { return }
        callHold = UIApplication.shared.beginBackgroundTask(withName: "call-pause") { [weak self] in
            MainActor.assumeIsolated { self?.releaseCallHold() }
        }
    }

    private func releaseCallHold() {
        guard callHold != .invalid else { return }
        UIApplication.shared.endBackgroundTask(callHold)
        callHold = .invalid
    }

    @objc private nonisolated func cameBack(_ note: Notification) {
        Task { @MainActor in _ = self.goOnAfterCall() }
    }

    @objc private nonisolated func servicesReset(_ note: Notification) {
        Task { @MainActor in
            guard self.open else { return }
            if self.recorder != nil { self.closePart(stopRecorder: false) }
            if !self.pausedByPerson { self.openPause("call"); LiveRecording.shared.paused(byCall: true, elapsedMs: self.fileMs) }
            self.lost = true
        }
    }

    nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        let ended = ObjectIdentifier(recorder)
        Task { @MainActor in self.recorderEnded(ended, lostNow: false) }
    }

    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
        let ended = ObjectIdentifier(recorder)
        Task { @MainActor in self.recorderEnded(ended, lostNow: true) }
    }

    private func recorderEnded(_ ended: ObjectIdentifier, lostNow: Bool) {
        guard open else { return }
        guard let r = recorder, ObjectIdentifier(r) == ended else { return }
        closePart(stopRecorder: false)
        if !pausedByPerson { openPause("call"); LiveRecording.shared.paused(byCall: true, elapsedMs: fileMs) }
        if lostNow { lost = true; return }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            if self.open, !self.interruptedNow, !self.pausedByPerson, self.recorder == nil { self.lost = true }
        }
    }
}
