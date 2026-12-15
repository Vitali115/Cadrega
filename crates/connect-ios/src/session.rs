use crate::{
    identity::*,
    proxy::{empty, Body},
    relay,
};
use anyhow::{bail, ensure, Context, Result};
use futures_util::{future::BoxFuture, stream::FuturesUnordered, FutureExt, StreamExt};
use http_body_util::{BodyExt, Limited};
use hyper::{client::conn::http2, Request};
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use ring::hmac;
use serde::Deserialize;
use serde_json::Value;
use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::{sleep, timeout, Instant},
};
use tokio_util::sync::CancellationToken;
use tokio_util::task::AbortOnDropHandle;

pub const MARK: &str = "cadrega-connect-client";
#[derive(Clone, Deserialize, Default)]
#[serde(default)]
pub struct Config {
    pub id: String,
    pub name: String,
    pub fingerprint: String,
    pub relay_url: String,
    pub room_id: String,
    pub ticket: String,
    pub direct_addr: Option<SocketAddr>,
    pub lan_addresses: Vec<SocketAddr>,
    pub pair_secret: Option<String>,
    pub direct_http_url: Option<String>,
    pub bearer_token: Option<String>,
}
pub struct Session {
    pub tx: http2::SendRequest<Body>,
    pub road: &'static str,
    pub hello: Value,
    pub latency_ms: u64,
    pub done: CancellationToken,
    _driver: AbortOnDropHandle<Result<(), hyper::Error>>,
}
pub async fn tunnel(tx: &http2::SendRequest<Body>, authority: &str) -> Result<Stream> {
    let req = Request::connect(authority)
        .header(MARK, "2")
        .body(empty())?;
    let res = tx.clone().send_request(req).await?;
    ensure!(
        res.status() == 200,
        "Tunnel refused ({}, {})",
        res.status(),
        res.headers()
            .get("cadrega-screen")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("connect")
    );
    Ok(Box::new(TokioIo::new(hyper::upgrade::on(res).await?)))
}
pub enum PageTunnelOutcome {
    Opened(Stream),
    Refused {
        status: u16,
        code: Option<String>,
        body: Vec<u8>,
    },
}
pub async fn page_tunnel(
    tx: &http2::SendRequest<Body>,
    open: &str,
    window: &str,
) -> Result<PageTunnelOutcome> {
    let req = Request::connect("page")
        .header(MARK, "2")
        .header("x-cadrega-page", open)
        .header("x-cadrega-window", window)
        .body(empty())?;
    let res = tx.clone().send_request(req).await?;
    if res.status() == 200 {
        return Ok(PageTunnelOutcome::Opened(Box::new(TokioIo::new(
            hyper::upgrade::on(res).await?,
        ))));
    }
    let status = res.status().as_u16();
    let code = res
        .headers()
        .get("cadrega-page")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let body = Limited::new(res.into_body(), 16 * 1024)
        .collect()
        .await
        .map(|c| c.to_bytes().to_vec())
        .unwrap_or_default();
    Ok(PageTunnelOutcome::Refused { status, code, body })
}
pub async fn control(tx: &http2::SendRequest<Body>, name: &str) -> Result<Value> {
    let req = Request::get(format!(
        "https://cadrega-connect/.cadrega-connect/v1/{name}"
    ))
    .header(MARK, "2")
    .body(empty())?;
    let res = tx.clone().send_request(req).await?;
    if res
        .headers()
        .get("cadrega-connect-refusal")
        .is_some_and(|v| v == "untrusted")
    {
        bail!("revoked: host no longer trusts this device")
    }
    ensure!(
        res.status() == 200,
        "Host refused {name} ({})",
        res.status()
    );
    let bytes = Limited::new(res.into_body(), 65536)
        .collect()
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .to_bytes();
    Ok(serde_json::from_slice(&bytes)?)
}
pub fn core_address(origin: &str) -> Result<SocketAddr> {
    let port = origin
        .trim_end_matches('/')
        .strip_prefix("http://127.0.0.1:")
        .context("Expected loopback Core origin")?
        .parse::<u16>()?;
    ensure!(port > 0, "Invalid Core port");
    Ok(([127, 0, 0, 1], port).into())
}
async fn verify(
    io: Stream,
    id: &Identity,
    pin: [u8; 32],
    road: &'static str,
    screen: bool,
) -> Result<Session> {
    let tls = channel(io, id, Some(pin), b"h2").await?;
    let (tx, conn) = http2::Builder::new(TokioExecutor::new())
        .timer(TokioTimer::new())
        .initial_connection_window_size(8 << 20)
        .initial_stream_window_size(1 << 20)
        .keep_alive_interval(Duration::from_secs(15))
        .keep_alive_timeout(Duration::from_secs(10))
        .keep_alive_while_idle(true)
        .handshake(TokioIo::new(tls))
        .await?;
    let done = CancellationToken::new();
    let signal = done.clone();
    let driver = AbortOnDropHandle::new(tokio::spawn(async move {
        let result = conn.await;
        signal.cancel();
        result
    }));
    let now = Instant::now();
    let hello = if screen {
        Value::Null
    } else {
        let h = control(&tx, "hello").await?;
        ensure!(h["host"]["version"] == 2, "Unsupported Connect version");
        let core = &h["core"];
        core_address(core["origin"].as_str().context("Missing Core origin")?)?;
        ensure!(
            core["pid"].is_u64() && core["startedAt"].is_number() && core["build"].is_string(),
            "Invalid Connect hello"
        );
        h
    };
    Ok(Session {
        tx,
        done,
        _driver: driver,
        road,
        hello,
        latency_ms: now.elapsed().as_millis() as u64,
    })
}
pub fn lan_address(addr: SocketAddr) -> bool {
    addr.port() >= 1024
        && match addr.ip() {
            IpAddr::V4(a) => a.is_private(),
            IpAddr::V6(a) => a.is_unique_local(),
        }
}
async fn knock(addr: SocketAddr, secret: [u8; 32]) -> Result<TcpStream> {
    ensure!(lan_address(addr), "Invalid LAN endpoint");
    let mut socket = crate::lan::connect(addr).await?;
    let nonce = random::<16>()?;
    let window = (SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() / 30).to_be_bytes();
    let key = hmac::Key::new(hmac::HMAC_SHA256, &secret);
    let mac = |side: &str, other: &[u8]| {
        let mut h = hmac::Context::with_key(&key);
        h.update(format!("cadrega-direct-v1\n{side}\n").as_bytes());
        h.update(&window);
        h.update(&nonce);
        h.update(other);
        h.sign()
    };
    socket
        .write_all(&[&nonce[..], mac("knock", &[]).as_ref()].concat())
        .await?;
    let mut answer = [0; 48];
    socket.read_exact(&mut answer).await?;
    ensure!(
        bool::from(answer[16..].ct_eq(mac("answer", &answer[..16]).as_ref())),
        "LAN peer did not answer the knock"
    );
    socket
        .write_all(mac("confirm", &answer[..16]).as_ref())
        .await?;
    Ok(socket)
}
pub async fn dial(c: &Config, id: &Arc<Identity>, screen: bool) -> Result<Session> {
    let pin = decode32(&c.fingerprint)?;
    if let Some(addr) = c.direct_addr {
        return timeout(Duration::from_secs(10), async {
            verify(
                Box::new(TcpStream::connect(addr).await?),
                id,
                pin,
                "direct",
                screen,
            )
            .await
        })
        .await?;
    }
    let mut roads = FuturesUnordered::<BoxFuture<'_, Result<Session>>>::new();
    if let Some(secret) = c.pair_secret.as_deref().map(decode32).transpose()? {
        for addr in c
            .lan_addresses
            .iter()
            .copied()
            .filter(|a| lan_address(*a))
            .take(2)
        {
            roads.push(
                async move {
                    timeout(Duration::from_millis(2500), async {
                        verify(Box::new(knock(addr, secret).await?), id, pin, "lan", screen).await
                    })
                    .await?
                }
                .boxed(),
            );
        }
    }
    let delay = !roads.is_empty();
    let relay = relay::origin(&c.relay_url)?;
    decode32(&c.room_id)?;
    roads.push(
        async move {
            if delay {
                sleep(Duration::from_millis(500)).await
            }
            timeout(Duration::from_secs(20), async {
                let io = relay::carrier(
                    format!("{relay}/v1/rooms/{}/connect", c.room_id),
                    Some(&c.ticket),
                )
                .await?;
                verify(io, id, pin, "relay", screen).await
            })
            .await?
        }
        .boxed(),
    );
    let mut failures = Vec::new();
    while let Some(out) = roads.next().await {
        match out {
            Ok(s) => return Ok(s),
            Err(e) => failures.push(e.to_string()),
        }
    }
    bail!("{}", failures.join(", "))
}

pub fn catalogue(value: &Value) -> Option<(Vec<SocketAddr>, String, Duration)> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;
    let secret = value["secret"].as_str()?;
    decode32(secret).ok()?;
    let items = value["endpoints"].as_array()?;
    if value["v"] != 1 || items.len() > 8 || value["now"].as_u64()?.abs_diff(now) > 25_000 {
        return None;
    }
    let ttl = value["ttl"].as_u64()?.min(86_400_000);
    let addresses = items
        .iter()
        .filter_map(|v| {
            if v["kind"] != "lan" {
                return None;
            }
            let addr = SocketAddr::new(
                v["address"].as_str()?.parse().ok()?,
                v["port"].as_u64()?.try_into().ok()?,
            );
            lan_address(addr).then_some(addr)
        })
        .collect();
    Some((addresses, secret.to_owned(), Duration::from_millis(ttl)))
}
