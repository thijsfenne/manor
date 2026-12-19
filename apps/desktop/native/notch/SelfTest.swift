import AppKit

/// Holds the layout, the wire format and the view's hit test to fixed numbers. Run by
/// `manor-notch --selftest`; prints the first failure and exits 1, or `ok`.
func runSelfTest() -> Int32 {
  var failures: [String] = []
  func expect(_ condition: Bool, _ what: String) { if !condition { failures.append(what) } }

  let line = #"{"type":"state","state":{"rest":{"kind":"needs","count":2},"groups":[{"id":"needs","label":"Needs you","rows":[{"chatId":"a","title":"Fix login","detail":"Website"},{"chatId":"b","title":"Marlow","detail":""}]},{"id":"working","label":"Working","rows":[{"chatId":"c","title":"Draft plan","detail":"Website"}]},{"id":"done","label":"Done","rows":[]}],"more":3}}"#
  let state = decodeInbound(line)?.state
  expect(state?.rest == Rest(kind: .needs, count: 2), "decodes the count")
  expect(state?.groups.count == 3 && state?.more == 3, "decodes groups and the overflow")
  expect(decodeInbound("not json") == nil, "refuses a line that is not JSON")
  expect(outboundLine(["type": "open", "chatId": "a\"b"]) == #"{"chatId":"a\"b","type":"open"}"#, "writes one escaped JSON line")
  guard let state else { print("FAILED: \(failures.joined(separator: "; "))"); return 1 }

  let screen = CGRect(x: 0, y: 0, width: 1800, height: 1169)
  let notched = Layout(
    metrics: ScreenMetrics(frame: screen, notch: CGRect(x: 790, y: 1131, width: 220, height: 38), barHeight: 38),
    state: state)
  expect(notched.restSize == CGSize(width: 288, height: 38), "notch: the shape adds a wing on each side")
  expect(notched.frame(notched.restSize) == CGRect(x: 756, y: 1131, width: 288, height: 38), "notch: flush with the top, centred on the notch")
  // Two headers, three rows and the overflow line; the empty group has no header.
  expect(notched.lines.count == 6, "an empty group draws nothing")
  expect(notched.openSize == CGSize(width: 380, height: 38 + 4 + 24 + 30 + 30 + 24 + 30 + 24 + 8), "open: the list hangs under the notch")
  expect(notched.frame(notched.openSize).maxY == screen.maxY, "open: still flush with the top")
  expect(notched.shape(progress: 0, in: 380) == CGRect(x: 46, y: 0, width: 288, height: 38), "closed shape sits centred in the open window")
  let wings = notched.wings(in: 380)
  expect(wings.mark.maxX == 80 && wings.count.minX == 300, "mark and count sit beside the notch, not under it")

  let plain = Layout(metrics: ScreenMetrics(frame: screen, notch: nil, barHeight: 24), state: state)
  expect(plain.restSize == CGSize(width: 72, height: 24), "no notch: a small shape as high as the menu bar")
  expect(plain.frame(plain.restSize).midX == screen.midX, "no notch: top centre")

  expect(Easing.arrive.value(0) == 0 && Easing.arrive.value(1) == 1, "easing starts and ends on its value")
  expect(Easing.arrive.value(0.5) > 0.9 && Easing.leave.value(0.5) < 0.4, "arrive runs ahead, leave starts slow")
  expect(NotchView.countText(120) == "99+", "a count past 99 stays two digits")
  expect(NotchView.summary(Rest(kind: .needs, count: 1)) == "1 needs you", "the summary reads as a sentence")

  _ = NSApplication.shared
  var opened: [String] = []
  let controller = NotchController(plain: false) { opened.append($0) }
  controller.apply(state)
  controller.view.layout = notched
  controller.panel.setFrame(notched.frame(notched.openSize), display: false)
  controller.view.shapeProgress = 1
  let rows = controller.view.rows
  expect(rows.count == 3, "three rows to hit")
  expect(controller.view.rowIndex(at: CGPoint(x: rows[2].1.midX, y: rows[2].1.midY)) == 2, "a point in the third row hits it")
  expect(controller.view.rowIndex(at: CGPoint(x: 190, y: 10)) == nil, "the top bar is no row")
  controller.view.press(row: 2)
  expect(opened == [#"{"chatId":"c","type":"open"}"#], "a pressed row names its chat")
  expect(controller.view.spokenLabels == [
    "Manor, 2 need you", "Fix login, Website, Needs you", "Marlow, Needs you", "Draft plan, Website, Working", "3 more",
  ], "VoiceOver reads the summary and every row")
  let spoken = controller.view.accessibilityChildren() ?? []
  let again = controller.view.accessibilityChildren() ?? []
  expect(spoken.count == 5 && zip(spoken, again).allSatisfy { ($0 as AnyObject) === ($1 as AnyObject) }, "VoiceOver gets the same elements when it asks again")
  _ = (spoken[3] as? NSAccessibilityElement)?.accessibilityPerformPress()
  expect(opened.last == #"{"chatId":"c","type":"open"}"#, "VoiceOver's press on a row names its chat")
  expect(!controller.panel.canBecomeKey && !controller.panel.canBecomeMain, "the panel can never hold the keyboard")
  expect(controller.panel.styleMask.contains(.nonactivatingPanel), "a click does not activate this process")
  expect(!controller.panel.collectionBehavior.contains(.fullScreenAuxiliary), "it stays out of full-screen Spaces")
  controller.apply(.empty)
  expect(!controller.panel.isVisible, "nothing active: no window")

  if failures.isEmpty { print("ok"); return 0 }
  print("FAILED: \(failures.joined(separator: "; "))")
  return 1
}
