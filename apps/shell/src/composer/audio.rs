//! Mono microphone capture. AudioQueue converts the default input to 24 kHz.
use cocoa::base::{BOOL, YES, id};
use objc::{class, msg_send, sel, sel_impl};
use std::{
    ffi::c_void,
    ptr,
    sync::mpsc::{self, Receiver, Sender},
};
pub const RATE: u32 = 24000;
const FRAMES: u32 = 480;

pub fn encode_wav(input: &[f32], source_rate: u32) -> Vec<u8> {
    if input.is_empty() || source_rate == 0 {
        return vec![];
    }
    let step = source_rate as f64 / RATE as f64;
    let count = ((input.len() as f64 / step).round() as usize).max(1);
    let bytes = (2 * count) as u32;
    let mut wav = Vec::with_capacity(44 + count * 2);
    wav.extend(b"RIFF");
    wav.extend((36 + bytes).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(RATE.to_le_bytes());
    wav.extend((2 * RATE).to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(bytes.to_le_bytes());
    for i in 0..count {
        let at = i as f64 * step;
        let left = (at as usize).min(input.len() - 1);
        let right = (left + 1).min(input.len() - 1);
        let sample = (input[left] as f64
            + (input[right] as f64 - input[left] as f64) * (at - left as f64))
            .clamp(-1., 1.);
        let pcm = sample * if sample < 0. { 32768. } else { 32767. };
        wav.extend(((pcm + 0.5).floor() as i16).to_le_bytes());
    }
    wav
}
pub fn rms(samples: &[f32]) -> f32 {
    (samples.iter().map(|x| x * x).sum::<f32>() / (samples.len().max(1) as f32)).sqrt()
}
pub fn normalized_level(rms: f32) -> f32 {
    (rms.sqrt() * 2.2).clamp(0., 1.)
}

#[derive(Debug)]
pub enum MicError {
    Cancelled,
    Denied,
    Device(i32),
}
#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {
    static AVMediaTypeAudio: id;
}
/// Run on the capture worker. The permission sheet answers asynchronously.
fn permission(active: &impl Fn() -> bool) -> Result<(), MicError> {
    unsafe {
        let device = class!(AVCaptureDevice);
        let status: isize = msg_send![device,authorizationStatusForMediaType:AVMediaTypeAudio];
        if status == 3 {
            return Ok(());
        }
        if status != 0 {
            return Err(MicError::Denied);
        }
        let (tx, rx) = mpsc::channel();
        let reply = block::ConcreteBlock::new(move |granted: BOOL| {
            let _ = tx.send(granted == YES);
        })
        .copy();
        let (): () =
            msg_send![device,requestAccessForMediaType:AVMediaTypeAudio completionHandler:&*reply];
        loop {
            if !active() {
                return Err(MicError::Cancelled);
            }
            match rx.recv_timeout(std::time::Duration::from_millis(100)) {
                Ok(true) => return Ok(()),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                _ => return Err(MicError::Denied),
            }
        }
    }
}
#[repr(C)]
struct Format {
    rate: f64,
    id: u32,
    flags: u32,
    packet: u32,
    frames: u32,
    frame: u32,
    channels: u32,
    bits: u32,
    reserved: u32,
}
#[repr(C)]
struct Buffer {
    capacity: u32,
    data: *const f32,
    used: u32,
}
type Queue = *mut c_void;
type Callback =
    unsafe extern "C" fn(*mut c_void, Queue, *mut Buffer, *const c_void, u32, *const c_void);
#[link(name = "AudioToolbox", kind = "framework")]
unsafe extern "C" {
    fn AudioQueueNewInput(
        format: *const Format,
        callback: Callback,
        ctx: *mut c_void,
        runloop: *const c_void,
        mode: *const c_void,
        flags: u32,
        out: *mut Queue,
    ) -> i32;
    fn AudioQueueAllocateBuffer(q: Queue, size: u32, out: *mut *mut Buffer) -> i32;
    fn AudioQueueEnqueueBuffer(q: Queue, b: *mut Buffer, n: u32, desc: *const c_void) -> i32;
    fn AudioQueueStart(q: Queue, time: *const c_void) -> i32;
    fn AudioQueueStop(q: Queue, immediate: u8) -> i32;
    fn AudioQueueDispose(q: Queue, immediate: u8) -> i32;
    fn AudioQueueGetProperty(q: Queue, key: u32, out: *mut c_void, size: *mut u32) -> i32;
}
unsafe extern "C" fn input(
    ctx: *mut c_void,
    q: Queue,
    b: *mut Buffer,
    _: *const c_void,
    _: u32,
    _: *const c_void,
) {
    // AudioQueue owns the buffer until re-enqueue. Dispose synchronizes with callbacks.
    unsafe {
        let sender = &*ctx.cast::<Sender<Vec<f32>>>();
        let buffer = &*b;
        if buffer.used > 0 && buffer.used <= buffer.capacity {
            let samples = std::slice::from_raw_parts(buffer.data, (buffer.used / 4) as usize);
            let _ = sender.send(samples.to_vec());
        }
        AudioQueueEnqueueBuffer(q, b, 0, ptr::null());
    }
}
fn check(status: i32) -> Result<(), MicError> {
    match status {
        0 => Ok(()),
        -66676 => Err(MicError::Denied),
        s => Err(MicError::Device(s)),
    }
}
pub struct Capture {
    q: Queue,
    _sender: Box<Sender<Vec<f32>>>,
    pub blocks: Receiver<Vec<f32>>,
}
impl Capture {
    pub fn open(active: impl Fn() -> bool) -> Result<Self, MicError> {
        permission(&active)?;
        if !active() {
            return Err(MicError::Cancelled);
        }
        let (sender, blocks) = mpsc::channel();
        let mut sender = Box::new(sender);
        let format = Format {
            rate: RATE.into(),
            id: u32::from_be_bytes(*b"lpcm"),
            flags: 1 | 8,
            packet: 4,
            frames: 1,
            frame: 4,
            channels: 1,
            bits: 32,
            reserved: 0,
        };
        unsafe {
            let mut q = ptr::null_mut();
            check(AudioQueueNewInput(
                &format,
                input,
                (&mut *sender as *mut Sender<Vec<f32>>).cast(),
                ptr::null(),
                ptr::null(),
                0,
                &mut q,
            ))?;
            let capture = Self {
                q,
                _sender: sender,
                blocks,
            };
            for _ in 0..3 {
                let mut b = ptr::null_mut();
                check(AudioQueueAllocateBuffer(q, FRAMES * 4, &mut b))?;
                check(AudioQueueEnqueueBuffer(q, b, 0, ptr::null()))?;
            }
            check(AudioQueueStart(q, ptr::null()))?;
            Ok(capture)
        }
    }
    pub fn running(&self) -> bool {
        unsafe {
            let mut running = 0u32;
            let mut size = 4;
            AudioQueueGetProperty(
                self.q,
                u32::from_be_bytes(*b"aqrn"),
                (&mut running as *mut u32).cast(),
                &mut size,
            ) == 0
                && running != 0
        }
    }
    pub fn stop(&self) {
        unsafe {
            AudioQueueStop(self.q, 1);
        }
    }
}
impl Drop for Capture {
    fn drop(&mut self) {
        unsafe {
            AudioQueueDispose(self.q, 1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wav_matches_browser() {
        let wav = encode_wav(&[-1., 1.], 12000);
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(&wav[8..16], b"WAVEfmt ");
        assert_eq!(wav.len(), 52);
        assert_eq!(&wav[44..], &[0, 128, 0, 0, 255, 127, 255, 127]);
        assert_eq!(&wav[24..28], &24000u32.to_le_bytes());
    }
    #[test]
    fn silence_and_meter() {
        assert!(encode_wav(&[], RATE).is_empty());
        assert_eq!(normalized_level(rms(&[])), 0.);
        assert_eq!(normalized_level(rms(&[1., -1.])), 1.);
        assert!((normalized_level(rms(&[0.04])) - 0.44).abs() < 0.0001);
    }
}
