use anyhow::{ensure, Context, Result};
use std::net::{IpAddr, SocketAddr, UdpSocket};
use tokio::net::{TcpSocket, TcpStream};

// A connected UDP socket asks the kernel which local address it would route from.
// No datagram is sent. Bind TCP to the selected physical interface before dialing.
pub async fn connect(addr: SocketAddr) -> Result<TcpStream> {
    let (from, index) = tokio::task::spawn_blocking(move || -> Result<_> {
        let route = UdpSocket::bind(if addr.is_ipv4() {
            "0.0.0.0:0"
        } else {
            "[::]:0"
        })?;
        route.connect(addr)?;
        let from = route.local_addr()?.ip();
        let interfaces = netdev::get_interfaces();
        let mut selected = None;
        for i in interfaces {
            let gateway = i.gateway.as_ref();
            let matches = match addr.ip() {
                IpAddr::V4(ip) => {
                    ensure!(
                        !gateway.is_some_and(|g| g.ipv4.contains(&ip))
                            && !i.ipv4.iter().any(|a| a.addr() == ip
                                || a.network() == ip
                                || a.broadcast() == ip),
                        "Excluded LAN address"
                    );
                    i.ipv4
                        .iter()
                        .any(|a| IpAddr::V4(a.addr()) == from && a.addr().is_private())
                }
                IpAddr::V6(ip) => {
                    ensure!(
                        !gateway.is_some_and(|g| g.ipv6.contains(&ip))
                            && !i.ipv6.iter().any(|a| a.addr() == ip),
                        "Excluded LAN address"
                    );
                    i.ipv6
                        .iter()
                        .any(|a| IpAddr::V6(a.addr()) == from && a.addr().is_unique_local())
                }
            };
            if matches
                && i.name
                    .strip_prefix("en")
                    .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            {
                selected = std::num::NonZeroU32::new(i.index)
            }
        }
        Ok((
            from,
            selected.context("LAN route does not use a physical interface")?,
        ))
    })
    .await??;
    let tcp = if addr.is_ipv4() {
        TcpSocket::new_v4()?
    } else {
        TcpSocket::new_v6()?
    };
    let sock = socket2::SockRef::from(&tcp);
    if addr.is_ipv4() {
        sock.bind_device_by_index_v4(Some(index))?
    } else {
        sock.bind_device_by_index_v6(Some(index))?
    }
    tcp.bind(SocketAddr::new(from, 0))?;
    Ok(tcp.connect(addr).await?)
}
