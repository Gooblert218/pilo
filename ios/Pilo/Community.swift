import Foundation
import SwiftUI
import GoogleSignIn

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

final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// A single session owns the server origin, credentials and private account state.
@MainActor
final class Community: ObservableObject {
    @Published private(set) var user: String?
    @Published private(set) var shared: [RoadReport] = []
    @Published var notice = ""
    private var token: String?
    private var endpoint: URL?
    private var session: URLSession?
    private var ticket = 0
    private var activeRegion: String?

    private struct Reply: Decodable {
        let user: String?
        let nonce: String?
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
        request.httpShouldHandleCookies = false
        if let token { request.setValue("pilo=" + token, forHTTPHeaderField: "Cookie") }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body = fields
        body["action"] = action
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await session.data(for: request)
        try Task.checkCancellation()
        guard self.session === session else { throw CancellationError() }
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard http.statusCode == 200 else {
            if http.statusCode == 401 && token != nil { disconnect(forget: true) }
            let message = String(decoding: data.prefix(200), as: UTF8.self)
            throw NSError(domain: "Pilo", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: message])
        }
        let reply = try JSONDecoder().decode(Reply.self, from: data)
        if ["login", "register", "google"].contains(action) {
            guard let header = http.value(forHTTPHeaderField: "Set-Cookie"),
                  let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: endpoint)
                    .first(where: { $0.name == "pilo" }),
                  cookie.value.count == 64, cookie.value.allSatisfy(\.isHexDigit),
                  let name = reply.user else { throw URLError(.badServerResponse) }
            try SessionStore(endpoint: endpoint).save(cookie.value)
            token = cookie.value
            user = name
            notice = ""
        }
        return reply
    }

    private func connect(_ server: String) throws {
        guard let base = Region.serverURL(server), AppConfig.server.isEmpty || server == AppConfig.server
        else { throw URLError(.badURL) }
        disconnect(forget: false)
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        endpoint = base.appendingPathComponent("community")
    }

    func restore(server: String) async {
        if endpoint == Region.serverURL(server)?.appendingPathComponent("community"), user != nil { return }
        guard !server.isEmpty else { disconnect(forget: false); return }
        do {
            try connect(server)
            guard let endpoint, let saved = SessionStore(endpoint: endpoint).read() else { return }
            token = saved
            let reply = try await post("session")
            user = reply.user
        } catch is CancellationError {
            return
        } catch {
            if token != nil { notice = "Account offline. Your saved trips are available." }
        }
    }

    func signIn(server: String, name: String, password: String, register: Bool) async throws {
        try connect(server)
        _ = try await post(register ? "register" : "login", ["user": name, "password": password])
    }

    func signInWithGoogle(server: String, presenting: UIViewController) async throws {
        guard AppConfig.googleEnabled && server == AppConfig.server else { throw URLError(.badURL) }
        try connect(server)
        let original = session
        let challenge = try await post("challenge")
        guard let nonce = challenge.nonce else { throw URLError(.badServerResponse) }
        let result = try await GIDSignIn.sharedInstance.signIn(withPresenting: presenting, hint: nil,
                                                              additionalScopes: nil, nonce: nonce)
        defer { GIDSignIn.sharedInstance.signOut() }
        guard session === original, let credential = result.user.idToken?.tokenString
        else { throw URLError(.userAuthenticationRequired) }
        _ = try await post("google", ["token": credential])
    }

    func signOut() async {
        let original = session
        _ = try? await post("logout")
        if session === original { disconnect(forget: true) }
    }

    func deleteAccount() async throws {
        _ = try await post("delete")
        disconnect(forget: true)
    }

    private func disconnect(forget: Bool) {
        if forget, let endpoint { SessionStore(endpoint: endpoint).clear() }
        token = nil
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
            guard reply.user == user else { disconnect(forget: true); return }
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
