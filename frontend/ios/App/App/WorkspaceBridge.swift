import Capacitor
import Foundation
import SQLite3
import Security
import WebKit

final class WorkspaceViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(WorkspaceBridge())
        bridge?.registerPluginInstance(RhymeBridge())
    }

    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        let view = super.webView(with: frame, configuration: configuration)
        view.scrollView.contentInsetAdjustmentBehavior = .never
        return view
    }
}

@objc(WorkspaceBridge)
final class WorkspaceBridge: CAPPlugin, CAPBridgedPlugin {
    let identifier = "WorkspaceBridge"
    let jsName = "WorkspaceBridge"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]
    private let queue = DispatchQueue(label: "com.lyrisketch.workspace")
    private var database: OpaquePointer?

    private struct StoreError: LocalizedError {
        var errorDescription: String? { "LyriSketch could not access storage on this device." }
    }

    @objc func get(_ call: CAPPluginCall) { perform(call, operation: "get") }
    @objc func set(_ call: CAPPluginCall) { perform(call, operation: "set") }
    @objc func remove(_ call: CAPPluginCall) { perform(call, operation: "remove") }

    private func perform(_ call: CAPPluginCall, operation: String) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing storage key.")
            return
        }
        let value = call.getString("value")
        let secure = call.getBool("secure") ?? false
        queue.async {
            do {
                let result = try secure
                    ? self.keychain(operation, key, value)
                    : self.sqlite(operation, key, value)
                call.resolve(["value": (result as Any?) ?? NSNull()])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    private func keychain(_ operation: String, _ key: String, _ value: String?) throws -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.lyrisketch.workspace",
            kSecAttrAccount as String: key
        ]
        if operation == "get" {
            var lookup = query
            lookup[kSecReturnData as String] = true
            lookup[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(lookup as CFDictionary, &result)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess, let data = result as? Data else { throw StoreError() }
            return String(data: data, encoding: .utf8)
        }
        if operation == "remove" {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw StoreError() }
            return nil
        }
        guard let data = value?.data(using: .utf8) else { throw StoreError() }
        let attributes = [kSecValueData as String: data]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = query.merging(attributes) { _, new in new }
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw StoreError() }
        } else if status != errSecSuccess { throw StoreError() }
        return nil
    }

    private func open() throws -> OpaquePointer {
        if let database { return database }
        let manager = FileManager.default
        let base = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var directory = base.appendingPathComponent("LyriSketch", isDirectory: true)
        try manager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [
            .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication
        ])
        var resources = URLResourceValues()
        resources.isExcludedFromBackup = true
        try directory.setResourceValues(resources)
        var connection: OpaquePointer?
        guard sqlite3_open(directory.appendingPathComponent("workspace.sqlite").path, &connection) == SQLITE_OK,
              let connection else {
            sqlite3_close(connection)
            throw StoreError()
        }
        guard sqlite3_exec(connection, "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS workspace (key TEXT PRIMARY KEY, value TEXT NOT NULL);", nil, nil, nil) == SQLITE_OK else {
            sqlite3_close(connection)
            throw StoreError()
        }
        database = connection
        return connection
    }

    private func sqlite(_ operation: String, _ key: String, _ value: String?) throws -> String? {
        let sql: String
        switch operation {
        case "get": sql = "SELECT value FROM workspace WHERE key = ?"
        case "remove": sql = "DELETE FROM workspace WHERE key = ?"
        default: sql = "INSERT INTO workspace VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
        }
        let db = try open()
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { throw StoreError() }
        defer { sqlite3_finalize(statement) }
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        guard sqlite3_bind_text(statement, 1, key, -1, transient) == SQLITE_OK else { throw StoreError() }
        if operation == "set" {
            guard let value, sqlite3_bind_text(statement, 2, value, -1, transient) == SQLITE_OK else { throw StoreError() }
        }
        let result = sqlite3_step(statement)
        if result == SQLITE_ROW, let raw = sqlite3_column_text(statement, 0) { return String(cString: raw) }
        guard result == SQLITE_DONE else { throw StoreError() }
        return nil
    }

    deinit { sqlite3_close(database) }
}
