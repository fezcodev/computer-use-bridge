import LocalAuthentication
import SwiftUI
import UniformTypeIdentifiers

struct Policy: Decodable {
    let revision: String
    let appsOn, tabsOn: Bool
    let pausedUntil: Int64
    let appsPaused, tabsPaused: Bool
    let allow: [String]
    let cursor, agentDisplay: Bool
    let cursorOverride, displayOverride: Bool?

    var deadline: Date { Date(timeIntervalSince1970: Double(pausedUntil) / 1000) }
    var paused: Bool { pausedUntil == -1 || deadline > Date() }
}

enum Change {
    case pause(minutes: Int?), resume
    case appsPaused(Bool), tabsPaused(Bool), cursor(Bool), agentDisplay(Bool)
    case add(String), remove(String)

    func patch(for policy: Policy) -> [String: Any] {
        switch self {
        case .pause(let minutes):
            let until = minutes.map { Int64(Date().timeIntervalSince1970 * 1000) + Int64($0) * 60_000 }
            return ["pausedUntil": until ?? -1]
        case .resume: return ["pausedUntil": 0]
        case .appsPaused(let value): return ["appsPaused": value]
        case .tabsPaused(let value): return ["tabsPaused": value]
        case .cursor(let value): return ["cursor": value]
        case .agentDisplay(let value): return ["agentDisplay": value]
        case .add(let id): return ["allow": policy.allow + [id]]
        case .remove(let id): return ["allow": policy.allow.filter { $0 != id }]
        }
    }

