import Darwin
import EventKit
import Foundation

/**
 * Apple Calendar and Reminders for Manor's connectors, on the Mac's own EventKit.
 *
 * macOS holds the app that started a process responsible for what it asks, so the
 * permission prompt carries Manor's name and System Settings lists Manor. Only
 * `access request` may show that prompt. Every other command fails when access is
 * missing, so a turn or a restart never makes one appear out of nowhere.
 *
 * JSON goes to stdout; a failure is one `Error:` line on stderr and exit code 1. The
 * reminder commands take remindctl's arguments and print its fields, so the server
 * reads and writes them through the code it already has.
 */

struct Failure: Error { let message: String }

let store = EKEventStore()

// MARK: Arguments and output

struct Arguments {
  private var values: [String: [String]] = [:]
  private(set) var positional: [String] = []

  private static let switches: Set<String> = ["json", "no-input", "no-color", "force"]

  init(_ raw: ArraySlice<String>) throws {
    var rest = Array(raw)
    while !rest.isEmpty {
      let item = rest.removeFirst()
      guard item.hasPrefix("--") else { positional.append(item); continue }
      let name = String(item.dropFirst(2))
      if Arguments.switches.contains(name) { continue }
      guard !rest.isEmpty else { throw Failure(message: "\(item) needs a value.") }
      values[name, default: []].append(rest.removeFirst())
    }
  }

  func one(_ name: String) -> String? { values[name]?.last }
  func all(_ name: String) -> [String] { values[name] ?? [] }
  func need(_ name: String) throws -> String {
    guard let value = one(name) else { throw Failure(message: "--\(name) is missing.") }
    return value
  }
  /** Milliseconds since 1970, the way the server counts. */
  func instant(_ name: String) throws -> Date {
    guard let value = Double(try need(name)) else { throw Failure(message: "--\(name) is not a time.") }
    return Date(timeIntervalSince1970: value / 1000)
  }
}

func printJSON(_ value: Any) throws {
  let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

let stamp: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime]
  return formatter
}()

func milliseconds(_ date: Date) -> Int { Int((date.timeIntervalSince1970 * 1000).rounded()) }

func dayFormatter() -> DateFormatter {
  let formatter = DateFormatter()
  formatter.calendar = Calendar(identifier: .gregorian)
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.dateFormat = "yyyy-MM-dd"
  return formatter
}

// MARK: Access

func entity(_ name: String?) throws -> EKEntityType {
  switch name {
  case "calendar": return .event
  case "reminders": return .reminder
  default: throw Failure(message: "Say calendar or reminders.")
  }
}

func accessName(_ type: EKEntityType) -> String {
  let status = EKEventStore.authorizationStatus(for: type)
  if #available(macOS 14.0, *) {
    // Adding without reading is not enough for either connector.
    if status == .fullAccess { return "granted" }
    if status == .writeOnly { return "denied" }
  }
  switch status {
  case .notDetermined: return "undetermined"
  case .restricted: return "restricted"
  case .denied: return "denied"
  default: return "granted"
  }
}

func requestAccess(_ type: EKEntityType) -> String {
  guard accessName(type) == "undetermined" else { return accessName(type) }
  let answered = DispatchSemaphore(value: 0)
  let done: (Bool, Error?) -> Void = { _, _ in answered.signal() }
  if #available(macOS 14.0, *) {
    if type == .event { store.requestFullAccessToEvents(completion: done) }
    else { store.requestFullAccessToReminders(completion: done) }
  } else {
    store.requestAccess(to: type, completion: done)
  }
  answered.wait()
  return accessName(type)
}

func needAccess(_ type: EKEntityType) throws {
  guard accessName(type) == "granted" else {
    let name = type == .event ? "Calendars" : "Reminders"
    throw Failure(message: "Manor has no access to \(name). Switch on Manor in System Settings, Privacy & Security, \(name).")
  }
}

// MARK: Calendar

func calendars() throws -> [EKCalendar] {
  try needAccess(.event)
  return store.calendars(for: .event)
}

func listCalendars() throws {
  try printJSON(try calendars().map { calendar in
    ["id": calendar.calendarIdentifier, "title": calendar.title, "writable": calendar.allowsContentModifications] as [String: Any]
  })
}

