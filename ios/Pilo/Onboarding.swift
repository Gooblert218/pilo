import SwiftUI
import GoogleSignInSwift

struct WelcomeView: View {
    @ObservedObject var community: Community
    @Binding var server: String
    let finish: (Bool) -> Void
    @State private var account = false
    @AppStorage("onlineSuggestions") private var onlineSuggestions = true
    @State private var locationStep = false

    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            Label("Pilo", systemImage: "location.fill")
                .font(.title.bold()).foregroundStyle(.blue)
            Spacer()
            if locationStep {
                Text("What’s nearby?").font(.largeTitle.bold())
                Text("Use your location to sort places by distance and follow your route. You can also search around the map center.")
                Toggle("Online search suggestions", isOn: $onlineSuggestions)
                Text("Online search sends your search text and an approximate area to the search service. Starting a route shares your stops with the routing service when local maps can’t plan the trip.")
                    .font(.subheadline).foregroundStyle(.secondary)
                Spacer()
                Button("Use my location") { finish(true) }
                    .buttonStyle(PrimaryAction())
                Button("Use the map center") { finish(false) }.frame(maxWidth: .infinity)
            } else {
                Text("Welcome to Pilo").font(.largeTitle.bold())
                Label("Find places and plan your stops", systemImage: "magnifyingglass")
                Label("Keep routes and maps on this iPhone", systemImage: "arrow.down.circle")
                Label("Share road reports with an account", systemImage: "exclamationmark.triangle")
                Spacer()
                Button(community.user == nil ? "Create account or sign in" : "Continue") {
                    if community.user == nil { account = true } else { locationStep = true }
                }.buttonStyle(PrimaryAction())
                if community.user == nil {
                    Button("Continue as guest") { locationStep = true }.frame(maxWidth: .infinity)
                }
            }
        }
        .padding(28)
        .interactiveDismissDisabled()
        .sheet(isPresented: $account, onDismiss: {
            if community.user != nil { locationStep = true }
        }) {
            AccountView(community: community, server: $server, register: true)
        }
    }
}

private struct PrimaryAction: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.headline).foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(Color.blue.opacity(configuration.isPressed ? 0.7 : 1),
                        in: RoundedRectangle(cornerRadius: 14))
    }
}

struct AccountView: View {
    @ObservedObject var community: Community
    @Binding var server: String
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var password = ""
    @State private var register: Bool
    @State private var error = ""
    @State private var working = false
    @State private var confirming = false
    @State private var draft = ""

    init(community: Community, server: Binding<String>, register: Bool = false) {
        self.community = community
        _server = server
        _register = State(initialValue: register)
    }

    private func run(_ operation: @escaping @MainActor () async throws -> Void) {
        working = true
        error = ""
        Task { @MainActor in
            defer { password = ""; working = false }
            do { try await operation(); dismiss() }
            catch { self.error = error.localizedDescription }
        }
    }

    private func google() {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive }),
              var presenter = scene.keyWindow?.rootViewController else {
            error = "Reopen this screen and try again."
            return
        }
        while let next = presenter.presentedViewController { presenter = next }
        run { try await community.signInWithGoogle(server: server, presenting: presenter) }
    }

    var body: some View {
        NavigationStack {
            Form {
                if let user = community.user {
                    Section {
                        Label(user, systemImage: "person.crop.circle")
                        Button("Sign out") { run { await community.signOut() } }
                        Button("Delete account", role: .destructive) { confirming = true }
                    } footer: {
                        Text("Trips and offline maps stay on this iPhone. Clear them separately in Saved trips.")
                    }
                } else {
                    if AppConfig.server.isEmpty {
                        Section {
                            TextField("HTTPS server URL", text: $draft)
                                .textInputAutocapitalization(.never).keyboardType(.URL).autocorrectionDisabled()
                            Button("Connect") { server = draft }
                                .disabled(Region.serverURL(draft) == nil || draft == server)
                        } header: { Text("Development server") } footer: { Text("Only connect to a Pilo server you trust. Guests can skip this step.") }
                    }
                    if Region.serverURL(server) != nil && (draft == server || !AppConfig.server.isEmpty) {
                        if AppConfig.googleEnabled {
                            Section { GoogleSignInButton(action: google) }
                        }
                        Picker("Account", selection: $register) {
                            Text("Create account").tag(true)
                            Text("Sign in").tag(false)
                        }.pickerStyle(.segmented)
                        Section {
                            TextField("Username", text: $name).textContentType(.username)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                            SecureField("Password", text: $password)
                                .textContentType(register ? .newPassword : .password)
                            Button(register ? "Create account" : "Sign in") {
                                run {
                                    try await community.signIn(server: server, name: name, password: password,
                                                               register: register)
                                }
                            }.disabled(name.isEmpty || password.isEmpty)
                        } footer: {
                            Text("Use 3–32 letters, numbers or underscores and at least 12 password characters. Signed-in road reports share their type and position.")
                        }
                    }
                }
                if !error.isEmpty { Text(error).foregroundStyle(.red) }
                if working { ProgressView() }
            }
            .onAppear { draft = server }
            .disabled(working)
            .navigationTitle("Pilo account")
            .toolbar { Button("Done") { dismiss() }.disabled(working) }
            .interactiveDismissDisabled(working)
            .confirmationDialog("Permanently delete your account and corrections on this server?",
                                isPresented: $confirming, titleVisibility: .visible) {
                Button("Delete account", role: .destructive) { run { try await community.deleteAccount() } }
            }
        }
    }
}
