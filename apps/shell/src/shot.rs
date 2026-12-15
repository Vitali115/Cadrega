//! Pictures for the checks, where the screen itself cannot be read. The window's own picture
//! has GPUI's drawing but not, reliably, the remote layers it shows; each surface's own
//! picture (Chromium's `capturePage`) is then laid over it where the shell placed it.
use cocoa::base::id;
use objc::{msg_send, sel, sel_impl};
use std::ffi::c_void;

#[repr(C)]
#[derive(Clone, Copy)]
struct CGRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}
type WindowImage = unsafe extern "C" fn(CGRect, u32, u32, u32) -> *mut c_void;
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGImageGetWidth(image: *mut c_void) -> usize;
    fn CGImageGetHeight(image: *mut c_void) -> usize;
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGBitmapContextCreate(data: *mut c_void, w: usize, h: usize, bits: usize, row: usize, space: *mut c_void, info: u32) -> *mut c_void;
    fn CGContextDrawImage(context: *mut c_void, rect: CGRect, image: *mut c_void);
    fn CGBitmapContextCreateImage(context: *mut c_void) -> *mut c_void;
    fn CGContextSaveGState(context: *mut c_void);
    fn CGContextRestoreGState(context: *mut c_void);
    fn CGContextClipToRect(context: *mut c_void, rect: CGRect);
    fn CGContextAddRect(context: *mut c_void, rect: CGRect);
    fn CGContextAddPath(context: *mut c_void, path: *mut c_void);
    fn CGContextEOClip(context: *mut c_void);
    fn CGPathCreateWithRoundedRect(rect: CGRect, width: f64, height: f64, transform: *const c_void) -> *mut c_void;
    fn CGContextSetRGBFillColor(context: *mut c_void, r: f64, g: f64, b: f64, a: f64);
    fn CGContextFillRect(context: *mut c_void, rect: CGRect);
    fn CGPathRelease(path: *mut c_void);
}

/// A surface's picture for `compose`: where the page's whole picture goes in window points
/// (x, y, width, height), how much of its top is cut off there, and a rounded rectangle cut
/// out of it (x, y, width, height, radius), as the window shows them.
pub struct Layer {
    pub path: String,
    pub rect: [f32; 4],
    pub cut: f32,
    pub hole: Option<[f32; 5]>,
    /// What shows of it, in window points, when that is less than its place less the cut
    /// (a surface shown through a window of it: column.rs).
    pub shown: Option<[f32; 4]>,
}
#[link(name = "ImageIO", kind = "framework")]
unsafe extern "C" {
    fn CGImageSourceCreateWithURL(url: *const c_void, options: *const c_void) -> *mut c_void;
    fn CGImageSourceCreateImageAtIndex(source: *mut c_void, index: usize, options: *const c_void) -> *mut c_void;
    fn CGImageSourceCreateThumbnailAtIndex(source: *mut c_void, index: usize, options: *const c_void) -> *mut c_void;
    static kCGImageSourceCreateThumbnailFromImageAlways: *const c_void;
    static kCGImageSourceThumbnailMaxPixelSize: *const c_void;
    static kCGImageSourceShouldCacheImmediately: *const c_void;
    static kCGImageSourceCreateThumbnailWithTransform: *const c_void;
    fn CGImageDestinationCreateWithURL(url: *const c_void, kind: *const c_void, count: usize, options: *const c_void) -> *mut c_void;
    fn CGImageDestinationAddImage(dest: *mut c_void, image: *mut c_void, properties: *const c_void);
    fn CGImageDestinationFinalize(dest: *mut c_void) -> bool;
}
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(cf: *const c_void);
    fn CFURLCreateFromFileSystemRepresentation(alloc: *const c_void, path: *const u8, len: isize, dir: bool) -> *const c_void;
    fn CFStringCreateWithCString(alloc: *const c_void, s: *const u8, encoding: u32) -> *const c_void;
    fn CFNumberCreate(alloc: *const c_void, kind: isize, value: *const c_void) -> *const c_void;
    fn CFDictionaryCreate(alloc: *const c_void, keys: *const *const c_void, values: *const *const c_void, count: isize, key_callbacks: *const c_void, value_callbacks: *const c_void) -> *const c_void;
    static kCFBooleanTrue: *const c_void;
    static kCFTypeDictionaryKeyCallBacks: c_void;
    static kCFTypeDictionaryValueCallBacks: c_void;
}
unsafe extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const u8) -> *mut c_void;
}

/// Ask AppKit to draw an owned window even while it is covered. Call outside a GPUI update.
pub fn draw_frame(view: id) {
    unsafe {
        let _: () = msg_send![view, setNeedsDisplay: cocoa::base::YES];
        let _: () = msg_send![view, displayIfNeeded];
    }
}

