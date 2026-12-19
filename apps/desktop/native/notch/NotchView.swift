import AppKit

/// A row or the summary as VoiceOver meets it: a button that can be pressed.
final class PressElement: NSAccessibilityElement {
  var onPress: (() -> Void)?

  override func accessibilityPerformPress() -> Bool {
    onPress?()
    return onPress != nil
  }
}

/// The whole surface, drawn in one pass from the layout and how far the list is open.
/// Everything outside the black shape stays clear, so those pixels belong to whatever
/// is behind the window.
final class NotchView: NSView {
  var layout: Layout? { didSet { if layout != oldValue { changed() } } }
  /// 0 closed, 1 open: the shape's size.
  var shapeProgress: CGFloat = 0 { didSet { needsDisplay = true } }
  /// 0 to 1: how visible the list is.
  var contentAlpha: CGFloat = 0 { didSet { needsDisplay = true } }
  /// The row under the pointer.
  var hoverRow: Int? { didSet { if hoverRow != oldValue { needsDisplay = true } } }

  var onEnter: (() -> Void)?
  var onExit: (() -> Void)?
  var onOpenRow: ((Row) -> Void)?
  /// VoiceOver pressed the summary, which stands in for the hover a pointer does.
  var onToggle: (() -> Void)?

  private var tracking: NSTrackingArea?

  override var isFlipped: Bool { true }
  override var isOpaque: Bool { false }
  /// A click must land without the window having been clicked first, and without activating anything.
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override var acceptsFirstResponder: Bool { false }

  private func changed() {
    needsDisplay = true
    NSAccessibility.post(element: self, notification: .layoutChanged)
  }

