use cadrega_core_client::{Client, Endpoint, UploadCancel};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
fn receive(listener: &TcpListener, status: u16, result: &str) -> (String, Vec<u8>) {
    let (mut socket, _) = listener.accept().unwrap();
    let mut r = BufReader::new(&mut socket);
    let mut request = String::new();
    r.read_line(&mut request).unwrap();
    let mut size = 0;
    loop {
        let mut header = String::new();
        r.read_line(&mut header).unwrap();
        if header == "\r\n" {
            break;
        }
        if let Some(value) = header.to_lowercase().strip_prefix("content-length:") {
            size = value.trim().parse().unwrap();
        }
    }
    let mut body = vec![0; size];
    r.read_exact(&mut body).unwrap();
    write!(socket,"HTTP/1.1 {status} response\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{result}",result.len()).unwrap();
    (request, body)
}
#[test]
fn import_falls_back_to_streamed_bytes_and_inline_uses_its_own_route() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let core = Client::new(
        Endpoint::new(
            &format!("http://{}", listener.local_addr().unwrap()),
            "test",
        )
        .unwrap(),
    );
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("two words.txt");
    std::fs::write(&path, b"hello").unwrap();
    let server = std::thread::spawn(move || {
        let (import, data) = receive(&listener, 400, r#"{"error":"unavailable"}"#);
        assert!(import.starts_with("POST /attachments/import "));
        assert!(
            serde_json::from_slice::<serde_json::Value>(&data).unwrap()["path"]
                .as_str()
                .unwrap()
                .ends_with("two words.txt")
        );
        let (uploaded, data) = receive(
            &listener,
            200,
            r#"{"result":{"id":"a","name":"two words.txt","size":5,"type":"text/plain"}}"#,
        );
        assert!(uploaded.starts_with("POST /attachments?name=two%20words.txt "));
        assert_eq!(data, b"hello");
        let (inline, data) = receive(&listener, 200, r#"{"result":true}"#);
        assert!(inline.starts_with("PUT /attachments/a/inline "));
        assert_eq!(data, b"pixels");
    });
    let cancel = UploadCancel::default();
    let a = core
        .upload_file(&path, "text/plain", true, &cancel)
        .unwrap();
    core.upload_inline(&a.id, b"pixels", "image/png").unwrap();
    server.join().unwrap();
    cancel.cancel();
    assert!(matches!(
        core.upload_file(&path, "text/plain", false, &cancel),
        Err(cadrega_core_client::Error::Closed)
    ));
}

#[test]
fn cancel_during_transfer_stops_reading_the_source() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let core = Client::new(
        Endpoint::new(
            &format!("http://{}", listener.local_addr().unwrap()),
            "test",
        )
        .unwrap(),
    );
    let cancel = UploadCancel::default();
    let signal = cancel.clone();
    let server = std::thread::spawn(move || {
        let (socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(std::time::Duration::from_secs(5)))
            .unwrap();
        let mut r = BufReader::new(socket);
        loop {
            let mut header = String::new();
            assert_ne!(r.read_line(&mut header).unwrap(), 0);
            if header == "\r\n" {
                break;
            }
        }
        let mut one = [0];
        r.read_exact(&mut one).unwrap();
        signal.cancel();
        let mut count = 1;
        let mut block = [0; 65536];
        loop {
            match r.read(&mut block) {
                Ok(0) => break,
                Ok(n) => count += n,
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => break,
                Err(e) => panic!("{e}"),
            }
        }
        count
    });
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("large");
    const SIZE: u64 = 64 << 20;
    std::fs::File::create(&path).unwrap().set_len(SIZE).unwrap();
    assert!(
        core.upload_file(&path, "application/octet-stream", false, &cancel)
            .is_err()
    );
    assert!((server.join().unwrap() as u64) < SIZE);
}

