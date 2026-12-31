// Mac notifications for Fleet's alerts (the same ones the phone gets): an agent that needs you, a role's brief, an Opti
// routine. Click one and Fleet opens where it points.
import AppKit
import UserNotifications

final class Notify: NSObject, UNUserNotificationCenterDelegate {
    var onOpen: (String) -> Void = { _ in } // the alert's url, e.g. "/#/agent/importer"
    private let center = UNUserNotificationCenter.current()

    override init() {
        super.init()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound]) { _, _ in } // denied: the system drops the requests below, silently
    }

    func post(title: String, body: String, url: String, tag: String) {
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.sound = .default
        c.userInfo = ["url": url]
        center.add(UNNotificationRequest(identifier: tag, content: c, trigger: nil)) // same tag again replaces the earlier one, like the phone
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        if let url = response.notification.request.content.userInfo["url"] as? String { DispatchQueue.main.async { self.onOpen(url) } }
        done()
    }
    // a menu-bar app counts as "in front", so say it anyway
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent n: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .sound])
    }
}
