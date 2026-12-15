import CoreGraphics
import Foundation
import Testing
@testable import Cadrega

/// The effort slider's steps: a model's own efforts, in rising order, and where a touch lands.
@Suite("Effort slider")
struct EffortScaleTests {
    @Test func theStepsAreTheModelsOwnEffortsInRisingOrder() {
        // Known levels are sorted, doubles and blanks dropped.
        #expect(EffortScale(efforts: ["high", "low", "max", "medium", "low", ""]).steps == ["low", "medium", "high", "max"])
        #expect(EffortScale(efforts: ["xhigh", "minimal", "medium"]).steps == ["minimal", "medium", "xhigh"])
        // A level nobody knows keeps the catalog's order: its runtime placed it.
        #expect(EffortScale(efforts: ["low", "turbo", "high"]).steps == ["low", "turbo", "high"])
        #expect(EffortScale(efforts: []).steps.isEmpty)
        #expect(!EffortScale(efforts: []).isAdjustable)
        #expect(!EffortScale(efforts: ["medium"]).isAdjustable)
        #expect(EffortScale(efforts: ["low", "medium"]).isAdjustable)
    }

    @Test func anEffortFindsItsStep() {
        let scale = EffortScale(efforts: ["low", "medium", "high", "xhigh", "max"])
        #expect(scale.index(of: "low") == 0)
        #expect(scale.index(of: "high") == 2)
        #expect(scale.index(of: "max") == 4)
        // One this model does not take: the nearest level below it, else the lowest.
        let short = EffortScale(efforts: ["low", "medium"])
        #expect(short.index(of: "max") == 1)
        #expect(short.index(of: "minimal") == 0)
        #expect(short.index(of: "") == 0)
        #expect(EffortScale(efforts: []).index(of: "high") == nil)
    }

    @Test func aTouchSnapsToTheNearestStep() {
        let scale = EffortScale(efforts: ["low", "medium", "high", "xhigh", "max"])
        #expect(scale.fraction(at: 0) == 0)
        #expect(scale.fraction(at: 2) == 0.5)
        #expect(scale.fraction(at: 4) == 1)
        #expect(scale.fraction(at: 9) == 1)
        #expect(scale.index(atFraction: 0.12) == 0)
        #expect(scale.index(atFraction: 0.13) == 1)
        #expect(scale.index(atFraction: 0.5) == 2)
        #expect(scale.index(atFraction: 0.9) == 4)
        // Beyond the ends: the ends.
        #expect(scale.index(atFraction: -3) == 0)
        #expect(scale.index(atFraction: 7) == 4)
        #expect(scale.effort(atFraction: 0.74) == "xhigh")
        #expect(EffortScale(efforts: []).effort(atFraction: 0.5) == nil)
        // One level: nowhere to go.
        let single = EffortScale(efforts: ["medium"])
        #expect(single.fraction(at: 0) == 1)
        #expect(single.index(atFraction: 0.2) == 0)
    }

    @Test func theThumbsPlaceAndTheStepUnderAFingerAgree() {
        let scale = EffortScale(efforts: ["minimal", "low", "medium", "high", "xhigh"])
        let start: CGFloat = 29, end: CGFloat = 341
        #expect(scale.position(of: 0, from: start, to: end) == 29)
        #expect(scale.position(of: 4, from: start, to: end) == 341)
        #expect(scale.position(of: 2, from: start, to: end) == 185)
        // Every step's own place lands on that step, and so does anything nearer to it than to its neighbours.
        for step in scale.steps.indices {
            let x = scale.position(of: step, from: start, to: end)
            #expect(scale.index(at: x, from: start, to: end) == step)
            #expect(scale.index(at: x + 30, from: start, to: end) == step)
            #expect(scale.index(at: x - 30, from: start, to: end) == step)
        }
        #expect(scale.index(at: -40, from: start, to: end) == 0)
        #expect(scale.index(at: 900, from: start, to: end) == 4)
        // A track with no room: the first step, never a division by zero.
        #expect(scale.index(at: 10, from: 20, to: 20) == 0)
    }

    @Test func theLevelsWords() {
        #expect(["none", "minimal", "low", "medium", "high", "xhigh", "max"].map(EffortScale.label) == ["Immediato", "Immediato", "Basso", "Medio", "Alto", "Molto alto", "Max"])
        #expect(EffortScale.label("turbo") == "Turbo")
        #expect(EffortScale.label("") == "Predefinito")
        #expect(effortLabel("xhigh") == "Molto alto")
    }
}

