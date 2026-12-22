import ActivityKit
import SwiftUI
import WidgetKit

@main
struct MulloLiveBundle: WidgetBundle {
    var body: some Widget {
        RecordingLiveActivity()
    }
}

private enum Ink {
    static let rec = Color(red: 0xFF / 255, green: 0x4D / 255, blue: 0x5E / 255)
    static let pink = Color(red: 0xF4 / 255, green: 0xA3 / 255, blue: 0xB6 / 255)
    static let plum = Color(red: 0x9E / 255, green: 0x36 / 255, blue: 0x59 / 255)
    static let deep = Color(red: 0x3A / 255, green: 0x14 / 255, blue: 0x24 / 255)
}

private let openMullo = URL(string: "mullo://open")!

struct RecordingLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RecordingAttributes.self) { context in
            LockScreenView(state: context.state)
                .activityBackgroundTint(Ink.deep.opacity(0.92))
                .activitySystemActionForegroundColor(Ink.pink)
                .widgetURL(openMullo)
        } dynamicIsland: { context in
            let state = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 8) {
                        StatusDot(phase: state.phase, size: 12)
                        Image(systemName: "mic.fill").font(.title3).foregroundStyle(Ink.pink)
                    }
                    .padding(.leading, 6)
                    .frame(maxHeight: .infinity)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Clock(state: state)
                        .font(.title2.monospacedDigit().weight(.semibold))
                        .foregroundStyle(state.phase == .recording ? .white : .white.opacity(0.6))
                        .padding(.trailing, 6)
                        .frame(maxHeight: .infinity)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HStack {
                        Text(state.label).font(.headline).foregroundStyle(state.phase == .recording ? Ink.rec : Ink.pink)
                        Spacer()
                        Text("Mullo").font(.subheadline.weight(.semibold)).foregroundStyle(Ink.pink.opacity(0.8))
                    }
                    .padding(.horizontal, 6)
                }
            } compactLeading: {
                HStack(spacing: 4) {
                    StatusDot(phase: state.phase, size: 8)
                    Image(systemName: "mic.fill").font(.caption2).foregroundStyle(Ink.pink)
                }
                .padding(.leading, 2)
            } compactTrailing: {
                Clock(state: state)
                    .font(.caption.monospacedDigit().weight(.semibold))
                    .foregroundStyle(state.phase == .recording ? Ink.rec : Ink.pink)
                    .frame(maxWidth: 52)
            } minimal: {
                StatusDot(phase: state.phase, size: 10)
            }
            .widgetURL(openMullo)
            .keylineTint(Ink.rec)
        }
    }
}

private struct StatusDot: View {
    let phase: RecordingAttributes.ContentState.Phase
    let size: CGFloat

    var body: some View {
        if phase == .recording {
            Circle().fill(Ink.rec).frame(width: size, height: size)
        } else {
            Image(systemName: "pause.fill").font(.system(size: size)).foregroundStyle(Ink.pink)
        }
    }
}

private struct Clock: View {
    let state: RecordingAttributes.ContentState

    var body: some View {
        Text(timerInterval: state.timerStart...Date.distantFuture, pauseTime: state.pauseTime, countsDown: false, showsHours: true)
            .multilineTextAlignment(.trailing)
    }
}

private struct LockScreenView: View {
    let state: RecordingAttributes.ContentState

    var body: some View {
        HStack(spacing: 14) {
            ZStack {
                Circle().fill(Ink.plum).frame(width: 44, height: 44)
                Image(systemName: "mic.fill").font(.title3).foregroundStyle(.white)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    StatusDot(phase: state.phase, size: 8)
                    Text(state.label).font(.headline).foregroundStyle(.white)
                }
                Text("Mullo").font(.subheadline).foregroundStyle(Ink.pink)
            }
            Spacer()
            Clock(state: state)
                .font(.title.monospacedDigit().weight(.semibold))
                .foregroundStyle(state.phase == .recording ? .white : .white.opacity(0.6))
                .frame(maxWidth: 130, alignment: .trailing)
        }
        .padding(16)
    }
}
