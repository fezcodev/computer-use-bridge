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
            BridgePanel(monitor: monitor)
        }
        .menuBarExtraStyle(.window)
    }
}

struct BridgePanel: View {
    @ObservedObject var monitor: Monitor
    @State private var logError = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Computer Use Bridge").font(.headline)
                Spacer()
                if let version = monitor.server.version {
                    Text(version).font(.caption).foregroundStyle(.secondary)
                }
            }
            HStack(spacing: 10) {
                Image(systemName: monitor.server.symbol).font(.title2)
                    .foregroundStyle(monitor.server.state == "Running" ? Color.green : Color.orange)
                VStack(alignment: .leading, spacing: 3) {
                    Text(monitor.server.state ?? "Unknown").fontWeight(.medium)
                    if monitor.server.sessions != nil { Text(monitor.server.activity).monospacedDigit() }
                    if monitor.server.state == "Activity unavailable" { Text("Check server version and token.") }
                }
            }
            Divider()
            HStack {
                Text("Engines & permissions").fontWeight(.medium)
                Spacer()
                if monitor.checking { ProgressView().controlSize(.small) }
                Button(monitor.checking ? "Checking…" : "Check now") { monitor.check() }
                    .buttonStyle(.borderedProminent)
                    .disabled(monitor.checking || !monitor.running)
            }
            if monitor.checking {
                Text("Checking installed engines and permissions…").foregroundStyle(.secondary)
            } else if let date = monitor.checkedAt {
                ForEach(monitor.checks.indices, id: \.self) { i in
                    let row = monitor.checks[i]
                    HStack {
                        Image(systemName: row.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                            .foregroundStyle(row.ok ? Color.green : Color.orange)
                        Text(row.label)
                    }
                }
                Text("Checked \(date.formatted(date: .abbreviated, time: .standard))")
                    .font(.caption).foregroundStyle(.secondary).monospacedDigit()
            } else {
                Text("Run a check to see local engine and permission status.")
                    .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Divider()
            HStack {
                if let log = monitor.log, FileManager.default.fileExists(atPath: log.path) {
                    Button("Open Server Log") { logError = !NSWorkspace.shared.open(log) }
                } else {
                    Text("No server log yet").foregroundStyle(.secondary)
                }
                Spacer()
                Button("Quit Bridge Menu") { NSApp.terminate(nil) }.keyboardShortcut("q")
            }
            if logError { Text("Could not open the server log.").foregroundStyle(.orange) }
        }
        .padding(16).frame(width: 348)
    }
}
