import AVFoundation
import Foundation

enum Silence {
    static let windowMs = 50
    static let aboveFloorDb = 12.0
    static let minLoudDb = -55.0
    static let minSpeechMs = 400
    static let joinMs = 1000
    static let checkUpToMs = 3 * 60_000
    static let clearSpeechMs = 2 * minSpeechMs
    static let decodeLimit: TimeInterval = 3

    static func check(_ url: URL) -> [String: Any] {
        guard let levels = levels(url) else { return ["speech": true, "checked": false] }
        return judge(levels)
    }

    static func judge(_ levels: [Double]) -> [String: Any] {
        let audioMs = levels.count * windowMs
        guard !levels.isEmpty else {
            return ["speech": false, "checked": true, "speechMs": 0, "floorDb": NSNull(), "peakDb": NSNull(), "audioMs": 0, "ranges": [[Int]]()]
        }
        let sorted = levels.sorted()
        let floor = sorted[Int(Double(sorted.count) * 0.1)]
        let peak = sorted[sorted.count - 1]
        var ranges: [[Int]] = []
        var loud = 0
        for (i, l) in levels.enumerated() where l >= minLoudDb && l >= floor + aboveFloorDb {
            let start = i * windowMs
            loud += 1
            if let last = ranges.last, start - last[1] < joinMs {
                ranges[ranges.count - 1][1] = start + windowMs
            } else {
                ranges.append([start, start + windowMs])
            }
        }
        let speechMs = loud * windowMs
        func round(_ x: Double) -> Any { x.isFinite ? (x * 10).rounded() / 10 : NSNull() }
        return ["speech": speechMs >= minSpeechMs, "checked": true, "speechMs": speechMs,
                "floorDb": round(floor), "peakDb": round(peak), "audioMs": audioMs, "ranges": ranges]
    }

    static func levels(_ url: URL) -> [Double]? {
        guard let file = try? AVAudioFile(forReading: url) else { return nil }
        let format = file.processingFormat
        let window = max(1, Int((format.sampleRate * Double(windowMs) / 1000).rounded()))
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16_384) else { return nil }
        let deadline = Date().addingTimeInterval(decodeLimit)
        var levels: [Double] = []
        var sum = 0.0
        var count = 0
        while file.framePosition < file.length {
            if Date() > deadline { return nil }
            do { try file.read(into: buffer) } catch { return nil }
            let frames = Int(buffer.frameLength)
            if frames == 0 { break }
            guard let samples = buffer.floatChannelData?[0] else { return nil }
            for f in 0..<frames {
                let s = Double(samples[f])
                sum += s * s
                count += 1
                if count == window {
                    let rms = (sum / Double(count)).squareRoot()
                    levels.append(rms > 0 ? 20 * log10(rms) : -Double.infinity)
                    sum = 0
                    count = 0
                }
            }
        }
        return levels
    }
}
