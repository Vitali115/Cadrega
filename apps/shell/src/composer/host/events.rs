//! Actions from one mounted editor, bound to its destination through asynchronous work.
use super::*;
use picker::model::CliVersionHint;
use std::rc::Rc;

impl Shell {
    fn sync_cli_versions(&mut self, cx: &mut Context<Self>) {
        for (target, slot) in &mut self.composer.mounted {
            if !target.paired() {
                slot.picture.dirty |= slot.view.update(cx, |v, cx| v.set_cli_hints(&self.cli_versions, cx));
            }
        }
        cx.notify();
    }

    pub(crate) fn receive_cli_versions(&mut self, value: &Value, completed: Option<&str>, cx: &mut Context<Self>) {
        let Some(mut hints) = CliVersionHint::parse(value, completed) else {
            if let Some(provider) = completed { self.clear_cli_progress(provider, cx); }
            return;
        };
        // A final push and the RPC reply can arrive in either order. Keep the
        // confirmation through subsequent snapshots of the same installed version.
        for hint in &mut hints {
            if !hint.updating && !hint.newer && self.cli_versions.iter().any(|old|
                old.updated && old.provider == hint.provider && old.installed == hint.installed)
            {
                hint.updated = true;
            }
        }
        if *self.cli_versions != hints {
            self.cli_versions = Rc::new(hints);
            self.sync_cli_versions(cx);
        }
        if completed.is_some() {
            let local: Vec<_> = self.composer.mounted.keys().filter(|t| !t.paired()).cloned().collect();
            for target in local {
                self.composer_dispatch(target, ComposerIntent::ReadModels { refresh: true }, cx);
            }
        }
    }

    fn clear_cli_progress(&mut self, provider: &str, cx: &mut Context<Self>) {
        if let Some(row) = Rc::make_mut(&mut self.cli_versions).iter_mut().find(|h| h.provider == provider) {
            row.updating = false;
            self.sync_cli_versions(cx);
        }
    }

    fn change_cli(&mut self, provider: &str, path: Option<&str>, cx: &mut Context<Self>) {
        let Some(model) = &self.model else { return };
        // Revalidate the action against the latest push, including the exact alternate path.
        let Some(index) = self.cli_versions.iter().position(|h| h.provider == provider && h.newer && !h.updating
            && match path {
                Some(path) => !h.can_update && h.alt_newer_path.as_deref() == Some(path),
                None => h.can_update,
            }) else { return };
        let provider = provider.to_owned();
        let call = match path {
            Some(path) => model.client.call("provider.cli.binary.set", serde_json::json!({ "provider": provider, "path": path })),
            None => model.client.call("provider.cli.update", serde_json::json!({ "provider": provider, "action": "update" })),
        };
        Rc::make_mut(&mut self.cli_versions)[index].updating = true;
        self.sync_cli_versions(cx);
        cx.spawn(async move |this, cx| {
            let result = call.await;
            let _ = this.update(cx, |shell, cx| match result {
                Ok(value) => shell.receive_cli_versions(&value, Some(&provider), cx),
                Err(_) => shell.clear_cli_progress(&provider, cx),
            });
        }).detach();
    }

    pub(crate) fn attach_native_paths(
        &mut self,
        dest: ComposerTarget,
        paths: Vec<std::path::PathBuf>,
        cx: &mut Context<Self>,
    ) {
        let Some(binding) = self.composer_binding(&dest) else {
            return;
        };
        let files = cx.background_executor().spawn(async move {
            paths
                .into_iter()
                .map(attach::DroppedPath::inspect)
                .collect::<Vec<_>>()
        });
        cx.spawn(async move |this, cx| {
            let files = files.await;
            let _ = this.update(cx, |s, cx| {
                if !binding.active() {
                    return;
                }
                for file in files {
                    let intent = match file {
                        Ok(attach::DroppedPath::File(src)) => ComposerIntent::AddFile(src),
                        Ok(attach::DroppedPath::Folder(path)) => {
                            if let Some(slot) = s.composer.mounted.get(&dest) {
                                slot.view.read(cx).editor().clone().update(cx, |e, cx| e.append_folder(&path, cx));
                            }
                            continue;
                        }
                        Err(e) => ComposerIntent::Notice(Some(e)),
                    };
                    s.composer_dispatch(dest.clone(), intent, cx);
                }
            });
        })
        .detach();
    }

