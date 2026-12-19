import AppKit

/// A panel that can never hold the keyboard. With `.nonactivatingPanel` a click on it
/// does not bring this process forward either, so the app the user works in keeps focus.
final class NotchPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }

  /// AppKit keeps a window below the menu bar. This one belongs in it.
  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

/// Owns the one window: where it sits, when it shows, and how it opens and closes.
final class NotchController {
  /// Just above the menu bar and its status items, below menus, alerts and the lock screen.
  static let level = NSWindow.Level(rawValue: NSWindow.Level.mainMenu.rawValue + 2)
  static let openSeconds = 0.22
  static let closeSeconds = 0.16
  static let fadeSeconds = 0.12
  /// How long the pointer rests on the shape before the list opens, so a pass through
  /// the menu bar opens nothing.
  static let hoverSeconds = 0.12

  let panel: NotchPanel
  let view = NotchView()
  private(set) var state = SurfaceState.empty
  private(set) var isOpen = false
  /// Opened without a pointer on it (VoiceOver's press), so a pointer elsewhere does not close it.
  private(set) var pinned = false
  /// A row was just clicked: the pointer still resting on the shape must not open the list again.
  private var suppressed = false
  private var hoverTimer: Timer?
  private var watchTimer: Timer?
  private var animation: Timer?
  private var observers: [(NotificationCenter, NSObjectProtocol)] = []
  private let plain: Bool
  private let emit: (String) -> Void

