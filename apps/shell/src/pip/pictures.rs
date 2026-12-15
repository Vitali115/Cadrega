//! The cards' pictures (spec-pip-overlay.md §2.3): each card's latest JPEG as the helper sent it
//! (base64, tens of KB), numbered by `rev`; decoded to a texture only for the cards the deck shows,
//! off the window's thread (`Job::run`, on `cx.background_spawn`), the latest number winning. A
//! picture replaced or dropped goes to `retired`, which the window hands to `drop_image` at its next
//! frame (as overlay/mod.rs `Layer::retire_picture`): without it the GPU atlas grows four pictures a second.
use base64::Engine;
use gpui::RenderImage;
use std::collections::HashMap;
use std::sync::Arc;

/// What became of a picture the helper sent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Offer {
    /// A number the card had not had: kept, to be decoded when the deck shows the card.
    New,
    /// The number it already has (the helper said everything again): nothing changes.
    Same,
    /// A number older than the card's: a late picture, thrown away.
    Stale,
}

/// A card's picture: its latest JPEG and, when decoded, the texture of the number it was decoded from.
#[derive(Default)]
struct Picture {
    rev: u64,
    data: Option<Arc<str>>,
    image: Option<(u64, Arc<RenderImage>)>,
    /// The number being decoded now, or the one that could not be (`failed`): not asked again.
    decoding: Option<u64>,
    failed: Option<u64>,
}

/// A decoding to run off the window's thread: base64, then JPEG, then BGRA.
pub struct Job {
    pub id: String,
    pub rev: u64,
    data: Arc<str>,
}

impl Job {
    pub fn run(&self) -> Option<Arc<RenderImage>> {
        decode(&self.data)
    }
}

#[derive(Default)]
pub struct Pictures {
    pictures: HashMap<String, Picture>,
    retired: Vec<Arc<RenderImage>>,
}

impl Pictures {
    /// A card's marks came: its number is the card's from now on, whether the picture came with it
    /// (`data`) or not. Without a picture the last one stays. An older number than the card's never
    /// takes its place.
    pub fn offer(&mut self, id: &str, rev: u64, data: Option<&str>) -> Offer {
        let picture = self.pictures.entry(id.to_string()).or_default();
        let had = picture.data.is_some();
        if had && rev < picture.rev {
            return Offer::Stale;
        }
        let Some(data) = data.filter(|d| !d.is_empty()) else { return Offer::Same };
        if had && rev == picture.rev {
            return Offer::Same;
        }
        picture.rev = rev;
        picture.data = Some(Arc::from(data));
        picture.failed = None;
        Offer::New
    }

