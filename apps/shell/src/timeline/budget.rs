//! What the timeline keeps decoded, and within what (docs/shell.md, «Quanto costa»): a picture
//! decoded is kept twice, its pixels in memory and its texture on the GPU, until it is let go.
//! Counted only, a chat of 4K screenshots could keep 64 of them, two gigabytes; so each cache
//! has a count and a byte budget, lets go of the least recently drawn first, and never of one a
//! block near the view draws (it would be read again at once). A picture is kept no larger than
//! the column can show it.
use gpui::RenderImage;
use std::sync::Arc;

/// People's and the work log's pictures.
pub const PICTURES: usize = 64;
pub const PICTURE_BYTES: usize = 160 << 20;
/// The longest side a picture is kept at: the column is at most 877 points wide, 1754 pixels at
/// 2×; the image viewer reads the file itself.
pub const PICTURE_SIDE: u32 = 2048;
/// Pages' stills (an agent's page at rest, islands.rs).
pub const STILLS: usize = 48;
pub const STILL_BYTES: usize = 128 << 20;

/// What a decoded picture holds in memory (its texture on the GPU is as large again).
pub fn bytes(image: &RenderImage) -> usize {
    (0..image.frame_count()).map(|i| image.as_bytes(i).map_or(0, <[u8]>::len)).sum()
}

/// Which of `entries` (least recently drawn first, with their bytes) go for the cache to hold at
/// most `count` of them and `budget` bytes, none of those `keep` holds.
pub fn over<'a>(entries: &[(&'a str, usize)], keep: impl Fn(&str) -> bool, count: usize, budget: usize) -> Vec<&'a str> {
    let mut n = entries.len();
    let mut total: usize = entries.iter().map(|(_, b)| b).sum();
    let mut out = Vec::new();
    for &(id, b) in entries {
        if n <= count && total <= budget {
            break;
        }
        if keep(id) {
            continue;
        }
        out.push(id);
        n -= 1;
        total -= b;
    }
    out
}

/// A still picture larger than `side` on its longer side, shrunk to it; an animated one (a GIF's
/// frames) and one within it as it is. Its proportions are kept: what is laid out by them does
/// not move.
pub fn shrink(image: Arc<RenderImage>, side: u32) -> Arc<RenderImage> {
    if image.frame_count() != 1 {
        return image;
    }
    let size = image.size(0);
    let (w, h) = (size.width.0.max(1) as u32, size.height.0.max(1) as u32);
    if w.max(h) <= side {
        return image;
    }
    let Some(pixels) = image.as_bytes(0).and_then(|b| image::RgbaImage::from_raw(w, h, b.to_vec())) else { return image };
    let k = side as f64 / w.max(h) as f64;
    let (nw, nh) = (((w as f64 * k).round() as u32).max(1), ((h as f64 * k).round() as u32).max(1));
    // The channels are GPUI's (BGRA): a resize does the same to each, whichever it is.
    let small = image::imageops::resize(&pixels, nw, nh, image::imageops::FilterType::Triangle);
    Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(small)]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_least_recently_drawn_go_first_but_never_one_near_the_view() {
        let mb = 1 << 20;
        let entries = [("a", 40 * mb), ("b", 40 * mb), ("c", 40 * mb), ("d", 40 * mb), ("e", 40 * mb)];
        // Five of forty megabytes in a budget of a hundred: three go, the oldest, but "b" is in view.
        let gone = over(&entries, |id| id == "b", 64, 100 * mb);
        assert_eq!(gone, ["a", "c", "d"]);
        // Within both: none.
        assert!(over(&entries, |_| false, 64, 1000 * mb).is_empty());
        // The count holds too, whatever their size.
        assert_eq!(over(&[("a", 1), ("b", 1), ("c", 1)], |_| false, 2, usize::MAX), ["a"]);
        // When all that is left is in view, it stays, over the budget.
        assert!(over(&[("a", 300 * mb)], |_| true, 64, 100 * mb).is_empty());
    }

    #[test]
    fn a_picture_is_kept_no_larger_than_the_column_shows_it() {
        let big = Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(image::RgbaImage::new(3840, 2160))]));
        assert_eq!(bytes(&big), 3840 * 2160 * 4);
        let small = shrink(big, PICTURE_SIDE);
        let s = small.size(0);
        assert_eq!((s.width.0, s.height.0), (2048, 1152));
        assert_eq!(bytes(&small), 2048 * 1152 * 4);
        let little = Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(image::RgbaImage::new(800, 600))]));
        assert!(Arc::ptr_eq(&shrink(little.clone(), PICTURE_SIDE), &little));
    }
}
