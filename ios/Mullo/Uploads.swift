import Foundation
import UIKit

final class Uploads: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    static let shared = Uploads()

    private static let identifier = "app.mullo.upload"
    private static let endpoint = URL(string: "https://\(mulloHost)/api/transcribe/jobs")!
    private static let passedHeaders = ["Authorization", "X-Mullo-Own-Key", "X-Mullo-Own-Stt-Key"]
    private static let maxAudioBytes = 48 * 1024 * 1024
    private static let keepFor: TimeInterval = 2 * 24 * 3600
    private static let giveUpAfter: TimeInterval = 3600

    var finishEvents: (() -> Void)?

    private let lock = NSLock()
    private var states: [String: [String: Any]] = [:]
    private var answers: [String: Data] = [:]
    private var session: URLSession?

    private var direct: URLSession?
    private var directIds = Set<String>()
    private var movedIds = Set<String>()
    private var held: [String: UIBackgroundTaskIdentifier] = [:]

    private let dir: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("uploads", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()
    private var stateURL: URL { dir.appendingPathComponent("state.json") }
    private func audioURL(_ id: String) -> URL { dir.appendingPathComponent("\(id).audio") }
    private func bodyURL(_ id: String) -> URL { dir.appendingPathComponent("\(id).body") }

    static func safeId(_ id: String) -> Bool {
        !id.isEmpty && id.count <= 64 && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
    }

    func start() {
        lock.lock()
        if session != nil { lock.unlock(); return }
        if let data = try? Data(contentsOf: stateURL),
           let saved = (try? JSONSerialization.jsonObject(with: data)) as? [String: [String: Any]] {
            states = saved
        }
        let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
        config.timeoutIntervalForResource = Self.giveUpAfter
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        let made = URLSession(configuration: config, delegate: self, delegateQueue: queue)
        session = made
        let now = URLSessionConfiguration.default
        now.timeoutIntervalForRequest = 20
        now.timeoutIntervalForResource = 25
        direct = URLSession(configuration: now, delegate: self, delegateQueue: queue)
        lock.unlock()
        prune()
        DispatchQueue.global().asyncAfter(deadline: .now() + 5) { [weak self] in self?.markLost(made) }
    }

    private func markLost(_ made: URLSession) {
        made.getAllTasks { [weak self] tasks in
            guard let self else { return }
            let live = Set(tasks.compactMap { $0.taskDescription })
            self.lock.lock()
            for (id, st) in self.states where (st["state"] as? String) == "sending" && !live.contains(id) && !self.directIds.contains(id) {
                self.states[id] = ["state": "failed", "error": "lost", "at": Date().timeIntervalSince1970]
                try? FileManager.default.removeItem(at: self.bodyURL(id))
            }
            self.saveLocked()
            self.lock.unlock()
        }
    }

    func put(id: String, base64: String, first: Bool) -> Bool {
        guard Self.safeId(id), let bytes = Data(base64Encoded: base64) else { return false }
        let url = audioURL(id)
        if first { try? FileManager.default.removeItem(at: url) }
        if !FileManager.default.fileExists(atPath: url.path) {
            guard FileManager.default.createFile(atPath: url.path, contents: nil) else { return false }
        }
        guard let handle = try? FileHandle(forWritingTo: url) else { return false }
        defer { try? handle.close() }
        guard let size = try? handle.seekToEnd(), Int(size) + bytes.count <= Self.maxAudioBytes else { return false }
        return (try? handle.write(contentsOf: bytes)) != nil
    }

    func startUpload(id: String, json: String) -> String {
        guard Self.safeId(id), session != nil else { return Self.answer(["state": "unknown"]) }
        guard let data = json.data(using: .utf8),
              let ask = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let options = ask["options"] as? [String: Any],
              let audio = try? Data(contentsOf: audioURL(id)), !audio.isEmpty,
              begin(id: id, options: options, mime: ask["mime"] as? String, headers: ask["headers"] as? [String: Any] ?? [:], audio: audio) else {
            forget(id: id)
            return Self.answer(["state": "unknown"])
        }
        try? FileManager.default.removeItem(at: audioURL(id))
        return Self.answer(["state": "sending"])
    }

    private var prefs: [String: Any]?

    func setPrefs(_ json: String) {
        let parsed = json.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        lock.lock()
        prefs = parsed
        lock.unlock()
    }

    private static let tokenMargin: TimeInterval = 20

    func startAtStop(audio: Data, file: URL, mime: String, durationMs: Int, pauses: [[String: Any]]) -> String? {
        lock.lock()
        let p = prefs
        lock.unlock()
        guard session != nil, let p, let options = p["options"] as? [String: Any], !audio.isEmpty else { return nil }
        let expires = (p["expires_at"] as? NSNumber)?.doubleValue ?? 0
        guard expires - Self.tokenMargin > Date().timeIntervalSince1970 else { return nil }
        if let most = (p["max_ms"] as? NSNumber)?.intValue, most > 0, durationMs > most { return nil }

        var check: Any = NSNull()
        var speech: Any = NSNull()
        if durationMs <= 0 || durationMs <= Silence.checkUpToMs {
            var c = Silence.check(file)
            guard c["checked"] as? Bool == true, c["speech"] as? Bool == true,
                  (c["speechMs"] as? Int ?? 0) >= Silence.clearSpeechMs else { return nil }
            let ranges = c.removeValue(forKey: "ranges") ?? [[Int]]()
            if let audioMs = c["audioMs"] as? Int, audioMs > 0 { speech = ["ranges": ranges, "duration_ms": audioMs] }
            check = c
        }

        var form = options
        form["duration_ms"] = durationMs > 0 ? durationMs : NSNull()
        form["mime"] = mime
        form["speech"] = speech
        if var then = form["then"] as? [String: Any] {
            then["today"] = Self.localDate()
            if !pauses.isEmpty { then["pauses"] = pauses }
            form["then"] = then
        }
        let id = "s" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        guard begin(id: id, options: form, mime: mime, headers: p["headers"] as? [String: Any] ?? [:], audio: audio) else { return nil }
        let out: [String: Any] = ["id": id, "ref": p["ref"] as? String ?? NSNull(), "check": check, "speech": speech]
        guard let data = try? JSONSerialization.data(withJSONObject: out) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func startWatchNote(options: [String: Any], token: String, audio: Data) -> String? {
        guard !audio.isEmpty, audio.count <= Self.maxAudioBytes else { return nil }
        let id = "w" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        return begin(id: id, options: options, mime: "audio/mp4", headers: ["Authorization": "Bearer \(token)"], audio: audio, now: true) ? id : nil
    }

    static func localDate() -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .current
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: Date())
    }

    private func begin(id: String, options: [String: Any], mime: String?, headers: [String: Any], audio: Data, now: Bool = false) -> Bool {
        guard let session, let optionsJSON = try? JSONSerialization.data(withJSONObject: options) else { return false }
        let boundary = "MulloForm\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
        var body = Data()
        func line(_ s: String) { body.append(Data(s.utf8)) }
        line("--\(boundary)\r\nContent-Disposition: form-data; name=\"options\"\r\n\r\n")
        body.append(optionsJSON)
        line("\r\n--\(boundary)\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"audio\"\r\n")
        line("Content-Type: \(Self.cleanMime(mime))\r\n\r\n")
        body.append(audio)
        line("\r\n--\(boundary)--\r\n")
        do {
            try body.write(to: bodyURL(id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            try? FileManager.default.removeItem(at: bodyURL(id))
            return false
        }

        var request = URLRequest(url: Self.endpoint)
        request.httpMethod = "POST"
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        for name in Self.passedHeaders {
            if let value = headers[name] as? String, !value.isEmpty, !value.contains("\r"), !value.contains("\n") {
                request.setValue(value, forHTTPHeaderField: name)
            }
        }
        lock.lock()
        states[id] = ["state": "sending", "at": Date().timeIntervalSince1970]
        saveLocked()
        lock.unlock()
        if now, let direct {
            startDirect(id: id, request: request, on: direct)
        } else {
            let task = session.uploadTask(with: request, fromFile: bodyURL(id))
            task.taskDescription = id
            task.resume()
        }
        return true
    }

    private func startDirect(id: String, request: URLRequest, on direct: URLSession) {
        let task = direct.uploadTask(with: request, fromFile: bodyURL(id))
        task.taskDescription = id
        lock.lock()
        directIds.insert(id)
        lock.unlock()
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            var mine = UIBackgroundTaskIdentifier.invalid
            mine = UIApplication.shared.beginBackgroundTask(withName: "watch-upload") { [weak self] in
                self?.moveToBackground(id: id, request: request)
                task.cancel()
                self?.lock.lock()
                self?.held[id] = nil
                self?.lock.unlock()
                UIApplication.shared.endBackgroundTask(mine)
            }
            self.lock.lock()
            self.held[id] = mine
            self.lock.unlock()
            task.resume()
        }
    }

    private func moveToBackground(id: String, request: URLRequest) {
        lock.lock()
        guard directIds.remove(id) != nil, let session, (states[id]?["state"] as? String) == "sending" else { lock.unlock(); return }
        movedIds.insert(id)
        answers[id] = nil
        lock.unlock()
        guard FileManager.default.fileExists(atPath: bodyURL(id).path) else { return }
        let task = session.uploadTask(with: request, fromFile: bodyURL(id))
        task.taskDescription = id
        task.resume()
    }

    private func endHeld(_ id: String) {
        lock.lock()
        let mine = held.removeValue(forKey: id)
        lock.unlock()
        guard let mine, mine != .invalid else { return }
        DispatchQueue.main.async { UIApplication.shared.endBackgroundTask(mine) }
    }

    func result(id: String) -> String {
        lock.lock()
        defer { lock.unlock() }
        return Self.answer(states[id] ?? ["state": "unknown"])
    }

    func list() -> String {
        lock.lock()
        let all = states.map { id, st in st.merging(["id": id]) { _, new in new } }
        lock.unlock()
        guard let data = try? JSONSerialization.data(withJSONObject: all) else { return "[]" }
        return String(data: data, encoding: .utf8) ?? "[]"
    }

    let holds: @Sendable (String) -> Bool = { id in NativeRecorder.holdsUpload(id) || WatchInbox.shared.mentionsUpload(id) }

    func forget(id: String) {
        guard Self.safeId(id) else { return }
        lock.lock()
        let wasSending = (states[id]?["state"] as? String) == "sending"
        lock.unlock()
        if !wasSending, holds(id) { return }
        lock.lock()
        states[id] = nil
        saveLocked()
        lock.unlock()
        try? FileManager.default.removeItem(at: audioURL(id))
        try? FileManager.default.removeItem(at: bodyURL(id))
        if wasSending {
            session?.getAllTasks { tasks in tasks.filter { $0.taskDescription == id }.forEach { $0.cancel() } }
            direct?.getAllTasks { tasks in tasks.filter { $0.taskDescription == id }.forEach { $0.cancel() } }
        }
    }

    func cancel(id: String) {
        guard Self.safeId(id), let session else { return }
        direct?.getAllTasks { tasks in tasks.filter { $0.taskDescription == id }.forEach { $0.cancel() } }
        lock.lock()
        let wasDirect = directIds.contains(id)
        lock.unlock()
        if wasDirect { return }
        session.getAllTasks { [weak self] tasks in
            guard let self else { return }
            let mine = tasks.filter { $0.taskDescription == id }
            mine.forEach { $0.cancel() }
            if mine.isEmpty {
                self.lock.lock()
                if (self.states[id]?["state"] as? String) == "sending" {
                    self.states[id] = ["state": "failed", "error": "cancelled", "at": Date().timeIntervalSince1970]
                    self.saveLocked()
                }
                self.lock.unlock()
                try? FileManager.default.removeItem(at: self.bodyURL(id))
            }
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let id = dataTask.taskDescription else { return }
        lock.lock()
        var got = answers[id] ?? Data()
        if got.count < 64 * 1024 { got.append(data) }
        answers[id] = got
        lock.unlock()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let id = task.taskDescription, Self.safeId(id) else { return }
        if session === direct {
            lock.lock()
            if movedIds.remove(id) != nil { lock.unlock(); return }
            lock.unlock()
            let e = error as NSError?
            if error != nil, e?.code != NSURLErrorCancelled, let request = task.originalRequest {
                moveToBackground(id: id, request: request)
                endHeld(id)
                return
            }
            lock.lock()
            directIds.remove(id)
            lock.unlock()
        }
        defer { if session === direct { endHeld(id) } }
        lock.lock()
        let data = answers.removeValue(forKey: id) ?? Data()
        if states[id] != nil {
            var st: [String: Any] = ["at": Date().timeIntervalSince1970]
            if error == nil, let http = task.response as? HTTPURLResponse {
                st["state"] = "done"
                st["status"] = http.statusCode
                st["body"] = String(data: data, encoding: .utf8) ?? ""
            } else {
                let e = error as NSError?
                st["state"] = "failed"
                st["error"] = e?.code == NSURLErrorCancelled ? "cancelled" : e?.code == NSURLErrorTimedOut ? "timeout" : "network"
            }
            states[id] = st
            saveLocked()
        }
        lock.unlock()
        try? FileManager.default.removeItem(at: bodyURL(id))
        let started = error == nil && (task.response as? HTTPURLResponse)?.statusCode == 202
        if id.hasPrefix("w"), !started { WatchBackground.shared.uploadFailed(id) }
        if id.hasPrefix("w"), started,
           let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let job = o["job"] as? String {
            WatchBackground.shared.uploadStarted(id, job: job)
        }
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async { [weak self] in
            let done = self?.finishEvents
            self?.finishEvents = nil
            done?()
        }
    }

    private func saveLocked() {
        guard let data = try? JSONSerialization.data(withJSONObject: states) else { return }
        try? data.write(to: stateURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private func prune() {
        let now = Date().timeIntervalSince1970
        lock.lock()
        for (id, st) in states where (st["state"] as? String) != "sending" && now - ((st["at"] as? Double) ?? 0) > Self.keepFor {
            states[id] = nil
        }
        let known = Set(states.keys)
        saveLocked()
        lock.unlock()
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        for file in files where file.lastPathComponent != "state.json" {
            let id = file.deletingPathExtension().lastPathComponent
            let changed = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
            if !known.contains(id) && Date().timeIntervalSince(changed) > 24 * 3600 { try? FileManager.default.removeItem(at: file) }
        }
    }

    private static func cleanMime(_ mime: String?) -> String {
        let m = (mime ?? "").trimmingCharacters(in: .whitespaces)
        let ok = !m.isEmpty && m.count <= 80 && m.hasPrefix("audio/")
            && m.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "/+.;=- ".contains($0)) }
        return ok ? m : "audio/mp4"
    }

    private static func answer(_ fields: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: fields) else { return "{}" }
        return String(data: data, encoding: .utf8) ?? "{}"
    }
}

final class MulloAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        Uploads.shared.finishEvents = completionHandler
        Uploads.shared.start()
    }
}
