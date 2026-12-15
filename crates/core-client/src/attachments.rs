use super::*;

/// Cancellation belongs to one upload, including a possible fallback from import.
#[derive(Clone, Default)]
pub struct UploadCancel(Arc<std::sync::atomic::AtomicBool>);
impl UploadCancel {
    pub fn cancel(&self) {
        self.0.store(true, std::sync::atomic::Ordering::Release)
    }
    pub fn cancelled(&self) -> bool {
        self.0.load(std::sync::atomic::Ordering::Acquire)
    }
}
struct FileBody<'a> {
    file: std::io::Take<std::fs::File>,
    cancel: &'a UploadCancel,
}
impl std::io::Read for FileBody<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if self.cancel.cancelled() {
            return Err(std::io::Error::other("upload cancelled"));
        }
        self.file.read(buffer)
    }
}
impl Client {
    /// Blocking binary read for a thumbnail worker.
    pub fn attachment_bytes(
        &self,
        attachment_id: &str,
    ) -> Result<(Vec<u8>, Option<String>), Error> {
        let endpoint = self.endpoint();
        let url = format!(
            "{}/attachments/{}",
            endpoint.origin(),
            crate::events::encode(attachment_id)
        );
        let mut response = self
            .inner
            .agent
            .get(url)
            .config()
            .max_redirects(0)
            .timeout_global(Some(TIMEOUT))
            .build()
            .header("Authorization", format!("Bearer {}", endpoint.token()))
            .call()
            .map_err(transport)?;
        let status = response.status().as_u16();
        if status != 200 {
            let message = response
                .body_mut()
                .with_config()
                .limit(65536)
                .read_to_string()
                .map_err(transport)?;
            return Err(Error::from_status(status, &message));
        }
        let mime = response
            .headers()
            .get("Content-Type")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let bytes = response
            .body_mut()
            .with_config()
            .limit(1 << 30)
            .read_to_vec()
            .map_err(transport)?;
        Ok((bytes, mime))
    }

    /// Call from a worker. For a paired Computer pass false: paths belong to this Mac.
    pub fn upload_file(
        &self,
        path: &std::path::Path,
        mime: &str,
        import_local: bool,
        cancel: &UploadCancel,
    ) -> Result<crate::composer::Attachment, Error> {
        use std::io::Read;
        if cancel.cancelled() {
            return Err(Error::Closed);
        }
        let file = std::fs::File::open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || metadata.len() > 1 << 30 {
            return Err(Error::TooLarge("File oltre 1 GiB o non regolare".into()));
        }
        if cancel.cancelled() {
            return Err(Error::Closed);
        }
        let endpoint = self.endpoint();
        let post = |route: &str, mime: &str| {
            self.inner
                .agent
                .post(format!("{}{route}", endpoint.origin()))
                .config()
                .max_redirects(0)
                .timeout_global(Some(Duration::from_secs(600)))
                .build()
                .header("Authorization", format!("Bearer {}", endpoint.token()))
                .header("Content-Type", mime)
        };
        if import_local
            && path.is_absolute()
            && let Some(path) = path.to_str()
            && let Ok(result) = post("/attachments/import", "application/json")
                .send(json!({"path":path}).to_string().as_bytes())
                .map_err(transport)
                .and_then(attachment_result)
        {
            return if cancel.cancelled() {
                Err(Error::Closed)
            } else {
                Ok(result)
            };
        }
        if cancel.cancelled() {
            return Err(Error::Closed);
        }
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| Error::Rejected("Nome file non valido".into()))?;
        let mut reader = FileBody {
            file: file.take(metadata.len()),
            cancel,
        };
        post(
            &format!("/attachments?name={}", crate::events::encode(name)),
            mime,
        )
        .header("Content-Length", metadata.len().to_string())
        .send(ureq::SendBody::from_reader(&mut reader))
        .map_err(transport)
        .and_then(attachment_result)
    }
    pub fn upload_inline(&self, id: &str, image: &[u8], mime: &str) -> Result<(), Error> {
        let endpoint = self.endpoint();
        let response = self
            .inner
            .agent
            .put(format!(
                "{}/attachments/{}/inline",
                endpoint.origin(),
                crate::events::encode(id)
            ))
            .config()
            .max_redirects(0)
            .timeout_global(Some(TIMEOUT))
            .build()
            .header("Authorization", format!("Bearer {}", endpoint.token()))
            .header("Content-Type", mime)
            .send(image)
            .map_err(transport)?;
        attachment_result::<Value>(response).map(|_| ())
    }
}
fn attachment_result<T: DeserializeOwned>(
    mut response: ureq::http::Response<ureq::Body>,
) -> Result<T, Error> {
    let status = response.status().as_u16();
    let data = response
        .body_mut()
        .with_config()
        .limit(65536)
        .read_to_string()
        .map_err(transport)?;
    if !(200..300).contains(&status) {
        return Err(Error::from_status(status, &data));
    }
    let value: Value = serde_json::from_str(&data).map_err(|e| Error::Decode(e.to_string()))?;
    serde_json::from_value(value["result"].clone()).map_err(|e| Error::Decode(e.to_string()))
}