#[test]
fn binary_routes_authenticate_and_decode_typed_voice_failures() {
    use cadrega_core_client::voice::{FailureKind, TranscribeRequest};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let client = Client::new(
        Endpoint::new(
            &format!("http://{}", listener.local_addr().unwrap()),
            "test",
        )
        .unwrap(),
    );
    let server = std::thread::spawn(move || {
        for (start, body, result, status, mime) in [
            ("GET /attachments/one ", "", "photo", 200, "image/webp"),
            (
                "POST /voice/transcribe?cwd=%2Fa%20b&accountId=acc&engine=codex ",
                "wav",
                r#"{"failure":"expired","engine":"codex","error":"expired"}"#,
                400,
                "application/json",
            ),
            (
                "POST /voice/clean ",
                r#"{"prepare":true}"#,
                r#"{"result":null}"#,
                200,
                "application/json",
            ),
            (
                "POST /voice/clean ",
                r#"{"text":"words"}"#,
                r#"{"result":{"raw":"words","text":"Words.","cleaned":true}}"#,
                200,
                "application/json",
            ),
        ] {
            let (mut socket, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(&mut socket);
            let mut head = String::new();
            while !head.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut head).unwrap() > 0);
            }
            assert!(head.starts_with(start), "{head}");
            assert!(
                head.to_lowercase()
                    .contains("authorization: bearer test\r\n")
            );
            let mut received = vec![0; body.len()];
            reader.read_exact(&mut received).unwrap();
            assert_eq!(received, body.as_bytes());
            write!(socket,"HTTP/1.1 {status} response\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{result}",result.len()).unwrap();
        }
    });
    assert_eq!(
        client.attachment_bytes("one").unwrap(),
        (b"photo".to_vec(), Some("image/webp".into()))
    );
    let err = client
        .dictation_transcribe(
            b"wav".to_vec(),
            TranscribeRequest {
                cwd: "/a b".into(),
                account_id: Some("acc".into()),
                engine: Some("codex".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert_eq!(err.kind, FailureKind::Expired);
    client.dictation_prepare().unwrap();
    assert_eq!(client.dictation_clean("words").unwrap().text, "Words.");
    server.join().unwrap();
}
#[test]
fn cancelling_clean_disconnects_waiting_core() {
    use cadrega_core_client::voice::{FailureKind, VoiceCancel};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let client = Client::new(
        Endpoint::new(
            &format!("http://{}", listener.local_addr().unwrap()),
            "test",
        )
        .unwrap(),
    );
    let cancel = VoiceCancel::default();
    let worker = cancel.clone();
    let job = std::thread::spawn(move || client.dictation_clean_with("word", &worker));
    let (mut socket, _) = listener.accept().unwrap();
    socket
        .set_read_timeout(Some(std::time::Duration::from_secs(3)))
        .unwrap();
    let mut reader = BufReader::new(&mut socket);
    let mut head = String::new();
    while !head.ends_with("\r\n\r\n") {
        assert!(reader.read_line(&mut head).unwrap() > 0);
    }
    cancel.cancel();
    let mut tail = vec![];
    reader.read_to_end(&mut tail).unwrap();
    assert_eq!(
        job.join().unwrap().unwrap_err().kind,
        FailureKind::Cancelled
    );
}

#[test]
fn voice_catalogs_and_settings_use_their_rpc_commands() {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let client =
        Client::new(Endpoint::new(&format!("http://{}", l.local_addr().unwrap()), "test").unwrap());
    let worker = std::thread::spawn(move || {
        for expected in ["dictation.engines", "voice.settings.get", "voice.engines"] {
            let (path, body) = receive(&l, 200, r#"{"result":{}}"#);
            assert!(path.starts_with("POST /rpc "));
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&body).unwrap()["method"],
                expected
            );
        }
    });
    futures::executor::block_on(client.dictation_engines()).unwrap();
    futures::executor::block_on(client.voice_settings_get()).unwrap();
    futures::executor::block_on(client.voice_engines()).unwrap();
    worker.join().unwrap();
}
