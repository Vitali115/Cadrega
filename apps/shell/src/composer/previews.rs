//! The strip's pictures (Attachments.tsx `.attachment-preview img`): an image attached to the
//! draft drawn as itself. Read off the frame, never on it: from the file the person chose while
//! it uploads (so the picture is there before its upload ends), from its Computer's core once
//! it is an attachment with no file read here (a restored draft, a note taken back, a
//! queued message being edited, another Computer's chat). Each is kept no larger than its tile
//! shows it at twice its pixels, in GPUI's BGRA, and drawn cut to the tile's proportions about
//! its centre (`object-fit: cover`). GPUI keeps a picture's texture until told: what leaves the
//! draft is handed to `take_dropped`, which the view gives to `App::drop_image` in its window.
//!
//! The Notes' thumbnails (stash.css `.stash-tile`) are read the same way and kept apart
//! (`Thumbs`): each image a note holds as one square, shared by its row's 22 px tile and the
//! hover card's 115 px one, and let go when the Notes close.
use super::attach::{AttachmentState, DraftAttachment};
use cadrega_core_client::composer::Attachment;
use gpui::RenderImage;
use std::{cell::RefCell, collections::HashMap, path::PathBuf, rc::Rc, sync::Arc};

/// The strip's tile (`.attachment-preview`: 144 × 82), and the narrow column's (124 × 72).
pub const TILE: (f32, f32) = (144., 82.);
pub const SMALL_TILE: (f32, f32) = (124., 72.);
/// The tile is kept at twice its points: sharp on a Retina screen.
const SCALE: f32 = 2.;
/// No file larger is read for a tile (the timeline's own bound for a picture).
pub const MAX_BYTES: u64 = 64 << 20;
/// A note's large tile (`.stash-tile--large`: 115 × 115), and the square kept for it at twice
/// its points: the row's 22 px tile draws the same picture.
pub const THUMB_TILE: f32 = 115.;
pub const THUMB_SIDE: u32 = (THUMB_TILE * SCALE) as u32;
/// How many thumbnails are read at once: the Notes open at once, their pictures follow.
pub const THUMBS_AT_ONCE: usize = 4;

/// Whose picture: the file chosen on this Mac, by its fingerprint, or a stored attachment.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum PreviewKey {
    Local(String),
    Stored(String),
    /// A stored attachment as a note's square thumbnail (`Thumbs`).
    Thumb(String),
}

/// Where its bytes are read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PreviewSource {
    File(PathBuf),
    Stored(String),
}

#[derive(Clone)]
pub enum Preview {
    Loading,
    Ready(Arc<RenderImage>),
    /// Read, and not a picture this build draws: the tile keeps its icon.
    Failed,
}

/// What one read gave.
pub enum Read {
    Picture(Arc<RenderImage>),
    /// The bytes are there and are no picture the decoders know.
    Undecodable,
    /// The bytes could not be read (the file gone, the core unreachable): another source may.
    Missing,
}

impl Read {
    /// A file's or an answer's bytes as a tile.
    pub fn of(bytes: std::io::Result<Vec<u8>>) -> Read {
        match bytes {
            Ok(bytes) => decode(&bytes).map_or(Read::Undecodable, Read::Picture),
            Err(_) => Read::Missing,
        }
    }

    /// The bytes as what `key` draws: a note's thumbnail is a square, the strip's a tile.
    pub fn for_key(key: &PreviewKey, bytes: std::io::Result<Vec<u8>>) -> Read {
        match (key, bytes) {
            (PreviewKey::Thumb(_), Ok(bytes)) => decode_square(&bytes, THUMB_SIDE).map_or(Read::Undecodable, Read::Picture),
            (_, bytes) => Read::of(bytes),
        }
    }
}

/// A picture as the decoders give it, turned as its EXIF says (a page's `<img>` does).
fn upright(bytes: &[u8]) -> Option<image::DynamicImage> {
    use image::ImageDecoder;
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok()?;
    let mut decoder = reader.into_decoder().ok()?;
    let orientation = decoder.orientation().ok();
    let mut picture = image::DynamicImage::from_decoder(decoder).ok()?;
    if let Some(orientation) = orientation {
        picture.apply_orientation(orientation);
    }
    Some(picture)
}

