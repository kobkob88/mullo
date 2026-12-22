import Foundation
import Security
import UIKit

final class SessionKeychain: @unchecked Sendable {
    static let shared = SessionKeychain()

    static let supabaseURL = "https://YOUR-PROJECT.supabase.co"
    static let publishableKey = "sb_publishable_YOUR-KEY"

    private static let service = "app.mullo.session"
    private static let account = "session"
    private static let installedKey = "sessionKeychainInstalled"
    private static let maxBytes = 16_000

    var onChange: (@MainActor (String) -> Void)?

    private let lock = NSLock()
    private let renewal = Renewal()

    @MainActor
    func start() {
        guard UIApplication.shared.isProtectedDataAvailable else { return }
        let defaults = UserDefaults.standard
        guard !defaults.bool(forKey: Self.installedKey) else { return }
        delete()
        defaults.set(true, forKey: Self.installedKey)
    }

    func load() -> String {
        lock.lock(); defer { lock.unlock() }
        return read() ?? ""
    }

    func save(_ json: String, notify: Bool = false) {
        guard json.utf8.count <= Self.maxBytes, Self.parse(json) != nil else { return }
        lock.lock()
        write(json)
        lock.unlock()
        if notify { Task { @MainActor in self.onChange?(json) } }
    }

    func clear() {
        lock.lock()
        delete()
        lock.unlock()
    }

    var signedIn: Bool { !load().isEmpty }

    var userId: String? { (Self.parse(load())?["user"] as? [String: Any])?["id"] as? String }

    static func parse(_ json: String) -> [String: Any]? {
        guard let data = json.data(using: .utf8),
              let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              o["access_token"] is String, o["refresh_token"] is String,
              (o["user"] as? [String: Any])?["id"] is String else { return nil }
        return o
    }

    func accessToken(minSeconds: TimeInterval = 60) async -> String? {
        for _ in 0..<2 {
            guard let token = await renewal.run({ await self.renewIfNeeded(minSeconds: minSeconds) }) else { return nil }
            let expires = (Self.parse(load())?["expires_at"] as? NSNumber)?.doubleValue ?? 0
            if expires - minSeconds > Date().timeIntervalSince1970 { return token }
        }
        return nil
    }

    private func renewIfNeeded(minSeconds: TimeInterval) async -> String? {
        let json = load()
        guard let session = Self.parse(json) else { return nil }
        let now = Date().timeIntervalSince1970
        let expires = (session["expires_at"] as? NSNumber)?.doubleValue ?? 0
        if expires - minSeconds > now { return session["access_token"] as? String }
        guard let refresh = session["refresh_token"] as? String,
              let userId = (session["user"] as? [String: Any])?["id"] as? String else { return nil }
        var req = URLRequest(url: URL(string: "\(Self.supabaseURL)/auth/v1/token?grant_type=refresh_token")!)
        req.httpMethod = "POST"
        req.timeoutInterval = 20
        req.setValue(Self.publishableKey, forHTTPHeaderField: "apikey")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["refresh_token": refresh])
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status),
              let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let access = body["access_token"] as? String, !access.isEmpty,
              let nextRefresh = body["refresh_token"] as? String, !nextRefresh.isEmpty,
              (body["user"] as? [String: Any])?["id"] as? String == userId else { return nil }
        let expiresAt = (body["expires_at"] as? NSNumber)?.doubleValue
            ?? now + ((body["expires_in"] as? NSNumber)?.doubleValue ?? 3600)
        let next: [String: Any] = ["access_token": access, "refresh_token": nextRefresh,
                                   "expires_at": Int(expiresAt), "user": session["user"] ?? [:]]
        guard let out = try? JSONSerialization.data(withJSONObject: next), let text = String(data: out, encoding: .utf8) else { return nil }
        lock.lock()
        let still = read()
        if still == json { write(text) }
        lock.unlock()
        guard still == json else { return nil }
        Task { @MainActor in self.onChange?(text) }
        return access
    }

    private func query() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Self.service,
         kSecAttrAccount as String: Self.account]
    }

    private func read() -> String? {
        var q = query()
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func write(_ json: String) {
        let data = Data(json.utf8)
        let attrs: [String: Any] = [kSecValueData as String: data,
                                    kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        if SecItemUpdate(query() as CFDictionary, attrs as CFDictionary) == errSecItemNotFound {
            var add = query()
            add.merge(attrs) { _, new in new }
            SecItemAdd(add as CFDictionary, nil)
        }
    }

    private func delete() {
        SecItemDelete(query() as CFDictionary)
    }
}

private actor Renewal {
    private var running: Task<String?, Never>?

    func run(_ work: @escaping @Sendable () async -> String?) async -> String? {
        if let running { return await running.value }
        let task = Task { await work() }
        running = task
        let value = await task.value
        running = nil
        return value
    }
}
