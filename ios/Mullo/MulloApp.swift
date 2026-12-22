import SwiftUI

@main
struct MulloApp: App {
    @UIApplicationDelegateAdaptor(MulloAppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase

    init() {
        SessionKeychain.shared.start()
        Uploads.shared.start()
        WatchInbox.shared.start()
        Reminders.shared.start()
        Push.shared.start()
        Task { @MainActor in Store.shared.start() }
        Task { @MainActor in await NativeRecorder.shared.recoverLeftovers() }
        Task { @MainActor in
            LiveRecording.shared.endStale()
            #if DEBUG
            LiveRecording.shared.demoIfAsked()
            #endif
        }
    }

    var body: some Scene {
        WindowGroup {
            MulloWebView()
                .ignoresSafeArea()
                .background(Color(red: 0x10 / 255, green: 0x14 / 255, blue: 0x18 / 255))
                .onOpenURL { _ in }
                .onContinueUserActivity("app.mullo.note") { activity in
                    Push.shared.open(note: activity.userInfo?["note"] as? String ?? "")
                }
        }
        .onChange(of: scenePhase) { phase in
            if phase == .active { WatchInbox.shared.clearBanners(); Task { await WatchBackground.shared.catchUp() } }
        }
    }
}