/// RGBA pixels as GPUI draws them: BGRA.
fn bgra(mut pixels: image::RgbaImage) -> Arc<RenderImage> {
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(pixels)]))
}

/// A picture as a tile, off the frame: decoded (a GIF's first frame), turned as its EXIF says
/// (a page's `<img>` does), cut to the tiles' proportions about its centre, shrunk to cover the
/// tile at twice its pixels, in BGRA. A 3456 × 2234 screenshot becomes 288 × 167 pixels: 190 KB
/// kept where the picture would hold 31 MB.
pub fn decode(bytes: &[u8]) -> Option<Arc<RenderImage>> {
    let picture = upright(bytes)?;
    let (w, h) = (picture.width().max(1) as f32, picture.height().max(1) as f32);
    // Between the two tiles' proportions nothing is cut here: `cut` trims to the one drawn.
    let (wide, tall) = (TILE.0 / TILE.1, SMALL_TILE.0 / SMALL_TILE.1);
    let (cw, ch) = if w / h > wide { ((h * wide).round().max(1.), h) } else if w / h < tall { (w, (w / tall).round().max(1.)) } else { (w, h) };
    let picture = picture.crop_imm(((w - cw) / 2.).floor() as u32, ((h - ch) / 2.).floor() as u32, cw as u32, ch as u32);
    let k = (TILE.0 * SCALE / cw).max(TILE.1 * SCALE / ch).min(1.);
    Some(bgra(if k < 1. { picture.thumbnail_exact(((cw * k).round() as u32).max(1), ((ch * k).round() as u32).max(1)).into_rgba8() } else { picture.into_rgba8() }))
}

/// A picture as a square of at most `side` pixels (`object-fit: cover` in a square tile): cut
/// about its centre to its shorter side, shrunk to `side`, never enlarged, in BGRA. At 230 a
/// note's thumbnail is sharp in the hover card's 115 px tile on a Retina screen and holds 212 KB.
pub fn decode_square(bytes: &[u8], side: u32) -> Option<Arc<RenderImage>> {
    let picture = upright(bytes)?;
    let (w, h) = (picture.width().max(1), picture.height().max(1));
    let edge = w.min(h);
    let square = picture.crop_imm((w - edge) / 2, (h - edge) / 2, edge, edge);
    let side = side.max(1);
    Some(bgra(if edge > side { square.thumbnail_exact(side, side).into_rgba8() } else { square.into_rgba8() }))
}

/// `image` cut to `w : h` about its centre (`object-fit: cover`); None when it is that shape
/// already (a pixel either way is the scaling's).
pub fn cut(image: &RenderImage, w: f32, h: f32) -> Option<Arc<RenderImage>> {
    let size = image.size(0);
    let (iw, ih) = (size.width.0.max(1) as f32, size.height.0.max(1) as f32);
    let target = w / h.max(0.01);
    let (cw, ch) = if iw / ih > target { ((ih * target).round().max(1.), ih) } else { (iw, (iw / target).round().max(1.)) };
    if cw >= iw && ch >= ih {
        return None;
    }
    let bytes = image.as_bytes(0)?;
    let (x0, y0) = (((iw - cw) / 2.).floor() as usize, ((ih - ch) / 2.).floor() as usize);
    let (cw, ch, stride) = (cw as usize, ch as usize, iw as usize * 4);
    let mut data = Vec::with_capacity(cw * ch * 4);
    for row in y0..y0 + ch {
        let start = row * stride + x0 * 4;
        data.extend_from_slice(bytes.get(start..start + cw * 4)?);
    }
    let buffer = image::ImageBuffer::from_raw(cw as u32, ch as u32, data)?;
    Some(Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(buffer)])))
}

/// One composer's pictures: what each image of its draft draws, and what it let go.
#[derive(Default)]
pub struct Previews {
    entries: HashMap<PreviewKey, Preview>,
    /// A picture cut to the tile it was last drawn in, by the cut's pixels.
    cuts: HashMap<PreviewKey, ((u32, u32), Arc<RenderImage>)>,
    dropped: Vec<Arc<RenderImage>>,
}

