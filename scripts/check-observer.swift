import AppKit
import CoreGraphics
import Foundation

// This is an LSBackgroundOnly command-line process. It never creates an NSApplication.
let workspace = NSWorkspace.shared
let shieldLevel = Int(CGWindowLevelForKey(.desktopWindow)) - 1
let date = ISO8601DateFormatter()
date.formatOptions = [.withInternetDateTime, .withFractionalSeconds]

func emit(_ record: [String: Any]) {
    var record = record
    record["time"] = date.string(from: Date())
    let line = try! JSONSerialization.data(withJSONObject: record, options: [.sortedKeys])
    FileHandle.standardOutput.write(line + Data([10]))
}

let activation = workspace.notificationCenter.addObserver(
    forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
) { note in
    guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else {
        emit(["event": "observer-error", "reason": "workspace activation had no running application"])
        return
    }
    emit(["event": "activation", "front": Int(app.processIdentifier), "frontName": app.localizedName as Any? ?? NSNull()])
}

func sample() {
    let sampledAt = ProcessInfo.processInfo.systemUptime * 1000
    guard let front = workspace.frontmostApplication,
          let list = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] else {
        emit(["event": "observer-error", "reason": "frontmost application or window metadata unavailable"])
        return
    }
    let windows = list.compactMap { row -> [String: Any]? in
        guard let pid = row[kCGWindowOwnerPID as String] as? Int,
              let id = row[kCGWindowNumber as String] as? Int,
              let layer = row[kCGWindowLayer as String] as? Int,
              let alpha = row[kCGWindowAlpha as String] as? Double else { return nil }
        return ["id": id, "pid": pid, "owner": row[kCGWindowOwnerName as String] ?? NSNull(), "layer": layer, "alpha": alpha]
    }
    guard windows.count == list.count else {
        emit(["event": "observer-error", "reason": "incomplete window metadata"])
        return
    }
    emit(["event": "sample", "sampledAt": sampledAt, "shieldLevel": shieldLevel,
          "front": Int(front.processIdentifier), "frontName": front.localizedName as Any? ?? NSNull(),
          "windows": windows])
}

sample()
let sampling = Timer(timeInterval: 0.15, repeats: true) { _ in sample() }
RunLoop.main.add(sampling, forMode: .common)
withExtendedLifetime(activation) { RunLoop.main.run() }