  // MARK: Pointer

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let tracking { removeTrackingArea(tracking) }
    let area = NSTrackingArea(
      rect: .zero,
      options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect],
      owner: self)
    addTrackingArea(area)
    tracking = area
  }

  override func mouseEntered(with event: NSEvent) { onEnter?() }

  override func mouseExited(with event: NSEvent) {
    hoverRow = nil
    onExit?()
  }

  override func mouseMoved(with event: NSEvent) {
    hoverRow = rowIndex(at: convert(event.locationInWindow, from: nil))
  }

  override func mouseUp(with event: NSEvent) {
    guard let index = rowIndex(at: convert(event.locationInWindow, from: nil)) else { return }
    press(row: index)
  }

  /// The rows in list order, with where each sits.
  var rows: [(Row, CGRect)] {
    guard let layout else { return [] }
    return layout.lineRects(in: bounds.width).compactMap { line, rect in
      if case .row(let row, _) = line { return (row, rect) }
      return nil
    }
  }

  func rowIndex(at point: CGPoint) -> Int? {
    guard shapeProgress >= 1 else { return nil }
    return rows.firstIndex { $0.1.contains(point) }
  }

  func press(row index: Int) {
    let rows = self.rows
    guard rows.indices.contains(index) else { return }
    onOpenRow?(rows[index].0)
  }

  // MARK: Drawing

  static func color(_ tone: Tone) -> NSColor {
    switch tone {
    case .needs: return NSColor(srgbRed: 0.949, green: 0.788, blue: 0.298, alpha: 1)
    case .working: return NSColor(white: 1, alpha: 0.82)
    case .done: return NSColor(srgbRed: 0.063, green: 0.725, blue: 0.506, alpha: 1)
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let layout, layout.state.rest != nil else { return }
    let shape = layout.shape(progress: shapeProgress, in: bounds.width)
    let radius = Layout.restRadius + (Layout.openRadius - Layout.restRadius) * shapeProgress
    NSColor.black.setFill()
    NotchView.hangingPath(shape, radius: radius).fill()

    let wings = layout.wings(in: bounds.width)
    drawMark(in: wings.mark)
    if let rest = layout.state.rest { drawCount(rest, in: wings.count) }
    if contentAlpha > 0 { drawList(layout, alpha: contentAlpha) }
  }

  /// A rectangle flush with the screen's top edge: square on top, round below.
  static func hangingPath(_ rect: CGRect, radius: CGFloat) -> NSBezierPath {
    let r = min(radius, rect.width / 2, rect.height)
    let path = NSBezierPath()
    path.move(to: CGPoint(x: rect.minX, y: rect.minY))
    path.line(to: CGPoint(x: rect.maxX, y: rect.minY))
    path.line(to: CGPoint(x: rect.maxX, y: rect.maxY - r))
    path.appendArc(
      withCenter: CGPoint(x: rect.maxX - r, y: rect.maxY - r), radius: r, startAngle: 0, endAngle: 90)
    path.line(to: CGPoint(x: rect.minX + r, y: rect.maxY))
    path.appendArc(
      withCenter: CGPoint(x: rect.minX + r, y: rect.maxY - r), radius: r, startAngle: 90, endAngle: 180)
    path.close()
    return path
  }

  /// Manor's mark: the tilted blue face with its two eyes.
  private func drawMark(in box: CGRect) {
    let size: CGFloat = 15
    guard let context = NSGraphicsContext.current?.cgContext else { return }
    context.saveGState()
    context.translateBy(x: box.midX, y: box.midY)
    context.rotate(by: -12 * .pi / 180)
    let face = CGRect(x: -size / 2, y: -size / 2, width: size, height: size)
    NSColor(srgbRed: 0.31, green: 0.49, blue: 0.97, alpha: 1).setFill()
    NSBezierPath(roundedRect: face, xRadius: size * 0.32, yRadius: size * 0.32).fill()
    NSColor(srgbRed: 0.06, green: 0.07, blue: 0.1, alpha: 1).setFill()
    for x in [-size * 0.15, size * 0.15] {
      let eye = CGRect(x: x - 0.9, y: -size * 0.16, width: 1.8, height: size * 0.32)
      NSBezierPath(roundedRect: eye, xRadius: 0.9, yRadius: 0.9).fill()
    }
    context.restoreGState()
  }

  static func countText(_ count: Int) -> String { count > 99 ? "99+" : String(count) }

  /// The count. One that waits on the user wears a filled badge, so it differs from a
  /// working or done count by shape as well as by colour.
  private func drawCount(_ rest: Rest, in box: CGRect) {
    let badge = rest.kind == .needs
    let text = NSAttributedString(string: NotchView.countText(rest.count), attributes: [
      .font: NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium),
      .foregroundColor: badge ? NSColor.black : NotchView.color(rest.kind),
    ])
    let size = text.size()
    if badge {
      let width = max(18, size.width + 10)
      let pill = CGRect(x: box.midX - width / 2, y: box.midY - 9, width: width, height: 18)
      NotchView.color(.needs).setFill()
      NSBezierPath(roundedRect: pill, xRadius: 9, yRadius: 9).fill()
    }
    text.draw(at: CGPoint(x: box.midX - size.width / 2, y: box.midY - size.height / 2))
  }

  private func drawList(_ layout: Layout, alpha: CGFloat) {
    let lines = layout.lineRects(in: bounds.width)
    var rowIndex = 0
    for (line, rect) in lines {
      switch line {
      case .header(let label, _):
        draw(label, size: 11, weight: .medium, white: 0.55 * alpha,
             in: CGRect(x: rect.minX + 16, y: rect.minY + 4, width: rect.width - 32, height: rect.height - 4))
      case .row(let row, let tone):
        if hoverRow == rowIndex {
          NSColor(white: 1, alpha: 0.09 * alpha).setFill()
          NSBezierPath(roundedRect: rect.insetBy(dx: 6, dy: 1), xRadius: 7, yRadius: 7).fill()
        }
        rowIndex += 1
        NotchView.color(tone).withAlphaComponent(NotchView.color(tone).alphaComponent * alpha).setFill()
        NSBezierPath(ovalIn: CGRect(x: rect.minX + 17, y: rect.midY - 3, width: 6, height: 6)).fill()
        let inner = CGRect(x: rect.minX + 32, y: rect.minY, width: rect.width - 48, height: rect.height)
        var detailWidth: CGFloat = 0
        if !row.detail.isEmpty {
          let detail = attributed(row.detail, size: 11, weight: .regular, white: 0.5 * alpha, alignment: .right)
          detailWidth = min(ceil(detail.size().width), inner.width * 0.42)
          detail.draw(with: centered(
            CGRect(x: inner.maxX - detailWidth, y: inner.minY, width: detailWidth, height: inner.height), 11),
            options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
        }
        let titleWidth = inner.width - (detailWidth > 0 ? detailWidth + 12 : 0)
        draw(row.title, size: 13, weight: .regular, white: 0.92 * alpha,
             in: CGRect(x: inner.minX, y: inner.minY, width: titleWidth, height: inner.height))
      case .more(let count):
        draw("\(count) more", size: 11, weight: .regular, white: 0.45 * alpha,
             in: CGRect(x: rect.minX + 32, y: rect.minY, width: rect.width - 48, height: rect.height))
      }
    }
  }

  private func attributed(
    _ text: String, size: CGFloat, weight: NSFont.Weight, white: CGFloat, alignment: NSTextAlignment = .left
  ) -> NSAttributedString {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingTail
    paragraph.alignment = alignment
    return NSAttributedString(string: text, attributes: [
      .font: NSFont.systemFont(ofSize: size, weight: weight),
      .foregroundColor: NSColor(white: 1, alpha: white),
      .paragraphStyle: paragraph,
    ])
  }

  /// One line of text, vertically centred in `box`.
  private func centered(_ box: CGRect, _ size: CGFloat) -> CGRect {
    let line = ceil(NSFont.systemFont(ofSize: size).boundingRectForFont.height)
    return CGRect(x: box.minX, y: box.midY - line / 2, width: box.width, height: line)
  }

  private func draw(_ text: String, size: CGFloat, weight: NSFont.Weight, white: CGFloat, in box: CGRect) {
    attributed(text, size: size, weight: weight, white: white)
      .draw(with: centered(box, size), options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
  }

  // MARK: VoiceOver

  override func isAccessibilityElement() -> Bool { false }
  override func accessibilityRole() -> NSAccessibility.Role? { .group }
  override func accessibilityLabel() -> String? { "Manor status" }

  static func summary(_ rest: Rest) -> String {
    switch rest.kind {
    case .needs: return rest.count == 1 ? "1 needs you" : "\(rest.count) need you"
    case .working: return "\(rest.count) working"
    case .done: return "\(rest.count) done"
    }
  }

  /// What VoiceOver reads, top to bottom: the summary, then every row while the list is open.
  var spokenLabels: [String] {
    (accessibilityChildren() ?? []).compactMap { ($0 as? NSAccessibilityElement)?.accessibilityLabel() }
  }

  /// The elements VoiceOver was handed, kept for as long as they still describe the
  /// surface: it holds on to them between its questions and presses one later.
  private var spoken: (layout: Layout, open: Bool, frame: CGRect, children: [Any])?

  override func accessibilityChildren() -> [Any]? {
    guard let layout, layout.state.rest != nil, let window else { return [] }
    let open = shapeProgress >= 1
    if let spoken, spoken.layout == layout, spoken.open == open, spoken.frame == window.frame { return spoken.children }
    let children = spokenChildren(layout, in: window)
    spoken = (layout, open, window.frame, children)
    return children
  }

  private func spokenChildren(_ layout: Layout, in window: NSWindow) -> [Any] {
    guard let rest = layout.state.rest else { return [] }
    func onScreen(_ rect: CGRect) -> CGRect { window.convertToScreen(convert(rect, to: nil)) }
    let summary = PressElement()
    summary.setAccessibilityRole(.button)
    summary.setAccessibilityLabel("Manor, \(NotchView.summary(rest))")
    summary.setAccessibilityHelp(shapeProgress >= 1 ? "Closes the list" : "Opens the list")
    summary.setAccessibilityParent(self)
    summary.setAccessibilityFrame(onScreen(layout.shape(progress: 0, in: bounds.width)))
    summary.onPress = { [weak self] in self?.onToggle?() }
    guard shapeProgress >= 1 else { return [summary] }

    var children: [Any] = [summary]
    var group = ""
    for (line, rect) in layout.lineRects(in: bounds.width) {
      switch line {
      case .header(let label, _):
        group = label
      case .row(let row, _):
        let element = PressElement()
        element.setAccessibilityRole(.button)
        element.setAccessibilityLabel([row.title, row.detail, group].filter { !$0.isEmpty }.joined(separator: ", "))
        element.setAccessibilityHelp("Opens this chat in Manor")
        element.setAccessibilityParent(self)
        element.setAccessibilityFrame(onScreen(rect))
        element.onPress = { [weak self] in self?.onOpenRow?(row) }
        children.append(element)
      case .more(let count):
        let element = NSAccessibilityElement()
        element.setAccessibilityRole(.staticText)
        element.setAccessibilityLabel("\(count) more")
        element.setAccessibilityParent(self)
        element.setAccessibilityFrame(onScreen(rect))
        children.append(element)
      }
    }
    return children
  }
}
