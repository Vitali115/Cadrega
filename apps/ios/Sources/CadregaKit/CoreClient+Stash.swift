import Foundation

private struct StashSaveResult: Decodable, Sendable {
    var saved: Bool?
    var revision: Int
}

extension CoreClient {
    /// Reads the Mac's stashed notes (`stash.get`); nil when nothing has been stashed yet.
    public func stashGet() async throws -> StashDocument? {
        try await callOptional("stash.get", as: StashDocument.self)
    }

    /// Replaces the Mac's stash (`stash.save`) with optimistic concurrency (`expectedRevision`).
    /// Throws `CoreError.conflict` when another view wrote a newer revision first.
    @discardableResult
    public func stashSave(_ stash: StashDocument, expectedRevision: Int) async throws -> Int {
        let fitted = stash.fitted()
        let result: StashSaveResult = try await call("stash.save", [
            "stash": fitted.json,
            "expectedRevision": .number(Double(max(0, expectedRevision)))
        ])
        return result.revision
    }
}
