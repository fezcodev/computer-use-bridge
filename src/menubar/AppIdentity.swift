import AppKit

// Presentation only. Authorization always uses the exact bundle ID, never a name or path.
struct AppIdentity: Identifiable {
    let id: String
    let name: String?
    let icon: NSImage?

    init(id: String, pickedURL: URL? = nil) {
        self.id = id
        guard let url = pickedURL ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: id),
              Bundle(url: url)?.bundleIdentifier?.caseInsensitiveCompare(id) == .orderedSame else {
            name = nil
            icon = nil
            return
        }
        let title = FileManager.default.displayName(atPath: url.path)
        name = title.lowercased().hasSuffix(".app") ? String(title.dropLast(4)) : title
        icon = NSWorkspace.shared.icon(forFile: url.path)
    }
}