/// Whose mark a chat wears, and the marks' outlines.
@Suite("Provider marks")
struct ProviderLogoTests {
    @Test func aProviderWearsItsOwnMark() {
        #expect(ProviderLogo(provider: .claude) == .claude)
        #expect(ProviderLogo(provider: .codex) == .openai)
        #expect(ProviderLogo(provider: .antigravity) == .antigravity)
        #expect(ProviderLogo(provider: .grok) == .grok)
        #expect(ProviderLogo(provider: .meta) == .meta)
        #expect(ProviderLogo(provider: .demo) == .demo)
        // Other names of the same houses, in any case, and an account's instance id.
        #expect(ProviderLogo(provider: ProviderID("Anthropic")) == .claude)
        #expect(ProviderLogo(provider: ProviderID("openai")) == .openai)
        #expect(ProviderLogo(provider: ProviderID("gemini")) == .antigravity)
        #expect(ProviderLogo(provider: ProviderID("xai")) == .grok)
        #expect(ProviderLogo(provider: ProviderID("muse")) == .meta)
        #expect(ProviderLogo(provider: ProviderID("codex:work")) == .openai)
    }

    @Test func theMarkSaysTheRuntimeNotTheModel() {
        // A Claude model run by Antigravity is still an Antigravity chat.
        #expect(ProviderLogo(provider: .antigravity, model: "claude-opus-5-5") == .antigravity)
        #expect(ProviderLogo(provider: .codex, model: "gemini-3") == .openai)
        // A provider nobody knows: its model's name can still say whose it is.
        #expect(ProviderLogo(provider: ProviderID("cursor"), model: "claude-sonnet-5-5") == .claude)
        #expect(ProviderLogo(provider: ProviderID("cursor"), model: "gpt-6.2") == .openai)
        #expect(ProviderLogo(provider: ProviderID("cursor"), model: "gemini-3-pro") == .antigravity)
        #expect(ProviderLogo(provider: ProviderID("cursor"), model: "grok-5") == .grok)
        #expect(ProviderLogo(provider: ProviderID("cursor"), model: "muse-spark") == .meta)
        #expect(ProviderLogo(provider: ProviderID("cursor"), model: "mystery-1") == .generic)
        #expect(ProviderLogo(provider: ProviderID("cursor")) == .generic)
    }

    @Test func theMarksAreTheDesktopsOwnOutlinesInsideTheirBox() {
        for logo in ProviderLogo.allCases {
            #expect(!logo.paths.isEmpty, "\(logo)")
            for data in logo.paths {
                let elements = SVGPath.parse(data)
                guard case .move = elements.first else {
                    Issue.record("\(logo) does not start with a move")
                    continue
                }
                // The drawn outline, not its curves' control points.
                let box = SVGPath.path(data).boundingBoxOfPath
                #expect(box.minX >= -0.5 && box.minY >= -0.5 && box.maxX <= 24.5 && box.maxY <= 24.5, "\(logo): \(box)")
            }
            let whole = SVGPath.path(logo.pathData).boundingBoxOfPath
            #expect(whole.width > 15 && whole.height > 13, "\(logo): \(whole)")
        }
        // Path for path as ModelPicker.tsx `PROVIDER_PATHS` writes them.
        #expect(ProviderLogo.claude.paths == ["M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"])
        #expect(ProviderLogo.antigravity.paths == ["M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"])
        #expect(ProviderLogo.demo.paths == ["M4 5h16v14H4Zm4 5 3 2.5L8 15m5 0h3"])
        #expect(ProviderLogo.grok.paths.count == 2)
        #expect(ProviderLogo.meta.paths.count == 15)
        #expect(ProviderLogo.openai.paths.first?.hasPrefix("M9.064 3.344a4.578 4.578 0 012.285-.312") == true)
        // Claude's critter has eyes: an even-odd fill. The terminal is a line.
        #expect(ProviderLogo.claude.evenOdd && !ProviderLogo.openai.evenOdd)
        #expect(ProviderLogo.demo.strokeWidth == 1.7 && ProviderLogo.claude.strokeWidth == nil)
        #expect(SVGPath.parse(ProviderLogo.openai.pathData).filter { $0 == .close }.count == 3)
    }

