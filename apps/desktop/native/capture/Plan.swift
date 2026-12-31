import CoreGraphics
import Foundation

// What to capture, decided without touching the screen, so `--selftest` can prove the
// one promise that matters: an app on the protected list is in no picture, in any mode.

struct Rect: Codable {
  var x: Double
  var y: Double
  var width: Double
  var height: Double
  var cg: CGRect { CGRect(x: x, y: y, width: width, height: height) }
}

/// One line of JSON on standard input.
struct Request: Codable {
  enum Kind: String, Codable { case window, screen, area }
  var kind: Kind
  /// Bundle ids that are never pictured.
  var protected: [String]
  /// The desktop app, whose own overlay windows are left out.
  var hostPid: Int32
  var hideWindows: [UInt32]
  /// The app to picture instead of the one in front, for `window`: System Settings is in
  /// front while the user allows Screen Recording.
  var pid: Int32?
  /// For `screen` and `area`.
  var display: UInt32?
  /// For `area`, in points of the global desktop.
  var rect: Rect?
  var maxSide: Double
}

struct Window {
  var id: UInt32
  var pid: Int32
  var layer: Int
  var alpha: Double
  var bounds: CGRect
  var title: String
}

/// The app itself or a part of it: `com.example.app` also covers `com.example.app.menubar`.
func isProtected(_ bundle: String?, _ list: [String]) -> Bool {
  guard let bundle = bundle?.lowercased(), !bundle.isEmpty else { return false }
  return list.contains { entry in
    let id = entry.lowercased()
    return !id.isEmpty && (bundle == id || bundle.hasPrefix(id + "."))
  }
}

/// The window the user is looking at. `windows` runs from front to back; the size floor
/// passes over the invisible helper windows some apps keep in front.
func frontWindow(of pid: Int32, in windows: [Window], hiding hidden: [UInt32]) -> Window? {
  windows.first { window in
    window.pid == pid && window.layer == 0 && window.alpha > 0 && !hidden.contains(window.id)
      && window.bounds.width >= 160 && window.bounds.height >= 100
  }
}

/// The processes left out of a picture of the screen, by bundle id.
func excludedPids(_ apps: [(pid: Int32, bundle: String?)], protected: [String]) -> Set<Int32> {
  Set(apps.filter { isProtected($0.bundle, protected) }.map(\.pid))
}

/// Whether a protected app came on screen that the picture was not told to leave out.
func missedProtected(_ windows: [Window], bundles: (Int32) -> String?, excluded: Set<Int32>, protected: [String]) -> Bool {
  windows.contains { !excluded.contains($0.pid) && isProtected(bundles($0.pid), protected) }
}

/// Pixels to ask for: the real ones, scaled down so the longer side fits `maxSide`.
func pixelSize(_ size: CGSize, scale: Double, maxSide: Double) -> (width: Int, height: Int) {
  let width = max(1, size.width * scale)
  let height = max(1, size.height * scale)
  let shrink = min(1, maxSide / max(width, height))
  return (max(1, Int((width * shrink).rounded())), max(1, Int((height * shrink).rounded())))
}

/// The keys a quick ask shortcut can have, by the code macOS knows them by. Electron
/// registers a letter by its place on a US keyboard too, whatever the layout says.
let shortcutKeys: [Int: String] = [
  0: "A", 1: "S", 2: "D", 3: "F", 4: "H", 5: "G", 6: "Z", 7: "X", 8: "C", 9: "V", 11: "B", 12: "Q", 13: "W", 14: "E", 15: "R",
  16: "Y", 17: "T", 18: "1", 19: "2", 20: "3", 21: "4", 22: "6", 23: "5", 24: "=", 25: "9", 26: "7", 27: "-", 28: "8", 29: "0",
  30: "]", 31: "O", 32: "U", 33: "[", 34: "I", 35: "P", 37: "L", 38: "J", 39: "'", 40: "K", 41: ";", 42: "\\", 43: ",", 44: "/",
  45: "N", 46: "M", 47: ".", 49: "Space", 50: "`", 64: "F17", 79: "F18", 80: "F19", 90: "F20", 96: "F5", 97: "F6", 98: "F7",
  99: "F3", 100: "F8", 101: "F9", 103: "F11", 105: "F13", 106: "F16", 107: "F14", 109: "F10", 111: "F12", 113: "F15", 118: "F4",
  120: "F2", 122: "F1", 123: "Left", 124: "Right", 125: "Down", 126: "Up",
]

