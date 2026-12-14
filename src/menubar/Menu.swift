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
    case add(AppIdentity), remove(String)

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
        case .add(let app): return ["allow": policy.allow + [app.id]]
        case .remove(let id): return ["allow": policy.allow.filter { $0 != id }]
        }
    }

    var feedback: String {
        switch self {
        case .pause: return "Access paused"
        case .resume: return "Access resumed"
        case .appsPaused, .tabsPaused: return "Access settings saved"
        case .cursor, .agentDisplay: return "Saved · takes effect after the session is idle"
        case .add(let app): return "Added \(app.name ?? app.id)"
        case .remove: return "App removed"
        }
    }

    var approval: (action: String, reason: String)? {
        switch self {
        case .resume: return ("Resume Access", "resume remote control for all enabled engines")
        case .appsPaused(false): return ("Enable App Control", "let remote agents control the allowed apps")
        case .tabsPaused(false): return ("Enable Browser Control", "let remote agents control browser tabs")
        case .add(let app): return ("Allow App", "allow remote control of every copy of \(app.name ?? "this app") with bundle ID \(app.id)")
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
    var blockedApps: [String]?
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
    @Published private(set) var apps: [AppIdentity] = []
    @Published var notice: String?
    private var blockedApps: Set<String> = []
    private var pendingNotice: String?
    private var clearNotice: Task<Void, Never>?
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
                        if policy?.allow != update.allow { apps = update.allow.map { AppIdentity(id: $0) } }
                        blockedApps = Set(event.blockedApps ?? [])
                        policy = update
                        if event.saved == true {
                            busy = nil
                            notice = pendingNotice
                            clearNotice?.cancel()
                            clearNotice = Task { [weak self] in
                                try? await Task.sleep(for: .seconds(5))
                                if !Task.isCancelled { self?.notice = nil }
                            }
                        }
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
        notice = nil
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
        guard let id = Bundle(url: url)?.bundleIdentifier, id.count <= 200,
              id.range(of: #"^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$"#, options: .regularExpression) != nil else {
            policyError = "Choose an application with a valid bundle ID."
            return
        }
        let app = AppIdentity(id: id, pickedURL: url)
        if blockedApps.contains(id.lowercased()) {
            policyError = "\(app.name ?? id) is always blocked by the bridge."
            return
        }
        guard !current.allow.contains(where: { $0.caseInsensitiveCompare(id) == .orderedSame }) else {
            policyError = "\(app.name ?? id) is already allowed."
            return
        }
        change(.add(app), for: current)
    }

    private func confirm(_ change: Change, action: String, reason: String) -> Bool {
        let alert = NSAlert()
        if case .add(let app) = change {
            alert.icon = app.icon
            alert.messageText = "Allow remote control of \(app.name ?? "this app")?"
            alert.informativeText = "Access applies to every installed copy with this bundle ID:\n\n\(app.id)"
        } else {
            alert.messageText = "\(action)?"
            alert.informativeText = "This will \(reason). Applies to both Tailscale and SSH."
        }
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: action + "…")
        NSApp.activate()
        return alert.runModal() == .alertSecondButtonReturn
    }

    func change(_ change: Change, for current: Policy) {
        guard busy == nil, running else { return }
        policyError = nil
        notice = nil
        guard policy?.revision == current.revision else {
            policyError = "Access settings changed. Review them and try again."
            return
        }
        // A new timed pause must never shorten an existing pause without approval.
        if case .pause(let minutes) = change, current.paused, minutes != nil { return }
        let approval = change.approval
        busy = approval == nil ? .saving : .approving
        Task {
            do {
                if let approval {
                    guard confirm(change, action: approval.action, reason: approval.reason) else {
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
                pendingNotice = change.feedback
                busy = .saving
            } catch let error as LAError where [.userCancel, .appCancel, .systemCancel].contains(error.code) {
                busy = nil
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

    private var issues: Int { monitor.checks.filter { !$0.ok }.count }
    private var editingDisabled: Bool { monitor.busy != nil || !monitor.running }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            Picker("Section", selection: $section) {
                ForEach(Section.allCases, id: \.self) { tab in
                    Text(tab == .diagnostics && issues > 0 ? "Diagnostics (\(issues))" : tab.rawValue).tag(tab)
                }
            }
            .labelsHidden().pickerStyle(.segmented).frame(maxWidth: .infinity)
            if section == .diagnostics {
                diagnostics
            } else if let policy = monitor.policy {
                Group {
                    if section == .access { access(policy) }
                    else { allowedApps(policy) }
                }
                .disabled(editingDisabled)
            } else if monitor.server.state == "Connecting…" {
                ProgressView("Loading access settings…").controlSize(.small)
            } else {
                Label("Access settings unavailable", systemImage: "exclamationmark.triangle")
                if monitor.server.state == "Monitor stopped" {
                    Text("Quit this menu and run computer-use-bridge menubar again.")
                }
            }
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
            } else if let notice = monitor.notice {
                Label(notice, systemImage: "checkmark.circle").font(.callout).lineLimit(2)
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
                    .help("Close this menu only. The server keeps running.")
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
                let paused = monitor.policy?.paused == true
                Image(systemName: monitor.symbol).font(.title2)
                    .foregroundStyle(monitor.server.state == "Running" && !paused && issues == 0 ? Color.green : Color.orange)
                VStack(alignment: .leading, spacing: 3) {
                    Text(statusTitle).fontWeight(.medium)
                    if monitor.server.sessions != nil { Text("HTTP · \(monitor.server.activity)").monospacedDigit().font(.callout) }
                    if monitor.server.state == "Activity unavailable" { Text("Check server version and token.") }
                }
                Spacer(minLength: 0)
                if let policy = monitor.policy {
                    Group {
                        if policy.paused {
                            Button("Resume…") { monitor.change(.resume, for: policy) }
                        } else {
                            Menu("Pause") {
                                Button("For 15 minutes") { monitor.change(.pause(minutes: 15), for: policy) }
                                Button("For 1 hour") { monitor.change(.pause(minutes: 60), for: policy) }
                                Button("Until I resume") { monitor.change(.pause(minutes: nil), for: policy) }
                            }.fixedSize().help("Block new bridge calls on all connections. Calls in progress can finish.")
                        }
                    }.disabled(editingDisabled)
                }
            }
            if let policy = monitor.policy, policy.paused {
                HStack {
                    if policy.pausedUntil > 0 {
                        Text("Paused until \(policy.deadline.formatted(date: .omitted, time: .shortened))").monospacedDigit()
                        Spacer()
                        Button("Keep Paused Until I Resume") { monitor.change(.pause(minutes: nil), for: policy) }
                            .disabled(editingDisabled).controlSize(.small)
                    } else { Text("Access paused until you resume") }
                }.foregroundStyle(.orange)
            }
        }
    }

    private var statusTitle: String {
        switch monitor.server.state {
        case "Running": return "Server running"
        case "Server offline": return "HTTP server offline"
        case "Address unavailable": return "HTTP address unavailable"
        default: return monitor.server.state ?? "Unknown"
        }
    }

    @ViewBuilder
    private func access(_ policy: Policy) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(policy.paused ? "When access resumes" : "Agent access").fontWeight(.medium)
            setting("App control", on: !policy.appsPaused, configured: policy.appsOn) {
                monitor.change(.appsPaused(!$0), for: policy)
            }
            setting("Browser control", on: !policy.tabsPaused, configured: policy.tabsOn) {
                monitor.change(.tabsPaused(!$0), for: policy)
            }
            Text("Pause blocks new bridge calls using this config, including over SSH. Calls in progress can finish.")
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        if policy.appsOn {
            Divider()
            VStack(alignment: .leading, spacing: 8) {
                Text("Desktop").fontWeight(.medium)
                desktopSetting("Show agent cursor", value: policy.cursorOverride) {
                    monitor.change(.cursor($0), for: policy)
                }
                desktopSetting("Allow Agent Display", value: policy.displayOverride) {
                    monitor.change(.agentDisplay($0), for: policy)
                }
                Text("Agent Display lets agents temporarily move windows to a virtual monitor. It’s experimental and doesn’t move windows automatically.")
                Text("Desktop changes apply on the first request after the session goes idle.").foregroundStyle(.secondary)
            }.font(.callout).fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private func desktopSetting(_ title: String, value: Bool?, set: @escaping (Bool) -> Void) -> some View {
        if let value {
            setting(title, on: value, configured: true, set: set)
        } else {
            HStack {
                Text(title)
                Spacer()
                Menu("Engine default") {
                    Button("On") { set(true) }
                    Button("Off") { set(false) }
                }.fixedSize().accessibilityLabel("\(title): use engine default")
            }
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
        if !policy.appsOn {
            Text("App control isn’t configured. Run setup to configure it.")
        } else {
            HStack {
                Text("Allowed apps (\(monitor.apps.count))").fontWeight(.medium)
                Spacer()
                Button("Add App…", systemImage: "plus") { monitor.chooseApp(for: policy) }
            }
            if policy.appsPaused { Label("App control is off", systemImage: "pause.circle") }
            if monitor.apps.isEmpty {
                Text("No apps allowed. Choose Add App to grant access to a Mac app.")
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(monitor.apps) { app in
                            HStack(spacing: 10) {
                                if let icon = app.icon {
                                    Image(nsImage: icon).resizable().scaledToFit().frame(width: 32, height: 32).accessibilityHidden(true)
                                } else {
                                    Image(systemName: "app.dashed").font(.title2).frame(width: 32, height: 32).foregroundStyle(.secondary)
                                }
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: app.name ?? "App not found").fontWeight(.medium).lineLimit(1)
                                    Text(verbatim: app.id).font(.caption).foregroundStyle(.secondary)
                                        .lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                                }.help(app.id)
                                Spacer(minLength: 0)
                                Button("Remove", role: .destructive) { monitor.change(.remove(app.id), for: policy) }
                                    .controlSize(.small).fixedSize().accessibilityLabel("Remove \(app.name ?? app.id)")
                            }
                            .frame(height: 54).padding(.horizontal, 4)
                            .overlay(alignment: .bottom) {
                                if app.id != monitor.apps.last?.id { Divider().padding(.leading, 46) }
                            }
                        }
                    }
                }.frame(height: CGFloat(min(5, monitor.apps.count)) * 54).scrollBounceBehavior(.basedOnSize)
            }
            Text("Browser tabs and SSH sessions using --approve-all aren’t restricted by this list.")
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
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
                ForEach(monitor.checks, id: \.label) { row in
                    HStack {
                        Image(systemName: row.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                            .foregroundStyle(row.ok ? Color.green : Color.orange)
                        Text(row.label)
                    }
                }
                if issues > 0 {
                    Text("Run computer-use-bridge status for fixes, then check again.").textSelection(.enabled)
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
