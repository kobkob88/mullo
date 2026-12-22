import ActivityKit
import Foundation
import UIKit

@MainActor
final class LiveRecording {
    static let shared = LiveRecording()

    private var activityId: String?

    func started() {
        guard #available(iOS 16.2, *) else { return }
        let state = Self.state(.recording, elapsedMs: 0)
        let attributes = RecordingAttributes(title: "Recording")
        Task {
            await Self.endAll()
            guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
            do {
                let activity = try Activity.request(attributes: attributes, content: .init(state: state, staleDate: nil))
                self.activityId = activity.id
            } catch {
                self.activityId = nil
            }
        }
    }

    func paused(byCall: Bool, elapsedMs: Int) {
        update(Self.state(byCall ? .call : .paused, elapsedMs: elapsedMs))
    }

    func resumed(elapsedMs: Int) {
        update(Self.state(.recording, elapsedMs: elapsedMs))
    }

    func ended() {
        guard #available(iOS 16.2, *) else { return }
        activityId = nil
        Task { await Self.endAll() }
    }

    func endStale() {
        guard #available(iOS 16.2, *) else { return }
        Task { await Self.endAll() }
        NotificationCenter.default.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { _ in
            let done = DispatchSemaphore(value: 0)
            Task.detached { await LiveRecording.endAll(); done.signal() }
            _ = done.wait(timeout: .now() + 1)
        }
    }

    private func update(_ state: RecordingAttributes.ContentState) {
        guard #available(iOS 16.2, *), let id = activityId else { return }
        Task {
            guard let activity = Activity<RecordingAttributes>.activities.first(where: { $0.id == id }) else { return }
            await activity.update(.init(state: state, staleDate: nil))
        }
    }

    private static func state(_ phase: RecordingAttributes.ContentState.Phase, elapsedMs: Int) -> RecordingAttributes.ContentState {
        let elapsed = TimeInterval(max(0, elapsedMs)) / 1000
        return .init(phase: phase, timerStart: Date().addingTimeInterval(-elapsed), elapsed: elapsed)
    }

    @available(iOS 16.2, *)
    nonisolated static func endAll() async {
        for activity in Activity<RecordingAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    #if DEBUG
    func demoIfAsked() {
        guard let phase = UserDefaults.standard.string(forKey: "liveActivityDemo")
            .flatMap(RecordingAttributes.ContentState.Phase.init(rawValue:)) else { return }
        guard #available(iOS 16.2, *) else { return }
        Task {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            let state = Self.state(phase, elapsedMs: 754_000)
            _ = try? Activity.request(attributes: RecordingAttributes(title: "Recording"), content: .init(state: state, staleDate: nil))
        }
    }
    #endif
}