/// One of macOS's own shortcuts, spelled the way the desktop app stores one.
func shortcutName(code: Int, modifiers: Int) -> String? {
  guard let key = shortcutKeys[code] else { return nil }
  let held = [(0x1000, "Control"), (0x800, "Alt"), (0x200, "Shift"), (0x100, "Command")].filter { modifiers & $0.0 != 0 }
  return (held.map(\.1) + [key]).joined(separator: "+")
}

func runSelfTest() -> Int32 {
  var failed = 0
  func check(_ name: String, _ ok: Bool) {
    if !ok { failed += 1; FileHandle.standardError.write("capture selftest failed: \(name)\n".data(using: .utf8)!) }
  }
  let list = ["com.apple.Passwords", "com.1password.1password"]
  check("exact id", isProtected("com.apple.Passwords", list))
  check("case does not matter", isProtected("COM.apple.passwords", list))
  check("a part of the app", isProtected("com.apple.Passwords.MenuBarExtra", list))
  check("a longer name is another app", !isProtected("com.apple.PasswordsHelper", list))
  check("no bundle id", !isProtected(nil, list) && !isProtected("", list))
  check("an empty entry protects nothing by accident", !isProtected("com.example.any", [""]))

  func window(_ id: UInt32, _ pid: Int32, layer: Int = 0, alpha: Double = 1, _ width: Double = 800, _ height: Double = 600) -> Window {
    Window(id: id, pid: pid, layer: layer, alpha: alpha, bounds: CGRect(x: 0, y: 0, width: width, height: height), title: "")
  }
  let stack = [window(1, 9), window(2, 5, layer: 25), window(3, 5, 40, 40), window(4, 5, alpha: 0), window(5, 5), window(6, 5)]
  check("front window of the front app", frontWindow(of: 5, in: stack, hiding: [])?.id == 5)
  check("own overlay is passed over", frontWindow(of: 5, in: stack, hiding: [5])?.id == 6)
  check("no window", frontWindow(of: 7, in: stack, hiding: []) == nil)

  let apps: [(pid: Int32, bundle: String?)] = [(1, "com.apple.Preview"), (2, "com.apple.Passwords"), (3, nil), (4, "com.1password.1password.helper")]
  let excluded = excludedPids(apps, protected: list)
  check("screen and area leave protected apps out", excluded == [2, 4])
  let bundles: (Int32) -> String? = { pid in apps.first { $0.pid == pid }?.bundle }
  check("nothing missed", !missedProtected([window(1, 1), window(2, 2)], bundles: bundles, excluded: excluded, protected: list))
  check("one that opened meanwhile is caught", missedProtected([window(1, 1), window(2, 2)], bundles: bundles, excluded: [4], protected: list))

  check("a macOS shortcut", shortcutName(code: 49, modifiers: 0x300) == "Shift+Command+Space")
  check("its modifiers in order", shortcutName(code: 0, modifiers: 0x1B00) == "Control+Alt+Shift+Command+A")
  check("a key without a name", shortcutName(code: 65535, modifiers: 0) == nil)

  check("small stays sharp", pixelSize(CGSize(width: 400, height: 300), scale: 2, maxSide: 2000) == (800, 600))
  check("large is scaled", pixelSize(CGSize(width: 2000, height: 1000), scale: 2, maxSide: 2000) == (2000, 1000))
  return failed == 0 ? 0 : 1
}