    /// The decodings the deck needs for the cards it shows: each one whose latest picture is not
    /// its texture yet, nor being decoded, nor known not to decode.
    pub fn jobs<'a>(&mut self, shown: impl IntoIterator<Item = &'a str>) -> Vec<Job> {
        let mut out = Vec::new();
        for id in shown {
            let Some(p) = self.pictures.get_mut(id) else { continue };
            let Some(data) = &p.data else { continue };
            if p.image.as_ref().is_some_and(|(rev, _)| *rev == p.rev) || p.decoding == Some(p.rev) || p.failed == Some(p.rev) {
                continue;
            }
            p.decoding = Some(p.rev);
            out.push(Job { id: id.to_string(), rev: p.rev, data: data.clone() });
        }
        out
    }

    /// A decoding came back. Taken only if it is the card's latest number: its texture replaces the
    /// one before, which is retired. Late (a newer picture came meanwhile) or for a card gone, it is
    /// thrown away unpainted. True when taken.
    pub fn decoded(&mut self, id: &str, rev: u64, image: Option<Arc<RenderImage>>) -> bool {
        let Some(p) = self.pictures.get_mut(id) else { return false };
        if p.decoding == Some(rev) {
            p.decoding = None;
        }
        if rev != p.rev {
            return false;
        }
        let Some(image) = image else {
            p.failed = Some(rev);
            return false;
        };
        if let Some((_, old)) = p.image.replace((rev, image)) {
            self.retired.push(old);
        }
        true
    }

    /// Only these cards keep their textures (those shown, those leaving): the others keep their JPEG,
    /// so a card coming into view has a picture at once while its new capture comes.
    pub fn keep_textures<'a>(&mut self, kept: impl IntoIterator<Item = &'a str>) {
        let kept: std::collections::HashSet<&str> = kept.into_iter().collect();
        for (id, p) in &mut self.pictures {
            if !kept.contains(id.as_str()) && let Some((_, old)) = p.image.take() {
                self.retired.push(old);
            }
        }
    }

    /// A card left: its picture goes, its texture retired.
    pub fn drop(&mut self, id: &str) {
        if let Some(Picture { image: Some((_, old)), .. }) = self.pictures.remove(id) {
            self.retired.push(old);
        }
    }

    /// Every picture goes (a new helper numbers its pictures from the start again).
    pub fn clear(&mut self) {
        let ids: Vec<String> = self.pictures.keys().cloned().collect();
        for id in ids {
            self.drop(&id);
        }
    }

    /// The textures to hand to `drop_image` at the window's next frame.
    pub fn take_retired(&mut self) -> Vec<Arc<RenderImage>> {
        std::mem::take(&mut self.retired)
    }

    pub fn image(&self, id: &str) -> Option<&Arc<RenderImage>> {
        self.pictures.get(id).and_then(|p| p.image.as_ref()).map(|(_, image)| image)
    }

    /// The number of the card's latest picture, if it has one.
    pub fn rev(&self, id: &str) -> Option<u64> {
        self.pictures.get(id).filter(|p| p.data.is_some()).map(|p| p.rev)
    }

    /// Textures alive now (shown or not yet retired).
    pub fn textures(&self) -> usize {
        self.pictures.values().filter(|p| p.image.is_some()).count()
    }
}

