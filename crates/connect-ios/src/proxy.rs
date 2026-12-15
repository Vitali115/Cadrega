use crate::{
    bridge::Computer,
    identity::Stream,
    session::{self, MARK},
};
use anyhow::{anyhow, ensure, Context, Result};
use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Empty, Full, StreamBody};
use hyper::{
    body::{Body as _, Frame, Incoming},
    client::conn::http1,
    header::HeaderMap,
    Request, Response,
};
use hyper_util::rt::TokioIo;
use ring::hmac;
use std::time::{SystemTime, UNIX_EPOCH};
use std::{convert::Infallible, sync::Arc, time::Duration};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};
use tokio_tungstenite::{
    client_async,
    tungstenite::{
        client::IntoClientRequest,
        handshake::derive_accept_key,
        http::HeaderValue,
        protocol::Role,
        Message,
    },
    WebSocketStream,
};

const WINDOW_HEADER: &str = "x-cadrega-window";
const BROWSER_STREAM_HEADER: &str = "x-cadrega-page";
const BROWSER_STREAM_REFUSAL: &str = "cadrega-page";
const BROWSER_STREAM_JSON: u8 = 1;
const BROWSER_STREAM_MAX_MESSAGE: usize = 1024 * 1024 - 1024;
use url::form_urlencoded;

