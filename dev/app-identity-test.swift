import AppKit

// No application launch or user permissions required.
@main
struct AppIdentityTest {
    static func main() {
        let id = "com.apple.finder"
        let finder = AppIdentity(id: id)
        precondition(finder.id == id && finder.name?.isEmpty == false)
        precondition(finder.icon?.representations.isEmpty == false)
        let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id)!
        let selected = AppIdentity(id: id, pickedURL: url)
        precondition(selected.name == finder.name && selected.icon != nil)

        let missing = "dev.example.missing-\(UUID().uuidString)"
        for item in [AppIdentity(id: missing), AppIdentity(id: missing, pickedURL: url)] {
            precondition(item.id == missing && item.name == nil && item.icon == nil)
        }
    }
}
