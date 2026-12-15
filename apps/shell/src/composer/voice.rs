//! What this Mac's composers know of the voice: who transcribes a dictation and whether it is
//! cleaned (Settings › Voce › Dettatura), who speaks in a voice chat, and which of them can
//! work here now. Read from the core, never assumed: `voice.settings.get`, `dictation.engines`
//! and `voice.engines`, when a composer connects, when Settings closes, and behind each press
//! of the microphone (voiceRecorder.ts reads them the same way). Composer.tsx's rules decide
//! from them whether the microphone is live (`dictation`), what it says when it is not
//! (`dictationTitle`) and whether a realtime voice can start (`realtime`).
//!
//! Another Computer's page has none of this: its voice would be that Computer's (inWindow.ts).
use super::dictation::AfterSend;
use super::models::ModelSelection;
use cadrega_core_client::{ModelCatalog, Provider};
use serde_json::Value;

/// One engine as the core last said it (`VoiceEngineStatus`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EngineStatus {
    pub engine: String,
    pub available: bool,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct VoiceFacts {
    /// Settings › Voce › Dettatura: who transcribes, whether the text is cleaned, and what a
    /// cleaned text does after Send.
    pub dictation_engine: String,
    pub cleanup: bool,
    pub after_send: AfterSend,
    /// Settings › Voce: who speaks in a voice chat.
    pub realtime_engine: String,
    /// `dictation.engines`: None until read (an engine not known is not «unavailable»).
    pub dictation_engines: Option<Vec<EngineStatus>>,
    /// `voice.engines`: None until read.
    pub voice_engines: Option<Vec<EngineStatus>>,
}

impl Default for VoiceFacts {
    /// `voiceSettingsSchema.parse({})`: ChatGPT for both, no cleanup, a cleaned text reviewed.
    fn default() -> Self {
        VoiceFacts { dictation_engine: "codex".into(), cleanup: false, after_send: AfterSend::Review, realtime_engine: "codex".into(), dictation_engines: None, voice_engines: None }
    }
}

fn engines(list: &Value) -> Option<Vec<EngineStatus>> {
    Some(
        list.as_array()?
            .iter()
            .filter_map(|e| Some(EngineStatus { engine: e["engine"].as_str()?.to_owned(), available: e["available"].as_bool().unwrap_or(false), reason: e["reason"].as_str().map(str::to_owned) }))
            .collect(),
    )
}

impl VoiceFacts {
    /// `voice.settings.get`.
    pub fn settings(&mut self, v: &Value) {
        if let Some(engine) = v["dictation"]["engine"].as_str() {
            self.dictation_engine = engine.to_owned();
        }
        self.cleanup = v["dictation"]["cleanup"]["enabled"].as_bool().unwrap_or(false);
        self.after_send = if v["dictation"]["cleanup"]["afterSend"] == "send" { AfterSend::Send } else { AfterSend::Review };
        if let Some(engine) = v["realtime"]["engine"].as_str() {
            self.realtime_engine = engine.to_owned();
        }
    }

    /// `dictation.engines`: `{ engines: [...] }`.
    pub fn dictation(&mut self, v: &Value) {
        if let Some(list) = engines(&v["engines"]) {
            self.dictation_engines = Some(list);
        }
    }

    /// `voice.engines`: the realtime voices, a list.
    pub fn realtime(&mut self, v: &Value) {
        if let Some(list) = engines(v) {
            self.voice_engines = Some(list);
        }
    }

    fn dictation_status(&self, engine: &str) -> Option<&EngineStatus> {
        self.dictation_engines.as_ref()?.iter().find(|e| e.engine == engine)
    }

    /// The Codex account a chat's voice uses: its own when it is a Codex chat, else the default
    /// (Composer.tsx `voiceAccount`).
    pub fn voice_account(selection: Option<&ModelSelection>) -> String {
        match selection {
            Some(s) if s.provider == Provider::Codex => s.provider_instance_id.clone().unwrap_or_else(|| "codex:default".into()),
            _ => "codex:default".into(),
        }
    }

    /// Whether that account has ChatGPT's voice (`voiceEnabled`): as its catalog says, None
    /// when the catalog says nothing of it.
    pub fn voice_enabled(selection: Option<&ModelSelection>, catalog: Option<&ModelCatalog>) -> Option<bool> {
        let catalog = catalog?;
        let account = Self::voice_account(selection);
        catalog.voice_accounts.get(&account).copied().or_else(|| if account == "codex:default" { catalog.voice } else { None })
    }

    /// A dictation can start (Composer.tsx `dictation`): ChatGPT's transcription needs this
    /// chat's Codex login; another engine, its own.
    pub fn dictation_ready(&self, selection: Option<&ModelSelection>, catalog: Option<&ModelCatalog>) -> bool {
        if self.dictation_engine == "codex" {
            Self::voice_enabled(selection, catalog) == Some(true)
        } else {
            self.dictation_status(&self.dictation_engine).is_none_or(|e| e.available)
        }
    }

