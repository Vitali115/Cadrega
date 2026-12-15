import SwiftUI

/// Home brings the Mac chat lists and the extended composer together.
struct HomeScreen: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @AppStorage(HomeList.storageKey) private var storedList = HomeList.initial.rawValue
    @State private var page: HomeList?
    @State private var showingUsage = false

    private let stagedPage = UserDefaults.standard.string(forKey: "ui.homeList").flatMap(HomeList.init(rawValue:))

    var body: some View {
        VStack(spacing: 0) {
            ChatBrowser(presentation: .home(page: $page))
            HomeComposer(model: hub.homeComposer)
        }
        .background(Color.canvas)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { DrawerButton() }
            ToolbarItem(placement: .principal) {
                HStack(spacing: 8) {
                    CadregaMark()
                        .fill(Color.ink)
                        .frame(width: 20, height: 17)
                    Text("Cadrega")
                        .font(.system(size: 18, weight: .semibold))
                        .tracking(-0.36)
                        .foregroundStyle(Color.ink)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("Cadrega")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { showingUsage = true } label: {
                    UsageGlyph()
                        .fill(Color.ink, style: FillStyle(eoFill: true))
                        .frame(width: 21, height: 21)
                }
                .accessibilityLabel("Usage")
                .accessibilityHint("Tempo, token, costo e limiti degli account")
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showingUsage) {
            UsageSheet(computerID: hub.homeComposer.computerID ?? hub.defaultComputer?.id)
        }
        .onAppear {
            if page == nil {
                page = stagedPage ?? HomeList(stored: storedList)
            }
            #if DEBUG
            // For screenshots: `-ui.usage YES` opens the Usage sheet (an argument only, never stored).
            if UserDefaults.standard.bool(forKey: "ui.usage") { showingUsage = true }
            #endif
        }
        .onChange(of: page) { _, list in
            if stagedPage == nil, let list { storedList = list.rawValue }
        }
        .sensoryFeedback(.selection, trigger: page)
    }
}

/// Home's three-stop switcher in the top Liquid Glass pill: icons for Progetti, Attività and Per dopo,
/// showing the text label only on the selected tab.
struct HomeListPill: View {
    var selected: HomeList
    var chats: [ComputerChats]
    var onSelect: (HomeList) -> Void

    @Namespace private var glass

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let now = context.date.timeIntervalSince1970 * 1000
            let badge = SidebarLists.laterBadge(ChatLists.laterCount(chats, now: now))
            HStack(spacing: 0) {
                ForEach(HomeCanvas.lists) { list in
                    chip(list, badge: list == .later ? badge : nil)
                }
            }
            .padding(3)
            .foregroundStyle(Color.ink)
            .glassEffect(.regular.interactive(), in: .capsule)
            .animation(DevicesPill.spring, value: selected)
        }
        .accessibilityElement(children: .contain)
    }

    private func chip(_ list: HomeList, badge: (text: String, amber: Bool)?) -> some View {
        let isSelected = selected == list
        return Button {
            onSelect(list)
        } label: {
            HStack(spacing: 6) {
                Image(systemName: list.symbol)
                    .font(.system(size: 15, weight: isSelected ? .semibold : .medium))
                if isSelected {
                    Text(list.title)
                        .font(.system(size: 15.5, weight: .semibold))
                        .lineLimit(1)
                        .fixedSize()
                }
                if let badge {
                    HStack(spacing: 3) {
                        if badge.amber {
                            Circle().fill(Color.amber).frame(width: 6, height: 6)
                        }
                        Text(badge.text)
                            .font(.system(size: 12.5, weight: .semibold).monospacedDigit())
                    }
                    .foregroundStyle(badge.amber ? Color.amber : Color.inkSecondary)
                }
            }
            .foregroundStyle(isSelected ? Color.ink : Color.inkSecondary)
            .padding(.horizontal, isSelected ? 15 : 13)
            .frame(height: 38)
            .background {
                if isSelected {
                    Capsule()
                        .fill(Color.ink.opacity(0.11))
                        .matchedGeometryEffect(id: "home-list", in: glass)
                }
            }
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(accessibilityLabel(for: list, badge: badge))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func accessibilityLabel(for list: HomeList, badge: (text: String, amber: Bool)?) -> String {
        guard let badge else { return list.title }
        return badge.amber
            ? "\(list.title), \(badge.text) promemoria arrivati"
            : "\(list.title), \(badge.text) salvate"
    }
}

/// The composer of a new chat, at the bottom of Home: open on two rows from the start, with the
/// model and its effort, the project's name when one is chosen, and an icon-only Mac picker before mic/send.
struct HomeComposer: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    let model: ComposerModel

    private var computer: Computer? { model.computerID.flatMap { hub.computer($0) } ?? hub.defaultComputer }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let computer {
                ComposerBar(model: model, computer: computer, chat: nil, autoFocus: false, placeholder: "Fai una domanda",
                            alwaysExpanded: true, showsMacChip: true, macChipIconOnly: true, showsProjectChip: true) { ref in
                    router.open(ref)
                }
            } else {
                Button { router.showingComputers = true } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "macbook.and.iphone")
                        Text("Collega un Mac per iniziare")
                        Spacer()
                    }
                    .font(.system(size: 17))
                    .foregroundStyle(Color.inkSecondary)
                    .padding(.horizontal, 18)
                    .frame(height: 52)
                    .contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .capsule)
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
            }
        }
        .onAppear { settle() }
        .onChange(of: hub.computers.map(\.id)) { settle() }
        // A Mac picked elsewhere: the new chat follows it.
        .onChange(of: hub.preferredComputerID) {
            if let target = hub.defaultComputer, target.id != model.computerID { model.retarget(to: target) }
        }
        .onChange(of: computer?.catalog) { if let computer { model.settle(on: computer) } }
        .onChange(of: computer?.loadout) { if let computer { model.settle(on: computer) } }
    }

    private func settle() {
        if model.computerID == nil || model.computerID.flatMap({ hub.computer($0) }) == nil, let target = hub.defaultComputer {
            model.retarget(to: target)
        }
    }
}