impl Previews {
    /// The entry a file draws: its own file's while that was read here (uploading, and after,
    /// so the tile never blinks when the upload ends), else its stored attachment's.
    pub fn key_of(&self, file: &DraftAttachment) -> Option<PreviewKey> {
        let local = PreviewKey::Local(file.fingerprint.clone());
        match &file.state {
            AttachmentState::Removed => None,
            AttachmentState::Ready(a) if !self.entries.contains_key(&local) => Some(PreviewKey::Stored(a.id.clone())),
            _ => Some(local),
        }
    }

    pub fn state(&self, file: &DraftAttachment) -> Option<&Preview> {
        self.entries.get(&self.key_of(file)?)
    }

    /// A read began: the tile shows its icon until it ends.
    pub fn begin(&mut self, key: PreviewKey) {
        self.entries.entry(key).or_insert(Preview::Loading);
    }

    /// A read ended. Only for an entry still waited for (its file may have left meanwhile):
    /// whether the strip changed. A picture nobody waits for goes to `dropped` untouched by GPUI.
    pub fn finish(&mut self, key: PreviewKey, read: Read) -> bool {
        if !matches!(self.entries.get(&key), Some(Preview::Loading)) {
            return false;
        }
        match read {
            Read::Picture(image) => self.entries.insert(key, Preview::Ready(image)),
            Read::Undecodable => self.entries.insert(key, Preview::Failed),
            // The file here was not read: no entry, so its stored attachment is asked once it
            // is one. A stored attachment not read is not asked again: its icon stays.
            Read::Missing if matches!(key, PreviewKey::Local(_)) => self.entries.remove(&key),
            Read::Missing => self.entries.insert(key, Preview::Failed),
        };
        true
    }

    /// The stored attachments to read now: images of the draft with nothing read for them yet.
    /// Each is marked as being read; one past `MAX_BYTES` keeps its icon.
    pub fn wanted(&mut self, files: &[DraftAttachment]) -> Vec<(PreviewKey, PreviewSource)> {
        let mut out = Vec::new();
        for file in files.iter().filter(|f| f.image()) {
            let AttachmentState::Ready(a) = &file.state else { continue };
            let Some(key @ PreviewKey::Stored(_)) = self.key_of(file) else { continue };
            if self.entries.contains_key(&key) {
                continue;
            }
            if a.size > MAX_BYTES {
                self.entries.insert(key, Preview::Failed);
                continue;
            }
            self.entries.insert(key.clone(), Preview::Loading);
            out.push((key, PreviewSource::Stored(a.id.clone())));
        }
        out
    }

    /// The draft changed: what none of its files draws any more is let go, its texture too.
    pub fn retain(&mut self, files: &[DraftAttachment]) {
        let kept: std::collections::HashSet<PreviewKey> = files.iter().filter_map(|f| self.key_of(f)).collect();
        let gone: Vec<PreviewKey> = self.entries.keys().filter(|k| !kept.contains(k)).cloned().collect();
        for key in gone {
            if let Some(Preview::Ready(image)) = self.entries.remove(&key) {
                self.dropped.push(image);
            }
            if let Some((_, cut)) = self.cuts.remove(&key) {
                self.dropped.push(cut);
            }
        }
    }

    /// The picture a file's tile of `w × h` draws, cut to it; None while it is read or when it
    /// is no picture (the tile's icon).
    pub fn tile(&mut self, file: &DraftAttachment, w: f32, h: f32) -> Option<Arc<RenderImage>> {
        let key = self.key_of(file)?;
        let Some(Preview::Ready(image)) = self.entries.get(&key) else { return None };
        let size = image.size(0);
        let (iw, ih) = (size.width.0.max(1) as f32, size.height.0.max(1) as f32);
        let target = w / h.max(0.01);
        let wanted = if iw / ih > target { ((ih * target).round().max(1.) as u32, ih as u32) } else { (iw as u32, (iw / target).round().max(1.) as u32) };
        if let Some((made, cut)) = self.cuts.get(&key)
            && *made == wanted
        {
            return Some(cut.clone());
        }
        let Some(made) = cut(image, w, h) else { return Some(image.clone()) };
        if let Some((_, old)) = self.cuts.insert(key, (wanted, made.clone())) {
            self.dropped.push(old);
        }
        Some(made)
    }

    /// The pictures let go since last asked, for their textures to be freed in the window.
    pub fn take_dropped(&mut self) -> Vec<Arc<RenderImage>> {
        std::mem::take(&mut self.dropped)
    }

