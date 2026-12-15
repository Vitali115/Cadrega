use crate::identity::Stream;
use anyhow::{bail, ensure, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
};
use url::Url;

pub fn origin(text: &str) -> Result<String> {
    let u = Url::parse(text)?;
    ensure!(
        u.host().is_some()
            && u.username().is_empty()
            && u.password().is_none()
            && u.path() == "/"
            && u.query().is_none()
            && u.fragment().is_none(),
        "Expected relay origin"
    );
    ensure!(
        u.scheme() == "wss"
            || (u.scheme() == "ws"
                && matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))),
        "Remote relay requires wss"
    );
    Ok(u.origin().ascii_serialization())
}
pub async fn carrier(url: String, ticket: Option<&str>) -> Result<Stream> {
    let config = WebSocketConfig::default()
        .max_message_size(Some(1 << 20))
        .max_frame_size(Some(1 << 20));
    let (mut ws, _) = connect_async_with_config(&url, Some(config), true).await?;
    if let Some(ticket) = ticket {
        ws.send(Message::text(
            json!({"t":"enter","ticket":ticket}).to_string(),
        ))
        .await?;
    }
    loop {
        match ws.next().await.context("Relay closed")?? {
            Message::Text(s) if serde_json::from_str::<Value>(&s)?["t"] == "open" => break,
            Message::Ping(_) => ws.flush().await?,
            Message::Close(Some(f)) if u16::from(f.code) == 4003 => {
                bail!("revoked: relay refused this seat")
            }
            _ => bail!("Relay refused carrier"),
        }
    }
    let (client, pump) = tokio::io::duplex(64 * 1024);
    let (mut r, mut w) = tokio::io::split(pump);
    let (mut tx, mut rx) = ws.split();
    tokio::spawn(async move {
        let upload = async {
            let mut buf = [0; 16384];
            loop {
                let n = r.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                tx.send(Message::binary(buf[..n].to_vec())).await?;
            }
            tx.close().await?;
            Ok::<_, anyhow::Error>(())
        };
        let download = async {
            while let Some(frame) = rx.next().await {
                match frame? {
                    Message::Binary(bytes) => w.write_all(&bytes).await?,
                    Message::Ping(_) | Message::Pong(_) => (),
                    _ => break,
                }
            }
            Ok::<_, anyhow::Error>(())
        };
        tokio::select! { _=upload=>(),_=download=>() }
    });
    Ok(Box::new(client))
}