    var approval: (action: String, reason: String)? {
        switch self {
        case .resume: return ("Resume Access", "resume remote control for all enabled engines")
        case .appsPaused(false): return ("Enable App Control", "let remote agents control the allowed apps")
        case .tabsPaused(false): return ("Enable Browser Control", "let remote agents control browser tabs")
        case .add(let id): return ("Allow App", "let remote agents control apps with bundle ID \(id)")
        case .agentDisplay(true): return ("Allow Agent Display", "let remote agents create an experimental virtual monitor and park windows there")
        case .pause, .appsPaused(true), .tabsPaused(true), .remove, .cursor, .agentDisplay(false): return nil
        }
    }
}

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
    var policy: Policy?
    var policyError: String?
    var saved: Bool?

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
    @Published private(set) var policy: Policy?
    enum Operation: String {
        case picking = "Choosing an app…"
        case approving = "Waiting for approval…"
        case saving = "Saving…"
    }
    @Published private(set) var busy: Operation?
    @Published var policyError: String?
    private let input = Pipe()
    private let child = Process()
    private(set) var log: URL?
    var running: Bool { child.isRunning }
    var symbol: String {
        if policy?.paused == true && server.state == "Running" { return "pause.circle.fill" }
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
                    if let update = event.policy {
                        if policy == nil || event.saved == true { policyError = nil }
                        policy = update
                        if event.saved == true { busy = nil }
                    } else if let error = event.policyError {
                        if busy == .saving { busy = nil }
                        else { policy = nil }
                        policyError = error
                    } else if let rows = event.checks {
                        checks = rows
                        checkedAt = Date()
                        checking = false
                    } else if event.state != nil {
                        server = event
                    } else {
                        policy = nil
                    }
                }
            } catch {
                if child.isRunning { child.terminate() }
            }
            server = Snapshot(state: "Monitor stopped")
            checking = false
            policy = nil
            if busy == .saving {
                busy = nil
                policyError = "Could not confirm the change. Reopen Bridge Menu to check access."
            }
        }
    }

    func chooseApp(for current: Policy) {
        guard busy == nil, current.appsOn else { return }
        policyError = nil
        busy = .picking
        let panel = NSOpenPanel()
        panel.title = "Choose an app to allow"
        panel.prompt = "Review Access"
        panel.directoryURL = URL(fileURLWithPath: "/Applications")
        panel.allowedContentTypes = [.applicationBundle]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        NSApp.activate()
        let result = panel.runModal()
        busy = nil
        guard result == .OK, let url = panel.url else { return }
        guard let id = Bundle(url: url)?.bundleIdentifier,
              !id.isEmpty, id.range(of: "[^A-Za-z0-9.-]", options: .regularExpression) == nil else {
            policyError = "Choose an application with a valid bundle ID."
            return
        }
        guard !current.allow.contains(where: { $0.caseInsensitiveCompare(id) == .orderedSame }) else {
            policyError = "\(id) is already allowed."
            return
        }
        change(.add(id), for: current)
    }

    private func confirm(action: String, reason: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = "\(action)?"
        alert.informativeText = "This will \(reason). Applies to both Tailscale and SSH."
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: action + "…")
        NSApp.activate()
        return alert.runModal() == .alertSecondButtonReturn
    }

    func change(_ change: Change, for current: Policy) {
        guard busy == nil, running else { return }
        policyError = nil
        guard policy?.revision == current.revision else {
            policyError = "Access settings changed. Review them and try again."
            return
        }
        // A new timed pause must never shorten an existing pause without approval.
        if case .pause = change, current.paused { return }
        let approval = change.approval
        busy = approval == nil ? .saving : .approving
        Task {
            do {
                if let approval {
                    guard confirm(action: approval.action, reason: approval.reason) else {
                        busy = nil
                        return
                    }
                    let context = LAContext()
                    guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: approval.reason) else {
                        busy = nil
                        policyError = "Authentication required. No change sent."
                        return
                    }
                }
                guard running, policy?.revision == current.revision else {
                    busy = nil
                    policyError = "Access settings changed. Review them and try again."
                    return
                }
                let command: [String: Any] = ["revision": current.revision, "patch": change.patch(for: current)]
                var data = try JSONSerialization.data(withJSONObject: command)
                data.append(0x0a)
                try input.fileHandleForWriting.write(contentsOf: data)
                busy = .saving
            } catch {
                busy = nil
                policyError = "Change not sent. \(error.localizedDescription)"
            }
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
@MainActor
struct BridgeMenu: App {
    @StateObject private var monitor = Monitor()

    var body: some Scene {
        MenuBarExtra("Computer Use Bridge", systemImage: monitor.symbol) {
            BridgePanel(monitor: monitor)
        }
        .menuBarExtraStyle(.window)
    }
}

@MainActor
struct BridgePanel: View {
    enum Section: String, CaseIterable { case access = "Access", apps = "Allowed Apps", diagnostics = "Diagnostics" }
    @ObservedObject var monitor: Monitor
    @State private var section = Section.access
    @State private var logError = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            Picker("Section", selection: $section) {
                ForEach(Section.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .labelsHidden().pickerStyle(.segmented)

            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if section == .diagnostics {
                        diagnostics
                    } else if let policy = monitor.policy {
                        Group {
                            if section == .access { access(policy) }
                            else { allowedApps(policy) }
                        }
                        .disabled(monitor.busy != nil || !monitor.running)
                    } else if monitor.server.state == "Connecting…" {
                        ProgressView("Loading access settings…").controlSize(.small)
                    } else {
                        Label("Access settings unavailable", systemImage: "exclamationmark.triangle")
                        Text("Check the bridge configuration and run setup if needed.").foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(4)
            }
            .id(section).frame(height: 338)
            if let busy = monitor.busy {
                HStack {
                    ProgressView().controlSize(.small)
                    Text(busy.rawValue).foregroundStyle(.secondary)
                }
            } else if let error = monitor.policyError {
                HStack(alignment: .top) {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    Text(error).lineLimit(4).help(error)
                    Spacer()
                    Button { monitor.policyError = nil } label: { Image(systemName: "xmark.circle.fill") }
                        .buttonStyle(.plain).accessibilityLabel("Dismiss error")
                }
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
        .padding(16).frame(width: 390)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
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
                    Text(monitor.server.state == "Running" ? "Server running" : monitor.server.state ?? "Unknown")
                        .fontWeight(.medium)
                    if monitor.server.sessions != nil { Text("HTTP · \(monitor.server.activity)").monospacedDigit() }
                    if monitor.server.state == "Activity unavailable" { Text("Check server version and token.") }
                }
                if section != .access && monitor.policy?.paused == true {
                    Spacer()
                    Label("Paused", systemImage: "pause.circle.fill").foregroundStyle(.orange)
                }
            }
        }
    }

    @ViewBuilder
    private func access(_ policy: Policy) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            if policy.paused {
                HStack {
                    Label("Access paused", systemImage: "pause.circle.fill").foregroundStyle(.orange)
                    Spacer()
                    Button("Resume…") { monitor.change(.resume, for: policy) }
                }
                if policy.pausedUntil > 0 {
                    Text("Resumes \(policy.deadline.formatted(date: .abbreviated, time: .shortened))")
                        .monospacedDigit()
                } else { Text("Paused until you resume") }
            } else {
                Label("Pause all access", systemImage: "pause.circle").fontWeight(.medium)
                HStack {
                    Button("15 minutes") { monitor.change(.pause(minutes: 15), for: policy) }
                    Button("1 hour") { monitor.change(.pause(minutes: 60), for: policy) }
                    Button("Until resumed") { monitor.change(.pause(minutes: nil), for: policy) }
                }.disabled(!policy.appsOn && !policy.tabsOn)
            }
            Text("Applies to Tailscale and SSH. Pausing blocks new calls but doesn’t cancel calls in progress.")
                .font(.callout).foregroundStyle(.secondary)
        }
        Divider()
        VStack(alignment: .leading, spacing: 8) {
            if policy.paused { Text("When access resumes").font(.subheadline).foregroundStyle(.secondary) }
            setting("App control", on: !policy.appsPaused, configured: policy.appsOn) {
                monitor.change(.appsPaused(!$0), for: policy)
            }
            setting("Browser control", on: !policy.tabsPaused, configured: policy.tabsOn) {
                monitor.change(.tabsPaused(!$0), for: policy)
            }
        }
        Divider()
        VStack(alignment: .leading, spacing: 7) {
            setting("Show agent cursor", on: policy.cursor, configured: policy.appsOn) {
                monitor.change(.cursor($0), for: policy)
            }
            setting("Allow Agent Display", on: policy.agentDisplay, configured: policy.appsOn) {
                monitor.change(.agentDisplay($0), for: policy)
            }
            if policy.appsOn && (policy.cursorOverride == nil || policy.displayOverride == nil) {
                Text("Until set, switches show standard defaults. Local engine settings may differ.")
                    .font(.callout).foregroundStyle(.secondary)
                if policy.displayOverride == nil {
                    Button("Keep Agent Display off") { monitor.change(.agentDisplay(false), for: policy) }
                }
            }
            Text("Agent Display is experimental. Agents can park windows on a virtual monitor. Nothing moves automatically.")
                .font(.callout).foregroundStyle(.secondary)
            Text("Cursor and display changes apply on the next request after the session is idle.")
                .font(.callout).foregroundStyle(.secondary)
        }
    }

    private func setting(_ title: String, on: Bool, configured: Bool, set: @escaping (Bool) -> Void) -> some View {
        Toggle(isOn: Binding(get: { configured && on }, set: set)) {
            HStack {
                Text(title).foregroundStyle(.primary)
                Spacer()
                if !configured { Text("Not configured").font(.caption).foregroundStyle(.secondary) }
            }
        }
        .font(.body).toggleStyle(.switch).controlSize(.small).disabled(!configured)
    }

    @ViewBuilder
    private func allowedApps(_ policy: Policy) -> some View {
        HStack {
            Text("Allowed apps (\(policy.allow.count))").fontWeight(.medium)
            Spacer()
            Button("Add App…", systemImage: "plus") { monitor.chooseApp(for: policy) }
                .disabled(!policy.appsOn)
        }
        if !policy.appsOn {
            Text("App control isn’t configured. Run setup to configure it.").foregroundStyle(.secondary)
        } else {
            Text("This list doesn’t restrict browser tabs or SSH sessions started with --approve-all.").foregroundStyle(.secondary)
            if policy.allow.isEmpty {
                Text("No apps allowed").fontWeight(.medium)
            }
            ForEach(policy.allow.indices, id: \.self) { index in
                let id = policy.allow[index]
                Divider()
                HStack {
                    Text(verbatim: id).textSelection(.enabled)
                    Spacer()
                    Button("Remove", role: .destructive) { monitor.change(.remove(id), for: policy) }
                        .controlSize(.small).accessibilityLabel("Remove \(id)")
                }
            }
        }
    }

    private var diagnostics: some View {
        VStack(alignment: .leading, spacing: 12) {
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
        }
    }
}