    /// What the microphone says under the pointer (`dictationTitle`).
    pub fn dictation_title(&self, selection: Option<&ModelSelection>, catalog: Option<&ModelCatalog>) -> String {
        if self.dictation_ready(selection, catalog) {
            return cadrega_i18n::t("shell.composer.dictate").into();
        }
        if self.dictation_engine != "codex" {
            return self.dictation_status(&self.dictation_engine).and_then(|e| e.reason.clone()).unwrap_or_else(|| cadrega_i18n::t("shell.composer.dictationIsNotAvailableYet").into());
        }
        if Self::voice_enabled(selection, catalog) == Some(false) { cadrega_i18n::t("shell.composer.dictationNeedsCodexSignedIn").into() } else { cadrega_i18n::t("shell.composer.dictationIsNotAvailableYet").into() }
    }

    /// One engine can speak on this chat now: Codex's own on a Codex chat (a Bot's too) with a
    /// ChatGPT login (it answers on the chat's native Codex thread); a voice in front of the
    /// agent (Grok, Gemini) on any chat, a Bot's included, once the core says it can work.
    pub fn engine_ready(&self, engine: &str, selection: Option<&ModelSelection>, catalog: Option<&ModelCatalog>) -> bool {
        if engine == "codex" {
            selection.is_some_and(|s| s.provider == Provider::Codex) && Self::voice_enabled(selection, catalog) == Some(true)
        } else {
            self.voice_engines.as_ref().is_some_and(|list| list.iter().any(|e| e.engine == engine && e.available))
        }
    }

    /// The engine a call on this chat speaks with (Voce & Chiamate 3.5, engines interchangeable):
    /// the one chosen in Settings › Voce when it can work here, else another that can (Grok in
    /// front of a Claude or Gemini chat when Codex is chosen, Codex on a Codex chat when Grok is
    /// not signed in). None where none can, and on a group's chat.
    pub fn front_engine(&self, selection: Option<&ModelSelection>, catalog: Option<&ModelCatalog>, group: bool) -> Option<String> {
        if group {
            return None;
        }
        if self.engine_ready(&self.realtime_engine, selection, catalog) {
            return Some(self.realtime_engine.clone());
        }
        let known = self.voice_engines.iter().flatten().map(|e| e.engine.as_str());
        std::iter::once("codex").chain(known).filter(|e| *e != self.realtime_engine).find(|e| self.engine_ready(e, selection, catalog)).map(str::to_owned)
    }

    /// A realtime voice can work on this chat (`voiceReady`): wherever an engine can speak on
    /// it, the chosen one or another (`front_engine`); a Bot's chat as any other, never a group's.
    pub fn realtime_ready(&self, selection: Option<&ModelSelection>, catalog: Option<&ModelCatalog>, _bot: bool, group: bool) -> bool {
        self.front_engine(selection, catalog, group).is_some()
    }

