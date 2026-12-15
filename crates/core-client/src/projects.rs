//! Project paths and repository identities published by the Computer that owns them.
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Project {
    pub cwd: String,
    pub pinned: bool,
    pub hidden: bool,
    pub chats: u64,
    pub origin: Option<String>,
    pub upstream: Option<String>,
    pub branch: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Projects {
    pub items: Vec<Project>,
    pub total: usize,
    pub default_cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folders: Option<u8>,
}

impl<'de> Deserialize<'de> for Projects {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(d)?;
        read_projects(&value).ok_or_else(|| serde::de::Error::custom("invalid projects block"))
    }
}

fn repo(key: &str) -> bool {
    let Some(path) = key.strip_prefix("github.com/") else { return false };
    let Some((owner, name)) = path.split_once('/') else { return false };
    !owner.is_empty() && !name.is_empty() && !name.contains('/') && !path.chars().any(char::is_whitespace) && key.encode_utf16().count() <= 256
}

fn read_projects(value: &Value) -> Option<Projects> {
    let list = value.get("items")?.as_array()?;
    if list.len() > 2000 || serde_json::to_vec(value).ok()?.len() > 256 * 1024 { return None; }
    let total = usize::try_from(value.get("total")?.as_u64()?).ok()?;
    let default_cwd = match value.get("defaultCwd")? {
        Value::Null => None,
        path => Some(path.as_str().filter(|p| project_path(p))?.to_owned()),
    };
    let folders = match value.get("folders") { None => None, Some(v) if v.as_u64() == Some(1) => Some(1), _ => return None };
    let mut paths = std::collections::HashSet::new();
    let items = list.iter().filter_map(|v| {
        for key in ["origin", "upstream", "branch"] { v.get(key)?; }
        let p = Project::deserialize(v).ok()?;
        (project_path(&p.cwd) && p.origin.as_deref().is_none_or(repo) && p.upstream.as_deref().is_none_or(repo)
            && p.branch.as_ref().is_none_or(|s| s.encode_utf16().count() <= 256) && paths.insert(p.cwd.clone())).then_some(p)
    }).collect();
    Some(Projects {items, total, default_cwd, folders})
}

impl Projects {
    pub fn find(&self, cwd: &str) -> Option<&Project> {
        self.items.iter().find(|project| project.cwd == cwd)
    }

    pub fn visible(&self) -> impl Iterator<Item = &Project> {
        self.items.iter().filter(|project| !project.hidden)
    }
}

pub fn project_path(path: &str) -> bool {
    path.starts_with('/') && !path.contains('\0') && path.encode_utf16().count() <= 4096
}
