#if os(iOS)
import SwiftTerm
import UIKit

/// Keep touch selection local and use the current iOS edit menu. SwiftTerm's
/// selection handles and word/URL selection still own the selected range.
final class TouchTerminalView: TerminalView, UIEditMenuInteractionDelegate {
    var acceptsInput = false
    private lazy var editMenu = UIEditMenuInteraction(delegate: self)
    private var menuPoint = CGPoint.zero
    private var menuPending = false
    private var preparingSelection = false
    private var modernMenuVisible = false
    private var heldPointAfterKeyboard: CGPoint?

    override init(frame: CGRect) {
        super.init(frame: frame)
        allowMouseReporting = false
        // Replace SwiftTerm's legacy UIMenuController long press, retaining its
        // tap and selection-handle gestures.
        for gesture in gestureRecognizers ?? [] where gesture is UILongPressGestureRecognizer {
            removeGestureRecognizer(gesture)
        }
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(held(_:)))
        hold.minimumPressDuration = 0.45
        hold.name = "Fleet text selection"
        addGestureRecognizer(hold)
        addInteraction(editMenu)
        NotificationCenter.default.addObserver(self, selector: #selector(legacyMenuRequested), name: UIMenuController.willShowMenuNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardDidShow), name: UIResponder.keyboardDidShowNotification, object: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    @objc private func held(_ gesture: UILongPressGestureRecognizer) {
        guard gesture.state == .began else { return }
        menuPoint = gesture.location(in: self)
        heldPointAfterKeyboard = isFirstResponder ? nil : menuPoint
        selectHeldWord()
    }

    private func selectHeldWord() {
        // This public API records the touched buffer position. select then
        // selects the word/URL there and enables SwiftTerm's drag handles.
        preparingSelection = true
        showStandardContextMenu(at: menuPoint)
        super.select(nil)
        prepareSelectionDrag()
        requestRedraw()
        preparingSelection = false
        presentEditMenu()
    }

    @objc private func keyboardDidShow() {
        guard let point = heldPointAfterKeyboard else { return }
        heldPointAfterKeyboard = nil
        // SwiftTerm clears selection when the keyboard changes its row count.
        // Restore it after SwiftUI has finished laying out the smaller pane.
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isFirstResponder else { return }
            self.layoutIfNeeded()
            self.menuPoint = point
            self.selectHeldWord()
        }
    }

    @objc private func legacyMenuRequested() {
        // SwiftTerm also requests its old menu after a selection-handle drag,
        // double tap or Select All. Keep those routes on the same native menu.
        guard !preparingSelection, !modernMenuVisible, isFirstResponder, window != nil else { return }
        presentEditMenu()
    }

    private func presentEditMenu() {
        guard !menuPending else { return }
        menuPending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.menuPending = false
            UIMenuController.shared.hideMenu()
            guard self.window != nil, self.isFirstResponder else { return }
            self.modernMenuVisible = true
            self.editMenu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: self.menuPoint))
        }
    }

    private func prepareSelectionDrag() {
        panGestureRecognizer.isEnabled = !hasActiveSelection
        for case let pan as UIPanGestureRecognizer in gestureRecognizers ?? [] where pan !== panGestureRecognizer && pan.name != "Fleet selection drag" {
            pan.name = "Fleet selection drag"
            pan.addTarget(self, action: #selector(selectionDragged(_:)))
        }
    }

    @objc private func selectionDragged(_ gesture: UIPanGestureRecognizer) {
        if gesture.state == .began { heldPointAfterKeyboard = nil; editMenu.dismissMenu() }
        if gesture.state == .ended, hasActiveSelection {
            menuPoint = gesture.location(in: self)
            requestRedraw()
            presentEditMenu()
        }
    }

    nonisolated override func selectionChanged(source: Terminal) {
        super.selectionChanged(source: source)
        Task { @MainActor in self.prepareSelectionDrag() }
    }

    override func selectAll(_ sender: Any?) {
        heldPointAfterKeyboard = nil
        super.selectAll(sender)
        prepareSelectionDrag()
        requestRedraw()
        presentEditMenu()
    }

    override func paste(_ sender: Any?) {
        heldPointAfterKeyboard = nil
        guard acceptsInput else { return }
        super.paste(sender)
    }

    override func copy(_ sender: Any?) {
        heldPointAfterKeyboard = nil
        super.copy(sender)
    }

    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
        var actions: [UIMenuElement] = []
        if hasActiveSelection {
            actions.append(UIAction(title: "Copy") { [weak self] _ in self?.copy(nil) })
        }
        actions.append(UIAction(title: "Select All") { [weak self] _ in self?.selectAll(nil) })
        if acceptsInput && UIPasteboard.general.hasStrings {
            actions.append(UIAction(title: "Paste") { [weak self] _ in self?.paste(nil) })
        }
        return UIMenu(children: actions)
    }

    func editMenuInteraction(_ interaction: UIEditMenuInteraction, willDismissMenuFor configuration: UIEditMenuConfiguration, animator: any UIEditMenuInteractionAnimating) {
        animator.addCompletion { [weak self] in self?.modernMenuVisible = false }
    }
}
#endif
