import Foundation

/// What a count or a row is about. The words and the grouping are decided by the
/// app's shared status rules; this process only draws what it is handed.
enum Tone: String, Codable {
  case needs, working, done
}

/// The count beside the mark while the list is closed.
struct Rest: Codable, Equatable {
  let kind: Tone
  let count: Int
}

struct Row: Codable, Equatable {
  let chatId: String
  let title: String
  /// The project or the agent; empty when the title already says it.
  let detail: String
}

struct Group: Codable, Equatable {
  let id: Tone
  let label: String
  let rows: [Row]
}

struct SurfaceState: Codable, Equatable {
  /// Nil while nothing is active: then no window is on screen at all.
  let rest: Rest?
  let groups: [Group]
  /// Rows that did not fit under the limit.
  let more: Int

  static let empty = SurfaceState(rest: nil, groups: [], more: 0)
}

/// One line the app writes to this process.
struct Inbound: Decodable {
  let type: String
  let state: SurfaceState?
}

func decodeInbound(_ line: String) -> Inbound? {
  guard let data = line.data(using: .utf8) else { return nil }
  return try? JSONDecoder().decode(Inbound.self, from: data)
}

/// One line this process writes back, as JSON.
func outboundLine(_ fields: [String: String]) -> String {
  let data = (try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])) ?? Data("{}".utf8)
  return String(decoding: data, as: UTF8.self)
}