    /// A chip of the new chat's tray pressed: its popover, with what it lists gathered here
    /// (the Computers «Lavora in» offers, the projects of the chat's Computer, the project's
    /// «Impostazioni aggiuntive», whose branches come as Git answers). The composer draws it
    /// and has its keys; a choice comes back as `ComposerViewEvent::TrayChoice`.
    fn open_native_tray(&mut self, dest: &ComposerTarget, item: layout::TrayItem, window: &mut Window, cx: &mut Context<Self>) {
        use crate::front::Computer;
        use picker::tray::{MachineMenuState, MachineRow, MoreMenuState, ProjectMenuState, ProjectRow};
        let Some(view) = self.composer.view(dest).cloned() else { return };
        let on = computer_of(dest);
        let state = match item {
            layout::TrayItem::Machine => {
                let mut rows = vec![MachineRow { pin: None, name: cadrega_i18n::t("shell.composer.local").into(), checked: on.is_here() }];
                for e in self.paired_entries().iter().filter(|e| self.launcher_offers(&e.pin)) {
                    rows.push(MachineRow { pin: Some(e.pin.clone()), name: e.name.clone(), checked: on.pin() == Some(&e.pin) });
                }
                PickerState::Machine(MachineMenuState::new(rows))
            }
            layout::TrayItem::Project => {
                // Each project by its name, its place beside it; the pinned first, then the
                // most used.
                let current = self.selected_folder(&on).map(|f| f.directory().to_owned());
                let projectless = current.as_deref() == Some(cadrega_sidebar::NO_PROJECT);
                let mut projects: Vec<_> = self.project_catalog(&on).map(|catalog| catalog.visible().collect()).unwrap_or_default();
                projects.sort_by_key(|p| (!p.pinned, std::cmp::Reverse(p.chats)));
                let rows = projects
                    .into_iter()
                    .map(|p| {
                        let (name, place) = project_words(&p.cwd);
                        ProjectRow { cwd: p.cwd.clone(), name, place, pinned: p.pinned }
                    })
                    .collect();
                // A folder of this Mac's as a new project (the sidebar's «Aggiungi progetto»).
                PickerState::Project(ProjectMenuState::new(rows, current.filter(|_| !projectless), projectless, matches!(on, Computer::Here)))
            }
            layout::TrayItem::More => {
                // This Mac's project only: another Computer's page refuses `git.checkout`.
                if dest.paired() {
                    return;
                }
                let Some(cwd) = self.launch_directory(dest).filter(|d| d != cadrega_sidebar::NO_PROJECT) else { return };
                let pending = self.pending_worktree(dest).cloned();
                let state = MoreMenuState::new(project_words(&cwd).0, cwd.clone(), pending.is_some(), pending.and_then(|p| p.base_branch));
                view.update(cx, |v, cx| v.open_tray(PickerState::More(state), window, cx));
                self.read_tray_branches(dest, cwd, window, cx);
                return;
            }
            layout::TrayItem::Stash => return,
        };
        view.update(cx, |v, cx| v.open_tray(state, window, cx));
    }

