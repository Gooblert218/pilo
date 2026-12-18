import Foundation
import Security

enum AppConfig {
    static let server = Bundle.main.object(forInfoDictionaryKey: "PiloServer") as? String ?? ""
    static let googleEnabled = Bundle.main.object(forInfoDictionaryKey: "GIDClientID") != nil &&
        Bundle.main.object(forInfoDictionaryKey: "GIDServerClientID") != nil && !server.isEmpty
    static var initialServer: String {
        if !server.isEmpty { return server }
        if let stored = UserDefaults.standard.string(forKey: "piloServer"), Region.serverURL(stored) != nil {
            return stored
        }
        #if targetEnvironment(simulator)
        return "http://127.0.0.1:4317"
        #else
        return ""
        #endif
    }
}

/// The secret is scoped to one API endpoint and cannot sync or migrate to a new device.
struct SessionStore {
    let endpoint: URL

    private var identity: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "app.pilo.navigation.session",
         kSecAttrAccount as String: endpoint.absoluteString]
    }

    func read() -> String? {
        var query = identity
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func save(_ token: String) throws {
        var item = identity
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        item[kSecValueData as String] = Data(token.utf8)
        let status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecDuplicateItem {
            let change = [kSecValueData as String: Data(token.utf8)]
            guard SecItemUpdate(identity as CFDictionary, change as CFDictionary) == errSecSuccess
            else { throw URLError(.cannotWriteToFile) }
        } else if status != errSecSuccess {
            throw URLError(.cannotWriteToFile)
        }
    }

    func clear() {
        SecItemDelete(identity as CFDictionary)
    }
}
