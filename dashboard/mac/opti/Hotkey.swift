// ⌃⌥Space through the Carbon hot-key API (no Accessibility permission). Press and release arrive separately, which is
// how the shell tells a tap from a hold.
import AppKit
import Carbon

final class Hotkey {
    enum Event { case pressed, released }
    var onEvent: (Event) -> Void = { _ in }
    private var ref: EventHotKeyRef?
    private var handler: EventHandlerRef?

    /// Registers ⌃⌥Space. False when another app owns it.
    func register() -> Bool {
        var specs = [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
                     EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))]
        let me = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(GetApplicationEventTarget(), { _, event, ctx in
            let hk = Unmanaged<Hotkey>.fromOpaque(ctx!).takeUnretainedValue()
            hk.onEvent(GetEventKind(event) == UInt32(kEventHotKeyReleased) ? .released : .pressed)
            return noErr
        }, 2, &specs, me, &handler)
        let id = EventHotKeyID(signature: OSType(0x4F505449), id: 1) // 'OPTI'
        return RegisterEventHotKey(UInt32(kVK_Space), UInt32(controlKey | optionKey), id, GetApplicationEventTarget(), 0, &ref) == noErr
    }
}
