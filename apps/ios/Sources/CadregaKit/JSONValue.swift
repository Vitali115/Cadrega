import Foundation

/// Any JSON the core sends, kept whole and `Sendable`: the parts of a record this app does not model
/// (a tool's input, an approval's native payload, a patch of an `item.update`).
public enum JSONValue: Sendable, Hashable, Codable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .number(let value):
            // Whole numbers go as integers: ids, revisions and orders are integers on the core's side.
            if value.rounded() == value, abs(value) < 9_007_199_254_740_992 {
                try container.encode(Int64(value))
            } else {
                try container.encode(value)
            }
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    public subscript(key: String) -> JSONValue? {
        if case .object(let object) = self { return object[key] }
        return nil
    }

    public var string: String? { if case .string(let value) = self { return value }; return nil }
    // Counts, dimensions and millisecond timestamps arrive from JavaScript and are
    // converted to native integers by the UI. Ignore values outside its safe range.
    static func isWireNumber(_ value: Double) -> Bool { abs(value) <= 9_007_199_254_740_991 }
    public var number: Double? { if case .number(let value) = self, Self.isWireNumber(value) { return value }; return nil }
    public var bool: Bool? { if case .bool(let value) = self { return value }; return nil }
    public var array: [JSONValue]? { if case .array(let value) = self { return value }; return nil }
    public var object: [String: JSONValue]? { if case .object(let value) = self { return value }; return nil }
    public var isNull: Bool { if case .null = self { return true }; return false }

    /// The value read as a type of this app's.
    public func decode<T: Decodable>(_ type: T.Type = T.self) throws -> T {
        try JSONDecoder().decode(T.self, from: JSONEncoder().encode(self))
    }

    /// A value of this app's as JSON.
    public static func encoding<T: Encodable>(_ value: T) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
    }

    /// Compact text, for a tool's input shown in a card.
    public var compactText: String {
        switch self {
        case .string(let value): return value
        case .null: return ""
        default:
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
            return (try? String(decoding: encoder.encode(self), as: UTF8.self)) ?? ""
        }
    }
}

extension JSONValue: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByFloatLiteral,
    ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral, ExpressibleByNilLiteral
{
    public init(stringLiteral value: String) { self = .string(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(integerLiteral value: Int) { self = .number(Double(value)) }
    public init(floatLiteral value: Double) { self = .number(value) }
    public init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
    public init(dictionaryLiteral elements: (String, JSONValue)...) { self = .object(Dictionary(elements, uniquingKeysWith: { $1 })) }
    public init(nilLiteral: ()) { self = .null }
}

/// A list read one record at a time: one that does not read is left out, never the whole answer
/// (core-client's `readable`: one chat written as this app does not expect would otherwise empty
/// the list).
public struct LossyArray<Element: Decodable>: Decodable {
    public var elements: [Element]
    public init(_ elements: [Element] = []) { self.elements = elements }
    public init(from decoder: Decoder) throws {
        var container = try decoder.unkeyedContainer()
        var out: [Element] = []
        while !container.isAtEnd {
            if let element = try? container.decode(Element.self) {
                out.append(element)
            } else {
                _ = try? container.decode(JSONValue.self)
            }
        }
        elements = out
    }
}

extension KeyedDecodingContainer {
    /// An optional field read as nil when it does not read as `T`, rather than failing its record.
    func lenient<T: Decodable>(_ type: T.Type, _ key: Key) -> T? {
        (try? decodeIfPresent(T.self, forKey: key)) ?? nil
    }

    /// A list read one element at a time; absent or not a list reads as empty.
    func lossy<T: Decodable>(_ type: T.Type, _ key: Key) -> [T] {
        ((try? decodeIfPresent(LossyArray<T>.self, forKey: key)) ?? nil)?.elements ?? []
    }

    /// A number, also when the core wrote it as an integer or left it out.
    func number(_ key: Key) -> Double? {
        guard let value = lenient(Double.self, key), JSONValue.isWireNumber(value) else { return nil }
        return value
    }
}

/// What the core wrote, with every half of a surrogate pair that has lost its other read as U+FFFD
/// (core-client push.rs `mend_surrogates`): the core cuts titles by UTF-16 units, so one may end in
/// half an emoji, which `JSON.stringify` writes as a lone `\ud83d` that JSONDecoder refuses.
public func mendSurrogates(_ data: Data) -> Data {
    let bytes = [UInt8](data)
    guard bytes.count >= 6 else { return data }
    func hex(_ b: UInt8) -> UInt16? {
        switch b {
        case 0x30...0x39: return UInt16(b - 0x30)
        case 0x41...0x46: return UInt16(b - 0x41 + 10)
        case 0x61...0x66: return UInt16(b - 0x61 + 10)
        default: return nil
        }
    }
    func unit(_ at: Int) -> UInt16? {
        guard at + 6 <= bytes.count, bytes[at] == 0x5C, bytes[at + 1] == 0x75 else { return nil }
        var value: UInt16 = 0
        for i in 2..<6 {
            guard let digit = hex(bytes[at + i]) else { return nil }
            value = value << 4 | digit
        }
        return value
    }
    var hasSurrogate = false
    var i = 0
    while i + 3 < bytes.count {
        if bytes[i] == 0x5C, bytes[i + 1] == 0x75, bytes[i + 2] == 0x64 || bytes[i + 2] == 0x44 { hasSurrogate = true; break }
        i += 1
    }
    guard hasSurrogate else { return data }
    var out = [UInt8]()
    out.reserveCapacity(bytes.count)
    var at = 0
    let replacement = Array("\\ufffd".utf8)
    while at < bytes.count {
        if bytes[at] != 0x5C {
            out.append(bytes[at]); at += 1; continue
        }
        if let u = unit(at) {
            if (0xD800...0xDBFF).contains(u), let next = unit(at + 6), (0xDC00...0xDFFF).contains(next) {
                out.append(contentsOf: bytes[at..<at + 12]); at += 12
            } else if (0xD800...0xDFFF).contains(u) {
                out.append(contentsOf: replacement); at += 6
            } else {
                out.append(contentsOf: bytes[at..<at + 6]); at += 6
            }
        } else {
            // Any other escape goes with the character it escapes.
            out.append(bytes[at])
            if at + 1 < bytes.count { out.append(bytes[at + 1]) }
            at += 2
        }
    }
    return Data(out)
}

extension LossyArray: Sendable where Element: Sendable {}