  /// `plain` treats every screen as one without a notch, to look at that shape on a notched Mac.
  init(plain: Bool, emit: @escaping (String) -> Void) {
    self.plain = plain
    self.emit = emit
    panel = NotchPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    // On every Space, still through Mission Control, never in the window cycle. Without
    // `.fullScreenAuxiliary` it stays out of full-screen Spaces: nothing draws over a
    // full-screen app.
    panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
    panel.hidesOnDeactivate = false
    // After `isFloatingPanel`, which sets a level of its own.
    panel.isFloatingPanel = true
    panel.level = NotchController.level
    panel.isMovable = false
    panel.isReleasedWhenClosed = false
    panel.isExcludedFromWindowsMenu = true
    panel.animationBehavior = .none
    panel.title = "Manor status"
    panel.contentView = view

    view.onEnter = { [weak self] in self?.pointerEntered() }
    view.onExit = { [weak self] in self?.pointerExited() }
    view.onOpenRow = { [weak self] row in self?.openRow(row) }
    view.onToggle = { [weak self] in self?.toggleFromAccessibility() }

    let app = NotificationCenter.default
    let workspace = NSWorkspace.shared.notificationCenter
    observe(app, NSApplication.didChangeScreenParametersNotification) { $0.relayout() }
    // A display can come back at another size or not at all, and reports it late.
    for name in [NSWorkspace.didWakeNotification, NSWorkspace.screensDidWakeNotification] {
      observe(workspace, name) { controller in
        controller.relayout()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak controller] in controller?.relayout() }
      }
    }
    for name in [
      NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification,
      NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.sessionDidResignActiveNotification,
    ] {
      observe(workspace, name) { $0.closeNow() }
    }
  }

  deinit { for (center, token) in observers { center.removeObserver(token) } }

  private func observe(_ center: NotificationCenter, _ name: Notification.Name, _ run: @escaping (NotchController) -> Void) {
    let token = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
      if let self { run(self) }
    }
    observers.append((center, token))
  }

  // MARK: Screen

  /// The screen the surface belongs on: the one with a notch, else the one with the menu bar.
  static func currentMetrics(plain: Bool) -> ScreenMetrics? {
    let screens = NSScreen.screens
    guard let primary = screens.first else { return nil }
    if plain { return ScreenMetrics(frame: primary.frame, notch: nil, barHeight: NSStatusBar.system.thickness) }
    for screen in screens {
      let top = screen.safeAreaInsets.top
      guard top > 0, let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea else { continue }
      let width = screen.frame.width - left.width - right.width
      guard width > 0 else { continue }
      let notch = CGRect(x: screen.frame.minX + left.width, y: screen.frame.maxY - top, width: width, height: top)
      return ScreenMetrics(frame: screen.frame, notch: notch, barHeight: top)
    }
    let bar = primary.frame.maxY - primary.visibleFrame.maxY
    return ScreenMetrics(frame: primary.frame, notch: nil, barHeight: bar > 0 ? bar : NSStatusBar.system.thickness)
  }

  // MARK: State

  func apply(_ next: SurfaceState) {
    guard next != state else { return }
    state = next
    relayout()
  }

  /// Puts the window where the current screens and state say, or takes it off screen.
  func relayout() {
    guard state.rest != nil, let metrics = NotchController.currentMetrics(plain: plain) else {
      hide()
      return
    }
    let layout = Layout(metrics: metrics, state: state)
    view.layout = layout
    panel.setFrame(layout.frame(isOpen || animation != nil ? layout.openSize : layout.restSize), display: true)
    if !panel.isVisible { panel.orderFrontRegardless() }
  }

  private func hide() {
    stopTimers()
    isOpen = false
    pinned = false
    suppressed = false
    view.shapeProgress = 0
    view.contentAlpha = 0
    view.hoverRow = nil
    view.layout = nil
    panel.orderOut(nil)
  }

  private func stopTimers() {
    for timer in [hoverTimer, watchTimer, animation] { timer?.invalidate() }
    hoverTimer = nil
    watchTimer = nil
    animation = nil
  }

  // MARK: Pointer

  func pointerInside() -> Bool { panel.isVisible && panel.frame.contains(NSEvent.mouseLocation) }

  private func pointerEntered() {
    guard !isOpen, !suppressed, state.rest != nil else { return }
    hoverTimer?.invalidate()
    hoverTimer = Timer.scheduledTimer(withTimeInterval: NotchController.hoverSeconds, repeats: false) { [weak self] _ in
      guard let self, self.pointerInside() else { return }
      self.open()
    }
  }

  private func pointerExited() {
    // Resizing the window under a still pointer can report a leave that did not happen.
    if pointerInside() { return }
    hoverTimer?.invalidate()
    hoverTimer = nil
    suppressed = false
    if isOpen && !pinned { close() }
  }

  private func openRow(_ row: Row) {
    emit(outboundLine(["type": "open", "chatId": row.chatId]))
    suppressed = true
    close()
  }

  private func toggleFromAccessibility() {
    if isOpen {
      close()
    } else {
      pinned = true
      open()
    }
  }

  // MARK: Opening and closing

  func open(pinned pin: Bool = false) {
    guard !isOpen, let layout = view.layout else { return }
    if pin { pinned = true }
    isOpen = true
    panel.setFrame(layout.frame(layout.openSize), display: true)
    animate(to: 1) {}
    // A leave the window never reported (a Space switch, a display change) still closes it.
    watchTimer?.invalidate()
    watchTimer = Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { [weak self] _ in
      guard let self, self.isOpen, !self.pinned, !self.pointerInside() else { return }
      self.close()
    }
  }

  func close() {
    guard isOpen else { return }
    isOpen = false
    pinned = false
    watchTimer?.invalidate()
    watchTimer = nil
    view.hoverRow = nil
    animate(to: 0) { [weak self] in self?.settleClosed() }
  }

  /// Closed at once, for a moment when nobody watches the motion: sleep, another Space.
  func closeNow() {
    guard isOpen || animation != nil else { return }
    isOpen = false
    pinned = false
    stopTimers()
    view.hoverRow = nil
    view.shapeProgress = 0
    view.contentAlpha = 0
    settleClosed()
  }

  private func settleClosed() {
    if let layout = view.layout { panel.setFrame(layout.frame(layout.restSize), display: true) }
    if !pointerInside() { suppressed = false }
  }

  /// Moves the shape on the app's own curves. With Reduce Motion the shape does not
  /// travel: it is at its new size at once and the list fades in briefly.
  private func animate(to target: CGFloat, completion: @escaping () -> Void) {
    animation?.invalidate()
    animation = nil
    let reduce = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    if reduce {
      view.shapeProgress = target
      if target == 0 {
        view.contentAlpha = 0
        completion()
        return
      }
    }
    let from = view.shapeProgress
    let fromAlpha = view.contentAlpha
    let duration = reduce ? NotchController.fadeSeconds : target == 1 ? NotchController.openSeconds : NotchController.closeSeconds
    let easing = target == 1 ? Easing.arrive : Easing.leave
    let start = CACurrentMediaTime()
    let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] timer in
      guard let self else { timer.invalidate(); return }
      let t = min(1, (CACurrentMediaTime() - start) / duration)
      if reduce {
        self.view.contentAlpha = fromAlpha + (1 - fromAlpha) * CGFloat(t)
      } else {
        let progress = t >= 1 ? target : from + (target - from) * CGFloat(easing.value(t))
        self.view.shapeProgress = progress
        self.view.contentAlpha = max(0, min(1, (progress - 0.35) / 0.65))
      }
      if t >= 1 {
        timer.invalidate()
        self.animation = nil
        NSAccessibility.post(element: self.view, notification: .layoutChanged)
        completion()
      }
    }
    animation = timer
    RunLoop.main.add(timer, forMode: .common)
  }
}