func listEvents(_ arguments: Arguments) throws {
  let ids = Set(arguments.all("calendar-id"))
  let chosen = try calendars().filter { ids.isEmpty || ids.contains($0.calendarIdentifier) }
  // An empty list means every calendar to EventKit, so nothing chosen is answered here.
  guard !chosen.isEmpty else { return try printJSON([Any]()) }
  let predicate = store.predicateForEvents(withStart: try arguments.instant("from"), end: try arguments.instant("to"), calendars: chosen)
  let day = dayFormatter()
  let events = store.events(matching: predicate).filter { $0.status != .canceled }
  try printJSON(events.map { event -> [String: Any] in
    var row: [String: Any] = [
      "title": event.title ?? "",
      "calendar": event.calendar.title,
      "allDay": event.isAllDay,
      "start": milliseconds(event.startDate),
      "end": milliseconds(event.endDate),
      "free": event.availability == .free,
    ]
    if let location = event.location, !location.isEmpty { row["location"] = location }
    if event.isAllDay {
      row["firstDay"] = day.string(from: event.startDate)
      // The end of an all-day event is the last second of its last day, or the midnight after it.
      row["lastDay"] = day.string(from: max(event.startDate, event.endDate.addingTimeInterval(-1)))
    }
    return row
  })
}

func createEvent(_ arguments: Arguments) throws {
  let id = try arguments.need("calendar-id")
  guard let calendar = try calendars().first(where: { $0.calendarIdentifier == id }) else {
    throw Failure(message: "That calendar no longer exists.")
  }
  guard calendar.allowsContentModifications else { throw Failure(message: "The calendar “\(calendar.title)” cannot be changed.") }
  let event = EKEvent(eventStore: store)
  event.calendar = calendar
  event.title = try arguments.need("title")
  if let first = arguments.one("first-day") {
    let day = dayFormatter()
    guard let start = day.date(from: first), let end = day.date(from: arguments.one("last-day") ?? first) else {
      throw Failure(message: "A day must be YYYY-MM-DD.")
    }
    event.isAllDay = true
    event.startDate = start
    event.endDate = end
  } else {
    event.startDate = try arguments.instant("start")
    event.endDate = try arguments.instant("end")
  }
  event.location = arguments.one("location")
  event.notes = arguments.one("notes")
  try store.save(event, span: .thisEvent, commit: true)
  try printJSON(["id": event.calendarItemIdentifier])
}

// MARK: Reminders

func reminderLists() throws -> [EKCalendar] {
  try needAccess(.reminder)
  return store.calendars(for: .reminder)
}

/**
 * Whether other people see this list. EventKit has no public answer, so it is asked by
 * name, and a macOS that stops answering makes every list count as shared: bots may not
 * delete from a shared list, and that rule has to fail closed.
 */
func isShared(_ list: EKCalendar) -> Bool {
  let key = "sharingStatus"
  guard list.responds(to: NSSelectorFromString(key)), let status = list.value(forKey: key) as? Int else { return true }
  return status != 0
}

func fetchReminders(_ predicate: NSPredicate) -> [EKReminder] {
  let answered = DispatchSemaphore(value: 0)
  var found: [EKReminder] = []
  store.fetchReminders(matching: predicate) { reminders in
    found = reminders ?? []
    answered.signal()
  }
  answered.wait()
  return found
}

let priorities: [String: Int] = ["none": 0, "high": 1, "medium": 5, "low": 9]

func priorityName(_ value: Int) -> String {
  switch value {
  case 1...4: return "high"
  case 5: return "medium"
  case 6...9: return "low"
  default: return "none"
  }
}

func row(_ reminder: EKReminder) -> [String: Any] {
  var row: [String: Any] = [
    "id": reminder.calendarItemIdentifier,
    "listID": reminder.calendar.calendarIdentifier,
    "title": reminder.title ?? "",
    "isCompleted": reminder.isCompleted,
    "priority": priorityName(reminder.priority),
  ]
  if let notes = reminder.notes { row["notes"] = notes }
  if let created = reminder.creationDate { row["creationDate"] = stamp.string(from: created) }
  if let completed = reminder.completionDate { row["completionDate"] = stamp.string(from: completed) }
  if let due = reminder.dueDateComponents, let date = Calendar(identifier: .gregorian).date(from: due) {
    row["dueDate"] = stamp.string(from: date)
    row["dueDateIsAllDay"] = due.hour == nil
  }
  return row
}

func listReminderLists() throws {
  let lists = try reminderLists()
  let open = Dictionary(grouping: fetchReminders(store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil))) {
    $0.calendar.calendarIdentifier
  }
  try printJSON(lists.map { list in
    [
      "id": list.calendarIdentifier,
      "title": list.title,
      "reminderCount": open[list.calendarIdentifier]?.count ?? 0,
      "shared": isShared(list),
    ] as [String: Any]
  })
}

func showReminders(_ arguments: Arguments) throws {
  let lists = try reminderLists()
  var chosen: [EKCalendar]?
  if let id = arguments.one("list-id") {
    let matches = lists.filter { $0.calendarIdentifier == id }
    guard !matches.isEmpty else { throw Failure(message: "That list no longer exists.") }
    chosen = matches
  }
  let predicate: NSPredicate
  switch arguments.positional.first {
  case "open": predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: chosen)
  case "completed": predicate = store.predicateForCompletedReminders(withCompletionDateStarting: nil, ending: nil, calendars: chosen)
  case "all": predicate = store.predicateForReminders(in: chosen)
  default: throw Failure(message: "Say open, completed or all.")
  }
  try printJSON(fetchReminders(predicate).map(row))
}

