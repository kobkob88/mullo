import ActivityKit
import Foundation

struct RecordingAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        enum Phase: String, Codable, Hashable {
            case recording
            case paused
            case call
        }

        var phase: Phase
        var timerStart: Date
        var elapsed: TimeInterval

        var label: String {
            switch phase {
            case .recording: return "Recording"
            case .paused: return "Paused"
            case .call: return "Paused (call)"
            }
        }

        var pauseTime: Date? { phase == .recording ? nil : timerStart.addingTimeInterval(elapsed) }
    }

    var title: String
}
