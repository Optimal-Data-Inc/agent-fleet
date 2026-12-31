import XCTest

final class TerminalTouchTests: XCTestCase {
    @MainActor func testHoldCopyAndPasteInTheTerminal() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["FLEET_TERMINAL_TOUCH_TEST"] = "1"
        app.launch()
        let terminal = app.descendants(matching: .any).matching(identifier: "touch-terminal").firstMatch
        XCTAssertTrue(terminal.waitForExistence(timeout: 10))
        // The first word is 'sample'. This is a physical press in the terminal,
        // not a call to a selection helper or a separate copy/paste editor.
        let word = terminal.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 24, dy: 12))
        word.press(forDuration: 0.8)
        XCTAssertTrue(app.menuItems["Copy"].waitForExistence(timeout: 5))
        let selection = XCTAttachment(screenshot: app.screenshot())
        selection.name = "Long press selects text and shows Copy"
        selection.lifetime = .keepAlways
        add(selection)
        app.menuItems["Copy"].tap()
        let prompt = terminal.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 160, dy: 52))
        prompt.press(forDuration: 0.8)
        XCTAssertTrue(app.menuItems["Paste"].waitForExistence(timeout: 5))
        app.menuItems["Paste"].tap()
        let result = app.staticTexts["paste-result"]
        let pasted = NSPredicate(format: "label == %@", "Received: sample")
        expectation(for: pasted, evaluatedWith: result)
        waitForExpectations(timeout: 5)
    }

    @MainActor func testDragSelectionBeforeCopying() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["FLEET_TERMINAL_TOUCH_TEST"] = "1"
        app.launch()
        let terminal = app.descendants(matching: .any).matching(identifier: "touch-terminal").firstMatch
        XCTAssertTrue(terminal.waitForExistence(timeout: 10))
        let origin = terminal.coordinate(withNormalizedOffset: .zero)
        origin.withOffset(CGVector(dx: 24, dy: 12)).press(forDuration: 0.8)
        XCTAssertTrue(app.menuItems["Copy"].waitForExistence(timeout: 5))
        origin.withOffset(CGVector(dx: 58, dy: 12)).press(forDuration: 0.1, thenDragTo: origin.withOffset(CGVector(dx: 210, dy: 12)))
        XCTAssertTrue(app.menuItems["Copy"].waitForExistence(timeout: 5))
        app.menuItems["Copy"].tap()
        origin.withOffset(CGVector(dx: 160, dy: 52)).press(forDuration: 0.8)
        XCTAssertTrue(app.menuItems["Paste"].waitForExistence(timeout: 5))
        app.menuItems["Paste"].tap()
        expectation(for: NSPredicate(format: "label == %@", "Received: sample text to select"), evaluatedWith: app.staticTexts["paste-result"])
        waitForExpectations(timeout: 5)
    }
}