/// Writes the window that holds `view` to `path` as a PNG; false if macOS would not give it.
pub fn window(view: id, path: &str) -> bool {
    let window: id = unsafe { msg_send![view, window] };
    picture(window, path)
}

/// Samples this process's own window, including its native picture layers, off the UI
/// thread. For transition checks: a composed end screenshot cannot catch a missing frame.
/// Capture first, encode afterwards; never take more than three seconds at 60 samples/s.
pub fn film(view: id, directory: String, milliseconds: u64) {
    let window: id = unsafe { msg_send![view, window] };
    let number: i64 = unsafe { msg_send![window, windowNumber] };
    std::thread::spawn(move || {
        use std::time::{Duration, Instant};
        let create = unsafe { dlsym(-2isize as *mut c_void, c"CGWindowListCreateImage".as_ptr().cast()) };
        if create.is_null() || std::fs::create_dir_all(&directory).is_err() {
            return;
        }
        let create: WindowImage = unsafe { std::mem::transmute(create) };
        let start = Instant::now();
        eprintln!("film {directory}: starts at {:.1}", crate::timeline::native::epoch_ms());
        let duration = Duration::from_millis(milliseconds.min(3000));
        let mut frames = Vec::new();
        while start.elapsed() < duration && frames.len() < 180 {
            let at = start.elapsed();
            let image = unsafe { create(CGRect { x: f64::INFINITY, y: f64::INFINITY, w: 0., h: 0. }, 1 << 3, number as u32, 1 << 0) };
            if image.is_null() {
                // A window just ordered in has no picture for a moment (the splash's film starts
                // as it shows): waited for, a quarter of a second at most.
                if frames.is_empty() && start.elapsed() < Duration::from_millis(250) {
                    std::thread::sleep(Duration::from_millis(2));
                    continue;
                }
                break;
            }
            frames.push((at.as_secs_f64() * 1000., Image(image)));
            let next = at + Duration::from_micros(16_667);
            if let Some(wait) = next.checked_sub(start.elapsed()) {
                std::thread::sleep(wait);
            }
        }
        let count = frames.len();
        for (at, image) in frames {
            save(image.0, &format!("{directory}/{at:08.2}.png"));
        }
        eprintln!("film {directory}: {count} samples in {} ms", duration.as_millis());
    });
}

fn picture(window: id, path: &str) -> bool {
    unsafe {
        let number: i64 = msg_send![window, windowNumber];
        // Deprecated, and still the one call that pictures one window of one's own.
        let create = dlsym(-2isize as *mut c_void, b"CGWindowListCreateImage\0".as_ptr());
        if create.is_null() {
            return false;
        }
        let create: WindowImage = std::mem::transmute(create);
        let null = CGRect { x: f64::INFINITY, y: f64::INFINITY, w: 0., h: 0. };
        // kCGWindowListOptionIncludingWindow, kCGWindowImageBoundsIgnoreFraming
        let image = create(null, 1 << 3, number as u32, 1 << 0);
        if image.is_null() {
            return false;
        }
        let url = CFURLCreateFromFileSystemRepresentation(std::ptr::null(), path.as_ptr(), path.len() as isize, false);
        let png = CFStringCreateWithCString(std::ptr::null(), b"public.png\0".as_ptr(), 0x0800_0100);
        let dest = CGImageDestinationCreateWithURL(url, png, 1, std::ptr::null());
        let ok = !dest.is_null() && {
            CGImageDestinationAddImage(dest, image, std::ptr::null());
            CGImageDestinationFinalize(dest)
        };
        if !dest.is_null() {
            CFRelease(dest);
        }
        CFRelease(png);
        CFRelease(url);
        CFRelease(image);
        ok
    }
}

fn url(path: &str) -> *const c_void {
    unsafe { CFURLCreateFromFileSystemRepresentation(std::ptr::null(), path.as_ptr(), path.len() as isize, false) }
}

/// A PNG as a CGImage (retained; the caller releases it).
pub fn load(path: &str) -> Option<*mut c_void> {
    unsafe {
        let url = url(path);
        let source = CGImageSourceCreateWithURL(url, std::ptr::null());
        CFRelease(url);
        if source.is_null() {
            return None;
        }
        let image = CGImageSourceCreateImageAtIndex(source, 0, std::ptr::null());
        CFRelease(source);
        (!image.is_null()).then_some(image)
    }
}

pub fn save(image: *mut c_void, path: &str) -> bool {
    unsafe {
        let url = url(path);
        let png = CFStringCreateWithCString(std::ptr::null(), b"public.png\0".as_ptr(), 0x0800_0100);
        let dest = CGImageDestinationCreateWithURL(url, png, 1, std::ptr::null());
        let ok = !dest.is_null() && {
            CGImageDestinationAddImage(dest, image, std::ptr::null());
            CGImageDestinationFinalize(dest)
        };
        if !dest.is_null() {
            CFRelease(dest);
        }
        CFRelease(png);
        CFRelease(url);
        ok
    }
}

