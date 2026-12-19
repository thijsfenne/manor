import AppKit

// Manor's status surface at the top of the screen. The desktop app starts this
// process, writes the state as JSON lines on its standard input and reads row clicks
// from its standard output. When that input closes, the app is gone and so is this.

if CommandLine.arguments.contains("--selftest") { exit(runSelfTest()) }

signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
// A process its frontmost parent starts becomes the active app when it shows a window
// while it launches, which would take the keyboard from Manor. A process that may not be
// activated is passed over, so it launches as one, and only later becomes an app whose
// panel takes the pointer: no Dock icon, no menu bar of its own.
app.setActivationPolicy(.prohibited)
DispatchQueue.main.asyncAfter(deadline: .now() + 1) { app.setActivationPolicy(.accessory) }

#if MANOR_NOTCH_DEBUG
let environment = ProcessInfo.processInfo.environment
// A verification run can ask for the shape a display without a notch gets.
let plain = environment["MANOR_NOTCH_DEBUG_PLAIN"] == "1"
#else
let plain = false
#endif
let controller = NotchController(plain: plain) { line in
  print(line)
  fflush(stdout)
}
#if MANOR_NOTCH_DEBUG
var debug: DebugDriver?
if let folder = environment["MANOR_NOTCH_DEBUG_DIR"], !folder.isEmpty {
  debug = DebugDriver(folder: URL(fileURLWithPath: folder), controller: controller)
}
#endif

let reader = Thread {
  while let line = readLine(strippingNewline: true) {
    guard let message = decodeInbound(line), message.type == "state" else { continue }
    let state = message.state ?? .empty
    DispatchQueue.main.async { controller.apply(state) }
  }
  exit(0)
}
reader.start()

print(outboundLine(["type": "ready"]))
fflush(stdout)
app.run()