/// A card's picture as GPUI paints it: base64 JPEG to BGRA. None for what does not decode.
pub fn decode(data: &str) -> Option<Arc<RenderImage>> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).ok()?;
    let picture = image::load_from_memory_with_format(&bytes, image::ImageFormat::Jpeg).ok()?;
    let mut pixels = picture.into_rgba8();
    // GPUI's textures are BGRA.
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
    }
    Some(Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(pixels)])))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A real JPEG of `w`×`h` in one colour, as base64.
    pub(crate) fn jpeg(w: u32, h: u32, rgb: [u8; 3]) -> String {
        let image = image::RgbImage::from_pixel(w, h, image::Rgb(rgb));
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 80).encode_image(&image).unwrap();
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    fn decode_all(p: &mut Pictures, shown: &[&str]) -> usize {
        let jobs = p.jobs(shown.iter().copied());
        let n = jobs.len();
        for job in jobs {
            let image = job.run();
            p.decoded(&job.id, job.rev, image);
        }
        n
    }

    #[test]
    fn decodes_a_jpeg_to_bgra_at_its_size() {
        let image = decode(&jpeg(16, 8, [250, 10, 10])).expect("a JPEG");
        let size = image.size(0);
        assert_eq!((size.width.0, size.height.0), (16, 8));
        // Red as GPUI reads it: blue first.
        let px = &image.as_bytes(0).unwrap()[..4];
        assert!(px[2] > 200 && px[0] < 60, "{px:?}");
        assert!(decode("not base64!").is_none());
        assert!(decode(&base64::engine::general_purpose::STANDARD.encode(b"not a jpeg")).is_none());
    }

    #[test]
    fn a_card_without_its_picture_keeps_the_one_before() {
        let mut p = Pictures::default();
        assert_eq!(p.offer("a", 1, Some(&jpeg(8, 8, [0, 0, 0]))), Offer::New);
        assert_eq!(decode_all(&mut p, &["a"]), 1);
        let first = p.image("a").cloned().unwrap();
        // The marks change (held, pinned): the same number, no picture.
        assert_eq!(p.offer("a", 1, None), Offer::Same);
        assert!(Arc::ptr_eq(p.image("a").unwrap(), &first));
        assert_eq!(decode_all(&mut p, &["a"]), 0, "nothing to decode again");
        // The helper said everything again: the same picture, nothing changes.
        assert_eq!(p.offer("a", 1, Some(&jpeg(8, 8, [0, 0, 0]))), Offer::Same);
        assert!(p.take_retired().is_empty());
    }

    #[test]
    fn an_old_number_after_a_new_one_is_thrown_away() {
        let mut p = Pictures::default();
        p.offer("a", 5, Some(&jpeg(8, 8, [10, 10, 10])));
        assert_eq!(p.offer("a", 4, Some(&jpeg(8, 8, [200, 200, 200]))), Offer::Stale);
        assert_eq!(p.offer("a", 4, None), Offer::Stale);
        assert_eq!(p.rev("a"), Some(5));
        // A decoding of an older number that comes back late is not taken either.
        let jobs = p.jobs(["a"]);
        assert_eq!(jobs.len(), 1);
        p.offer("a", 6, Some(&jpeg(8, 8, [30, 30, 30])));
        let late = jobs[0].run();
        assert!(!p.decoded("a", 5, late), "a decoding of a number replaced meanwhile");
        assert!(p.image("a").is_none());
        assert_eq!(decode_all(&mut p, &["a"]), 1);
        assert!(p.image("a").is_some());
    }

    #[test]
    fn a_replaced_or_dropped_texture_is_retired_once() {
        let mut p = Pictures::default();
        p.offer("a", 1, Some(&jpeg(8, 8, [1, 1, 1])));
        decode_all(&mut p, &["a"]);
        let first = p.image("a").cloned().unwrap();
        p.offer("a", 2, Some(&jpeg(8, 8, [2, 2, 2])));
        decode_all(&mut p, &["a"]);
        let retired = p.take_retired();
        assert_eq!(retired.len(), 1);
        assert!(Arc::ptr_eq(&retired[0], &first));
        assert!(p.take_retired().is_empty(), "handed once");
        p.drop("a");
        assert_eq!(p.take_retired().len(), 1);
        assert_eq!((p.textures(), p.rev("a")), (0, None));
        // A decoding for a card gone is thrown away.
        assert!(!p.decoded("a", 2, decode(&jpeg(8, 8, [2, 2, 2]))));
    }

    #[test]
    fn only_the_cards_shown_are_decoded_and_keep_textures() {
        let mut p = Pictures::default();
        for (i, id) in ["a", "b", "c"].iter().enumerate() {
            p.offer(id, i as u64 + 1, Some(&jpeg(8, 8, [i as u8 * 50; 3])));
        }
        assert_eq!(decode_all(&mut p, &["a", "b"]), 2);
        assert_eq!(p.textures(), 2);
        p.keep_textures(["b"]);
        assert_eq!((p.textures(), p.take_retired().len()), (1, 1));
        // `a` keeps its JPEG: shown again, it decodes at once, without a new capture.
        assert_eq!(decode_all(&mut p, &["a"]), 1);
        assert_eq!(p.textures(), 2);
        // A picture that does not decode is not asked again until another comes.
        p.offer("c", 9, Some("bm90IGEganBlZw=="));
        assert_eq!(decode_all(&mut p, &["c"]), 1);
        assert_eq!(decode_all(&mut p, &["c"]), 0);
        p.offer("c", 10, Some(&jpeg(8, 8, [9, 9, 9])));
        assert_eq!(decode_all(&mut p, &["c"]), 1);
    }

    /// 200 pictures in a row for five cards: the textures alive never pass the cards shown, and every
    /// one replaced is retired.
    #[test]
    fn two_hundred_pictures_keep_the_textures_to_the_cards_shown() {
        let mut p = Pictures::default();
        let ids = ["a", "b", "c", "d", "e"];
        let mut retired = 0;
        for n in 0..200u64 {
            let id = ids[n as usize % 5];
            p.offer(id, n + 1, Some(&jpeg(8, 8, [(n % 255) as u8; 3])));
            decode_all(&mut p, &ids);
            assert!(p.textures() <= ids.len());
            retired += p.take_retired().len();
        }
        assert_eq!(retired, 200 - 5);
        p.clear();
        assert_eq!((p.textures(), p.take_retired().len()), (0, 5));
    }
}