/// Lays each surface's picture over the window's, at its place in window points (x, y,
/// width, height) less the points cut off its top, and writes the result to `out`.
/// `points_wide` is the window's width in points: its picture is in pixels.
/// Returns the number of page and popover layers drawn if the window PNG was saved.
pub fn compose(base: &str, layers: &[Layer], points_wide: f32, out: &str) -> Option<usize> {
    let base_image = load(base)?;
    unsafe {
        let (w, h) = (CGImageGetWidth(base_image), CGImageGetHeight(base_image));
        let space = CGColorSpaceCreateDeviceRGB();
        // kCGImageAlphaPremultipliedLast
        let context = CGBitmapContextCreate(std::ptr::null_mut(), w, h, 8, 0, space, 1);
        CFRelease(space);
        if context.is_null() {
            CFRelease(base_image);
            return None;
        }
        CGContextDrawImage(context, CGRect { x: 0., y: 0., w: w as f64, h: h as f64 }, base_image);
        CFRelease(base_image);
        let s = w as f64 / (points_wide as f64).max(1.);
        let mut drawn = 0;
        for Layer { path, rect: [x, y, lw, lh], cut, hole, shown } in layers {
            let Some(image) = load(path) else { continue };
            let rect = CGRect { x: *x as f64 * s, y: h as f64 - (*y as f64 + *lh as f64) * s, w: *lw as f64 * s, h: *lh as f64 * s };
            CGContextSaveGState(context);
            CGContextClipToRect(context, CGRect { h: rect.h - *cut as f64 * s, ..rect });
            if let Some([sx, sy, sw, sh]) = shown {
                CGContextClipToRect(context, CGRect { x: *sx as f64 * s, y: h as f64 - (*sy as f64 + *sh as f64) * s, w: *sw as f64 * s, h: *sh as f64 * s });
            }
            if let Some([hx, hy, hw, hh, r]) = hole {
                let cut_out = CGRect { x: *hx as f64 * s, y: h as f64 - (*hy as f64 + *hh as f64) * s, w: *hw as f64 * s, h: *hh as f64 * s };
                let r = (*r as f64 * s).min(cut_out.w / 2.).min(cut_out.h / 2.);
                let path = CGPathCreateWithRoundedRect(cut_out, r, r, std::ptr::null());
                CGContextAddRect(context, rect);
                CGContextAddPath(context, path);
                CGContextEOClip(context);
                CGPathRelease(path);
            }
            CGContextDrawImage(context, rect, image);
            drawn += 1;
            CGContextRestoreGState(context);
            CFRelease(image);
        }
        let image = CGBitmapContextCreateImage(context);
        CFRelease(context);
        let ok = !image.is_null() && save(image, out);
        if !image.is_null() {
            CFRelease(image);
        }
        ok.then_some(drawn)
    }
}


/// Premultiplied RGBA pixels as an sRGB CGImage, for a layer's contents (retained: the caller
/// releases it).
pub fn rgba_image(data: &[u8], width: usize, height: usize) -> Option<*mut c_void> {
    unsafe extern "C" {
        fn CGColorSpaceCreateWithName(name: *const c_void) -> *mut c_void;
        static kCGColorSpaceSRGB: *const c_void;
        fn CGDataProviderCreateWithCFData(data: *const c_void) -> *mut c_void;
        fn CGImageCreate(w: usize, h: usize, bits: usize, pixel_bits: usize, row: usize, space: *mut c_void, info: u32, provider: *mut c_void, decode: *const f64, interpolate: bool, intent: i32) -> *mut c_void;
        fn CGDataProviderRelease(provider: *mut c_void);
        fn CGColorSpaceRelease(space: *mut c_void);
        fn CFDataCreate(alloc: *const c_void, bytes: *const u8, length: isize) -> *const c_void;
    }
    if data.len() < width * height * 4 || width == 0 || height == 0 {
        return None;
    }
    unsafe {
        let bytes = CFDataCreate(std::ptr::null(), data.as_ptr(), (width * height * 4) as isize);
        let provider = CGDataProviderCreateWithCFData(bytes);
        CFRelease(bytes);
        let space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        // kCGImageAlphaPremultipliedLast, bytes in R G B A order.
        let image = CGImageCreate(width, height, 8, 32, width * 4, space, 1, provider, std::ptr::null(), true, 0);
        CGColorSpaceRelease(space);
        CGDataProviderRelease(provider);
        (!image.is_null()).then_some(image)
    }
}

