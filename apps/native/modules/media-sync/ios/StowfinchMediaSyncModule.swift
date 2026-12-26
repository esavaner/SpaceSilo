import ExpoModulesCore
import UIKit
import UserNotifications

public class StowfinchMediaSyncModule: Module {
  // All claim changes and UIKit calls run on the main queue.
  private static weak var owner: StowfinchMediaSyncModule?
  private var token: String?
  private var task = UIBackgroundTaskIdentifier.invalid
  private var expiration: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("StowfinchMediaSync")
    Events("stop")

    AsyncFunction("claim") { (id: String, scheduled: Bool) -> Bool in
      if let current = Self.owner {
        if !scheduled && current.expiration != nil { current.expire() }
        return false
      }
      Self.owner = self
      self.token = id
      if scheduled {
        // Expo posts this notification even when its JS event has no URL payload.
        self.expiration = NotificationCenter.default.addObserver(
          forName: Notification.Name("onTasksExpired"), object: nil, queue: .main
        ) { [weak self] _ in
          if self?.token == id { self?.expire() }
        }
      }
      return true
    }.runOnQueue(.main)

    AsyncFunction("begin") { (id: String, _: String, _: String, _: String, _: String) -> Bool in
      guard self.token == id, self.task == .invalid, UIApplication.shared.applicationState == .active else {
        return false
      }
      self.task = UIApplication.shared.beginBackgroundTask(withName: "Photo backup") { [weak self] in
        if self?.token == id { self?.expire() }
      }
      return self.task != .invalid
    }.runOnQueue(.main)

    AsyncFunction("release") { (id: String) in
      if self.token == id { self.releaseClaim() }
    }.runOnQueue(.main)

    OnDestroy {
      DispatchQueue.main.async { self.releaseClaim() }
    }
  }

  private func expire() {
    guard let id = token, task != .invalid || expiration != nil else { return }
    // Never wait for JS cleanup before returning the OS assertion. Keep the
    // claim until JS settles so a delayed callback cannot race another owner.
    endExecution()
    UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["stowfinch-device-media-sync"])
    sendEvent("stop", ["token": id, "cancel": false, "at": Date().timeIntervalSince1970 * 1000])
  }

  private func endExecution() {
    if let observer = expiration {
      NotificationCenter.default.removeObserver(observer)
      expiration = nil
    }
    if task != .invalid {
      UIApplication.shared.endBackgroundTask(task)
      task = .invalid
    }
  }

  private func releaseClaim() {
    endExecution()
    token = nil
    if Self.owner === self { Self.owner = nil }
  }
}
