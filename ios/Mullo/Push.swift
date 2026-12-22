import UIKit
import UserNotifications

final class Push {
    static let shared = Push()

    private static let tokenKey = "pushToken"
    private let store = UserDefaults.standard

    var onToken: (@MainActor () -> Void)?
    var noteWaiting: String?
    var onOpen: (@MainActor () -> Void)?

    static var environment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    func start() {
        Task { await ask() }
    }

    private static func allowed(_ status: UNAuthorizationStatus) -> Bool {
        status == .authorized || status == .provisional || status == .ephemeral
    }

    func info() async -> String {
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        let body: [String: Any] = ["platform": "ios", "token": store.string(forKey: Self.tokenKey) ?? "",
                                   "env": Self.environment, "allowed": Self.allowed(status)]
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return "{}" }
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    @discardableResult
    func ask() async -> String {
        let center = UNUserNotificationCenter.current()
        if await center.notificationSettings().authorizationStatus == .notDetermined {
            _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
        }
        if Self.allowed(await center.notificationSettings().authorizationStatus) {
            await MainActor.run { UIApplication.shared.registerForRemoteNotifications() }
        }
        return await info()
    }

    func gotToken(_ data: Data) {
        let hex = data.map { String(format: "%02x", $0) }.joined()
        guard hex != store.string(forKey: Self.tokenKey) else { return }
        store.set(hex, forKey: Self.tokenKey)
        Task { @MainActor in self.onToken?() }
    }

    static func isNoteReady(_ info: [AnyHashable: Any]) -> Bool { info["kind"] as? String == "note_ready" }

    func tapped(_ info: [AnyHashable: Any]) {
        open(note: info["note"] as? String ?? "")
    }

    func open(note id: String) {
        guard id.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil else { return }
        Task { @MainActor in
            self.noteWaiting = id
            self.onOpen?()
        }
    }
}

extension MulloAppDelegate {
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Push.shared.gotToken(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    }

    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        SessionKeychain.shared.start()
    }

    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
                     fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        if userInfo["kind"] as? String == "account_changed" {
            guard application.applicationState == .background else { return completionHandler(.noData) }
            let tasks = AccountChanged.ids(userInfo["tasks"]), notes = AccountChanged.ids(userInfo["notes"])
            Task { @MainActor in
                var answered = false
                func answer(_ result: UIBackgroundFetchResult) {
                    if answered { return }
                    answered = true
                    completionHandler(result)
                }
                let clock = Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 25_000_000_000)
                    if !Task.isCancelled { answer(.failed) }
                }
                let read = await AccountChanged.pushed(tasks: tasks, notes: notes)
                clock.cancel()
                answer(read ? .newData : .noData)
            }
            return
        }
        guard (userInfo["kind"] as? String)?.hasPrefix("watch_") == true else { return completionHandler(.noData) }
        Task {
            await WatchBackground.shared.pushed(userInfo)
            completionHandler(.newData)
        }
    }
}