pub type Body = UnsyncBoxBody<Bytes, anyhow::Error>;
pub fn empty() -> Body {
    Empty::new()
        .map_err(|e: Infallible| match e {})
        .boxed_unsync()
}
pub fn error(status: u16, text: &str) -> Response<Body> {
    Response::builder()
        .status(status)
        .body(
            Full::new(Bytes::copy_from_slice(text.as_bytes()))
                .map_err(|e: Infallible| match e {})
                .boxed_unsync(),
        )
        .unwrap()
}
fn outgoing(body: Incoming, h2: bool) -> Body {
    if body.is_end_stream() {
        return empty();
    }
    let data = body.map_err(anyhow::Error::from);
    if !h2 {
        return data.boxed_unsync();
    }
    // Ignore incoming trailers. Only successful completion authorizes the end marker.
    let mut data = data.into_data_stream();
    let frames = async_stream::try_stream! {
        while let Some(bytes)=data.next().await{yield Frame::data(bytes?)}
        let mut end=HeaderMap::new();end.insert("cadrega-connect-end","1".parse().unwrap());
        yield Frame::trailers(end);
    };
    StreamBody::new(frames).boxed_unsync()
}
fn incoming(mut body: Incoming, h2: bool) -> Body {
    if !h2 || body.is_end_stream() {
        return body.map_err(anyhow::Error::from).boxed_unsync();
    }
    let frames = async_stream::try_stream! {
        let mut ended=false;
        while let Some(frame)=body.frame().await{
            match frame?.into_data(){
                Ok(bytes)=>yield Frame::data(bytes),
                Err(frame)=>ended=frame.trailers_ref().and_then(|h|h.get("cadrega-connect-end")).is_some_and(|v|v=="1"),
            }
        }
        if !ended{Err(anyhow!("Truncated Connect response"))?}
    };
    StreamBody::new(frames).boxed_unsync()
}
// A browser document can read its own URL. Exchange its query credential for
// a short-lived GET capability bound to this exact resource before running scripts.
fn document_grant(c: &Computer, target: &str, until: u64) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, c.token.as_bytes());
    let tag = hmac::sign(&key, format!("document\n{until}\n{target}").as_bytes());
    format!("{until}.{}", crate::identity::encode(tag))
}
pub async fn handle(c: Arc<Computer>, mut req: Request<Incoming>) -> Result<Response<Body>> {
    let host = req.headers().get("host").and_then(|v| v.to_str().ok());
    if host != Some(c.addr.as_str())
        || req
            .headers()
            .get("origin")
            .is_some_and(|v| v != c.origin.as_str())
    {
        return Ok(error(403, "Invalid loopback origin"));
    }
    let path = req.uri().path().to_owned();
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.contains('\\')
        || path.to_ascii_lowercase().starts_with("/.cadrega-connect")
        || req.uri().authority().is_some()
    {
        return Ok(error(404, "Unknown path"));
    }
    let mut authorized = req
        .headers()
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .is_some_and(|v| bool::from(v.as_bytes().ct_eq(c.token.as_bytes())));
    let mut credential_in_url = false;
    let mut grant = None;
    let query = {
        let mut query = form_urlencoded::Serializer::new(String::new());
        for (k, v) in form_urlencoded::parse(req.uri().query().unwrap_or("").as_bytes()) {
            if k == "local_token" {
                credential_in_url = true;
                authorized |= bool::from(v.as_bytes().ct_eq(c.token.as_bytes()));
            } else if k == "cadrega_document" {
                grant = Some(v.into_owned());
            } else if !k.eq_ignore_ascii_case("token") && !k.eq_ignore_ascii_case("key") {
                query.append_pair(&k, &v);
            }
        }
        query.finish()
    };
    let target = if query.is_empty() {
        path.clone()
    } else {
        format!("{path}?{query}")
    };
    let document = req.method() == "GET" && !req.headers().contains_key("upgrade");
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    if document {
        if let Some(grant) = grant {
            if let Some(until) = grant
                .split_once('.')
                .and_then(|(n, _)| n.parse::<u64>().ok())
                .filter(|n| (now..=now + 120).contains(n))
            {
                authorized |= bool::from(
                    grant
                        .as_bytes()
                        .ct_eq(document_grant(&c, &target, until).as_bytes()),
                );
            }
        }
    }
    if !authorized {
        return Ok(error(401, "Local bearer required"));
    }
    if credential_in_url
        && document
        && req
            .headers()
            .get("accept")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| s.contains("text/html"))
    {
        let separator = if target.contains('?') { '&' } else { '?' };
        let location = format!(
            "{}{target}{separator}cadrega_document={}",
            c.origin,
            document_grant(&c, &target, now + 120)
        );
        return Ok(Response::builder()
            .status(303)
            .header("location", location)
            .header("referrer-policy", "no-referrer")
            .header("cache-control", "no-store")
            .body(empty())?);
    }
    if req.headers().contains_key("upgrade") {
        if (path != "/events" && path != "/browser-page")
            || req.method() != "GET"
            || !req
                .headers()
                .get("upgrade")
                .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"websocket"))
            || req
                .headers()
                .get("sec-websocket-version")
                .is_none_or(|v| v != "13")
        {
            return Ok(error(400, "Invalid websocket upgrade"));
        }
        if path == "/browser-page" {
            return browser_page(c, &query, &mut req).await;
        }
        return events(c, &target, &mut req).await;
    }
    if !matches!(
        req.method().as_str(),
        "GET" | "HEAD" | "POST" | "PATCH" | "PUT" | "DELETE" | "OPTIONS"
    ) {
        return Ok(error(405, "Unsupported method"));
    }
    let cfg = c.config();
    let direct = cfg.direct_http_url.as_deref();
    let session = c.live();
    if direct.is_none() && session.is_none() {
        return Ok(error(503, "Computer is disconnected"));
    }
    let uri = if let Some(s) = &session {
        format!(
            "{}{}",
            s.hello["core"]["origin"]
                .as_str()
                .context("Missing origin")?,
            target
        )
    } else {
        target
    };
    let mut upstream = Request::builder().method(req.method()).uri(uri);
    for name in ["range", "content-type", "content-length"] {
        if let Some(v) = req.headers().get(name) {
            upstream = upstream.header(name, v)
        }
    }
    let response = if let Some(url) = direct {
        let addr = session::core_address(url)?;
        let socket = timeout(Duration::from_secs(5), TcpStream::connect(addr)).await??;
        let (mut client, conn) = http1::handshake(TokioIo::new(socket)).await?;
        tokio::spawn(conn);
        client
            .send_request(
                upstream
                    .header("host", addr.to_string())
                    .header(
                        "authorization",
                        format!(
                            "Bearer {}",
                            cfg.bearer_token.as_deref().context("Missing Core bearer")?
                        ),
                    )
                    .body(outgoing(req.into_body(), false))?,
            )
            .await?
    } else {
        session
            .unwrap()
            .tx
            .clone()
            .send_request(
                upstream
                    .header(MARK, "2")
                    .header(WINDOW_HEADER, &c.window_id)
                    .body(outgoing(req.into_body(), true))?,
            )
            .await?
    };
    if response.status().is_redirection() {
        return Ok(error(502, "Redirect refused"));
    }
    let policy = if credential_in_url {
        "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
    } else {
        "sandbox allow-scripts allow-forms allow-modals; form-action 'none'; connect-src 'none'; base-uri 'none'"
    };
    let mut res = Response::builder()
        .status(response.status())
        .header("x-content-type-options", "nosniff")
        .header("referrer-policy", "no-referrer")
        .header("content-security-policy", policy);
    for name in [
        "content-type",
        "content-range",
        "accept-ranges",
        "cache-control",
        "etag",
        "last-modified",
        "content-encoding",
        "vary",
        "content-disposition",
    ] {
        if let Some(v) = response.headers().get(name) {
            res = res.header(name, v)
        }
    }
    Ok(res.body(incoming(response.into_body(), direct.is_none()))?)
}

