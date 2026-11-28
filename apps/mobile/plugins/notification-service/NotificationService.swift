import Foundation
import Intents
import UserNotifications

/// Rewrites a persona's push as a message from her: her name, and her face as the sender's
/// picture with the app icon small in its corner. The server marks such a push
/// `mutable-content` and names `agentId` and `sender` in its data; the app leaves her face
/// in the app group as `faces/<agentId>`. Anything missing delivers the push as it came.
final class NotificationService: UNNotificationServiceExtension {
  // The donation's answer and the system's timeout arrive on different threads; the lock lets only one deliver.
  private let lock = NSLock()
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var original: UNNotificationContent?

  override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    self.contentHandler = contentHandler
    original = request.content
    guard let intent = Self.messageIntent(for: request.content) else {
      deliver(request.content)
      return
    }
    let interaction = INInteraction(intent: intent, response: nil)
    interaction.direction = .incoming
    interaction.donate { [weak self] _ in
      // A donation the system refused still lets the content be rewritten.
      let updated = (try? request.content.updating(from: intent)) ?? request.content
      self?.deliver(updated)
    }
  }

  override func serviceExtensionTimeWillExpire() {
    if let original { deliver(original) }
  }

  private func deliver(_ content: UNNotificationContent) {
    lock.lock()
    let handler = contentHandler
    contentHandler = nil
    lock.unlock()
    handler?(content)
  }

  private static func messageIntent(for content: UNNotificationContent) -> INSendMessageIntent? {
    // Expo's push service carries the data under `body`; a local test payload may not.
    let data = content.userInfo["body"] as? [AnyHashable: Any] ?? content.userInfo
    guard let agentId = data["agentId"] as? String, let name = data["sender"] as? String,
          let face = faceImage(agentId) else { return nil }
    let sender = INPerson(
      personHandle: INPersonHandle(value: agentId, type: .unknown),
      nameComponents: nil,
      displayName: name,
      image: face,
      contactIdentifier: nil,
      customIdentifier: agentId
    )
    let intent = INSendMessageIntent(
      recipients: nil,
      outgoingMessageType: .outgoingMessageText,
      content: content.body,
      speakableGroupName: nil,
      conversationIdentifier: data["chatId"] as? String ?? agentId,
      serviceName: nil,
      sender: sender,
      attachments: nil
    )
    intent.setImage(face, forParameterNamed: \.sender)
    return intent
  }

  private static func faceImage(_ agentId: String) -> INImage? {
    guard agentId.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil,
          let group = Bundle.main.object(forInfoDictionaryKey: "ManorAppGroup") as? String,
          let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
          let bytes = try? Data(contentsOf: folder.appendingPathComponent("faces").appendingPathComponent(agentId)),
          !bytes.isEmpty else { return nil }
    return INImage(imageData: bytes)
  }
}
