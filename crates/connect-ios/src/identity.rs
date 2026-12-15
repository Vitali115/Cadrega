use anyhow::{anyhow, ensure, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rcgen::{CertificateParams, DistinguishedName, DnType, KeyPair};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::ring::default_provider,
    pki_types::{CertificateDer, PrivatePkcs8KeyDer, ServerName, UnixTime},
    ClientConfig, DigitallySignedStruct, Error, SignatureScheme,
};
use std::sync::Arc;
use subtle::ConstantTimeEq;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_rustls::{client::TlsStream, TlsConnector};

pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut out = [0; N];
    SystemRandom::new()
        .fill(&mut out)
        .map_err(|_| anyhow!("System random source failed"))?;
    Ok(out)
}
pub fn encode(bytes: impl AsRef<[u8]>) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}
pub fn decode32(text: &str) -> Result<[u8; 32]> {
    URL_SAFE_NO_PAD
        .decode(text)?
        .try_into()
        .map_err(|_| anyhow!("Expected 32 bytes"))
}
pub fn hash(data: &[u8]) -> [u8; 32] {
    digest::digest(&digest::SHA256, data)
        .as_ref()
        .try_into()
        .expect("SHA256 length")
}

pub struct Identity {
    pub(crate) cert: CertificateDer<'static>,
    key: PrivatePkcs8KeyDer<'static>,
    pub fingerprint: String,
}
impl Identity {
    pub fn new(seed: [u8; 32]) -> Result<Self> {
        // RFC 8410: Ed25519 AlgorithmIdentifier and a nested 32-byte OCTET STRING.
        let mut der = vec![
            0x30, 46, 2, 1, 0, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 4, 34, 4, 32,
        ];
        der.extend(seed);
        let key = PrivatePkcs8KeyDer::from(der);
        let signer = KeyPair::from_pkcs8_der_and_sign_algo(&key, &rcgen::PKCS_ED25519)?;
        let fingerprint = hash(&signer.public_key_der());
        let mut p = CertificateParams::new(Vec::<String>::new())?;
        p.distinguished_name = DistinguishedName::new();
        p.distinguished_name
            .push(DnType::CommonName, "Cadrega Connect");
        p.serial_number = Some(fingerprint[..16].to_vec().into());
        let cert = p.self_signed(&signer)?.der().clone();
        Ok(Self {
            cert,
            key,
            fingerprint: encode(fingerprint),
        })
    }
}
pub fn peer_pin(cert: &CertificateDer) -> Result<[u8; 32]> {
    let (_, parsed) = x509_parser::parse_x509_certificate(cert.as_ref())
        .map_err(|_| anyhow!("Invalid peer certificate"))?;
    Ok(hash(parsed.public_key().raw))
}
#[derive(Debug)]
struct Verifier(Option<[u8; 32]>);
impl ServerCertVerifier for Verifier {
    fn verify_server_cert(
        &self,
        end: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        let pin = peer_pin(end).map_err(|e| Error::General(e.to_string()))?;
        if self.0.is_some_and(|p| !bool::from(p.ct_eq(&pin))) {
            return Err(Error::General("pin_mismatch".into()));
        }
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        _: &[u8],
        _: &CertificateDer<'_>,
        _: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        Err(Error::General("TLS 1.3 required".into()))
    }
    fn verify_tls13_signature(
        &self,
        msg: &[u8],
        cert: &CertificateDer<'_>,
        sig: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        if sig.scheme != SignatureScheme::ED25519 {
            return Err(Error::General("Ed25519 required".into()));
        }
        rustls::crypto::verify_tls13_signature(
            msg,
            cert,
            sig,
            &default_provider().signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![SignatureScheme::ED25519]
    }
}
pub trait Carrier: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Carrier for T {}
pub type Stream = Box<dyn Carrier>;
pub async fn channel(
    io: Stream,
    id: &Identity,
    pin: Option<[u8; 32]>,
    alpn: &[u8],
) -> Result<TlsStream<Stream>> {
    let mut config = ClientConfig::builder_with_provider(default_provider().into())
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(Verifier(pin)))
        .with_client_auth_cert(vec![id.cert.clone()], id.key.clone_key().into())?;
    config.resumption = rustls::client::Resumption::disabled();
    config.enable_sni = false;
    config.alpn_protocols = vec![alpn.to_vec()];
    let tls = TlsConnector::from(Arc::new(config))
        .connect(ServerName::try_from("cadrega-connect")?, io)
        .await?;
    ensure!(
        tls.get_ref().1.alpn_protocol() == Some(alpn),
        "Connect ALPN mismatch"
    );
    Ok(tls)
}