    /// The project's branches as its core reads them (`git.branches`: the one checked out,
    /// every local one, the files not committed), for the «Impostazioni aggiuntive» open on it.
    /// A read only: nothing of the repository changes.
    fn read_tray_branches(&mut self, dest: &ComposerTarget, cwd: String, window: &mut Window, cx: &mut Context<Self>) {
        use picker::tray::GitFacts;
        let Some(binding) = self.composer_binding(dest) else {
            if let Some(view) = self.composer.view(dest).cloned() {
                view.update(cx, |v, cx| v.tray_git(&cwd, GitFacts::Unavailable, window, cx));
            }
            return;
        };
        let client = binding.port.client();
        let asked = cwd.clone();
        let read = cx.background_executor().spawn(async move { client.call_blocking("git.branches", serde_json::json!({ "cwd": asked })) });
        let dest = dest.clone();
        cx.spawn_in(window, async move |this, cx| {
            let answer = read.await;
            let _ = this.update_in(cx, |s, window, cx| {
                if !binding.active() {
                    return;
                }
                let git = GitFacts::of(answer.map_err(|e| e.to_string()));
                // A folder that is no repository has no worktree to arm.
                if git == GitFacts::NotGit && s.composer.pending_worktree.get(&dest).is_some_and(|p| p.cwd == cwd) {
                    s.disarm_worktree(&dest);
                }
                // Gone or changed meanwhile (another chat in front, another popover): the view
                // takes the answer only for the card still open on this folder.
                if let Some(view) = s.composer.view(&dest).cloned() {
                    view.update(cx, |v, cx| v.tray_git(&cwd, git, window, cx));
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// A choice made on the tray or in one of its popovers, applied: where the chat runs, its
    /// project, the worktree armed for it, the branch the project is switched to.
    pub(super) fn tray_choice(&mut self, dest: &ComposerTarget, choice: &picker::tray::TrayCommit, window: &mut Window, cx: &mut Context<Self>) {
        use crate::{front::Computer, launcher::Intent};
        use picker::tray::TrayCommit;
        let on = computer_of(dest);
        match choice {
            // Another Computer, another project, none: what was armed for the old one is not
            // armed for the new.
            TrayCommit::Machine(pin) => {
                self.disarm_worktree(dest);
                self.choose_launch(pin.clone().map_or(Computer::Here, Computer::Paired), Intent::Switch, cx);
            }
            TrayCommit::Project(cwd) => {
                self.disarm_worktree(dest);
                self.choose_launch(on, Intent::Project(cwd.clone()), cx);
            }
            TrayCommit::Projectless => {
                self.disarm_worktree(dest);
                self.choose_launch(on, Intent::Projectless, cx);
            }
            // A folder of this Mac's as a new project (the sidebar's «Aggiungi progetto»).
            TrayCommit::NewProject => {
                if matches!(on, Computer::Here) {
                    self.sidebar_event(crate::sidebar::Event::AddProject, cx);
                }
            }
            // «Nuovo worktree»: a mark on the draft. Nothing is asked of Git: the core makes
            // the worktree with the chat, when the first message is sent.
            TrayCommit::Worktree(armed) => {
                self.disarm_worktree(dest);
                if *armed
                    && !dest.paired()
                    && let Some(cwd) = self.launch_directory(dest).filter(|d| d != cadrega_sidebar::NO_PROJECT)
                {
                    self.composer.pending_worktree.insert(dest.clone(), PendingWorktree { cwd, base_branch: None });
                }
                self.redraw_composer(dest, cx);
            }
            // The branch the worktree starts from: kept with the mark, the project's own
            // checkout left where it is.
            TrayCommit::Base(branch) => {
                if let Some(cwd) = self.pending_worktree(dest).map(|p| p.cwd.clone()) {
                    self.composer.pending_worktree.insert(dest.clone(), PendingWorktree { cwd, base_branch: Some(branch.clone()) });
                    self.redraw_composer(dest, cx);
                }
            }
            TrayCommit::Checkout { branch, create } => self.checkout_tray_branch(dest.clone(), branch.clone(), *create, window, cx),
            // The branches' list is the composer's own to open.
            TrayCommit::Branches => {}
        }
    }

    /// A branch chosen in the branches' list with no worktree armed: the project switched to it
    /// (`git.checkout`), made first when `create`. Done, the tray says the new branch and the
    /// popover goes; refused (changes a switch would overwrite), the list says why and stays.
    fn checkout_tray_branch(&mut self, dest: ComposerTarget, branch: String, create: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(cwd) = self.launch_directory(&dest).filter(|d| d != cadrega_sidebar::NO_PROJECT) else { return };
        // With a worktree armed a branch is where it starts from, never a checkout of the
        // project; another Computer's page refuses the switch.
        if dest.paired() || self.pending_worktree(&dest).is_some() {
            return;
        }
        let Some(binding) = self.composer_binding(&dest) else {
            self.tray_checkout_refused(&dest, &cwd, cadrega_i18n::t("shell.composer.cantSwitchBranchesRightNow"), window, cx);
            return;
        };
        let client = binding.port.client();
        let (asked, to) = (cwd.clone(), branch.clone());
        let checkout = cx.background_executor().spawn(async move { client.call_blocking("git.checkout", serde_json::json!({ "cwd": asked, "branch": to, "create": create })) });
        cx.spawn_in(window, async move |this, cx| {
            let result = checkout.await;
            let _ = this.update_in(cx, |s, window, cx| match result {
                Ok(_) => {
                    s.composer.switched_branch.insert(cwd.clone(), branch);
                    if let Some(view) = s.composer.view(&dest).cloned() {
                        view.update(cx, |v, cx| v.tray_switched(&cwd, cx));
                    }
                    s.redraw_composer(&dest, cx);
                }
                Err(e) => s.tray_checkout_refused(&dest, &cwd, &e.to_string(), window, cx),
            });
        })
        .detach();
    }

    /// Git refused a switch: said in the branches' list while it is still open on that
    /// project, else in the composer's notice.
    fn tray_checkout_refused(&mut self, dest: &ComposerTarget, cwd: &str, error: &str, window: &mut Window, cx: &mut Context<Self>) {
        let told = self.composer.view(dest).cloned().is_some_and(|view| view.update(cx, |v, cx| v.tray_checkout_refused(cwd, error, window, cx)));
        if !told {
            self.composer_dispatch(dest.clone(), ComposerIntent::Notice(Some(crate::panel::activity::branch_menu::refusal(error))), cx);
        }
    }

    pub(crate) fn paste_native(&mut self, dest: &ComposerTarget, payload: &editor::EditorPaste, cx: &mut Context<Self>) {
        use editor::EditorPaste;
        let (name, mime, bytes) = match payload {
            EditorPaste::Mixed(parts) => {
                for part in parts {
                    self.paste_native(dest, part, cx);
                }
                return;
            }
            EditorPaste::File(path) => {
                self.attach_native_paths(dest.clone(), vec![path.clone()], cx);
                return;
            }
            EditorPaste::Text(text) => {
                if let Some(slot) = self.composer.mounted.get(dest) {
                    slot.view
                        .read(cx)
                        .editor()
                        .clone()
                        .update(cx, |e, cx| e.insert_paste_text(text, cx));
                }
                return;
            }
            EditorPaste::LongText(text) => (pasted_name(&self.composer.store.snapshot(dest).draft.files), "text/plain", text.as_bytes().to_vec()),
            EditorPaste::Image(image) => {
                let mime = image.format.mime_type();
                let ext = mime_guess::get_mime_extensions_str(mime)
                    .and_then(|exts| exts.first().copied())
                    .unwrap_or("png");
                (cadrega_i18n::tf("shell.composer.pastedImage", &[("ext", &(ext).to_string())]), mime, image.bytes.clone())
            }
        };
        let Some(binding) = self.composer_binding(dest) else {
            return;
        };
        let file = cx.background_executor().spawn(async move {
            let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
            AttachSource::from_path(&path, mime.into()).map(|src| (src, dir))
        });
        let dest = dest.clone();
        cx.spawn(async move |this, cx| {
            let result = file.await;
            let _ = this.update(cx, |s, cx| {
                if !binding.active() {
                    return;
                }
                match result {
                    Ok((src, dir)) => {
                        let path = src.path.clone();
                        s.composer.paste_files.insert(path.clone(), dir);
                        s.composer_dispatch(dest, ComposerIntent::AddFile(src), cx);
                        s.composer.paste_files.remove(&path);
                    }
                    Err(e) => s.composer_dispatch(dest, ComposerIntent::Notice(Some(e)), cx),
                }
            });
        })
        .detach();
    }

    pub(super) fn composer_event(
        &mut self,
        dest: &ComposerTarget,
        event: &ComposerViewEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if matches!(event, ComposerViewEvent::Submit { .. }) && matches!(dest.place, ComposerPlace::Launcher(_)) {
            let directory = self.launch_directory(dest);
            let projectless = directory.as_deref() == Some(cadrega_sidebar::NO_PROJECT);
            // «Nuovo worktree» armed for this project: asked with the chat, now that its first
            // message is sent (`pending_worktree` holds it only for the folder it was armed for).
            let worktree = self.pending_worktree(dest).map(|p| attempts::WorktreeLaunch { base_branch: p.base_branch.clone() });
            self.composer
                .store
                .dispatch(dest.clone(), ComposerIntent::Visit(self.launch.n));
            self.composer.store.dispatch(
                dest.clone(),
                ComposerIntent::Place {
                    cwd: directory.filter(|_| !projectless),
                    projectless,
                    worktree,
                },
            );
        }
        let intent = match event {
            ComposerViewEvent::NavigateInput(front, input) => {
                let r = self.frame_for(front).0.regions().workspace;
                let (view, _) = self.native_footer_layout(front, Placement::Main, r, window, cx);
                let editor = view.read(cx).editor().clone();
                editor.update(cx, |editor, cx| editor.apply_navigation(input.clone(), cx));
                return;
            }
            ComposerViewEvent::Attach => {
                let Some(generation) = self.composer_generation(dest) else { return };
                let paths = cx.prompt_for_paths(gpui::PathPromptOptions {
                    files: true,
                    directories: false,
                    multiple: true,
                    prompt: None,
                });
                let dest = dest.clone();
                cx.spawn(async move |this, cx| {
                    if let Ok(Ok(Some(paths))) = paths.await {
                        let _ = this.update(cx, |s, cx| {
                            if s.composer_generation(&dest) == Some(generation) {
                                s.attach_native_paths(dest, paths, cx);
                            }
                        });
                    }
                })
                .detach();
                return;
            }
            ComposerViewEvent::Paste(payload) => {
                self.paste_native(dest, payload, cx);
                return;
            }
            ComposerViewEvent::Tray(item) => {
                self.open_native_tray(dest, *item, window, cx);
                return;
            }
            ComposerViewEvent::TrayChoice(choice) => {
                self.tray_choice(dest, choice, window, cx);
                return;
            }
            ComposerViewEvent::FloatingDrag { x, y } => {
                self.floating_start_drag(*x, *y, cx);
                return;
            }
            ComposerViewEvent::ArchiveStash(id) => ComposerIntent::ArchiveStash {
                id: id.clone(),
                now: std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64,
            },
            ComposerViewEvent::DismissNotice => ComposerIntent::Notice(None),
            ComposerViewEvent::Intent(intent) => intent.clone(),
            ComposerViewEvent::Submit { from_keyboard } => ComposerIntent::Submit {
                from_keyboard: *from_keyboard,
                mode: attempts::AttemptMode::NextTurn,
                computer_name: match &dest.computer {
                    ComposerComputer::Local => String::new(),
                    ComposerComputer::Paired(pin) => self.paired_entry(pin).map(|e| e.name.clone()).unwrap_or_default(),
                },
            },
            ComposerViewEvent::OpenOnboarding { provider } => {
                if !dest.paired() { self.open_onboarding(provider.clone(), true, cx); }
                return;
            }
            ComposerViewEvent::CliUpdate { provider } => {
                if !dest.paired() { self.change_cli(provider, None, cx); }
                return;
            }
            ComposerViewEvent::CliUseBinary { provider, path } => {
                if !dest.paired() { self.change_cli(provider, Some(path), cx); }
                return;
            }
            ComposerViewEvent::OpenSettings(page) => {
                self.open_settings(
                    Some(
                        match page {
                            picker::model::CatalogPage::Providers => "providers",
                            picker::model::CatalogPage::ProviderVersions => "providers/versioni",
                            picker::model::CatalogPage::Models => "models",
                        }
                        .into(),
                    ),
                    cx,
                );
                return;
            }
            // The editor took «@query» out itself (its caret and ⌘Z kept): the chat goes in.
            ComposerViewEvent::Mention { reference } => ComposerIntent::Reference(reference.clone()),
            // The card's resolution, with the ids it was shown with: the store sends it once and
            // only for an approval of this chat still open.
            ComposerViewEvent::Resolve(resolution) => ComposerIntent::Resolve(resolution.clone()),
            ComposerViewEvent::Height(_) => {
                cx.notify();
                return;
            }
            ComposerViewEvent::Dictate => {
                self.toggle_dictation(dest, window, cx);
                return;
            }
            ComposerViewEvent::Dictation(action) => {
                self.dictation_action(dest, *action, window, cx);
                return;
            }
            // The round button while it dictates: the microphone closes, and the text is sent
            // as soon as it is written (`voice.finish("send")`).
            ComposerViewEvent::DictationSend => {
                if !dest.paired() {
                    self.composer.dictation(dest).finish(dictation::Intent::Send);
                    self.redraw_composer(dest, cx);
                }
                return;
            }
            ComposerViewEvent::Voice => {
                self.start_voice(dest, cx);
                return;
            }
            ComposerViewEvent::VoiceEnd => ComposerIntent::VoiceStop,
            // «Apri» on a chat that asks: beside the chat in front, as the sidebar's Orchestra
            // opens one (`chat.open`). This Mac's chats only.
            ComposerViewEvent::OpenAsk { chat, title } => {
                if let (false, Some(owner)) = (dest.paired(), self.current.local().map(str::to_string)) {
                    let op = serde_json::json!({ "type": "chat.open", "owner": owner, "conversationId": chat, "title": if title.is_empty() { cadrega_i18n::t("shell.menu.chat") } else { title }, "id": crate::header::new_id() });
                    self.apply(vec![op], cx);
                }
                return;
            }
            // The live diff pill: the Revisione tab on the running turn (`openReview`), as the
            // native timeline's own card opens it.
            ComposerViewEvent::OpenReview { run } => {
                if let (false, Some(owner)) = (dest.paired(), self.current.local().map(str::to_string)) {
                    let op = serde_json::json!({ "type": "review.open", "owner": owner, "review": { "scope": "turn", "runId": run }, "id": crate::header::new_id() });
                    self.apply(vec![op], cx);
                }
                return;
            }
            // The image viewer in the overlay, on the draft's pictures: the payload the native
            // timeline opens it with (shell/timeline.rs `OpenImages`). This Mac's chats only:
            // the viewer reads this Mac's attachments.
            ComposerViewEvent::OpenImages { images, index } => {
                if !dest.paired() && !images.is_empty() {
                    self.show_overlay(serde_json::json!({ "kind": "image", "args": { "images": images, "index": index } }));
                    cx.notify();
                }
                return;
            }
        };
        self.composer_dispatch(dest.clone(), intent, cx);
    }
}

impl Shell {
    /// A composer drawn again after its dictation changed by itself (no snapshot of the store
    /// says it), its kept picture too.
    fn redraw_composer(&mut self, dest: &ComposerTarget, cx: &mut Context<Self>) {
        if let Some(slot) = self.composer.mounted.get_mut(dest) {
            slot.picture.dirty = true;
            slot.view.update(cx, |_, cx| cx.notify());
        }
        cx.notify();
    }

    /// The microphone (voiceRecorder.ts `toggle`): at rest, on a failure or on a review it
    /// starts a dictation with what Settings › Voce says (who transcribes, the cleanup, what a
    /// cleaned text does after Send); recording, it ends it into the text. Ignored while the
    /// text is on its way, and right after a start (a double click must not end what it began).
    pub(crate) fn toggle_dictation(&mut self, dest: &ComposerTarget, window: &mut Window, cx: &mut Context<Self>) {
        use dictation::Phase;
        if dest.paired() {
            return;
        }
        let Some(view) = self.composer.view(dest).cloned() else { return };
        match self.composer.dictation(dest).phase() {
            Phase::Recording => {
                let take = self.composer.dictation(dest);
                if take.status().started.is_none_or(|at| at.elapsed() > std::time::Duration::from_millis(250)) {
                    take.finish(dictation::Intent::Insert);
                }
            }
            Phase::Idle | Phase::Failed | Phase::Review => {
                if !view.read(cx).dictation_ready() {
                    return;
                }
                let Some(client) = self.composer.core_client(dest) else {
                    self.composer_dispatch(dest.clone(), ComposerIntent::Notice(Some(cadrega_i18n::t("shell.composer.dictationIsntAvailableRightNow").into())), cx);
                    return;
                };
                let facts = self.composer.voice.clone();
                let (cwd, selection) = {
                    let v = view.read(cx);
                    (v.chat().cwd.clone(), v.snapshot().selection())
                };
                let request = cadrega_core_client::voice::TranscribeRequest {
                    cwd,
                    account_id: Some(voice::VoiceFacts::voice_account(selection.as_ref())),
                    engine: Some(facts.dictation_engine.clone()),
                    cancel: Default::default(),
                };
                // Starting a recording here finishes any recording still running in another chat
                // so two chats never contend for the microphone, keeping what was already said there.
                for (other, take) in &self.composer.takes {
                    if other != dest && take.phase() == Phase::Recording {
                        take.finish(dictation::Intent::Insert);
                    }
                }
                self.composer.dictation(dest).start(dictation::Target { client, request, cleanup: facts.cleanup, after_send: facts.after_send });
                // A sign-in made meanwhile shows at the next press (voiceRecorder.ts `start`).
                self.read_voice_facts(cx);
                self.focus_editor(dest, window, cx);
            }
            Phase::Transcribing | Phase::Cleaning => {}
        }
        self.redraw_composer(dest, cx);
    }

    /// A press in the dictation capsule (DictationStrip.tsx).
    pub(crate) fn dictation_action(&mut self, dest: &ComposerTarget, action: dictation_ui::CapsuleAction, window: &mut Window, cx: &mut Context<Self>) {
        use dictation_ui::CapsuleAction::*;
        if dest.paired() {
            return;
        }
        let view = self.composer.view(dest).cloned();
        let take = self.composer.dictation(dest);
        let mut refocus = false;
        match action {
            // Nothing said is kept; a failure goes with the audio it held.
            Cancel | Dismiss => {
                take.cancel();
                refocus = true;
            }
            Stop => take.finish(dictation::Intent::Insert),
            Retry => take.retry(None),
            // ChatGPT for the rest of this dictation: the person's choice, never automatic.
            RetryWithChatGpt => take.retry(Some("codex".into())),
            // The words go in as said.
            SkipCleanup => take.skip_cleanup(),
            // The words as said in place of the cleaned text, at its range only and only while
            // the text there is still exactly the cleaned one.
            Original => {
                if let Some(view) = &view {
                    view.update(cx, |v, cx| v.restore_original(take, cx));
                }
                refocus = true;
            }
            Keep => {
                take.dismiss_review();
            }
        }
        if refocus {
            self.focus_editor(dest, window, cx);
        }
        self.redraw_composer(dest, cx);
    }

    /// «Avvia chat vocale» (Composer.tsx `startVoice`): the call needs a page (its microphone,
    /// its WebRTC or its socket), so the window's call layer is asked to start it (call.rs): on
    /// this chat, or on a new one in the launcher's folder (without a project the core makes it).
    /// The call's page holds it and draws its pill (the VoiceOrb); this composer shows its state
    /// and can end it. The engine is the one that can speak on this chat (`front_engine`).
    pub(crate) fn start_voice(&mut self, dest: &ComposerTarget, cx: &mut Context<Self>) {
        if dest.paired() {
            return;
        }
        let Some(view) = self.composer.view(dest).cloned() else { return };
        let (selection, catalog, cwd, bot, group) = {
            let v = view.read(cx);
            (v.snapshot().selection(), v.snapshot().catalog.clone(), v.chat().cwd.clone(), v.chat().bot.is_some(), v.chat().group)
        };
        let engine = self.composer.voice().front_engine(selection.as_ref(), catalog.as_ref(), group);
        let (chat, cwd) = match &dest.place {
            ComposerPlace::Chat(id) => (Some(id.clone()), None),
            ComposerPlace::Launcher(_) => (None, (!cwd.is_empty()).then_some(cwd)),
        };
        let ask = crate::call::CallAsk {
            conversation_id: chat,
            cwd,
            selection: serde_json::json!(selection),
            mode: Some(if bot { "bot" } else { "inline" }.into()),
            video: false,
            new_linked: false,
            engine,
            voice: None,
        };
        self.start_call(ask, Some(dest.clone()), cx);
    }
}

/// A project's name and its place, the home folder as «~» (ContextBar.tsx's menu).
pub(crate) fn project_words(cwd: &str) -> (String, String) {
    let path = std::path::Path::new(cwd);
    let name = path.file_name().map_or_else(|| cwd.to_owned(), |n| n.to_string_lossy().to_string());
    let parent = path.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    let home = std::env::var("HOME").unwrap_or_default();
    let place = if !home.is_empty() && (parent == home || parent.starts_with(&format!("{home}/"))) { format!("~{}", &parent[home.len()..]) } else { parent };
    (name, place)
}

/// «Testo incollato.txt», then «Testo incollato 2.txt»…: each one the agent can tell apart
/// (Composer.tsx `pastedName`).
pub(crate) fn pasted_name(files: &[DraftAttachment]) -> String {
    let taken = files
        .iter()
        .filter(|f| f.state != AttachmentState::Removed)
        .filter(|f| {
            f.name == cadrega_i18n::t("shell.composer.pastedTextTxt") || f.name.strip_prefix(cadrega_i18n::t("shell.composer.pastedPrefix")).and_then(|r| r.strip_suffix(".txt")).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        })
        .count();
    if taken == 0 { cadrega_i18n::t("shell.composer.pastedTextTxt").into() } else { cadrega_i18n::tf("shell.composer.pastedNumber", &[("value", &(taken + 1).to_string())]) }
}

/// The Computer a composer's chat is on, as the launcher names it.
fn computer_of(dest: &ComposerTarget) -> crate::front::Computer {
    match &dest.computer {
        ComposerComputer::Local => crate::front::Computer::Here,
        ComposerComputer::Paired(pin) => crate::front::Computer::Paired(pin.clone()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str, state: AttachmentState) -> DraftAttachment {
        DraftAttachment { token: 1, fingerprint: name.into(), name: name.into(), mime: "text/plain".into(), size: 1, state }
    }

    #[test]
    fn pasted_texts_are_numbered_and_projects_read_by_name() {
        assert_eq!(pasted_name(&[]), "Testo incollato.txt");
        let one = [file("Testo incollato.txt", AttachmentState::Uploading), file("note.txt", AttachmentState::Uploading)];
        assert_eq!(pasted_name(&one), "Testo incollato 2.txt");
        let two = [one[0].clone(), file("Testo incollato 2.txt", AttachmentState::Uploading), file("Testo incollato 9.txt", AttachmentState::Removed)];
        assert_eq!(pasted_name(&two), "Testo incollato 3.txt", "a removed one frees nothing it did not take");
        assert_eq!(project_words("/srv/www/cadrega"), ("cadrega".to_string(), "/srv/www".to_string()));
        let home = std::env::var("HOME").unwrap();
        assert_eq!(project_words(&format!("{home}/Documents/app")), ("app".to_string(), "~/Documents".to_string()));
        assert_eq!(project_words(&format!("{home}/app")).1, "~");
    }
}
