import SwiftUI

struct Check: Decodable {
    let label: String
    let ok: Bool
}

struct Snapshot: Decodable {
    var state: String?
    var version: String?
    var sessions: Int?
    var calls: Int?
    var recent: Bool?
    var checks: [Check]?

    var activity: String {
        guard let sessions, let calls else { return "" }
        let count = "\(sessions) session\(sessions == 1 ? "" : "s")"
        if calls > 0 { return "\(count) · \(calls) tool call\(calls == 1 ? "" : "s") in flight" }
        return count + (recent == true ? " · Recently active" : " · Idle")
    }

    var symbol: String {
        switch state {
        case "Connecting…": return "clock"
        case "Server offline", "Monitor stopped": return "xmark.circle"
        case "Running": return (calls ?? 0) > 0 || recent == true ? "bolt.fill" : "desktopcomputer"
        default: return "exclamationmark.triangle"
        }
    }
}

@MainActor
final class Monitor: ObservableObject {
    @Published var server = Snapshot(state: "Connecting…")
    @Published var checks: [Check] = []
    @Published var checkedAt: Date?
    @Published var checking = false
    private let input = Pipe()
    private let child = Process()
    private(set) var log: URL?
    var running: Bool { child.isRunning }
    var symbol: String {
        if server.symbol == "desktopcomputer" && checks.contains(where: { !$0.ok }) { return "exclamationmark.triangle" }
        return server.symbol
    }

    init() {
        let args = CommandLine.arguments
        guard args.count == 5 else {
            server = Snapshot(state: "Launch with computer-use-bridge menubar")
            return
        }
        log = URL(fileURLWithPath: args[4])
        let output = Pipe()
        child.executableURL = URL(fileURLWithPath: args[1])
        child.arguments = [args[2], args[3]]
        child.standardInput = input
        child.standardOutput = output
        child.standardError = FileHandle.nullDevice
        Task {
            do {
                try child.run()
                for try await line in output.fileHandleForReading.bytes.lines {
                    let event = try JSONDecoder().decode(Snapshot.self, from: Data(line.utf8))
                    if let rows = event.checks {
                        checks = rows
                        checkedAt = Date()
                        checking = false
                    } else {
                        server = event
                    }
                }
            } catch {
                if child.isRunning { child.terminate() }
            }
            server = Snapshot(state: "Monitor stopped")
            checking = false
        }
    }

    func check() {
        guard running, !checking else { return }
        do {
            try input.fileHandleForWriting.write(contentsOf: Data("check\n".utf8))
            checking = true
        } catch {
            server = Snapshot(state: "Monitor stopped")
        }
    }
}

@main
struct BridgeMenu: App {
    @StateObject private var monitor = Monitor()

    var body: some Scene {
        MenuBarExtra("Computer Use Bridge", systemImage: monitor.symbol) {
            Text("Computer Use Bridge" + (monitor.server.version.map { " · \($0)" } ?? ""))
            Text(monitor.server.state ?? "Unknown")
            if monitor.server.sessions != nil { Text(monitor.server.activity) }
            if monitor.server.state == "Activity unavailable" { Text("Check server version and token") }
            Divider()
            if let date = monitor.checkedAt {
                Text("Checked \(date.formatted(date: .abbreviated, time: .shortened))")
                ForEach(monitor.checks.indices, id: \.self) { i in
                    let row = monitor.checks[i]
                    Label(row.label, systemImage: row.ok ? "checkmark.circle" : "exclamationmark.triangle")
                }
            }
            Button(monitor.checking ? "Checking…" : "Check Engines and Permissions") { monitor.check() }
                .disabled(monitor.checking || !monitor.running)
            Button("Open Server Log") {
                if let url = monitor.log { NSWorkspace.shared.open(url) }
            }.disabled(monitor.log.map { !FileManager.default.fileExists(atPath: $0.path) } ?? true)
            Divider()
            Button("Quit Bridge Menu") { NSApp.terminate(nil) }.keyboardShortcut("q")
        }
    }
}
