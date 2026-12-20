import CryptoKit
import Foundation

/// Framing for a device nearby (spec/local-channels.md): a JSON text as QR codes or as Bluetooth LE
/// chunks. Draw each QR text with CIQRCodeGenerator and pass what the camera reads to `QrReader`;
/// write each chunk to the GATT inbox with `CBPeripheral.writeValue`, and pass notifications from the
/// outbox to `BleReader`. It only puts pieces together: check what they say.
public enum LocalFrames {
    public struct Invalid: Error {
        public let message: String
        public init(message: String) { self.message = message }
    }
    static let maxLength = 40000

    /// JSON with every character outside ASCII written as a \u escape, as both framings need.
    static func ascii(_ json: String) throws -> String {
        let text = json.utf16.map { $0 < 0x7f ? String(UnicodeScalar(UInt8($0))) : String(format: "\\u%04x", $0) }.joined()
        if text.count > maxLength { throw Invalid(message: "Too long to send to a device nearby") }
        return text
    }

    static func digest(_ text: String) -> String {
        let hash = Data(SHA256.hash(data: Data(text.utf8))).base64EncodedString()
        return String(hash.replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").prefix(8))
    }

    /// The texts of the QR codes, in order. 600 characters a code suits a phone screen.
    public static func qrFrames(_ json: String, size: Int = 600) throws -> [String] {
        let text = Array(try ascii(json))
        let parts = stride(from: 0, to: text.count, by: size).map { String(text[$0..<min(text.count, $0 + size)]) }
        if parts.count > 99 { throw Invalid(message: "Too many codes; use a larger size") }
        let id = digest(String(text))
        return parts.enumerated().map { "dba1:\(id):\($0.offset + 1)/\(parts.count):\($0.element)" }
    }

    /// Collects scanned codes in any order.
    public final class QrReader {
        private var id = ""
        private var of = 0
        private var parts: [Int: String] = [:]
        public init() {}

        /// The JSON text once every code was read; nil until then, and for any other code.
        public func add(_ scanned: String) throws -> String? {
            let fields = scanned.split(separator: ":", maxSplits: 3, omittingEmptySubsequences: false).map(String.init)
            guard fields.count == 4, fields[0] == "dba1", fields[1].count == 8, !fields[3].isEmpty else { return nil }
            let place = fields[2].split(separator: "/").compactMap { Int($0) }
            guard place.count == 2, place[0] >= 1, place[0] <= place[1], place[1] <= 99 else { return nil }
            if id != fields[1] || of != place[1] { id = fields[1]; of = place[1]; parts = [:] }
            parts[place[0]] = fields[3]
            if parts.count < of { return nil }
            let text = (1...of).map { parts[$0] ?? "" }.joined()
            let expected = id
            id = ""
            if digest(text) != expected { throw Invalid(message: "The codes do not fit together; scan them again") }
            return text
        }
    }

    static func crc16(_ bytes: [UInt8]) -> UInt16 {
        var crc: UInt16 = 0xffff
        for byte in bytes {
            crc ^= UInt16(byte) << 8
            for _ in 0..<8 { crc = crc & 0x8000 != 0 ? (crc << 1) ^ 0x1021 : crc << 1 }
        }
        return crc
    }

    private static func u16(_ value: Int) -> [UInt8] { [UInt8(value >> 8 & 255), UInt8(value & 255)] }

    /// The chunks to write. `mtu` is `maximumWriteValueLength(for: .withResponse) + 3`.
    public static func bleChunks(_ json: String, mtu: Int, seq: Int) throws -> [Data] {
        let text = [UInt8](try ascii(json).utf8)
        let all = text + u16(Int(crc16(text)))
        let size = mtu - 9
        let count = (all.count + size - 1) / size
        return (0..<count).map { Data(u16(seq) + u16($0) + u16(count) + all[$0 * size..<min(all.count, ($0 + 1) * size)]) }
    }

    /// Collects chunks of one connection.
    public final class BleReader {
        private var seq = -1
        private var count = 0
        private var parts: [Int: [UInt8]] = [:]
        public init() {}

        /// The JSON text once every chunk arrived, else nil.
        public func add(_ chunk: Data) throws -> String? {
            let bytes = [UInt8](chunk)
            guard bytes.count >= 7 else { throw Invalid(message: "Not a chunk") }
            let head = [0, 2, 4].map { Int(bytes[$0]) << 8 | Int(bytes[$0 + 1]) }
            guard head[1] < head[2] else { throw Invalid(message: "Not a chunk") }
            if seq != head[0] || count != head[2] { seq = head[0]; count = head[2]; parts = [:] }
            parts[head[1]] = Array(bytes[6...])
            if parts.values.reduce(0, { $0 + $1.count }) > maxLength + 2 { seq = -1; throw Invalid(message: "The message is too long") }
            if parts.count < count { return nil }
            let all = (0..<count).flatMap { parts[$0] ?? [] }
            seq = -1
            let text = Array(all.dropLast(2))
            guard all.count >= 2, u16(Int(crc16(text))) == Array(all.suffix(2)) else { throw Invalid(message: "A message arrived damaged") }
            return String(decoding: text, as: UTF8.self)
        }
    }
}
