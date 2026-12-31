import AppKit
import Carbon.HIToolbox
import CoreGraphics
import ScreenCaptureKit

// One picture for the quick ask window. The desktop app starts this process for every
// picture, writes one request line and reads one answer line, and nothing touches the
// disk. A fresh process per picture also reads the Screen Recording grant as it is now;
// macOS caches a "no" for the lifetime of the process that asked.

if CommandLine.arguments.contains("--selftest") { exit(runSelfTest()) }
if CommandLine.arguments.contains("--request-access") {
  // Puts Manor in the Screen Recording list, so System Settings has a switch to turn on.
  _ = CGRequestScreenCaptureAccess()
  exit(0)
}
if CommandLine.arguments.contains("--macos-shortcuts") {
  // Registering a shortcut succeeds also when macOS answers it itself, so only this list tells.
  var keys: Unmanaged<CFArray>?
  guard CopySymbolicHotKeys(&keys) == noErr, let list = keys?.takeRetainedValue() as? [[String: Any]] else { exit(1) }
  let names = list.compactMap { key -> String? in
    guard key[kHISymbolicHotKeyEnabled] as? Bool == true, let code = key[kHISymbolicHotKeyCode] as? Int,
      let modifiers = key[kHISymbolicHotKeyModifiers] as? Int
    else { return nil }
    return shortcutName(code: code, modifiers: modifiers)
  }
  FileHandle.standardOutput.write((try? JSONEncoder().encode(names)) ?? Data("[]".utf8))
  exit(0)
}

struct Answer: Encodable {
  struct Image: Encodable {
    var data: String
    var width: Int
    var height: Int
  }
  /// `picture`, `no-permission`, `protected`, `no-window` or `failed`.
  var state: String
  /// The app in front, when only the permission was missing.
  var pid: Int32?
  var app: String?
  var title: String?
  var bounds: Rect?
  var image: Image?
  var error: String?
}

func finish(_ answer: Answer) -> Never {
  let data = (try? JSONEncoder().encode(answer)) ?? Data("{\"state\":\"failed\"}".utf8)
  FileHandle.standardOutput.write(data + Data("\n".utf8))
  exit(0)
}

func windowsOnScreen() -> [Window] {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  return list.compactMap { info in
    guard let id = info[kCGWindowNumber as String] as? UInt32,
      let pid = info[kCGWindowOwnerPID as String] as? Int32,
      let box = info[kCGWindowBounds as String] as? NSDictionary,
      let bounds = CGRect(dictionaryRepresentation: box)
    else { return nil }
    return Window(
      id: id, pid: pid, layer: info[kCGWindowLayer as String] as? Int ?? 0, alpha: info[kCGWindowAlpha as String] as? Double ?? 1,
      bounds: bounds, title: info[kCGWindowName as String] as? String ?? "")
  }
}

func bundleOf(_ pid: Int32) -> String? { NSRunningApplication(processIdentifier: pid)?.bundleIdentifier }

func rect(_ value: CGRect) -> Rect { Rect(x: value.minX, y: value.minY, width: value.width, height: value.height) }

/// JPEG under the wire limit: a dense picture gives up quality before it is refused.
func encoded(_ image: CGImage) -> Data? {
  let bitmap = NSBitmapImageRep(cgImage: image)
  for quality in [0.82, 0.6, 0.4] {
    guard let data = bitmap.representation(using: .jpeg, properties: [.compressionFactor: quality]) else { return nil }
    if data.count <= 1_450_000 { return data }
  }
  return nil
}

@available(macOS 14.0, *)
func capture(_ request: Request) async throws -> Answer {
  let config = SCStreamConfiguration()
  config.showsCursor = false
  config.captureResolution = .best

  if request.kind == .window {
    guard let front = request.pid.flatMap({ NSRunningApplication(processIdentifier: $0) }) ?? NSWorkspace.shared.frontmostApplication else { return Answer(state: "no-window") }
    let app = front.localizedName
    if isProtected(front.bundleIdentifier, request.protected) { return Answer(state: "protected", app: app) }
    guard let target = frontWindow(of: front.processIdentifier, in: windowsOnScreen(), hiding: request.hideWindows) else {
      return Answer(state: "no-window", app: app)
    }
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    guard let window = content.windows.first(where: { $0.windowID == target.id }) else { return Answer(state: "no-window", app: app) }
    // The picture of one window holds no other app, also where another one overlaps it.
    let filter = SCContentFilter(desktopIndependentWindow: window)
    config.ignoreShadowsSingleWindow = true
    let size = pixelSize(filter.contentRect.size, scale: Double(filter.pointPixelScale), maxSide: request.maxSide)
    config.width = size.width
    config.height = size.height
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    return answer(image, app: app, title: target.title, bounds: target.bounds)
  }

  for _ in 0..<2 {
    // Every app with a window, also one that is hidden now and could come back meanwhile.
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    guard let display = content.displays.first(where: { $0.displayID == request.display }) ?? content.displays.first else {
      return Answer(state: "failed", error: "There is no display to picture.")
    }
    let protected = excludedPids(content.applications.map { ($0.processID, $0.bundleIdentifier) }, protected: request.protected)
    // Manor's own windows stay in the picture, except the overlay that takes it.
    let left = content.applications.filter { protected.contains($0.processID) || $0.processID == request.hostPid }
    let kept = content.windows.filter {
      $0.owningApplication?.processID == request.hostPid && !request.hideWindows.contains($0.windowID)
    }
    let filter = SCContentFilter(display: display, excludingApplications: left, exceptingWindows: protected.contains(request.hostPid) ? [] : kept)
    var size = display.frame.size
    var bounds = display.frame
    if request.kind == .area {
      guard let area = request.rect?.cg.intersection(display.frame), area.width >= 1, area.height >= 1 else {
        return Answer(state: "failed", error: "The selected area is outside the display.")
      }
      config.sourceRect = area.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
      size = area.size
      bounds = area
    }
    let pixels = pixelSize(size, scale: Double(filter.pointPixelScale), maxSide: request.maxSide)
    config.width = pixels.width
    config.height = pixels.height
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    // One that opened while the picture was taken is not in the list above, so take it again.
    if missedProtected(windowsOnScreen(), bundles: bundleOf, excluded: protected, protected: request.protected) { continue }
    return answer(image, app: nil, title: nil, bounds: bounds)
  }
  return Answer(state: "failed", error: "A protected app kept opening.")
}

func answer(_ image: CGImage, app: String?, title: String?, bounds: CGRect) -> Answer {
  guard let data = encoded(image) else { return Answer(state: "failed", error: "The picture could not be made.") }
  return Answer(
    state: "picture", app: app, title: title, bounds: rect(bounds),
    image: .init(data: data.base64EncodedString(), width: image.width, height: image.height))
}

guard let line = readLine(), let request = try? JSONDecoder().decode(Request.self, from: Data(line.utf8)) else {
  finish(Answer(state: "failed", error: "The request could not be read."))
}
guard CGPreflightScreenCaptureAccess() else { 
  finish(Answer(state: "no-permission", pid: NSWorkspace.shared.frontmostApplication?.processIdentifier))
}
if #available(macOS 14.0, *) {
  Task {
    do { finish(try await capture(request)) } catch { finish(Answer(state: "failed", error: error.localizedDescription)) }
  }
} else {
  finish(Answer(state: "failed", error: "Pictures need macOS 14 or later."))
}
dispatchMain()