async fn events(
    c: Arc<Computer>,
    target: &str,
    req: &mut Request<Incoming>,
) -> Result<Response<Body>> {
    let key = req
        .headers()
        .get("sec-websocket-key")
        .context("Missing websocket key")?
        .to_str()?;
    use base64::{engine::general_purpose::STANDARD, Engine};
    ensure!(STANDARD.decode(key)?.len() == 16, "Invalid websocket key");
    let accept = derive_accept_key(key.as_bytes());
    let cfg = c.config();
    let (upstream, socket): (String, Stream) = if let Some(url) = cfg.direct_http_url {
        let addr = session::core_address(&url)?;
        let mut u = url::Url::parse(&format!("ws://{addr}{target}"))?;
        u.query_pairs_mut().append_pair(
            "token",
            cfg.bearer_token.as_deref().context("Missing Core token")?,
        );
        (
            u.to_string(),
            Box::new(timeout(Duration::from_secs(5), TcpStream::connect(addr)).await??),
        )
    } else {
        let live = c.live().context("Computer disconnected")?;
        (
            format!("ws://core{target}"),
            timeout(Duration::from_secs(10), session::tunnel(&live.tx, "core")).await??,
        )
    };
    let mut ws_req = upstream.into_client_request()?;
    ws_req
        .headers_mut()
        .insert(WINDOW_HEADER, HeaderValue::from_str(&c.window_id)?);
    let (mut remote, response) = timeout(
        Duration::from_secs(10),
        client_async(ws_req, socket),
    )
    .await??;
    // Keep the handshake reader (it may already hold the first event).
    ensure!(
        !response.headers().contains_key("sec-websocket-extensions")
            && !response.headers().contains_key("sec-websocket-protocol"),
        "Unexpected websocket negotiation"
    );
    let upgrade = hyper::upgrade::on(req);
    let cancel = c.cancel.clone();
    tokio::spawn(async move {
        let run = async {
            let mut local =
                WebSocketStream::from_raw_socket(TokioIo::new(upgrade.await?), Role::Server, None)
                    .await;
            loop {
                tokio::select! {
                    item=remote.next()=>match item.transpose()?{Some(m)=>local.send(m).await?,None=>break},
                    item=local.next()=>match item.transpose()?{Some(m)=>remote.send(m).await?,None=>break}
                }
            }
            Ok::<_, anyhow::Error>(())
        };
        tokio::select! {_=run=>(),_=cancel.cancelled()=>()}
    });
    Ok(Response::builder()
        .status(101)
        .header("upgrade", "websocket")
        .header("connection", "Upgrade")
        .header("sec-websocket-accept", accept)
        .body(empty())?)
}


