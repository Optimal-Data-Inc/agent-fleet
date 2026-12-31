import SwiftUI
import UserNotifications
import WidgetKit

/// Apple push on the phone: registers this iPhone with the Mac, opens the right agent on a tap, and answers a
/// yes/no question straight from the notification.
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    @MainActor static weak var fleet: Fleet?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        WatchBridge.shared.start()
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        // Face ID before either answer: a Yes can approve something an agent is about to do
        center.setNotificationCategories([UNNotificationCategory(identifier: "FLEET_YESNO", actions: [
            UNNotificationAction(identifier: "yes", title: "Yes", options: [.authenticationRequired]),
            UNNotificationAction(identifier: "no", title: "No", options: [.authenticationRequired]),
        ], intentIdentifiers: [])])
        return true
    }

    /// Ask once, then register every launch: the token can change.
    @MainActor static func enable() async {
        #if targetEnvironment(simulator)
        return // no push in the simulator, and the permission prompt would cover every screenshot
        #endif
        guard (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) == true else { return }
        UIApplication.shared.registerForRemoteNotifications()
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        Task { if let conn = Pairing.load() { try? await FleetClient(conn: conn).run("POST", "/api/push/device", ["token": token, "sandbox": sandbox]) } }
    }

    /// Every Fleet push also wakes the app for a moment (content-available), and the Mac sends a silent one when a
    /// question is answered somewhere else: the widgets reload and the watch gets the new list.
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
        WidgetCenter.shared.reloadAllTimelines()
        return await WatchBridge.shared.sync() ? .newData : .failed
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .list, .sound] }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        guard let agent = info["agent"] as? String else {
            if let id = Fleet.thread(in: info["url"] as? String) { await MainActor.run { Self.fleet?.openThread = id } } // Opti's: her conversation
            return
        }
        let key = response.actionIdentifier == "yes" ? info["yes"] as? String : response.actionIdentifier == "no" ? info["no"] as? String : nil
        guard let key else { await MainActor.run { Self.fleet?.openAgent = agent }; return } // a plain tap
        let problem = await Self.answer(agent: agent, key: key, since: (info["since"] as? NSNumber)?.doubleValue)
        if let problem {
            let content = UNMutableNotificationContent()
            content.title = agent; content.body = problem; content.userInfo = ["agent": agent]
            try? await center.add(UNNotificationRequest(identifier: "answer-\(agent)", content: content, trigger: nil))
        }
    }

    /// Send the key only if the agent is still asking the same question the notification showed. nil when it went through.
    static func answer(agent: String, key: String, since: Double?) async -> String? { await FleetAnswer.send(agent: agent, key: key, since: since) }
}
