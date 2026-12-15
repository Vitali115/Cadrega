import Foundation
import Testing
@testable import Cadrega

/// The composer's settings resolved against each Mac's own catalog, defaults and levels.
@Suite("Composer settings")
struct ComposerTests {
    let proCatalog = ModelCatalog(
        models: [
            ModelDescriptor(provider: .claude, model: "opus", label: "Opus", effort: "high", efforts: ["low", "medium", "high", "max"], isDefault: true),
            ModelDescriptor(provider: .claude, model: "sonnet", label: "Sonnet", effort: "medium", efforts: ["low", "medium"]),
            ModelDescriptor(provider: .claude, providerInstanceID: "claude:work", model: "opus", label: "Opus", effort: "high", efforts: ["low", "high"], accountName: "Lavoro"),
            ModelDescriptor(provider: .codex, model: "gpt", label: "GPT", effort: "medium", efforts: ["minimal", "medium", "xhigh"], isDefault: true),
            ModelDescriptor(provider: .demo, model: "demo", label: "Demo"),
        ],
        accounts: [ProviderAccount(provider: .claude, id: "claude:default", name: "Personale"), ProviderAccount(provider: .claude, id: "claude:work", name: "Lavoro")],
        permissionModes: ["codex": ["ask", "fullAccess"]])
    let miniCatalog = ModelCatalog(models: [
        ModelDescriptor(provider: .codex, model: "gpt", label: "GPT", effort: "low", efforts: ["low", "medium"], isDefault: true),
        ModelDescriptor(provider: .codex, model: "mini", label: "Mini", secondary: true),
    ])
    func providers(_ ids: [ProviderID]) -> [ProviderInfo] {
        ids.map { try! JSONValue.object(["id": .string($0.rawValue), "label": .string($0.label), "available": true]).decode(ProviderInfo.self) }
    }

    @Test func aMacsOptionsAreItsProvidersAccountsModelsAndLevels() {
        let options = ComposerOptions(catalog: proCatalog, providers: providers([.claude, .codex, .demo]), loadout: nil)
        // The diagnostic provider stays out when real ones are there; providers in the desktop
        // picker's order while the Mac's Settings say none.
        #expect(options.providers.map(\.provider) == [.claude, .codex])
        #expect(options.provider(.claude)?.accounts.map(\.id) == ["claude:default", "claude:work"])
        #expect(options.provider(.claude)?.accounts.map(\.label) == ["Personale", "Lavoro"])
        #expect(options.models(provider: .claude, instance: "claude:default").map(\.model) == ["opus", "sonnet"])
        #expect(options.efforts(for: ModelSelection(provider: .claude, model: "opus")) == ["low", "medium", "high", "max"])
        // Levels: those a runtime advertises, else the contracts' table.
        #expect(options.permissionOptions(.codex).map(\.id) == ["ask", "fullAccess"])
        #expect(options.permissionOptions(.claude).map(\.id) == ["auto", "ask", "acceptEdits", "fullAccess"])
        // A provider the core says is unavailable is not offered.
        let partial = ComposerOptions(catalog: proCatalog, providers: providers([.codex]), loadout: nil)
        #expect(partial.providers.map(\.provider) == [.codex])
    }

