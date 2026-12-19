import CoreGraphics
import Foundation

/// The screen the surface hangs from, in AppKit's global coordinates (origin bottom left).
struct ScreenMetrics: Equatable {
  let frame: CGRect
  /// The camera housing, when the screen has one.
  let notch: CGRect?
  /// The menu bar's height, which is the shape's height on a screen without a notch.
  let barHeight: CGFloat
}

/// One line of the open list.
enum Line: Equatable {
  case header(String, Tone)
  case row(Row, Tone)
  case more(Int)

  var height: CGFloat {
    switch self {
    case .header: return 24
    case .row: return 30
    case .more: return 24
    }
  }
}

/// Every size and position the surface has, worked out from the screen and the state.
/// Pure, so the self test can hold it to the numbers without a window.
struct Layout: Equatable {
  /// The room beside the notch for the mark on one side and the count on the other.
  static let wing: CGFloat = 34
  /// Between the two on a screen without a notch.
  static let plainGap: CGFloat = 4
  static let openWidth: CGFloat = 380
  static let listPadTop: CGFloat = 4
  static let listPadBottom: CGFloat = 8
  static let restRadius: CGFloat = 10
  static let openRadius: CGFloat = 18

  let metrics: ScreenMetrics
  let state: SurfaceState

  var topHeight: CGFloat { metrics.notch?.height ?? metrics.barHeight }
  var innerWidth: CGFloat { metrics.notch?.width ?? Layout.plainGap }
  var centerX: CGFloat { metrics.notch?.midX ?? metrics.frame.midX }

  var lines: [Line] {
    var lines: [Line] = []
    for group in state.groups where !group.rows.isEmpty {
      lines.append(.header(group.label, group.id))
      lines.append(contentsOf: group.rows.map { .row($0, group.id) })
    }
    if state.more > 0 { lines.append(.more(state.more)) }
    return lines
  }

  var restSize: CGSize { CGSize(width: innerWidth + 2 * Layout.wing, height: topHeight) }

  var openSize: CGSize {
    let list = lines.reduce(CGFloat(0)) { $0 + $1.height }
    return CGSize(
      width: max(Layout.openWidth, restSize.width),
      height: topHeight + Layout.listPadTop + list + Layout.listPadBottom)
  }

  /// A window frame of that size, centred on the notch and flush with the screen's top edge.
  func frame(_ size: CGSize) -> CGRect {
    CGRect(
      x: (centerX - size.width / 2).rounded(),
      y: metrics.frame.maxY - size.height,
      width: size.width,
      height: size.height)
  }

  /// The shape at `progress` (0 closed, 1 open) inside a view `width` wide whose top is y 0.
  func shape(progress: CGFloat, in width: CGFloat) -> CGRect {
    let w = restSize.width + (openSize.width - restSize.width) * progress
    let h = restSize.height + (openSize.height - restSize.height) * progress
    return CGRect(x: (width - w) / 2, y: 0, width: w, height: h)
  }

  /// Where each line sits in the open list, in a view `width` wide whose top is y 0.
  func lineRects(in width: CGFloat) -> [(Line, CGRect)] {
    let left = (width - openSize.width) / 2
    var y = topHeight + Layout.listPadTop
    return lines.map { line in
      let rect = CGRect(x: left, y: y, width: openSize.width, height: line.height)
      y += line.height
      return (line, rect)
    }
  }

  /// The mark's and the count's boxes, which stay where they are while the list opens.
  func wings(in width: CGFloat) -> (mark: CGRect, count: CGRect) {
    let mid = width / 2
    let half = innerWidth / 2
    return (
      CGRect(x: mid - half - Layout.wing, y: 0, width: Layout.wing, height: topHeight),
      CGRect(x: mid + half, y: 0, width: Layout.wing, height: topHeight))
  }
}

/// A CSS cubic-bezier timing curve, so the surface moves on the app's own easings.
struct Easing {
  let x1, y1, x2, y2: Double

  /// What arrives where it was always going.
  static let arrive = Easing(x1: 0.16, y1: 1, x2: 0.3, y2: 1)
  /// What gets out of the way.
  static let leave = Easing(x1: 0.42, y1: 0, x2: 1, y2: 1)

  func value(_ t: Double) -> Double {
    if t <= 0 { return 0 }
    if t >= 1 { return 1 }
    func bezier(_ p1: Double, _ p2: Double, _ u: Double) -> Double {
      let v = 1 - u
      return 3 * v * v * u * p1 + 3 * v * u * u * p2 + u * u * u
    }
    // The curve gives x for a parameter; time is x, so the parameter is searched for.
    var low = 0.0, high = 1.0, u = t
    for _ in 0..<24 {
      let x = bezier(x1, x2, u)
      if abs(x - t) < 0.0005 { break }
      if x < t { low = u } else { high = u }
      u = (low + high) / 2
    }
    return bezier(y1, y2, u)
  }
}
