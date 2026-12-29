// Compiled in only by `build-native-helper.sh notch --debug`; a release carries none of this.
#if MANOR_NOTCH_DEBUG
import AppKit

/// Drives the surface for a verification run, without the real pointer and without
/// reading the screen. Only on while `MANOR_NOTCH_DEBUG_DIR` names a folder: commands
/// are lines appended to `<folder>/command`, results land beside it.
///
///   hover            opens the list, as a resting pointer does
///   leave            closes it
///   click <index>    a mouse-up on that row, through the view's own hit test
///   press <index>    VoiceOver's press on that row (0 is the summary)
///   snapshot <name>  writes <name>.png: the surface as it draws itself, on a drawn menu bar
///   info <name>      writes <name>.json: frame, level, focus and what VoiceOver reads
final class DebugDriver {
  private let folder: URL
  private let controller: NotchController
  private var queue: [String] = []
  private var timer: Timer?

  init(folder: URL, controller: NotchController) {
    self.folder = folder
    self.controller = controller
    // One command per beat, so each lands after the motion of the one before it.
    timer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in self?.tick() }
  }

  private func tick() {
    let file = folder.appendingPathComponent("command")
    if let text = try? String(contentsOf: file, encoding: .utf8), !text.isEmpty {
      try? "".write(to: file, atomically: true, encoding: .utf8)
      queue.append(contentsOf: text.split(separator: "\n").map(String.init))
    }
    guard !queue.isEmpty else { return }
    run(queue.removeFirst())
  }

  private func run(_ command: String) {
    let parts = command.split(separator: " ").map(String.init)
    guard let verb = parts.first else { return }
    let argument = parts.count > 1 ? parts[1] : ""
    switch verb {
    case "hover": controller.open(pinned: true)
    case "leave": controller.close()
    case "click": click(Int(argument) ?? 0)
    case "press": press(Int(argument) ?? 0)
    case "snapshot": Snapshot.write(controller, to: folder.appendingPathComponent("\(argument).png"))
    case "info": info(to: folder.appendingPathComponent("\(argument).json"))
    default: break
    }
  }

  private func click(_ index: Int) {
    let view = controller.view
    let rows = view.rows
    guard rows.indices.contains(index), let window = view.window else { return }
    let point = view.convert(CGPoint(x: rows[index].1.midX, y: rows[index].1.midY), to: nil)
    guard let event = NSEvent.mouseEvent(
      with: .leftMouseUp, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
      windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 0)
    else { return }
    view.mouseUp(with: event)
  }

  private func press(_ index: Int) {
    let children = controller.view.accessibilityChildren() ?? []
    guard children.indices.contains(index), let element = children[index] as? PressElement else { return }
    _ = element.accessibilityPerformPress()
  }

  private func info(to url: URL) {
    let panel = controller.panel
    let metrics = NotchController.currentMetrics(plain: false)
    let fields: [String: Any] = [
      "visible": panel.isVisible,
      "frame": [panel.frame.minX, panel.frame.minY, panel.frame.width, panel.frame.height],
      "screen": metrics.map { [$0.frame.minX, $0.frame.minY, $0.frame.width, $0.frame.height] } ?? [],
      "notch": metrics?.notch.map { [$0.minX, $0.minY, $0.width, $0.height] } ?? [],
      "level": panel.level.rawValue,
      "menuBarLevel": NSWindow.Level.mainMenu.rawValue,
      "isKey": panel.isKeyWindow,
      "canBecomeKey": panel.canBecomeKey,
      "helperIsActiveApp": NSApp.isActive,
      "frontmostApp": NSWorkspace.shared.frontmostApplication?.localizedName ?? "",
      "onAllSpaces": panel.collectionBehavior.contains(.canJoinAllSpaces),
      "inFullScreenSpaces": panel.collectionBehavior.contains(.fullScreenAuxiliary),
      "open": controller.isOpen,
      "reduceMotion": NSWorkspace.shared.accessibilityDisplayShouldReduceMotion,
      "voiceOverReads": controller.view.spokenLabels,
    ]
    if let data = try? JSONSerialization.data(withJSONObject: fields, options: [.prettyPrinted, .sortedKeys]) {
      try? data.write(to: url)
    }
  }
}

/// The surface as its own view draws it, placed on a drawn top of the screen. Not a
/// screen capture: it needs no Screen Recording permission, and says so in the picture.
enum Snapshot {
  static func write(_ controller: NotchController, to url: URL) {
    let view = controller.view
    let metrics = view.layout?.metrics ?? NotchController.currentMetrics(plain: false)
    let canvas = CGSize(width: 520, height: 300)
    guard let rep = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: Int(canvas.width * 2), pixelsHigh: Int(canvas.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
    else { return }
    // Before the context is made, so it draws in points at two pixels each.
    rep.size = canvas
    guard let context = NSGraphicsContext(bitmapImageRep: rep) else { return }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context

    NSColor(srgbRed: 0.36, green: 0.42, blue: 0.5, alpha: 1).setFill()
    CGRect(origin: .zero, size: canvas).fill()
    let bar = metrics?.barHeight ?? 24
    NSColor(white: 0.93, alpha: 0.9).setFill()
    CGRect(x: 0, y: canvas.height - bar, width: canvas.width, height: bar).fill()
    if let notch = metrics?.notch {
      // The camera housing itself, which no window draws.
      let housing = CGRect(x: canvas.width / 2 - notch.width / 2, y: canvas.height - notch.height, width: notch.width, height: notch.height)
      NSColor.black.setFill()
      let path = NSBezierPath()
      path.move(to: CGPoint(x: housing.minX, y: housing.maxY))
      path.line(to: CGPoint(x: housing.minX, y: housing.minY + 8))
      path.appendArc(withCenter: CGPoint(x: housing.minX + 8, y: housing.minY + 8), radius: 8, startAngle: 180, endAngle: 270)
      path.line(to: CGPoint(x: housing.maxX - 8, y: housing.minY))
      path.appendArc(withCenter: CGPoint(x: housing.maxX - 8, y: housing.minY + 8), radius: 8, startAngle: 270, endAngle: 360)
      path.line(to: CGPoint(x: housing.maxX, y: housing.maxY))
      path.close()
      path.fill()
    }
    if controller.panel.isVisible, view.bounds.width > 0 {
      // The view's own `draw`, in its flipped coordinates, with its top on the canvas top.
      let cg = context.cgContext
      cg.saveGState()
      cg.translateBy(x: canvas.width / 2 - view.bounds.width / 2, y: canvas.height)
      cg.scaleBy(x: 1, y: -1)
      NSGraphicsContext.current = NSGraphicsContext(cgContext: cg, flipped: true)
      view.draw(view.bounds)
      NSGraphicsContext.current = context
      cg.restoreGState()
    }
    NSAttributedString(string: "Drawn by the surface itself on a drawn menu bar, not a screen capture", attributes: [
      .font: NSFont.systemFont(ofSize: 10), .foregroundColor: NSColor(white: 1, alpha: 0.7),
    ]).draw(at: CGPoint(x: 10, y: 8))
    NSGraphicsContext.restoreGraphicsState()
    if let data = rep.representation(using: .png, properties: [:]) { try? data.write(to: url) }
  }
}
#endif