fn valid_page_open(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 4096
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

async fn browser_page(
    c: Arc<Computer>,
    query: &str,
    req: &mut Request<Incoming>,
) -> Result<Response<Body>> {
    let key = req
        .headers()
        .get("sec-websocket-key")
        .context("Missing websocket key")?
        .to_str()?;
    use base64::{engine::general_purpose::STANDARD, Engine};
    ensure!(STANDARD.decode(key)?.len() == 16, "Invalid websocket key");
    let accept = derive_accept_key(key.as_bytes());
    let open = req
        .headers()
        .get(BROWSER_STREAM_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
        .or_else(|| {
            form_urlencoded::parse(query.as_bytes())
                .find(|(k, _)| k == "open")
                .map(|(_, v)| v.into_owned())
        })
        .unwrap_or_default();
    if !valid_page_open(&open) {
        return Ok(error(400, "Invalid browser page open header"));
    }
    if c.config().direct_http_url.is_some() {
        return Ok(Response::builder()
            .status(403)
            .header("content-type", "application/json")
            .header(BROWSER_STREAM_REFUSAL, "unavailable")
            .body(
                Full::new(Bytes::from_static(
                    br#"{"error":"Remote browser requires paired Connect","browser":{"code":"unavailable"}}"#,
                ))
                .map_err(|e: Infallible| match e {})
                .boxed_unsync(),
            )?);
    }
    let outcome = {
        let first = async {
            let sess = c.page_session(false).await?;
            timeout(
                Duration::from_secs(10),
                session::page_tunnel(&sess.tx, &open, &c.window_id),
            )
            .await?
        }
        .await;
        match first {
            Ok(outcome) => outcome,
            Err(_) => {
                let sess = c.page_session(true).await?;
                timeout(
                    Duration::from_secs(10),
                    session::page_tunnel(&sess.tx, &open, &c.window_id),
                )
                .await??
            }
        }
    };
    let remote = match outcome {
        session::PageTunnelOutcome::Opened(stream) => stream,
        session::PageTunnelOutcome::Refused { status, code, body } => {
            let mut res = Response::builder()
                .status(status)
                .header("content-type", "application/json");
            if let Some(code) = code {
                res = res.header(BROWSER_STREAM_REFUSAL, code);
            }
            return Ok(res.body(
                Full::new(Bytes::from(body))
                    .map_err(|e: Infallible| match e {})
                    .boxed_unsync(),
            )?);
        }
    };
    let upgrade = hyper::upgrade::on(req);
    let cancel = c.cancel.clone();
    tokio::spawn(async move {
        let run = async {
            let local =
                WebSocketStream::from_raw_socket(TokioIo::new(upgrade.await?), Role::Server, None)
                    .await;
            let (mut ws_tx, mut ws_rx) = local.split();
            let (mut remote_rx, mut remote_tx) = tokio::io::split(remote);
            let from_remote = async {
                let mut len_buf = [0u8; 4];
                loop {
                    if remote_rx.read_exact(&mut len_buf).await.is_err() {
                        break;
                    }
                    let len = u32::from_be_bytes(len_buf) as usize;
                    if len == 0 || len > BROWSER_STREAM_MAX_MESSAGE {
                        break;
                    }
                    let mut payload = vec![0u8; len];
                    if remote_rx.read_exact(&mut payload).await.is_err() {
                        break;
                    }
                    if ws_tx.send(Message::Binary(payload.into())).await.is_err() {
                        break;
                    }
                }
                let _ = ws_tx.close().await;
            };
            let to_remote = async {
                while let Some(Ok(msg)) = ws_rx.next().await {
                    match msg {
                        Message::Binary(data) => {
                            if data.is_empty() || data.len() > BROWSER_STREAM_MAX_MESSAGE {
                                continue;
                            }
                            let len = (data.len() as u32).to_be_bytes();
                            if remote_tx.write_all(&len).await.is_err()
                                || remote_tx.write_all(&data).await.is_err()
                                || remote_tx.flush().await.is_err()
                            {
                                break;
                            }
                        }
                        Message::Text(text) => {
                            let bytes = text.as_bytes();
                            let total = 1 + bytes.len();
                            if total > BROWSER_STREAM_MAX_MESSAGE {
                                continue;
                            }
                            let len = (total as u32).to_be_bytes();
                            if remote_tx.write_all(&len).await.is_err()
                                || remote_tx.write_all(&[BROWSER_STREAM_JSON]).await.is_err()
                                || remote_tx.write_all(bytes).await.is_err()
                                || remote_tx.flush().await.is_err()
                            {
                                break;
                            }
                        }
                        Message::Close(_) => break,
                        _ => {}
                    }
                }
                let _ = remote_tx.shutdown().await;
            };
            tokio::select! {
                _ = from_remote => (),
                _ = to_remote => (),
            }
            Ok::<_, anyhow::Error>(())
        };
        tokio::select! { _ = run => (), _ = cancel.cancelled() => () }
    });
    Ok(Response::builder()
        .status(101)
        .header("upgrade", "websocket")
        .header("connection", "Upgrade")
        .header("sec-websocket-accept", accept)
        .body(empty())?)
}