/** `YYYY-MM-DD` for a day, `YYYY-MM-DD HH:MM` (or with a `T`) for a time, on this Mac's clock. */
func dueComponents(_ text: String) throws -> DateComponents {
  let parts = text.split(whereSeparator: { " T".contains($0) })
  let day = parts.first.map { $0.split(separator: "-").compactMap { Int($0) } } ?? []
  guard day.count == 3 else { throw Failure(message: "A due date must be YYYY-MM-DD, with or without HH:MM.") }
  var components = DateComponents(year: day[0], month: day[1], day: day[2])
  components.calendar = Calendar(identifier: .gregorian)
  if parts.count > 1 {
    let time = parts[1].split(separator: ":").compactMap { Int($0) }
    guard time.count >= 2 else { throw Failure(message: "A due time must be HH:MM.") }
    components.timeZone = .current
    components.hour = time[0]
    components.minute = time[1]
  }
  guard components.date != nil else { throw Failure(message: "\(text) is not a date.") }
  return components
}

func addReminder(_ arguments: Arguments) throws {
  let id = try arguments.need("list-id")
  guard let list = try reminderLists().first(where: { $0.calendarIdentifier == id }) else {
    throw Failure(message: "That list no longer exists.")
  }
  let reminder = EKReminder(eventStore: store)
  reminder.calendar = list
  reminder.title = try arguments.need("title")
  reminder.notes = arguments.one("notes")
  if let due = arguments.one("due") { reminder.dueDateComponents = try dueComponents(due) }
  // EventKit only notifies with an alarm; Reminders adds one itself.
  if let alarm = arguments.one("alarm"), let at = try dueComponents(alarm).date { reminder.addAlarm(EKAlarm(absoluteDate: at)) }
  if let priority = arguments.one("priority") { reminder.priority = priorities[priority] ?? 0 }
  try store.save(reminder, commit: true)
  try printJSON(row(reminder))
}

func reminder(_ arguments: Arguments) throws -> EKReminder {
  try needAccess(.reminder)
  guard let id = arguments.positional.first, let found = store.calendarItem(withIdentifier: id) as? EKReminder else {
    throw Failure(message: "That reminder no longer exists.")
  }
  return found
}

func completeReminder(_ arguments: Arguments) throws {
  let found = try reminder(arguments)
  found.isCompleted = true
  try store.save(found, commit: true)
  try printJSON(row(found))
}

func deleteReminder(_ arguments: Arguments) throws {
  let found = try reminder(arguments)
  let id = found.calendarItemIdentifier
  // Checked again here, beside the write: the server's own check read the list earlier.
  guard !isShared(found.calendar) else { throw Failure(message: "“\(found.calendar.title)” is shared, so nothing was deleted.") }
  try store.remove(found, commit: true)
  try printJSON(["id": id])
}

/** No store is read and no permission asked, so a build can run it anywhere. */
func selfTest() throws {
  guard try dueComponents("2026-03-01").hour == nil, try dueComponents("2026-03-01 09:30").minute == 30 else {
    throw Failure(message: "Due dates are read wrong.")
  }
  guard priorityName(priorities["medium"]!) == "medium" else { throw Failure(message: "Priorities do not round trip.") }
  let list = EKCalendar(for: .reminder, eventStore: store)
  guard list.responds(to: NSSelectorFromString("sharingStatus")) else {
    throw Failure(message: "This macOS does not say which lists are shared.")
  }
  try printJSON(["ok": true])
}

// MARK: Run

do {
  let raw = CommandLine.arguments.dropFirst()
  let command = raw.first
  let arguments = try Arguments(raw.dropFirst())
  switch command {
  case "access":
    let type = try entity(arguments.positional.dropFirst().first)
    switch arguments.positional.first {
    case "status": try printJSON(["access": accessName(type)])
    case "request": try printJSON(["access": requestAccess(type)])
    default: throw Failure(message: "Say access status or access request.")
    }
  case "calendars": try listCalendars()
  case "events": try listEvents(arguments)
  case "create-event": try createEvent(arguments)
  case "list": try listReminderLists()
  case "show": try showReminders(arguments)
  case "add": try addReminder(arguments)
  case "complete": try completeReminder(arguments)
  case "delete": try deleteReminder(arguments)
  case "--selftest": try selfTest()
  default: throw Failure(message: "Unknown command.")
  }
} catch {
  let message = (error as? Failure)?.message ?? error.localizedDescription
  FileHandle.standardError.write(Data("Error: \(message)\n".utf8))
  exit(1)
}
