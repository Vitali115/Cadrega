import UIKit
import UserNotifications

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    nonisolated static let openAction = "CADREGA_OPEN"

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let open = UNNotificationAction(identifier: Self.openAction, title: "Apri", options: [.foreground])
        center.setNotificationCategories([
            UNNotificationCategory(identifier: PushEnvelope.openCategory, actions: [open], intentIdentifiers: []),
            UNNotificationCategory(identifier: PushEnvelope.verifyCategory, actions: [], intentIdentifiers: [])
        ])
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCoordinator.shared.received(token: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCoordinator.shared.registrationFailed()
    }

    /// The async delegate adapters finish exactly once on return. Never await Connect here.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let content = notification.request.content
        guard let envelope = PushEnvelope(userInfo: content.userInfo, category: content.categoryIdentifier) else { return [] }
        return await NotificationCoordinator.shared.present(envelope) ? [.banner, .list, .sound] : []
    }

    nonisolated static func accepts(action: String, category: String) -> Bool {
        action == UNNotificationDefaultActionIdentifier || (action == openAction && category == PushEnvelope.openCategory)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse) async {
        let content = response.notification.request.content
        guard Self.accepts(action: response.actionIdentifier, category: content.categoryIdentifier) else { return }
        let envelope = PushEnvelope(userInfo: content.userInfo, category: content.categoryIdentifier)
        await NotificationCoordinator.shared.tapped(envelope)
    }
}