    @Test func aDraftSettlesOnEachMacsOwnCatalog() {
        let loadout = Loadout(slots: [ModelSelection(provider: .claude, model: "sonnet", effort: "low")], defaultSlot: 0)
        let pro = ComposerOptions(catalog: proCatalog, providers: providers([.claude, .codex]), loadout: loadout)
        let mini = ComposerOptions(catalog: miniCatalog, providers: providers([.codex]), loadout: nil)

        // No draft: the Mac's default slot.
        #expect(pro.resolve(nil) == ModelSelection(provider: .claude, model: "sonnet", effort: "low"))
        // A model this Mac has is kept, its effort too when the model takes it.
        let opusMax = ModelSelection(provider: .claude, model: "opus", effort: "max")
        #expect(pro.resolve(opusMax) == opusMax)
        // An effort the model does not take falls back to the model's own.
        #expect(pro.resolve(ModelSelection(provider: .claude, model: "sonnet", effort: "max"))?.effort == "medium")
        // The same model on an account this Mac does not have: its default account's.
        #expect(pro.resolve(ModelSelection(provider: .claude, providerInstanceID: "claude:gone", model: "opus", effort: "high"))?.instance == "claude:default")
        // Moving the draft to the Mac mini: Claude is not there, so its catalog's default.
        #expect(mini.resolve(opusMax) == ModelSelection(provider: .codex, model: "gpt", effort: "low"))
        // The same model on the mini keeps it, with an effort the mini's model takes.
        #expect(mini.resolve(ModelSelection(provider: .codex, model: "gpt", effort: "xhigh")) == ModelSelection(provider: .codex, model: "gpt", effort: "low"))
        // A level kept only where this Mac's provider offers it.
        #expect(pro.resolvePermission("acceptEdits", provider: .claude) == "acceptEdits")
        #expect(pro.resolvePermission("acceptEdits", provider: .codex) == nil)
        #expect(pro.resolvePermission(nil, provider: .codex) == nil)
        // A Mac whose catalog is not read yet: the provider alone, the core picks the model.
        let unread = ComposerOptions(catalog: nil, providers: providers([.codex]), loadout: nil)
        #expect(unread.resolve(nil) == ModelSelection(provider: .codex))
    }

    @MainActor
    @Test func switchingTheTargetMacReResolvesTheDraftAtOnce() {
        let pro = Computer(id: "pro", name: "MacBook Pro", kind: .preview)
        pro.catalog = proCatalog
        pro.providers = providers([.claude, .codex])
        pro.loadout = Loadout(slots: [ModelSelection(provider: .claude, model: "opus", effort: "high")], defaultSlot: 0)
        pro.projects = Projects(items: [Project(cwd: "/Users/me/app")], total: 1, defaultCwd: nil)
        let mini = Computer(id: "mini", name: "Mac mini", kind: .preview)
        mini.catalog = miniCatalog
        mini.providers = providers([.codex])

        let draft = ComposerModel(computerID: nil)
        draft.retarget(to: pro)
        #expect(draft.computerID == "pro")
        #expect(draft.selection == ModelSelection(provider: .claude, model: "opus", effort: "high"))
        draft.cwd = "/Users/me/app"
        draft.permissionMode = "acceptEdits"
        draft.attach(Data([1, 2, 3]), name: "a.txt", mimeType: "text/plain", on: pro)
        #expect(draft.attachments.first?.uploaded != nil)

        draft.retarget(to: mini)
        #expect(draft.computerID == "mini")
        #expect(draft.selection == ModelSelection(provider: .codex, model: "gpt", effort: "low"))
        // The pro's project and Claude's level mean nothing on the mini.
        #expect(draft.cwd == nil)
        #expect(draft.permissionMode == nil)
        // The file goes to the mini.
        #expect(draft.attachments.first?.computerID == "mini")

        // Picking an account picks that account's model.
        draft.retarget(to: pro)
        draft.pick(provider: .claude, instance: "claude:work", on: pro)
        #expect(draft.selection?.instance == "claude:work")
        #expect(draft.selection?.model == "opus")
        draft.text = "ciao"
        #expect(draft.canSend)
    }

    @MainActor
    @Test func aChatThatIsThereStartsFromWhatItRunsOn() throws {
        let chat = try JSONValue.object([
            "id": "c", "title": "t", "cwd": "/w", "provider": "claude", "providerInstanceId": "claude:work", "model": "opus", "effort": "high",
            "state": "idle", "updatedAt": 1, "permissions": ["claude": "auto"],
        ]).decode(Conversation.self)
        let model = ComposerModel(computerID: "pro", conversationID: "c")
        model.adopt(chat)
        #expect(model.selection == ModelSelection(provider: .claude, providerInstanceID: "claude:work", model: "opus", effort: "high"))
        #expect(model.permissionMode == "auto")
        #expect(model.cwd == "/w")
        #expect(!model.isNewChat)
        // An existing chat's Mac is locked.
        let other = Computer(id: "mini", name: "Mac mini", kind: .preview)
        model.retarget(to: other)
        #expect(model.computerID == "pro")
    }
}