    @Test func pathDataIsReadAsIconsWriteIt() {
        // Relative and absolute, implicit repeats, numbers that touch ("1.5.5", "0-1").
        let elements = SVGPath.parse("M2 2h4v4H2zm10 0l1.5.5-1-1Z")
        #expect(elements == [
            .move(CGPoint(x: 2, y: 2)), .line(CGPoint(x: 6, y: 2)), .line(CGPoint(x: 6, y: 6)), .line(CGPoint(x: 2, y: 6)), .close,
            .move(CGPoint(x: 12, y: 2)), .line(CGPoint(x: 13.5, y: 2.5)), .line(CGPoint(x: 12.5, y: 1.5)), .close,
        ])
        // A smooth curve mirrors the control before it.
        let smooth = SVGPath.parse("M0 0C0 4 4 4 4 0S8 -4 8 0")
        #expect(smooth.last == .curve(to: CGPoint(x: 8, y: 0), control1: CGPoint(x: 4, y: -4), control2: CGPoint(x: 8, y: -4)))
        // A half circle as an arc, its flags written against the numbers: it ends where it says, and bulges by its radius.
        let arc = SVGPath.parse("M0 0a5 5 0 0110 0")
        guard case .curve(let end, _, _) = arc.last else {
            Issue.record("an arc reads as curves")
            return
        }
        #expect(abs(end.x - 10) < 1e-6 && abs(end.y) < 1e-6)
        #expect(arc.count == 3)
        let box = SVGPath.bounds(arc)
        #expect(abs(box.minY + 5) < 0.01 && box.maxY < 0.01)
        // Rubbish stops the reading where it starts; what came before stays.
        #expect(SVGPath.parse("M1 1L2 2X9").count == 2)
        #expect(SVGPath.parse("").isEmpty)
    }
}

/// The composer's one line (whose model, which, at what effort) following its Mac, model and slider.
@Suite("Composer line")
@MainActor
struct ComposerLineTests {
    func providers(_ ids: [ProviderID]) -> [ProviderInfo] {
        ids.map { try! JSONValue.object(["id": .string($0.rawValue), "label": .string($0.label), "available": true]).decode(ProviderInfo.self) }
    }

    func macs() -> (pro: Computer, mini: Computer) {
        let pro = Computer(id: "pro", name: "MacBook Pro", kind: .preview)
        pro.catalog = ModelCatalog(
            models: [
                ModelDescriptor(provider: .claude, model: "opus", label: "Claude Opus 5.5 (1M context)", effort: "high", efforts: ["low", "medium", "high", "xhigh", "max"], isDefault: true),
                ModelDescriptor(provider: .claude, model: "haiku", label: "Haiku 5.5"),
                ModelDescriptor(provider: .claude, providerInstanceID: "claude:work", model: "opus", label: "Claude Opus 5.5", effort: "high", efforts: ["low", "high"], accountName: "Lavoro"),
                ModelDescriptor(provider: .codex, model: "gpt", label: "GPT-6.2", effort: "medium", efforts: ["minimal", "low", "medium", "high"], isDefault: true),
            ],
            accounts: [ProviderAccount(provider: .claude, id: "claude:default", name: "Personale"), ProviderAccount(provider: .claude, id: "claude:work", name: "Lavoro")])
        pro.providers = providers([.claude, .codex])
        pro.loadout = Loadout(slots: [ModelSelection(provider: .claude, model: "opus", effort: "high")], defaultSlot: 0)
        let mini = Computer(id: "mini", name: "Mac mini", kind: .preview)
        mini.catalog = ModelCatalog(models: [
            ModelDescriptor(provider: .codex, model: "gpt", label: "GPT-6.2", effort: "low", efforts: ["low", "medium"], isDefault: true),
            ModelDescriptor(provider: .antigravity, model: "gemini", label: "Gemini 3 Pro", effort: "", efforts: []),
        ])
        mini.providers = providers([.codex, .antigravity])
        return (pro, mini)
    }

