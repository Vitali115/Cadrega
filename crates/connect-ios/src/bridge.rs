use crate::{
    identity::{decode32, encode, random, Identity},
    proxy,
    session::{self, Config, Session},
};
use anyhow::{ensure, Result};
use hyper::{server::conn::http1, service::service_fn};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use std::{
    convert::Infallible,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    time::{sleep, timeout, Instant},
};
use tokio_util::sync::CancellationToken;

struct State {
    status: &'static str,
    error: Option<String>,
    live: Option<Arc<Session>>,
    catalogue: Option<(Vec<std::net::SocketAddr>, String, Instant)>,
}
struct Screen {
    stop: CancellationToken,
    done: CancellationToken,
}
pub struct Computer {
    cfg: Config,
    identity: Arc<Identity>,
    state: Mutex<State>,
    screen: Mutex<Option<Screen>>,
    page_session: tokio::sync::Mutex<Option<Arc<Session>>>,
    pub cancel: CancellationToken,
    pub origin: String,
    pub token: String,
    pub window_id: String,
    pub addr: String,
    pub id: String,
}
impl Computer {
    pub fn config(&self) -> Config {
        let mut cfg = self.cfg.clone();
        if let Some((addrs, secret, expires)) = &self.state.lock().unwrap().catalogue {
            if *expires > Instant::now() {
                cfg.lan_addresses = addrs.clone();
                cfg.pair_secret = Some(secret.clone())
            }
        }
        cfg
    }
    pub fn live(&self) -> Option<Arc<Session>> {
        self.state.lock().unwrap().live.clone()
    }
    pub async fn page_session(&self, force_new: bool) -> Result<Arc<Session>> {
        ensure!(
            self.cfg.direct_http_url.is_none(),
            "Browser stream requires paired Connect"
        );
        let mut slot = self.page_session.lock().await;
        if !force_new {
            if let Some(existing) = slot.as_ref() {
                if !existing.done.is_cancelled() {
                    return Ok(existing.clone());
                }
            }
        }
        let session = Arc::new(session::dial(&self.config(), &self.identity, true).await?);
        *slot = Some(session.clone());
        Ok(session)
    }
    pub fn status(&self) -> Value {
        let s = self.state.lock().unwrap();
        let direct = self.cfg.direct_http_url.is_some() && s.status == "connected";
        json!({"id":self.id,"name":self.cfg.name,"state":s.status,"road":if direct{Some("direct")}else{s.live.as_ref().map(|l|l.road)},"local_base_url":self.origin,"local_token":self.token,"hello":s.live.as_ref().map(|l|&l.hello),"last_error":s.error,"latency_ms":s.live.as_ref().map(|l|l.latency_ms)})
    }
    fn update(&self, status: &'static str, error: Option<String>, live: Option<Arc<Session>>) {
        let mut s = self.state.lock().unwrap();
        s.status = status;
        s.error = error;
        s.live = live;
    }
    async fn monitor(&self) {
        let mut delay = 1;
        loop {
            let config = self.config();
            let result = if let Some(url) = &config.direct_http_url {
                async {
                    timeout(
                        Duration::from_secs(3),
                        TcpStream::connect(session::core_address(url)?),
                    )
                    .await??;
                    self.update("connected", None, None);
                    sleep(Duration::from_secs(5)).await;
                    Ok::<_, anyhow::Error>(())
                }
                .await
            } else {
                match session::dial(&config, &self.identity, false).await {
                    Ok(s) => {
                        delay = 1;
                        let s = Arc::new(s);
                        self.update("connected", None, Some(s.clone()));
                        if s.hello["host"]["capabilities"]
                            .as_array()
                            .is_some_and(|v| v.iter().any(|c| c == "direct-v1"))
                        {
                            if let Ok(Ok(v)) =
                                timeout(Duration::from_secs(3), session::control(&s.tx, "direct"))
                                    .await
                            {
                                self.state.lock().unwrap().catalogue = session::catalogue(&v)
                                    .map(|(a, k, ttl)| (a, k, Instant::now() + ttl));
                            }
                        }
                        s.done.cancelled().await;
                        Err(anyhow::anyhow!("Connect session closed"))
                    }
                    Err(e) => Err(e),
                }
            };
            if let Err(e) = result {
                let text = e.to_string();
                let status = if text.contains("pin_mismatch") {
                    "pin_mismatch"
                } else if text.contains("revoked:") {
                    "revoked"
                } else if delay >= 8 {
                    "offline"
                } else {
                    "reconnecting"
                };
                self.update(status, Some(text), None);
                if matches!(status, "revoked" | "pin_mismatch") {
                    return;
                }
                sleep(Duration::from_secs(delay)).await;
                delay = (delay * 2).min(30);
            } else {
                delay = 1
            }
        }
    }
    pub async fn open(cfg: Config, identity: Arc<Identity>) -> Result<Arc<Self>> {
        let id = if cfg.id.is_empty() {
            if cfg.direct_http_url.is_some() {
                "local".to_owned()
            } else {
                cfg.fingerprint.clone()
            }
        } else {
            cfg.id.clone()
        };
        if let Some(url) = &cfg.direct_http_url {
            session::core_address(url)?;
            ensure!(
                cfg.bearer_token.as_deref().is_some_and(|t| !t.is_empty()),
                "Missing local Core bearer"
            )
        } else {
            decode32(&cfg.fingerprint)?;
            if cfg.direct_addr.is_none() {
                crate::relay::origin(&cfg.relay_url)?;
                decode32(&cfg.room_id)?;
                ensure!(!cfg.ticket.is_empty(), "Missing ticket")
            }
        }
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let addr = listener.local_addr()?.to_string();
        let c = Arc::new(Self {
            origin: format!("http://{addr}"),
            addr,
            token: encode(random::<32>()?),
            window_id: format!("ios-{}", encode(random::<16>()?)),
            id,
            cfg,
            identity,
            state: Mutex::new(State {
                status: "connecting",
                error: None,
                live: None,
                catalogue: None,
            }),
            screen: Default::default(),
            page_session: tokio::sync::Mutex::new(None),
            cancel: CancellationToken::new(),
        });
        let local = c.clone();
        tokio::spawn(async move {
            let mut peers = tokio::task::JoinSet::new();
            loop {
                tokio::select! {
                    _=local.cancel.cancelled()=>break,
                    Some(_)=peers.join_next(),if !peers.is_empty()=>(),
                    accepted=listener.accept()=>{
                        let Ok((socket,_))=accepted else{break};
                        let local=local.clone();
                        peers.spawn(async move{
                            let service=service_fn(move|req|{let c=local.clone(); async move{Ok::<_,Infallible>(proxy::handle(c,req).await.unwrap_or_else(|_|proxy::error(502,"Computer request failed"))) }});
                            let _=http1::Builder::new().serve_connection(TokioIo::new(socket),service).with_upgrades().await;
                        });
                    }
                }
            }
        });
        let remote = c.clone();
        tokio::spawn(async move {
            tokio::select! {_=remote.cancel.cancelled()=>(),_=remote.monitor()=>()};
        });
        Ok(c)
    }
    pub async fn open_screen(&self) -> Result<u16> {
        ensure!(
            self.cfg.direct_http_url.is_none(),
            "Screen requires paired Connect"
        );
        let stop = self.cancel.child_token();
        let done = CancellationToken::new();
        let finished = done.clone().drop_guard();
        {
            let mut slot = self.screen.lock().unwrap();
            ensure!(
                slot.as_ref().is_none_or(|s| s.done.is_cancelled()),
                "Screen already open"
            );
            *slot = Some(Screen {
                stop: stop.clone(),
                done,
            });
        }
        let setup = async {
            let session = session::dial(&self.config(), &self.identity, true).await?;
            let stream = timeout(
                Duration::from_secs(15),
                session::tunnel(&session.tx, "screen"),
            )
            .await??;
            let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
            Ok::<_, anyhow::Error>((session, stream, listener))
        };
        let (session, mut stream, listener) =
            tokio::select! {_=stop.cancelled()=>anyhow::bail!("Screen closed"),r=setup=>r?};
        let port = listener.local_addr()?.port();
        tokio::spawn(async move {
            let work = async {
                let (mut viewer, _) = timeout(Duration::from_secs(15), listener.accept()).await??;
                drop(listener);
                tokio::io::copy_bidirectional(&mut viewer, &mut stream).await?;
                Ok::<_, anyhow::Error>(())
            };
            tokio::select! {_=stop.cancelled()=>(),_=work=>(),_=session.done.cancelled()=>()}
            drop(session);
            drop(finished);
        });
        Ok(port)
    }
    pub async fn close_screen(&self) {
        let done = self.screen.lock().unwrap().as_ref().map(|screen| {
            screen.stop.cancel();
            screen.done.clone()
        });
        if let Some(done) = done {
            done.cancelled().await
        }
    }
}
