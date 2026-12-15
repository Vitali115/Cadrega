//! The web renderer mixes the ink toward white or black in OKLab.
fn lab(rgb: u32) -> [f64; 3] {
    let [r, g, b] = [16, 8, 0].map(|shift| {
        let v = f64::from((rgb >> shift) & 255u32) / 255.;
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    });
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ]
}
pub fn face_tone(ink: u32, shade: f64) -> u32 {
    let q = (shade.signum() * (shade.abs() - 0.03).max(0.) * 100. + 0.5).floor() / 100.;
    if q == 0. {
        return ink;
    }
    let (to, k) = if q > 0. {
        (0xffffff, (q * 0.62).min(0.4))
    } else {
        (0, (-q * 0.7).min(0.46))
    };
    let a = lab(ink);
    let b = lab(to);
    let [l, a, b] = std::array::from_fn(|i| super::lerp(a[i], b[i], k));
    let (l, m, s) = (
        (l + 0.3963377774 * a + 0.2158037573 * b).powi(3),
        (l - 0.1055613458 * a - 0.0638541728 * b).powi(3),
        (l - 0.0894841775 * a - 1.291485548 * b).powi(3),
    );
    [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ]
    .into_iter()
    .fold(0, |v, c| {
        let gamma = if c <= 0.0031308 {
            12.92 * c
        } else {
            1.055 * c.powf(1. / 2.4) - 0.055
        };
        v << 8 | (gamma.clamp(0., 1.) * 255.).round() as u32
    })
}
