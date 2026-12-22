import Foundation

enum ADTS {
    private static let rates = [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050,
                                16_000, 12_000, 11_025, 8_000, 7_350]

    struct Scan: Equatable {
        var completeBytes: Int
        var frames: Int
        var durationMs: Int
    }

    static func scan(_ data: Data) -> Scan? {
        let bytes = [UInt8](data)
        var at = 0
        var frames = 0
        var samples = 0.0
        while at + 7 <= bytes.count {
            guard bytes[at] == 0xFF, bytes[at + 1] & 0xF6 == 0xF0 else { break }
            let rateIndex = Int((bytes[at + 2] >> 2) & 0x0F)
            guard rateIndex < rates.count else { break }
            let length = (Int(bytes[at + 3] & 0x03) << 11) | (Int(bytes[at + 4]) << 3) | (Int(bytes[at + 5]) >> 5)
            let header = bytes[at + 1] & 0x01 == 1 ? 7 : 9
            guard length >= header, at + length <= bytes.count else { break }
            let blocks = Int(bytes[at + 6] & 0x03) + 1
            samples += Double(1024 * blocks) / Double(rates[rateIndex])
            frames += 1
            at += length
        }
        if frames == 0 && !(bytes.count >= 2 && bytes[0] == 0xFF && bytes[1] & 0xF6 == 0xF0) { return nil }
        return Scan(completeBytes: at, frames: frames, durationMs: Int((samples * 1000).rounded()))
    }
}
