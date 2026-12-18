import Foundation
import SwiftUI

struct RoadReport: Identifiable {
    let kind: String
    let point: [Double]
    var expires: Date
    let serverID: Int?
    private let localID = UUID()
    var id: String { serverID.map { "shared-\($0)" } ?? localID.uuidString }

    init(kind: String, point: [Double], expires: Date = Date().addingTimeInterval(1800),
         serverID: Int? = nil) {
        self.kind = kind
        self.point = point
        self.expires = expires
        self.serverID = serverID
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// A foreground session keeps cookies in memory. Guest reports are never uploaded.
@MainActor
final class Community: ObservableObject {
    @Published private(set) var user: String?
    @Published private(set) var shared: [RoadReport] = []
    @Published var notice = ""
    private var endpoint: URL?
    private var session: URLSession?
    private var ticket = 0
    private var activeRegion: String?

    private struct Reply: Decodable {
        let user: String?
        let reports: [Item]?
        struct Item: Decodable {
            let id: Int
            let name: String
            let point: [Double]
            let expires: Double
        }
    }

    private func post(_ action: String, _ fields: [String: Any] = [:]) async throws -> Reply {
        guard let endpoint, let session else { throw URLError(.badURL) }
        var request = URLRequest(url: endpoint, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body = fields
        body["action"] = action
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await session.data(for: request)
        try Task.checkCancellation()
        guard self.session === session else { throw CancellationError() }
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            let message = String(decoding: data.prefix(200), as: UTF8.self)
            throw NSError(domain: "Pilo", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
        }
        return try JSONDecoder().decode(Reply.self, from: data)
    }

    func signIn(server: String, name: String, password: String, register: Bool) async throws {
        guard let base = URL(string: server), let host = base.host,
              base.scheme == "https" || (base.scheme == "http" && ["localhost", "127.0.0.1"].contains(host))
        else { throw URLError(.badURL) }
        session?.invalidateAndCancel()
        session = URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)
        endpoint = base.appendingPathComponent("community")
        let reply = try await post(register ? "register" : "login", ["user": name, "password": password])
        guard let account = reply.user else { throw URLError(.badServerResponse) }
        user = account
        notice = ""
    }

    func signOut() async {
        _ = try? await post("logout")
        disconnect()
    }

    private func disconnect() {
        resetFeed()
        session?.invalidateAndCancel()
        session = nil
        endpoint = nil
        user = nil
    }

    func resetFeed() {
        ticket += 1
        activeRegion = nil
        shared = []
        notice = ""
    }

    func refresh(region: String) async {
        activeRegion = region
        shared.removeAll { $0.expires <= Date() }
        guard user != nil else { return }
        ticket += 1
        let current = ticket
        do {
            let reply = try await post("feed", ["region": region])
            guard current == ticket else { return }
            guard reply.user == user else { disconnect(); return }
            shared = (reply.reports ?? []).compactMap { item in
                guard item.point.count == 2 else { return nil }
                return RoadReport(kind: item.name, point: item.point,
                                  expires: Date(timeIntervalSince1970: item.expires / 1000),
                                  serverID: item.id)
            }
            notice = ""
        } catch {
            if current == ticket && !Task.isCancelled { notice = "Shared reports unavailable" }
        }
    }

    func send(_ action: String, fields: [String: Any], region: String) async {
        let destination = endpoint
        do {
            _ = try await post(action, fields)
            guard endpoint == destination, activeRegion == region else { return }
            await refresh(region: region)
        } catch {
            if endpoint == destination { notice = "Report update failed" }
        }
    }
}

struct AccountView: View {
    @ObservedObject var community: Community
    @Binding var server: String
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var password = ""
    @State private var register = false
    @State private var error = ""
    @State private var working = false

    var body: some View {
        NavigationStack {
            Form {
                if let user = community.user {
                    Text("Signed in as \(user)")
                    Button("Sign out") {
                        working = true
                        Task { await community.signOut(); dismiss() }
                    }
                } else {
                    Section {
                        TextField("HTTPS Pilo server", text: $server)
                            .keyboardType(.URL).textInputAutocapitalization(.never)
                        TextField("Username", text: $name)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        SecureField("Password", text: $password)
                        Toggle("Create a new account", isOn: $register)
                        Button(register ? "Create account" : "Sign in") {
                            working = true
                            Task {
                                defer { password = ""; working = false }
                                do {
                                    try await community.signIn(server: server, name: name,
                                                               password: password, register: register)
                                    dismiss()
                                } catch { self.error = error.localizedDescription }
                            }
                        }
                        if !error.isEmpty { Text(error).foregroundStyle(.red) }
                    } footer: {
                        Text("Signed-in reports share the location and type on this server. Guest reports stay on this device. Sessions end when you close the app.")
                    }
                }
            }
            .disabled(working)
            .navigationTitle("Road reports")
            .toolbar { Button("Done") { dismiss() }.disabled(working) }
            .interactiveDismissDisabled(working)
        }
    }
}