    @Test func theLineSaysTheMarkTheModelAndTheEffort() {
        let (pro, mini) = macs()
        let options = pro.composerOptions
        let line = options.summary(for: ModelSelection(provider: .claude, model: "opus", effort: "xhigh"))
        #expect(line.logo == .claude)
        // The mark already says Claude; the context window is the picker's business.
        #expect(line.model == "Opus 5.5")
        #expect(line.effort == "Molto alto")
        // Two accounts: this one's name is said.
        #expect(line.account == "Personale")
        #expect(options.summary(for: ModelSelection(provider: .claude, providerInstanceID: "claude:work", model: "opus", effort: "low")).account == "Lavoro")
        // A model with no effort says none; one provider account says no account.
        #expect(options.summary(for: ModelSelection(provider: .claude, model: "haiku")).effort == nil)
        let codex = options.summary(for: ModelSelection(provider: .codex, model: "gpt", effort: "minimal"))
        #expect(codex.logo == .openai && codex.model == "GPT-6.2" && codex.effort == "Immediato" && codex.account == nil)
        // An effort the model does not take reads as the step the slider shows for it.
        #expect(options.summary(for: ModelSelection(provider: .codex, model: "gpt", effort: "max")).effort == "Alto")
        #expect(mini.composerOptions.summary(for: ModelSelection(provider: .antigravity, model: "gemini")).logo == .antigravity)
        #expect(ComposerOptions.shortLabel("Claude Sonnet 5.5 with 1M context") == "Sonnet 5.5")
        #expect(ComposerOptions.shortLabel("Claude") == "Claude")
        #expect(ComposerOptions.shortLabel(" GPT-6.2 Instant ") == "GPT-6.2 Instant")
    }

    @Test func theSliderMovesTheDraftsEffortAndOnlyToALevelTheModelTakes() {
        let (pro, _) = macs()
        let composer = ComposerModel(computerID: nil)
        composer.retarget(to: pro)
        #expect(composer.selection == ModelSelection(provider: .claude, model: "opus", effort: "high"))
        let scale = pro.composerOptions.scale(for: composer.selection!)
        #expect(scale.steps == ["low", "medium", "high", "xhigh", "max"])
        #expect(scale.index(of: composer.selection!.effort) == 2)

        composer.pick(effort: scale.steps[scale.index(atFraction: 1)], on: pro)
        #expect(composer.selection?.effort == "max")
        #expect(pro.composerOptions.summary(for: composer.selection!).effort == "Max")
        // A level this model does not take leaves the draft as it is.
        composer.pick(effort: "minimal", on: pro)
        #expect(composer.selection?.effort == "max")
        // The model and the account stay where they were.
        #expect(composer.selection?.model == "opus" && composer.selection?.instance == "claude:default")
    }

    @Test func changingTheModelKeepsTheEffortWhereTheNewModelTakesIt() {
        let (pro, _) = macs()
        let composer = ComposerModel(computerID: nil)
        composer.retarget(to: pro)
        composer.pick(effort: "low", on: pro)
        // Codex's GPT takes «low» too: kept. The scale is now that model's.
        composer.pick(model: pro.composerOptions.models(provider: .codex, instance: "codex:default")[0], on: pro)
        #expect(composer.selection == ModelSelection(provider: .codex, model: "gpt", effort: "low"))
        #expect(pro.composerOptions.scale(for: composer.selection!).steps == ["minimal", "low", "medium", "high"])
        // Back to Opus at «max», then to the work account, whose Opus stops at «high»: its own default.
        composer.pick(model: pro.composerOptions.models(provider: .claude, instance: "claude:default")[0], on: pro)
        composer.pick(effort: "max", on: pro)
        composer.pick(provider: .claude, instance: "claude:work", on: pro)
        #expect(composer.selection?.instance == "claude:work")
        #expect(composer.selection?.effort == "high")
        // A model that takes no effort: none in the draft, no slider.
        composer.pick(model: pro.composerOptions.models(provider: .claude, instance: "claude:default")[1], on: pro)
        #expect(composer.selection?.effort == "")
        #expect(!pro.composerOptions.scale(for: composer.selection!).isAdjustable)
    }

