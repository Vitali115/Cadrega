//! Dictation binary routes. Run these on a worker. Cancelling shuts down the
//! active socket so Core also terminates the underlying engine.
use crate::{Call, Client};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::{Shutdown, TcpStream},
    sync::{Arc, Mutex},
    time::Duration,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FailureKind {
    SignedOut,
    Expired,
    Unavailable,
    Timeout,
    Network,
    Rejected,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone)]
pub struct VoiceError {
    pub kind: FailureKind,
    pub message: String,
    pub engine: Option<String>,
}
impl VoiceError {
    fn new(kind: FailureKind, message: impl ToString) -> Self {
        Self {
            kind,
            message: message.to_string(),
            engine: None,
        }
    }
}
impl From<std::io::Error> for VoiceError {
    fn from(e: std::io::Error) -> Self {
        Self::new(
            if matches!(
                e.kind(),
                std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
            ) {
                FailureKind::Timeout
            } else {
                FailureKind::Network
            },
            e,
        )
    }
}
#[derive(Default, Debug)]
struct RequestState {
    cancelled: bool,
    socket: Option<TcpStream>,
}
#[derive(Clone, Debug, Default)]
pub struct VoiceCancel(Arc<Mutex<RequestState>>);
impl VoiceCancel {
    pub fn cancel(&self) {
        let mut state = self.0.lock().unwrap();
        state.cancelled = true;
        if let Some(socket) = &state.socket {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }
}
#[derive(Clone, Default, Debug)]
pub struct TranscribeRequest {
    pub cwd: String,
    pub account_id: Option<String>,
    pub engine: Option<String>,
    pub cancel: VoiceCancel,
}
#[derive(Debug, Deserialize)]
pub struct Transcript {
    pub text: String,
    pub engine: String,
}
#[derive(Debug, Deserialize)]
pub struct Cleanup {
    pub raw: String,
    pub text: String,
    pub cleaned: bool,
    pub removed: Option<bool>,
    pub reason: Option<String>,
}
impl Client {
    pub fn dictation_engines(&self) -> Call<Value> {
        self.call("dictation.engines", json!({}))
    }
    pub fn voice_settings_get(&self) -> Call<Value> {
        self.call("voice.settings.get", json!({}))
    }
    pub fn voice_engines(&self) -> Call<Value> {
        self.call("voice.engines", json!({}))
    }
    pub fn dictation_prepare(&self) -> Result<(), VoiceError> {
        self.dictation_prepare_with(&VoiceCancel::default())
    }
    pub fn dictation_prepare_with(&self, cancel: &VoiceCancel) -> Result<(), VoiceError> {
        self.voice_post(
            "/voice/clean",
            "application/json",
            br#"{"prepare":true}"#,
            cancel,
        )
    }
    pub fn dictation_clean(&self, text: &str) -> Result<Cleanup, VoiceError> {
        self.dictation_clean_with(text, &VoiceCancel::default())
    }
    pub fn dictation_clean_with(
        &self,
        text: &str,
        cancel: &VoiceCancel,
    ) -> Result<Cleanup, VoiceError> {
        self.voice_post(
            "/voice/clean",
            "application/json",
            json!({"text":text}).to_string().as_bytes(),
            cancel,
        )
    }
    pub fn dictation_transcribe(
        &self,
        wav: Vec<u8>,
        opts: TranscribeRequest,
    ) -> Result<Transcript, VoiceError> {
        let mut path = format!("/voice/transcribe?cwd={}", crate::events::encode(&opts.cwd));
        for (name, value) in [("accountId", opts.account_id), ("engine", opts.engine)] {
            if let Some(value) = value {
                path.push_str(&format!("&{name}={}", crate::events::encode(&value)));
            }
        }
        self.voice_post(&path, "audio/wav", &wav, &opts.cancel)
    }
    fn voice_post<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        mime: &str,
        body: &[u8],
        cancel: &VoiceCancel,
    ) -> Result<T, VoiceError> {
        if cancel.0.lock().unwrap().cancelled {
            return Err(VoiceError::new(FailureKind::Cancelled, "Cancelled"));
        }
        let ep = self.endpoint();
        let mut socket = TcpStream::connect_timeout(
            &([127, 0, 0, 1], ep.port()).into(),
            Duration::from_secs(5),
        )?;
        let timeout = Some(Duration::from_secs(180));
        socket.set_read_timeout(timeout)?;
        socket.set_write_timeout(timeout)?;
        {
            let mut active = cancel.0.lock().unwrap();
            if active.cancelled {
                return Err(VoiceError::new(FailureKind::Cancelled, "Cancelled"));
            }
            if active.socket.is_some() {
                return Err(VoiceError::new(
                    FailureKind::Rejected,
                    "Request already active",
                ));
            }
            active.socket = Some(socket.try_clone()?);
        }
        let answer = (|| {
            write!(
                socket,
                "POST {path} HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                ep.host(),
                ep.token(),
                body.len()
            )?;
            socket.write_all(body)?;
            let (status, reader) = crate::events::response_body(socket)?;
            let mut bytes = Vec::new();
            reader.take(2 << 20).read_to_end(&mut bytes)?;
            let data: Value = serde_json::from_slice(&bytes)
                .map_err(|e| VoiceError::new(FailureKind::Rejected, e))?;
            if status != 200 {
                return Err(VoiceError {
                    kind: serde_json::from_value(data["failure"].clone())
                        .unwrap_or(FailureKind::Rejected),
                    message: data["error"]
                        .as_str()
                        .unwrap_or("Core rejected dictation")
                        .to_owned(),
                    engine: data["engine"].as_str().map(str::to_owned),
                });
            }
            serde_json::from_value(data["result"].clone())
                .map_err(|e| VoiceError::new(FailureKind::Rejected, e))
        })();
        let mut active = cancel.0.lock().unwrap();
        active.socket = None;
        if active.cancelled {
            Err(VoiceError::new(FailureKind::Cancelled, "Cancelled"))
        } else {
            answer
        }
    }
}
