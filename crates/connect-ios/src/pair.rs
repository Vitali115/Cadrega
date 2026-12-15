use crate::{identity::*, relay, words::WORDS};
use anyhow::{anyhow, ensure, Context, Result};
use futures_util::{SinkExt, StreamExt};
use regex::Regex;
use ring::hmac;
use serde_json::{json, Value};
use std::sync::{Arc, LazyLock, Mutex};
use subtle::ConstantTimeEq;
use tokio::{
    sync::{oneshot, watch},
    time::{timeout, Duration},
};
use tokio_util::{
    codec::{Framed, LinesCodec},
    sync::CancellationToken,
};

type Lines = Framed<tokio_rustls::client::TlsStream<Stream>, LinesCodec>;
async fn read(lines: &mut Lines) -> Result<Value> {
    Ok(serde_json::from_str(
        &lines.next().await.context("Peer left pairing")??,
    )?)
}
async fn send(lines: &mut Lines, v: Value) -> Result<()> {
    Ok(lines.send(v.to_string()).await?)
}
pub fn words(material: &[u8], host: &[u8], client: &[u8]) -> [&'static str; 4] {
    let key = hmac::Key::new(hmac::HMAC_SHA256, material);
    let mut mac = hmac::Context::with_key(&key);
    for part in [b"cadrega-pair-words\n".as_slice(), host, client] {
        mac.update(part)
    }
    let digest = mac.sign();
    std::array::from_fn(|i| WORDS[digest.as_ref()[i] as usize])
}
pub struct Pair {
    pub state: watch::Receiver<Value>,
    pub cancel: CancellationToken,
    confirm: Mutex<Option<oneshot::Sender<bool>>>,
    saved: Mutex<Option<oneshot::Sender<bool>>>,
}
impl Pair {
    pub fn decide(&self, phase: &str, approved: bool) -> Result<()> {
        ensure!(
            self.state.borrow()["state"] == phase,
            "Pairing is not awaiting this decision"
        );
        let decision = if phase == "words_ready" {
            &self.confirm
        } else {
            &self.saved
        };
        decision
            .lock()
            .unwrap()
            .take()
            .context("Decision already submitted")?
            .send(approved)
            .map_err(|_| anyhow!("Pairing has ended"))?;
        Ok(())
    }
}
impl Drop for Pair {
    fn drop(&mut self) {
        self.cancel.cancel()
    }
}
static UNSAFE_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]").unwrap());
static TICKET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[0-9]{13}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{86}$").unwrap());
pub fn start(id: Arc<Identity>, code: &str, relay_url: &str, name: &str) -> Result<Pair> {
    let code: String = code
        .to_ascii_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        })
        .collect();
    ensure!(
        code.len() == 10
            && code
                .bytes()
                .all(|c| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&c)),
        "Invalid pairing code"
    );
    let relay_url = relay::origin(relay_url)?;
    let name = name.trim().to_owned();
    ensure!(
        (1..=64).contains(&name.chars().count()) && !UNSAFE_NAME.is_match(&name),
        "Invalid device name"
    );
    let (state, rx) = watch::channel(json!({"state":"connecting"}));
    let (confirm, answer) = oneshot::channel();
    let (saved, stored) = oneshot::channel();
    let cancel = CancellationToken::new();
    let stop = cancel.clone();
    tokio::spawn(async move {
        let work = async {
            let pairing = encode(hash(format!("cadrega-pair\n{code}").as_bytes()));
            let io = timeout(
                Duration::from_secs(15),
                relay::carrier(format!("{relay_url}/v1/pairings/{pairing}/client"), None),
            )
            .await??;
            let tls = timeout(
                Duration::from_secs(15),
                channel(io, &id, None, b"cadrega-pair"),
            )
            .await??;
            let conn = tls.get_ref().1;
            let material =
                conn.export_keying_material([0; 32], b"cadrega-connect-pair", Some(b""))?;
            let fingerprint = encode(peer_pin(
                &conn
                    .peer_certificates()
                    .context("Missing peer certificate")?[0],
            )?);
            let mut lines = Framed::new(tls, LinesCodec::new_with_max_length(65535));
            let commit = decode32(
                read(&mut lines).await?["commit"]
                    .as_str()
                    .context("Missing commitment")?,
            )?;
            let mine = random::<32>()?;
            send(&mut lines, json!({"nonce":encode(mine)})).await?;
            let theirs = decode32(
                read(&mut lines).await?["nonce"]
                    .as_str()
                    .context("Missing nonce")?,
            )?;
            ensure!(
                bool::from(commit.ct_eq(&hash(
                    &[b"cadrega-pair-commit\n".as_slice(), &theirs].concat()
                ))),
                "Peer commitment mismatch"
            );
            state.send_replace(
                json!({"state":"words_ready","words":words(&material,&theirs,&mine)}),
            );
            let yes = answer.await.context("Pairing cancelled")?;
            state.send_replace(json!({"state":"waiting_peer"}));
            send(&mut lines, json!({"ok":yes})).await?;
            ensure!(
                yes && read(&mut lines).await?["ok"] == true,
                "Words not confirmed on both devices"
            );
            send(&mut lines, json!({"name":name})).await?;
            let peer = read(&mut lines)
                .await
                .context("Host trust outcome unknown")?;
            ensure!(peer["trusted"] == true, "Host did not grant trust");
            let room = peer["room"].as_str().unwrap_or("");
            let ticket = peer["ticket"].as_str().unwrap_or("");
            if decode32(room).is_err() || !TICKET.is_match(ticket) {
                send(&mut lines, json!({"kept":false})).await?;
                anyhow::bail!("Host trusted device but supplied invalid room or ticket")
            }
            let name = UNSAFE_NAME.replace_all(peer["name"].as_str().unwrap_or(""), " ");
            let name: String = name
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(64)
                .collect();
            let computer = json!({"name":if name.is_empty(){"un altro Computer"}else{&name},"fingerprint":fingerprint,"relay_url":relay_url,"room_id":room,"ticket":ticket});
            // Only say "kept" once the application has persisted the credentials.
            state.send_replace(json!({"state":"saving","computer":computer}));
            let kept = stored
                .await
                .context("Host trusted device but save was interrupted")?;
            send(&mut lines, json!({"kept":kept})).await?;
            ensure!(kept, "Host trusted device but local save failed");
            Ok::<_, anyhow::Error>(computer)
        };
        let result = tokio::select! {_=stop.cancelled()=>Err(anyhow!("Pairing cancelled")),r=timeout(Duration::from_secs(600),work)=>r.map_err(anyhow::Error::from).and_then(|v|v)};
        state.send_replace(match result {
            Ok(c) => json!({"state":"completed","computer":c}),
            Err(e) => json!({"state":"failed","error":e.to_string()}),
        });
    });
    Ok(Pair {
        state: rx,
        confirm: Mutex::new(Some(confirm)),
        saved: Mutex::new(Some(saved)),
        cancel,
    })
}