    /// ChatGPT can transcribe here: a failure of another engine offers it («Riprova con ChatGPT»).
    pub fn chatgpt_ready(&self) -> bool {
        self.dictation_status("codex").is_some_and(|e| e.available)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn catalog(v: Value) -> ModelCatalog {
        let mut c = json!({ "models": [] });
        for (k, v) in v.as_object().unwrap() {
            c[k] = v.clone();
        }
        serde_json::from_value(c).unwrap()
    }

    fn pick(provider: Provider, account: Option<&str>) -> ModelSelection {
        ModelSelection { provider, provider_instance_id: account.map(str::to_owned), model: "m".into(), effort: String::new(), fast: false }
    }

    #[test]
    fn the_microphone_follows_the_chosen_engine_and_this_chats_login() {
        let facts = VoiceFacts::default();
        let (claude, codex, work) = (pick(Provider::Claude, None), pick(Provider::Codex, None), pick(Provider::Codex, Some("codex:work")));
        // ChatGPT's transcription: the default Codex account for a chat of another provider,
        // the chat's own account for a Codex chat.
        let both = catalog(json!({ "voice": true, "voiceAccounts": { "codex:work": false } }));
        assert!(facts.dictation_ready(Some(&claude), Some(&both)));
        assert!(facts.dictation_ready(Some(&codex), Some(&both)));
        assert!(!facts.dictation_ready(Some(&work), Some(&both)));
        assert_eq!(facts.dictation_title(Some(&work), Some(&both)), "Dictation needs Codex signed in with ChatGPT");
        assert_eq!(facts.dictation_title(Some(&claude), Some(&both)), "Dictate");
        // The account's own answer wins over the catalog's general one.
        let named = catalog(json!({ "voice": false, "voiceAccounts": { "codex:default": true } }));
        assert!(facts.dictation_ready(Some(&claude), Some(&named)));
        // Nothing known yet: not available, and it says so without blaming the login.
        assert!(!facts.dictation_ready(Some(&claude), None));
        assert_eq!(facts.dictation_title(Some(&claude), None), "Dictation is not available yet");
        assert_eq!(facts.dictation_title(Some(&work), Some(&catalog(json!({})))), "Dictation is not available yet");
        assert_eq!(facts.dictation_title(Some(&claude), Some(&catalog(json!({ "voice": false })))), "Dictation needs Codex signed in with ChatGPT");
    }

    #[test]
    fn another_engine_is_live_unless_the_core_says_it_cannot_work() {
        let mut facts = VoiceFacts::default();
        facts.settings(&json!({ "dictation": { "engine": "grok", "cleanup": { "enabled": true, "afterSend": "send" } }, "realtime": { "engine": "grok" } }));
        assert_eq!((facts.dictation_engine.as_str(), facts.cleanup, facts.after_send, facts.realtime_engine.as_str()), ("grok", true, AfterSend::Send, "grok"));
        let claude = pick(Provider::Claude, None);
        // Not read yet: unknown is not «unavailable».
        assert!(facts.dictation_ready(Some(&claude), None));
        facts.dictation(&json!({ "engines": [{ "engine": "grok", "available": false, "reason": "Accedi a Grok in Impostazioni" }, { "engine": "codex", "available": true }] }));
        assert!(!facts.dictation_ready(Some(&claude), None));
        assert_eq!(facts.dictation_title(Some(&claude), None), "Accedi a Grok in Impostazioni");
        assert!(facts.chatgpt_ready(), "its failure can be retried with ChatGPT");
        facts.dictation(&json!({ "engines": [{ "engine": "grok", "available": true }] }));
        assert!(facts.dictation_ready(Some(&claude), None));
        assert!(!facts.chatgpt_ready());
        // An answer that is not a list changes nothing.
        facts.dictation(&json!({ "error": "x" }));
        assert!(facts.dictation_engines.is_some());
        // Settings without the cleanup: off, reviewed.
        facts.settings(&json!({}));
        assert_eq!((facts.cleanup, facts.after_send, facts.dictation_engine.as_str()), (false, AfterSend::Review, "grok"));
    }

    #[test]
    fn a_realtime_voice_starts_only_where_its_engine_can_work() {
        let mut facts = VoiceFacts::default();
        let ready = catalog(json!({ "voice": true }));
        let (claude, codex) = (pick(Provider::Claude, None), pick(Provider::Codex, None));
        // Codex's own voice: a Codex chat with a ChatGPT login, a Bot's too.
        assert!(facts.realtime_ready(Some(&codex), Some(&ready), false, false));
        assert!(facts.realtime_ready(Some(&codex), Some(&ready), true, false));
        assert_eq!(facts.front_engine(Some(&codex), Some(&ready), false).as_deref(), Some("codex"));
        // Codex chosen on a Claude chat, nothing else known: none.
        assert!(!facts.realtime_ready(Some(&claude), Some(&ready), false, false));
        assert!(!facts.realtime_ready(Some(&codex), Some(&catalog(json!({ "voice": false }))), false, false));
        assert!(!facts.realtime_ready(None, Some(&ready), false, false));
        // A voice in front of the agent: any provider, once its engine is known to work; a
        // Bot's chat too (Voce & Chiamate 3.5), never a group's.
        facts.settings(&json!({ "realtime": { "engine": "grok" } }));
        assert!(!facts.realtime_ready(Some(&claude), Some(&ready), false, false), "not read yet");
        facts.realtime(&json!([{ "engine": "grok", "available": true }, { "engine": "codex", "available": true }]));
        assert!(facts.realtime_ready(Some(&claude), None, false, false));
        assert!(facts.realtime_ready(Some(&claude), None, true, false), "a Bot's chat can be called");
        assert!(!facts.realtime_ready(Some(&claude), None, false, true), "never a group's");
        assert_eq!(facts.front_engine(Some(&claude), None, false).as_deref(), Some("grok"));
        // Grok not signed in: a Codex chat falls back to Codex's own; a Claude chat has none.
        facts.realtime(&json!([{ "engine": "grok", "available": false, "reason": "x" }]));
        assert!(!facts.realtime_ready(Some(&claude), None, false, false));
        assert_eq!(facts.front_engine(Some(&codex), Some(&ready), false).as_deref(), Some("codex"));
    }

    /// Codex chosen in Settings, a Claude, Gemini or Bot chat: Grok speaks in front of it when it
    /// can, so the voice button works everywhere.
    #[test]
    fn engines_are_interchangeable_on_every_chat() {
        let mut facts = VoiceFacts::default();
        assert_eq!(facts.realtime_engine, "codex");
        facts.realtime(&json!([{ "engine": "grok", "available": true }]));
        for provider in [Provider::Claude, Provider::Antigravity, Provider::Meta] {
            let chat = pick(provider, None);
            assert!(facts.realtime_ready(Some(&chat), None, false, false), "{provider:?}");
            assert!(facts.realtime_ready(Some(&chat), None, true, false), "{provider:?} Bot");
            assert_eq!(facts.front_engine(Some(&chat), None, false).as_deref(), Some("grok"));
        }
        assert_eq!(facts.front_engine(Some(&pick(Provider::Claude, None)), None, true), None);
    }
}
