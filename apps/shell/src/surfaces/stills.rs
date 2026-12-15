//! A surface's last picture. Recently captured thumbnails are ready for the first
//! placement. The full picture, or an older one from disk, wakes that placement when decoded.
use crate::shot::{self, Image};
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use std::{collections::VecDeque, path::Path};

/// Twelve 256-pixel thumbnails occupy at most 3 MiB of decoded pixels. Other pages keep
/// their PNG in the run's folder until a placement actually needs it.
const THUMBNAILS: usize = 12;
const PIXELS: usize = 256;

pub struct Decoded {
    pub id: String,
    pub ticket: u64,
    pub image: Image,
}

struct Thumbnail {
    id: String,
    ticket: u64,
    image: Option<Image>,
}

#[derive(Default)]
pub(super) struct Pictures {
    send: Option<UnboundedSender<Decoded>>,
    ticket: u64,
    recent: VecDeque<Thumbnail>,
}

impl Pictures {
    pub fn listen(&mut self) -> UnboundedReceiver<Decoded> {
        let (send, receive) = unbounded();
        self.send = Some(send);
        receive
    }

    pub fn read(&mut self, id: &str, path: &Path, pixels: usize) -> Option<u64> {
        let send = self.send.clone()?;
        self.ticket += 1;
        let ticket = self.ticket;
        let (id, path) = (id.to_string(), path.to_string_lossy().into_owned());
        std::thread::spawn(move || {
            if let Some(image) = shot::decode(&path, pixels) {
                let _ = send.unbounded_send(Decoded { id, ticket, image: Image(image) });
            }
        });
        Some(ticket)
    }

    pub fn capture(&mut self, id: &str, path: &Path) {
        let Some(ticket) = self.read(id, path, PIXELS) else { return };
        self.recent.retain(|t| t.id != id);
        self.recent.push_front(Thumbnail { id: id.to_string(), ticket, image: None });
        self.recent.truncate(THUMBNAILS);
    }

    pub fn store(&mut self, decoded: Decoded) -> Option<&Image> {
        let thumbnail = self.recent.iter_mut().find(|t| t.ticket == decoded.ticket && t.id == decoded.id)?;
        thumbnail.image = Some(decoded.image);
        thumbnail.image.as_ref()
    }

    pub fn thumbnail(&self, id: &str) -> Option<&Image> {
        self.recent.iter().find(|t| t.id == id)?.image.as_ref()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt;

    #[test]
    fn only_the_latest_capture_can_stand_in_and_older_pages_decode_on_placement() {
        let dir = std::env::temp_dir().join(format!("surface-still-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("photo.png");
        let image = Image(shot::rgba_image(&[0u8; 16], 2, 2).unwrap());
        assert!(shot::save(image.0, path.to_str().unwrap()));
        let mut pictures = Pictures::default();
        let mut receive = pictures.listen();
        pictures.capture("old", &path);
        let old = futures::executor::block_on(receive.next()).unwrap();
        pictures.capture("old", &path);
        assert!(pictures.store(old).is_none(), "a replaced capture cannot overwrite the newer one");
        assert!(pictures.store(futures::executor::block_on(receive.next()).unwrap()).is_some());
        assert!(pictures.thumbnail("old").is_some(), "available synchronously for the first placement");
        for i in 0..THUMBNAILS {
            pictures.capture(&i.to_string(), &path);
            pictures.store(futures::executor::block_on(receive.next()).unwrap());
        }
        assert_eq!(pictures.recent.len(), THUMBNAILS);
        assert!(pictures.thumbnail("old").is_none());
        let request = pictures.read("old", &path, 2).unwrap();
        let decoded = futures::executor::block_on(receive.next()).unwrap();
        assert_eq!((decoded.id.as_str(), decoded.ticket), ("old", request));
        assert_eq!(shot::image_size(decoded.image.0), (2,2));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