    /// The composer leaves: everything it drew is let go.
    pub fn clear(&mut self) {
        for (_, entry) in self.entries.drain() {
            if let Preview::Ready(image) = entry {
                self.dropped.push(image);
            }
        }
        self.dropped.extend(self.cuts.drain().map(|(_, (_, cut))| cut));
    }

    #[cfg(test)]
    pub(crate) fn give_back(&mut self, dropped: Vec<Arc<RenderImage>>) {
        self.dropped.extend(dropped);
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// The Notes' thumbnails, by attachment: what each image a note holds draws, and what was let
/// go. One for a composer, shared with the Notes' list and its hover card, which only read it.
#[derive(Default)]
pub struct Thumbs {
    entries: HashMap<String, Preview>,
    dropped: Vec<Arc<RenderImage>>,
}

/// The thumbnails as the composer, the Notes' list and the hover card hold them.
pub type SharedThumbs = Rc<RefCell<Thumbs>>;

impl Thumbs {
    pub fn state(&self, id: &str) -> Option<&Preview> {
        self.entries.get(id)
    }

    /// The square an attachment's tile draws; None while it is read or when it is no picture.
    pub fn picture(&self, id: &str) -> Option<Arc<RenderImage>> {
        match self.entries.get(id) {
            Some(Preview::Ready(image)) => Some(image.clone()),
            _ => None,
        }
    }

    /// How many are being read now.
    pub fn reading(&self) -> usize {
        self.entries.values().filter(|e| matches!(e, Preview::Loading)).count()
    }

    /// Of `files`, in their order, those to read now: images with nothing read yet, no more
    /// than keeps `THUMBS_AT_ONCE` under way. Each is marked as being read; one past
    /// `MAX_BYTES` keeps its icon. The bool: whether more of them still wait their turn.
    pub fn wanted<'a>(&mut self, files: impl IntoIterator<Item = &'a Attachment>) -> (Vec<(PreviewKey, PreviewSource)>, bool) {
        let mut room = THUMBS_AT_ONCE.saturating_sub(self.reading());
        let mut out = Vec::new();
        let mut more = false;
        for file in files {
            if self.entries.contains_key(&file.id) {
                continue;
            }
            if file.size > MAX_BYTES {
                self.entries.insert(file.id.clone(), Preview::Failed);
                continue;
            }
            if room == 0 {
                more = true;
                break;
            }
            room -= 1;
            self.entries.insert(file.id.clone(), Preview::Loading);
            out.push((PreviewKey::Thumb(file.id.clone()), PreviewSource::Stored(file.id.clone())));
        }
        (out, more)
    }

    /// A read ended. Only for one still waited for (the Notes may have closed meanwhile):
    /// whether a tile changed. A picture nobody waits for is dropped untouched by GPUI.
    pub fn finish(&mut self, id: &str, read: Read) -> bool {
        if !matches!(self.entries.get(id), Some(Preview::Loading)) {
            return false;
        }
        self.entries.insert(
            id.to_string(),
            match read {
                Read::Picture(image) => Preview::Ready(image),
                Read::Undecodable | Read::Missing => Preview::Failed,
            },
        );
        true
    }

    /// The notes changed: the thumbnails of attachments none of them holds any more are let go.
    pub fn retain(&mut self, kept: &std::collections::HashSet<&str>) {
        let gone: Vec<String> = self.entries.keys().filter(|id| !kept.contains(id.as_str())).cloned().collect();
        for id in gone {
            if let Some(Preview::Ready(image)) = self.entries.remove(&id) {
                self.dropped.push(image);
            }
        }
    }

    /// The Notes close: everything they drew is let go.
    pub fn clear(&mut self) {
        for (_, entry) in self.entries.drain() {
            if let Preview::Ready(image) = entry {
                self.dropped.push(image);
            }
        }
    }

    /// The thumbnails let go since last asked, for their textures to be freed in the window.
    pub fn take_dropped(&mut self) -> Vec<Arc<RenderImage>> {
        std::mem::take(&mut self.dropped)
    }

    #[cfg(test)]
    pub(crate) fn give_back(&mut self, dropped: Vec<Arc<RenderImage>>) {
        self.dropped.extend(dropped);
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// A PNG of `w × h` for the checks: red on its left half, blue on its right.
#[cfg(test)]
pub(crate) fn png(w: u32, h: u32) -> Vec<u8> {
    let picture = image::RgbaImage::from_fn(w, h, |x, _| if x < w / 2 { image::Rgba([255, 0, 0, 255]) } else { image::Rgba([0, 0, 255, 255]) });
    let mut out = std::io::Cursor::new(Vec::new());
    picture.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

#[cfg(test)]
mod tests {
    use super::*;

    use super::png;

    fn file(fingerprint: &str, state: AttachmentState) -> DraftAttachment {
        DraftAttachment { token: 1, fingerprint: fingerprint.into(), name: "shot.png".into(), mime: "image/png".into(), size: 10, state }
    }

    fn stored(id: &str, size: u64) -> AttachmentState {
        AttachmentState::Ready(Attachment { id: id.into(), name: "shot.png".into(), size, mime: "image/png".into() })
    }

    fn size(image: &RenderImage) -> (i32, i32) {
        let s = image.size(0);
        (s.width.0, s.height.0)
    }

    #[test]
    fn a_picture_is_kept_at_the_tiles_pixels_in_bgra_cut_about_its_centre() {
        // A screenshot far larger than the tile: shrunk to cover it at twice its pixels.
        let big = decode(&png(3456, 2234)).expect("a PNG decodes");
        let (w, h) = size(&big);
        assert!(w >= 288 && h >= 164, "{w} × {h} covers the tile at 2×");
        assert!(w <= 290 && h <= 190, "{w} × {h} is no larger than the tile needs");
        // Red is (255, 0, 0, 255) in RGBA: its first byte in BGRA is blue's, 0.
        let bytes = big.as_bytes(0).unwrap();
        assert_eq!(&bytes[..4], &[0, 0, 255, 255], "the left half is red, stored BGRA");
        let last = bytes.len() - 4;
        assert_eq!(&bytes[last..], &[255, 0, 0, 255], "the right half is blue, stored BGRA");
        // A picture smaller than the tile is never enlarged: only cut to the tiles' shape.
        assert_eq!(size(&decode(&png(40, 30)).unwrap()), (40, 23));
        assert_eq!(size(&decode(&png(70, 40)).unwrap()), (70, 40), "between the two tiles' shapes nothing is cut");
        // A panorama keeps only what the widest tile shows; a tall page only its middle.
        let (w, h) = size(&decode(&png(4000, 200)).unwrap());
        assert!((w as f32 / h as f32 - TILE.0 / TILE.1).abs() < 0.02, "{w} × {h}");
        let (w, h) = size(&decode(&png(300, 6000)).unwrap());
        assert!((w as f32 / h as f32 - SMALL_TILE.0 / SMALL_TILE.1).abs() < 0.02, "{w} × {h}");
        assert!(decode(b"not a picture").is_none());
        assert!(matches!(Read::of(Ok(b"junk".to_vec())), Read::Undecodable));
        assert!(matches!(Read::of(Err(std::io::Error::other("gone"))), Read::Missing));
    }

    #[test]
    fn the_cut_covers_the_tile_it_is_drawn_in() {
        // A square is kept as the narrow tile's shape (200 × 116); each tile's inside trims it.
        let square = decode(&png(200, 200)).unwrap();
        let (w, h) = size(&square);
        assert_eq!((w, h), (200, 116));
        for (tw, th) in [(SMALL_TILE.0 - 2., SMALL_TILE.1 - 2.), (TILE.0 - 2., TILE.1 - 2.)] {
            let trimmed = cut(&square, tw, th).expect("the frame's inside is a little wider");
            let (cw, ch) = size(&trimmed);
            assert!(cw == w && ch < h, "{cw} × {ch} of {w} × {h}");
            assert!((cw as f32 / ch as f32 - tw / th).abs() < 0.02);
            // The same shape: nothing to cut, the picture itself is drawn.
            assert!(cut(&trimmed, tw, th).is_none());
        }
        // A panorama kept as the wide tile's shape loses its sides in the narrow one.
        let wide = decode(&png(4000, 200)).unwrap();
        let (cw, ch) = size(&cut(&wide, 122., 70.).unwrap());
        assert!(cw < size(&wide).0 && ch == size(&wide).1);
    }

    #[test]
    fn a_file_draws_its_own_picture_while_it_uploads_and_after_and_lets_go_when_it_leaves() {
        let mut p = Previews::default();
        let uploading = file("fp", AttachmentState::Uploading);
        assert!(p.state(&uploading).is_none());
        p.begin(PreviewKey::Local("fp".into()));
        assert!(matches!(p.state(&uploading), Some(Preview::Loading)));
        assert!(p.tile(&uploading, 142., 80.).is_none(), "its icon while it is read");
        let picture = decode(&png(600, 400)).unwrap();
        assert!(p.finish(PreviewKey::Local("fp".into()), Read::Picture(picture.clone())));
        let shown = p.tile(&uploading, 142., 80.).expect("the picture while it uploads");
        // Uploaded: the same entry, the same cut, and nothing asked of the core.
        let ready = file("fp", stored("att-1", 10));
        assert_eq!(p.key_of(&ready), Some(PreviewKey::Local("fp".into())));
        assert!(p.wanted(std::slice::from_ref(&ready)).is_empty());
        assert!(Arc::ptr_eq(&p.tile(&ready, 142., 80.).unwrap(), &shown), "one cut per tile size");
        // The narrow column's tile: a new cut, the old one let go.
        let narrow = p.tile(&ready, 122., 70.).unwrap();
        assert!(!Arc::ptr_eq(&narrow, &shown));
        assert!(p.take_dropped().iter().any(|d| Arc::ptr_eq(d, &shown)));
        // The file leaves the draft: its picture and its cut are let go, once.
        p.retain(&[]);
        let dropped = p.take_dropped();
        assert!(dropped.iter().any(|d| Arc::ptr_eq(d, &picture)) && dropped.iter().any(|d| Arc::ptr_eq(d, &narrow)));
        assert!(p.is_empty() && p.take_dropped().is_empty());
        // A read that ends after its file left changes nothing and keeps nothing.
        assert!(!p.finish(PreviewKey::Local("fp".into()), Read::Picture(picture)));
        assert!(p.is_empty());
    }

    #[test]
    fn a_stored_attachment_is_asked_once_and_a_failure_keeps_the_icon() {
        let mut p = Previews::default();
        let restored = file("att-1", stored("att-1", 10));
        let wanted = p.wanted(std::slice::from_ref(&restored));
        assert_eq!(wanted, vec![(PreviewKey::Stored("att-1".into()), PreviewSource::Stored("att-1".into()))]);
        assert!(p.wanted(std::slice::from_ref(&restored)).is_empty(), "asked once");
        assert!(p.finish(PreviewKey::Stored("att-1".into()), Read::Undecodable));
        assert!(matches!(p.state(&restored), Some(Preview::Failed)));
        assert!(p.tile(&restored, 142., 80.).is_none());
        assert!(p.wanted(std::slice::from_ref(&restored)).is_empty(), "a picture that does not decode is not read again");
        // A file whose own read could not open it asks the core once it is stored.
        let mut p = Previews::default();
        p.begin(PreviewKey::Local("fp".into()));
        assert!(p.finish(PreviewKey::Local("fp".into()), Read::Missing));
        let ready = file("fp", stored("att-2", 10));
        assert_eq!(p.wanted(std::slice::from_ref(&ready)).len(), 1);
        // A file that is no picture this build decodes keeps its icon and asks nothing more.
        let mut p = Previews::default();
        p.begin(PreviewKey::Local("heic".into()));
        p.finish(PreviewKey::Local("heic".into()), Read::Undecodable);
        assert!(p.wanted(&[file("heic", stored("att-3", 10))]).is_empty());
        // Too large for a tile: never read.
        let mut p = Previews::default();
        let huge = file("att-4", stored("att-4", MAX_BYTES + 1));
        assert!(p.wanted(std::slice::from_ref(&huge)).is_empty());
        assert!(matches!(p.state(&huge), Some(Preview::Failed)));
        // A file that is not an image, or removed, has no picture.
        let mut text = file("t", stored("att-5", 10));
        text.mime = "text/plain".into();
        if let AttachmentState::Ready(a) = &mut text.state {
            a.mime = "text/plain".into();
        }
        assert!(p.wanted(&[text, file("gone", AttachmentState::Removed)]).is_empty());
    }

    #[test]
    fn a_notes_thumbnail_is_a_square_cut_about_its_centre_never_enlarged() {
        // A screenshot: its middle square, shrunk to the hover card's tile at twice its pixels.
        let big = decode_square(&png(3456, 2234), THUMB_SIDE).expect("a PNG decodes");
        assert_eq!(size(&big), (230, 230));
        // Its left half is red and its right half blue still: the cut is about the centre.
        let bytes = big.as_bytes(0).unwrap();
        assert_eq!(&bytes[..4], &[0, 0, 255, 255], "red, stored BGRA");
        assert_eq!(&bytes[bytes.len() - 4..], &[255, 0, 0, 255], "blue, stored BGRA");
        // A tall page and a panorama are squares too; a small picture keeps its own pixels.
        assert_eq!(size(&decode_square(&png(300, 6000), THUMB_SIDE).unwrap()), (230, 230));
        assert_eq!(size(&decode_square(&png(4000, 200), THUMB_SIDE).unwrap()), (200, 200));
        assert_eq!(size(&decode_square(&png(40, 30), THUMB_SIDE).unwrap()), (30, 30));
        assert!(decode_square(b"not a picture", THUMB_SIDE).is_none());
        // The key says which shape a read gives.
        assert!(matches!(Read::for_key(&PreviewKey::Thumb("a".into()), Ok(png(800, 600))), Read::Picture(p) if size(&p) == (230, 230)));
        assert!(matches!(Read::for_key(&PreviewKey::Stored("a".into()), Ok(png(800, 600))), Read::Picture(p) if size(&p).0 > size(&p).1));
        assert!(matches!(Read::for_key(&PreviewKey::Thumb("a".into()), Ok(b"junk".to_vec())), Read::Undecodable));
        assert!(matches!(Read::for_key(&PreviewKey::Thumb("a".into()), Err(std::io::Error::other("gone"))), Read::Missing));
    }

    #[test]
    fn the_notes_thumbnails_are_read_a_few_at_a_time_once_each_and_let_go_when_they_close() {
        let files: Vec<Attachment> = (0..6).map(|i| Attachment { id: format!("a{i}"), name: "shot.png".into(), size: if i == 5 { MAX_BYTES + 1 } else { 10 }, mime: "image/png".into() }).collect();
        let mut t = Thumbs::default();
        let (first, more) = t.wanted(&files);
        assert_eq!(first.len(), THUMBS_AT_ONCE);
        assert_eq!(first[0], (PreviewKey::Thumb("a0".into()), PreviewSource::Stored("a0".into())));
        assert!(more, "the rest wait their turn");
        assert_eq!(t.wanted(&files), (Vec::new(), true), "no more while four are under way");
        // One ends: the next is asked, and the one too large keeps its icon unread.
        let picture = decode_square(&png(600, 400), THUMB_SIDE).unwrap();
        assert!(t.finish("a0", Read::Picture(picture.clone())));
        assert!(Arc::ptr_eq(&t.picture("a0").unwrap(), &picture));
        let (next, more) = t.wanted(&files);
        assert_eq!(next, vec![(PreviewKey::Thumb("a4".into()), PreviewSource::Stored("a4".into()))]);
        assert!(!more);
        assert!(matches!(t.state("a5"), Some(Preview::Failed)));
        // A picture that does not decode, or is gone, keeps its icon and is not asked again.
        assert!(t.finish("a1", Read::Undecodable) && t.finish("a2", Read::Missing));
        assert!(t.picture("a1").is_none() && matches!(t.state("a2"), Some(Preview::Failed)));
        assert!(!t.finish("a1", Read::Picture(picture.clone())), "answered once");
        assert_eq!(t.wanted(&files), (Vec::new(), false));
        // A note archived: its thumbnail goes; the Notes closed: all of them, once.
        assert!(t.finish("a3", Read::Picture(decode_square(&png(50, 50), THUMB_SIDE).unwrap())));
        t.retain(&["a3", "a4"].into_iter().collect());
        let dropped = t.take_dropped();
        assert!(dropped.len() == 1 && Arc::ptr_eq(&dropped[0], &picture));
        t.clear();
        assert_eq!(t.take_dropped().len(), 1);
        assert!(t.is_empty() && t.take_dropped().is_empty());
        // A read that ends after the Notes closed keeps nothing.
        assert!(!t.finish("a4", Read::Picture(picture)));
        assert!(t.is_empty());
    }
}