    @Test func changingTheMacMovesModelEffortAndLineTogether() {
        let (pro, mini) = macs()
        let composer = ComposerModel(computerID: nil)
        composer.retarget(to: pro)
        composer.pick(effort: "xhigh", on: pro)
        #expect(pro.composerOptions.summary(for: composer.selection!).logo == .claude)

        // The mini has no Claude: its own default model, at that model's own effort, under Codex's mark.
        composer.retarget(to: mini)
        #expect(composer.computerID == "mini")
        #expect(composer.selection == ModelSelection(provider: .codex, model: "gpt", effort: "low"))
        let line = mini.composerOptions.summary(for: composer.selection!)
        #expect(line.logo == .openai && line.model == "GPT-6.2" && line.effort == "Basso")
        #expect(mini.composerOptions.scale(for: composer.selection!).steps == ["low", "medium"])

        // On the mini at «medium», then back to the Pro, which has the same model: kept, effort too.
        composer.pick(effort: "medium", on: mini)
        composer.retarget(to: pro)
        #expect(composer.selection == ModelSelection(provider: .codex, model: "gpt", effort: "medium"))
        #expect(pro.composerOptions.scale(for: composer.selection!).index(of: "medium") == 2)
        // A level of the Pro's the mini's model does not take: on the mini, that model's own.
        composer.pick(effort: "high", on: pro)
        composer.retarget(to: mini)
        #expect(composer.selection?.effort == "low")
    }

    @Test func aChatThatIsThereKeepsItsMacAndStartsFromWhatItRunsOn() throws {
        let (pro, mini) = macs()
        let chat = try JSONValue.object(["id": "c1", "title": "Prova", "cwd": "/tmp/x", "provider": "codex", "model": "gpt", "effort": "high", "state": "idle", "updatedAt": 1, "createdAt": 1]).decode(Conversation.self)
        let composer = ComposerModel(computerID: "pro", conversationID: "c1")
        composer.adopt(chat)
        #expect(pro.composerOptions.summary(for: composer.selection!).effort == "Alto")
        // The slider moves its draft; its Mac never changes.
        composer.pick(effort: "minimal", on: pro)
        #expect(composer.selection?.effort == "minimal")
        composer.retarget(to: mini)
        #expect(composer.computerID == "pro")
        #expect(composer.selection?.effort == "minimal")
    }
}

/// A stretch of work in one line.
@Suite("Work line")
struct WorkSummaryTests {
    func step(_ id: String, kind: String = "tool", title: String = "", status: String = "completed", activity: JSONValue? = nil) throws -> TimelineItem {
        var object: [String: JSONValue] = ["id": .string(id), "conversationId": "c", "kind": .string(kind), "title": .string(title), "text": "", "status": .string(status), "order": 1]
        if let activity { object["activity"] = activity }
        return try JSONValue.object(object).decode(TimelineItem.self)
    }

    @Test func itCountsTheStepsAndSaysWhatMostOfThemWere() throws {
        let steps = [
            try step("a", kind: "reasoning", title: "Ragionamento"),
            try step("b", activity: ["kind": "file.read", "files": [["path": "/x/a.swift"]]]),
            try step("c", activity: ["kind": "file.read", "files": [["path": "/x/b.swift"]]]),
            try step("d", activity: ["kind": "command", "command": "pnpm test"]),
        ]
        #expect(WorkSummary.line(steps) == "4 passaggi · Lettura di 2 file, 1 comando")
        #expect(WorkSummary.line(Array(steps.prefix(2))) == "2 passaggi · Lettura di 1 file")
        #expect(WorkSummary.line([steps[0]]) == "1 passaggio · Ragionamento")
        #expect(WorkSummary.line([]) == "")
    }

    @Test func aRunningStepAndAFailureAreSaid() throws {
        let done = try step("a", activity: ["kind": "file.change", "files": [["path": "/x/a.swift"]]])
        let running = try step("b", title: "pnpm build", status: "running", activity: ["kind": "command", "command": "pnpm build"])
        #expect(WorkSummary.line([done, running]) == "2 passaggi · pnpm build")
        let failed = try step("c", status: "failed", activity: ["kind": "command", "command": "pnpm test"])
        #expect(WorkSummary.line([done, failed]) == "2 passaggi · Modifica di 1 file, 1 comando · 1 errore")
        // Tools with no kind of their own: the last one's title.
        let tool = try step("d", title: "web.fetch developer.apple.com")
        #expect(WorkSummary.line([try step("e", title: "web.search Liquid Glass"), tool]) == "2 passaggi · web.fetch developer.apple.com")
    }
}
