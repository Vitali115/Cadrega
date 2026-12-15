use cadrega_core_client::composer::Attachment;
use std::path::PathBuf;
#[derive(Clone, Debug)]
pub struct AttachSource {
    pub path: PathBuf,
    pub fingerprint: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
}
#[derive(Clone, Debug, PartialEq)]
pub enum AttachmentState {
    Uploading,
    Ready(Attachment),
    Error(String),
    Removed,
}
#[derive(Clone, Debug)]
pub struct DraftAttachment {
    pub token: u64,
    pub fingerprint: String,
    pub size: u64,
    pub name: String,
    /// What the file says it is, known from the moment it is chosen: an image has its tile
    /// while it uploads, not only once its attachment answers.
    pub mime: String,
    pub state: AttachmentState,
}
impl DraftAttachment {
    /// The strip shows it as a picture (`.attachment-preview`), not as a file's card.
    pub fn image(&self) -> bool {
        match &self.state {
            AttachmentState::Ready(a) => a.mime.starts_with("image/"),
            AttachmentState::Removed => false,
            _ => self.mime.starts_with("image/"),
        }
    }
    /// It has a tile: an image, but one whose upload failed, which is a card saying why.
    pub fn pictured(&self) -> bool {
        self.image() && !matches!(self.state, AttachmentState::Error(_))
    }
    /// The image viewer opens it (Attachments.tsx `isViewable`): stored, and a format it reads.
    pub fn viewable(&self) -> Option<&Attachment> {
        match &self.state {
            AttachmentState::Ready(a) if matches!(a.mime.as_str(), "image/png" | "image/jpeg" | "image/gif" | "image/webp") => Some(a),
            _ => None,
        }
    }
}
pub fn admit(files: &[DraftAttachment], source: &AttachSource) -> Result<bool, &'static str> {
    let live = files.iter().filter(|f| f.state != AttachmentState::Removed);
    if live.clone().any(|f| f.fingerprint == source.fingerprint) {
        return Ok(false);
    }
    if live.clone().count() >= 100 {
        return Err(cadrega_i18n::t("shell.composer.aMessageCanHaveUp"));
    }
    if source.size > 1 << 30 {
        return Err(cadrega_i18n::t("shell.composer.fileExceeds1GiB"));
    }
    if live.fold(source.size, |total, f| total.saturating_add(f.size)) > 4 << 30 {
        return Err(cadrega_i18n::t("shell.composer.attachmentsExceed4GiB"));
    }
    Ok(true)
}
impl AttachSource {
    /// Build on a worker, before queue admission. Re-selecting the same file
    /// through another path finds the same fingerprint until the file changes.
    pub fn from_path(path: &std::path::Path, mime: String) -> Result<Self, String> {
        use std::os::unix::fs::MetadataExt;
        let path = path.canonicalize().map_err(|e| e.to_string())?;
        let m = path.metadata().map_err(|e| e.to_string())?;
        if !m.is_file() {
            return Err(cadrega_i18n::t("shell.composer.selectARegularFile").into());
        }
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(cadrega_i18n::t("shell.composer.invalidFilename"))?
            .to_owned();
        Ok(Self {
            fingerprint: format!(
                "{}:{}:{}:{}:{}",
                m.dev(),
                m.ino(),
                m.len(),
                m.mtime(),
                m.mtime_nsec()
            ),
            size: m.len(),
            path,
            name,
            mime,
        })
    }
}

#[derive(Debug)]
pub(crate) enum DroppedPath {
    Folder(PathBuf),
    File(AttachSource),
}

impl DroppedPath {
    pub fn inspect(path: PathBuf) -> Result<Self, String> {
        if path.is_dir() {
            return Ok(Self::Folder(path));
        }
        let mime = mime_guess::from_path(&path).first_or_octet_stream().to_string();
        AttachSource::from_path(&path, mime).map(Self::File)
    }
}

#[test]
fn dropping_a_directory_mentions_its_path_and_a_regular_file_uploads() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_owned();
    assert!(matches!(DroppedPath::inspect(path.clone()), Ok(DroppedPath::Folder(folder)) if folder == path));
    let file = path.join("data.txt");
    std::fs::write(&file, "data").unwrap();
    assert!(matches!(DroppedPath::inspect(file), Ok(DroppedPath::File(src)) if src.size == 4));
}