/// A PNG as a CGImage decoded at once, at most `max` pixels on its longer side: ready to
/// draw, and no bigger than where it is shown. For any thread: a layer given an image read
/// lazily (`load`) decodes it on the main thread as Core Animation commits, the whole of it.
pub fn decode(path: &str, max: usize) -> Option<*mut c_void> {
    unsafe {
        let url = url(path);
        let source = CGImageSourceCreateWithURL(url, std::ptr::null());
        CFRelease(url);
        if source.is_null() {
            return None;
        }
        let max = max.max(1) as i64;
        // kCFNumberSInt64Type
        let number = CFNumberCreate(std::ptr::null(), 4, &max as *const i64 as *const c_void);
        let keys = [
            kCGImageSourceCreateThumbnailFromImageAlways,
            kCGImageSourceThumbnailMaxPixelSize,
            kCGImageSourceShouldCacheImmediately,
            kCGImageSourceCreateThumbnailWithTransform,
        ];
        let values = [kCFBooleanTrue, number, kCFBooleanTrue, kCFBooleanTrue];
        let options = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            keys.len() as isize,
            &kCFTypeDictionaryKeyCallBacks as *const c_void,
            &kCFTypeDictionaryValueCallBacks as *const c_void,
        );
        let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options);
        CFRelease(options);
        CFRelease(number);
        CFRelease(source);
        (!image.is_null()).then_some(image)
    }
}

/// A CGImage held (+1), released when dropped: one sent from the thread that decoded it may
/// be dropped unread.
pub struct Image(pub *mut c_void);
unsafe impl Send for Image {}
impl Drop for Image {
    fn drop(&mut self) {
        release(self.0);
    }
}

pub fn release(image: *mut c_void) {
    unsafe { CFRelease(image) };
}

/// A CGImage's size in pixels.
pub fn image_size(image: *mut c_void) -> (usize, usize) {
    unsafe { (CGImageGetWidth(image), CGImageGetHeight(image)) }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_saved_composition_reports_a_missing_page_even_when_the_base_was_drawn() {
        let icon = concat!(env!("CARGO_MANIFEST_DIR"), "/../desktop/resources/mac/icon.png");
        let out = std::env::temp_dir().join(format!("cadrega-picture-{}.png", uuid::Uuid::new_v4()));
        let path = out.to_str().unwrap();
        let layer = |file: &str| super::Layer {
            path: file.into(), rect: [0., 0., 8., 8.], cut: 0., hole: None, shown: None,
        };
        assert_eq!(super::compose(icon, &[layer(icon), layer("/missing-page.png")], 64., path), Some(1));
        assert_eq!(super::compose("/missing-base.png", &[], 64., path), None);
        std::fs::remove_file(out).unwrap();
    }

    #[test]
    fn a_still_is_decoded_at_the_size_it_is_shown() {
        let icon = concat!(env!("CARGO_MANIFEST_DIR"), "/../desktop/resources/mac/icon.png");
        let image = super::decode(icon, 256).expect("the app's icon");
        let (w, h) = unsafe { (super::CGImageGetWidth(image), super::CGImageGetHeight(image)) };
        super::release(image);
        assert_eq!((w, h), (256, 256));
        assert!(super::decode("/nowhere.png", 256).is_none());
    }
}

/// Pictures laid one under the other into one of `width` × `height` device pixels on a
/// ground of `ground` (RGB, 0–1): each picture's `(path, top, cut, height)` puts its rows
/// from `cut` down, `height` of them, at `top` (device pixels from the top). The timeline
/// prototype's whole timeline, from the window's pictures of it scrolled.
pub fn stitch(tiles: &[(String, f64, f64, f64)], width: usize, height: usize, ground: [f64; 3], out: &str) -> bool {
    unsafe {
        let space = CGColorSpaceCreateDeviceRGB();
        let context = CGBitmapContextCreate(std::ptr::null_mut(), width, height, 8, 0, space, 1);
        CFRelease(space);
        if context.is_null() {
            return false;
        }
        CGContextSetRGBFillColor(context, ground[0], ground[1], ground[2], 1.);
        CGContextFillRect(context, CGRect { x: 0., y: 0., w: width as f64, h: height as f64 });
        for (path, top, cut, rows) in tiles {
            let Some(image) = load(path) else { continue };
            let (iw, ih) = (CGImageGetWidth(image) as f64, CGImageGetHeight(image) as f64);
            // Core Graphics counts from the bottom: the picture's row `cut` lands on `top`.
            let y = height as f64 - top - (ih - cut);
            CGContextSaveGState(context);
            CGContextClipToRect(context, CGRect { x: 0., y: height as f64 - top - rows, w: width as f64, h: *rows });
            CGContextDrawImage(context, CGRect { x: 0., y, w: iw, h: ih }, image);
            CGContextRestoreGState(context);
            CFRelease(image);
        }
        let image = CGBitmapContextCreateImage(context);
        CFRelease(context);
        let ok = !image.is_null() && save(image, out);
        if !image.is_null() {
            CFRelease(image);
        }
        ok
    }
}
