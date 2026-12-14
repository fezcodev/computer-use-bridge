import AppKit

// A non-activating receiver. Report only fixture state and isolation signals, never clipboard contents.
final class Receiver: NSObject, NSApplicationDelegate {
    var windows: [NSWindow] = []
    var fields: [NSTextField] = []
    var clicks = [0, 0]
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let pointer = NSEvent.mouseLocation
    let clipboard = NSPasteboard.general.changeCount
    var frontChanged = false
    var pointerMoved = false
    var receiverActivated = false

    @objc func count(_ sender: NSButton) {
        clicks[sender.tag] += 1
        sender.title = "Count \(clicks[sender.tag])"
    }

    func sample() {
        receiverActivated = receiverActivated || NSApp.isActive
        frontChanged = frontChanged || front != NSWorkspace.shared.frontmostApplication?.processIdentifier
        pointerMoved = pointerMoved || pointer != NSEvent.mouseLocation
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        for i in 0...1 {
            let frame = NSRect(x: 24, y: 80 + 140 * i, width: 240, height: 100)
            let window = NSPanel(contentRect: frame, styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
            window.hidesOnDeactivate = false
            window.title = "Receiver \(i)"
            let field = NSTextField(string: "Initial \(i)")
            field.frame = NSRect(x: 10, y: 60, width: 220, height: 25)
            let button = NSButton(title: "Count 0", target: self, action: #selector(count(_:)))
            button.tag = i
            button.frame = NSRect(x: 10, y: 10, width: 140, height: 32)
            window.contentView!.addSubview(field)
            window.contentView!.addSubview(button)
            fields.append(field)
            windows.append(window)
            window.orderBack(nil)
        }
        Timer.scheduledTimer(withTimeInterval: 0.02, repeats: true) { _ in
            self.sample()
            if self.frontChanged || self.receiverActivated {
                fputs(self.receiverActivated ? "receiver activated; stopping\n" : "foreground changed; stopping\n", stderr)
                exit(2)
            }
        }
        Timer.scheduledTimer(withTimeInterval: 90, repeats: false) { _ in exit(1) }
        Timer.scheduledTimer(withTimeInterval: 0.3, repeats: false) { _ in
            print("ready")
            fflush(stdout)
        }
        DispatchQueue.global().async {
            _ = readLine()
            DispatchQueue.main.async {
                self.sample()
                let state: [String: Any] = ["clicks": self.clicks, "fields": self.fields.map { $0.stringValue },
                    "frontChanged": self.frontChanged, "pointerMoved": self.pointerMoved,
                    "clipboardChanged": self.clipboard != NSPasteboard.general.changeCount]
                print(String(data: try! JSONSerialization.data(withJSONObject: state), encoding: .utf8)!)
                fflush(stdout)
                exit(0)
            }
        }
    }
}

let app = NSApplication.shared
let receiver = Receiver()
// Suppress AppKit launch activation before allowing the two background panels.
app.setActivationPolicy(.prohibited)
app.delegate = receiver
app.run()
