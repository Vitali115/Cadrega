pub use cadrega_core_client::composer::{ModelSelection, PermissionMode};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
#[derive(Debug, Default, Clone, PartialEq, Deserialize)]
pub struct ContextUsage {
    pub used: Option<f64>,
    pub capacity: Option<f64>,
    #[serde(default)]
    pub categories: BTreeMap<String, f64>,
}
impl ContextUsage {
    pub fn percent(&self) -> Option<f64> {
        Some((100. * self.used? / self.capacity.filter(|v| *v > 0.)?).round())
    }
}
pub fn select_context(
    view: &Value,
    run: Option<&str>,
    cwd: &str,
    selection: &ModelSelection,
) -> Option<ContextUsage> {
    let active = view
        .get("activeTurn")
        .filter(|a| run.is_some() && a["runId"].as_str() == run);
    let fallback = json!(selection);
    let target = active.and_then(|a| a.get("selection")).unwrap_or(&fallback);
    let default_instance = format!("{}:default", target["provider"].as_str()?);
    let instance = target["providerInstanceId"]
        .as_str()
        .unwrap_or(&default_instance);
    let row = view["sessions"].as_array()?.iter().find(|r| {
        let s = &r["session"];
        if let Some(a) = active.filter(|a| a["sessionBindingId"].is_string()) {
            return s["bindingId"] == a["sessionBindingId"]
                && s["generation"] == a["sessionGeneration"];
        }
        s["provider"] == target["provider"]
            && s["workspace"] == cwd
            && s["providerInstanceId"] == instance
    })?;
    let s = &row["snapshot"];
    let key = |model: &Value| {
        let v = model.as_str().unwrap_or("");
        if target["provider"] == "claude" && v == "default" {
            String::new()
        } else {
            v.to_owned()
        }
    };
    let confirmed = active.is_some_and(|a| a["id"] == s["turnId"])
        || match active.and_then(|a| a["effectiveModel"].as_str()) {
            Some(m) if !m.is_empty() => s["model"] == m,
            _ => s["model"] == target["model"] || key(&s["selectedModel"]) == key(&target["model"]),
        };
    (confirmed && s["status"] == "observed")
        .then(|| serde_json::from_value(s.clone()).ok())
        .flatten()
}
