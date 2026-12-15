//! The agents' marks (AgentAvatar.tsx): a Claude subagent is one of Claude Code's pixel
//! creatures, an OpenCode one one of the monolith's two-tone creatures, any other agent a shape
//! of the generic family, chosen and coloured from the execution's id so an agent keeps its mark.
//! Written as the component writes its SVG, and drawn by resvg (paint.rs) in their colours; while
//! an agent works its creature steps (two frames of 400 ms) and its shape's centre breathes (1.6 s).

struct Creature {
    rows: [&'static str; 12],
    step: &'static [(usize, &'static str)],
}

const CREATURES: [Creature; 12] = [
    Creature { rows: ["............", "............", "..########..", "..########..", "..#.####.#..", "..#.####.#..", "############", "############", "..########..", "..#.#..#.#..", "..#.#..#.#..", "............"], step: &[(9, ".#.#....#.#."), (10, ".#.#....#.#.")] },
    Creature { rows: [".....##.....", "......#.....", "...######...", "...#.##.#...", "...######...", ".##########.", ".##########.", "...######...", "...######...", "...#....#...", "...#....#...", "............"], step: &[(0, "......##...."), (9, "..#......#.."), (10, "..#......#..")] },
    Creature { rows: [".....##.....", ".....##.....", ".##..##..##.", ".###.##.###.", "..########..", "#####..#####", "#####..#####", "..########..", ".###.##.###.", ".##..##..##.", ".....##.....", ".....##....."], step: &[(0, "............"), (2, "..#..##..#.."), (9, "..#..##..#.."), (11, "............")] },
    Creature { rows: ["............", "....####....", "..########..", ".##########.", ".##.####.##.", ".##.####.##.", ".##########.", ".##########.", ".##########.", ".##########.", ".#.#.#.#.#..", "............"], step: &[(10, "..#.#.#.#.#.")] },
    Creature { rows: ["............", "##........##", "##........##", ".##########.", "..#.####.#..", "..#.####.#..", "..########..", "..########..", "..########..", "..#.#..#.#..", "..#.#..#.#..", "............"], step: &[(1, "............"), (2, "............"), (3, "..########.."), (6, "############")] },
    Creature { rows: ["............", "##........##", "##........##", ".#..####..#.", ".##########.", "..#.####.#..", "..#.####.#..", "..########..", "..########..", ".#.#....#.#.", "#..#....#..#", "............"], step: &[(1, ".##......##."), (2, ".##......##.")] },
    Creature { rows: ["............", "....####....", "..########..", ".##########.", ".##.####.##.", ".##.####.##.", ".##########.", "..########..", ".#.#.##.#.#.", "#..#.##.#..#", "#...#..#...#", "............"], step: &[(9, ".#.#.##.#.#."), (10, ".#..#..#..#.")] },
    Creature { rows: [".....##.....", ".....##.....", ".##########.", ".##########.", ".##..##..##.", ".##..##..##.", ".##########.", ".###....###.", ".##########.", "...##..##...", "...##..##...", "............"], step: &[(0, "............"), (7, ".##########.")] },
    Creature { rows: ["............", ".#........#.", ".##......##.", ".###....###.", ".##########.", ".##.####.##.", ".##.####.##.", ".##########.", ".####..####.", "..########..", "...#....#...", "............"], step: &[(5, ".##########."), (10, "..#......#..")] },
    Creature { rows: ["............", "....####....", "..########..", ".##.####.##.", "############", "############", "....####....", "...#.##.#...", "...######...", "...######...", "...#....#...", "............"], step: &[(10, "..#......#..")] },
    Creature { rows: ["............", "............", ".....##.....", "....####....", "...######...", "..##.##.##..", "..########..", "....#..#....", "...#.##.#...", "..#.#..#.#..", "............", "............"], step: &[(7, "...#.##.#..."), (8, "..#......#.."), (9, "...#....#...")] },
    Creature { rows: ["............", ".....##.....", "....####....", "..########..", ".##..##..##.", ".##..##..##.", ".##########.", ".##########.", "..########..", "...##..##...", "............", "............"], step: &[(4, ".##########."), (9, "..##....##..")] },
];

/// Claude's warm palette.
const CLAUDE_COLOURS: [&str; 12] = ["#D97757", "#EBA47E", "#E0886B", "#C9AE88", "#B95E3D", "#E3C9A0", "#C76B4A", "#E8A091", "#D4A35C", "#A8714F", "#F0A58A", "#D8C6AE"];

/// OpenCode's creatures (w9-opencode-creatures, its JSON kept beside this file as
/// `opencode-creatures.json`): monoliths on the same 12×12 grid as Claude's, in two tones. `#` the
/// frame, in the creature's colour; `=` the recessed block, the same colour at `OPENCODE_INNER`;
/// `.` a hole. Ground line at row 10; both frames carry a block.
const OPENCODE_CREATURES: [Creature; 12] = [
    // 0 Mono, the logo that walks: its feet from wide to narrow.
    Creature { rows: ["..########..", "..########..", "..##.##.##..", "..##.##.##..", "..##====##..", "..##====##..", "..##====##..", "..##====##..", "..########..", "..########..", "..##....##..", "............"], step: &[(10, "...##..##...")] },
    // 1 Cubo, a square terminal whose screen is its face: it hops a cell, feet tucked.
    Creature { rows: ["............", "............", ".##########.", ".#========#.", ".#=.====.=#.", ".#=.====.=#.", ".#========#.", ".##########.", ".##########.", ".##########.", ".##......##.", "............"], step: &[(1, ".##########."), (2, ".#========#."), (3, ".#=.====.=#."), (5, ".#========#."), (6, ".##########."), (9, "..##....##.."), (10, "............")] },
    // 2 Visore, a bevelled helmet with a visor: its eyes scan two cells.
    Creature { rows: ["............", "...######...", "..########..", ".##########.", ".#=.==.===#.", ".#=.==.===#.", ".##########.", "..########..", "...######...", "...#....#...", "..##....##..", "............"], step: &[(4, ".#===.==.=#."), (5, ".#===.==.=#.")] },
    // 3 Torre, a narrow tower with a lift in its shaft: the lift drops two cells.
    Creature { rows: ["...##..##...", "...######...", "...#.##.#...", "...######...", "...##..##...", "...##==##...", "...##==##...", "...##..##...", "...##..##...", "...######...", "...##..##...", "............"], step: &[(5, "...##..##..."), (6, "...##..##..."), (7, "...##==##..."), (8, "...##==##...")] },
    // 4 Doppia, two twin monoliths face to face: they hop in turn.
    Creature { rows: ["............", "............", ".####.......", ".##.#..####.", ".####..#.##.", ".#==#..####.", ".#==#..#==#.", ".#==#..#==#.", ".####..#==#.", ".#..#..####.", ".......#..#.", "............"], step: &[(2, ".......####."), (3, ".####..#.##."), (4, ".##.#..####."), (5, ".####..#==#."), (8, ".#==#..####."), (9, ".####..#..#."), (10, ".#..#.......")] },
    // 5 Antenna, a radio with a square beacon: it lights (= to #) and bends, a foot moves.
    Creature { rows: ["....####....", "....#==#....", ".....##.....", ".##########.", ".##.####.##.", ".##.####.##.", ".##########.", ".###====###.", ".##########.", "..##....##..", "..##....##..", "............"], step: &[(0, ".....####..."), (1, ".....####..."), (9, "...##..##...")] },
    // 6 Granchio, a square crab with a recessed belly: claws close, legs scuttle.
    Creature { rows: ["##........##", "#.#......#.#", "###......###", ".#..####..#.", ".##########.", "..#.####.#..", "..#.####.#..", "..##====##..", "..########..", ".#.#....#.#.", "#..#....#..#", "............"], step: &[(0, ".##......##."), (9, "..#.#..#.#.."), (10, ".#..#..#..#.")] },
    // 7 Sentinella, a tall guard with one eye in its slit: the lid (=) closes it.
    Creature { rows: ["....####....", "...######...", "...#=..=#...", "...######...", ".##########.", ".#.######.#.", ".#.##==##.#.", ".#.##==##.#.", "...######...", "...##..##...", "...##..##...", "............"], step: &[(2, "...#====#...")] },
    // 8 Arco, an arch and its keystone: its pillars lift in turn.
    Creature { rows: ["............", "...######...", "..###==###..", ".####==####.", ".##.####.##.", ".##.####.##.", ".##########.", ".###....###.", ".##......##.", ".##......##.", ".##.........", "............"], step: &[(10, ".........##.")] },
    // 9 Pilone, a stepped totem with two cores: its head bounces on a spring.
    Creature { rows: ["............", "...######...", "...#.##.#...", "...######...", "..########..", "..##====##..", "..########..", ".##########.", ".###====###.", ".##########.", ".##......##.", "............"], step: &[(0, "...######..."), (1, "...#.##.#..."), (2, "...######..."), (3, ".....##.....")] },
    // 10 Kapsula, a floating capsule, porthole and thrusters: it rises a cell, its flames lengthen.
    Creature { rows: ["............", "............", "..########..", ".##########.", "##=.====.=##", "##========##", ".##########.", "..########..", "...==..==...", "....=..=....", "............", "............"], step: &[(1, "..########.."), (2, ".##########."), (3, "##=.====.=##"), (4, "##========##"), (5, ".##########."), (6, "..########.."), (7, "...==..==..."), (10, "....=..=....")] },
    // 11 Scintilla, a core with eyes and four rays: the rays turn from straight to diagonal.
    Creature { rows: [".....##.....", ".....##.....", "............", "...######...", "...#.##.#...", "##.##==##.##", "##.##==##.##", "...######...", "............", ".....##.....", ".....##.....", "............"], step: &[(0, "............"), (1, ".##......##."), (2, ".##......##."), (5, "...##==##..."), (6, "...##==##..."), (8, ".##......##."), (9, ".##......##."), (10, "............")] },
];

/// The graphite they wear unless their account has a colour: four temperatures by three
/// lightnesses, neighbours never alike; the first is T3's frame. One palette for each theme (no
/// light filter, unlike Claude's), each colour 3:1 at least on its page.
const OPENCODE_DARK: [&str; 12] = ["#F1ECEC", "#BAC4CE", "#A99C90", "#E3E5EA", "#C9C3C2", "#93A0AC", "#EEE6DB", "#B9BBC3", "#A39C9C", "#DCE5EE", "#CBBFB2", "#9B9DA6"];
const OPENCODE_LIGHT: [&str; 12] = ["#211E1E", "#38434E", "#6B5E52", "#1D1F25", "#3E3838", "#56636F", "#2B241D", "#3A3C45", "#625A5A", "#1B2630", "#4A3F34", "#5A5D67"];
/// The recessed block's opacity over the frame's colour, as in OpenCode's mark.
const OPENCODE_INNER: &str = "0.38";

struct Shape {
    body: &'static str,
    dot: Option<(f32, f32)>,
}

const SHAPES: [Shape; 12] = [
    Shape { body: "<ellipse cx=\"12\" cy=\"6.3\" rx=\"2.9\" ry=\"5.4\" transform=\"rotate(0 12 12)\"/><ellipse cx=\"12\" cy=\"6.3\" rx=\"2.9\" ry=\"5.4\" transform=\"rotate(60 12 12)\"/><ellipse cx=\"12\" cy=\"6.3\" rx=\"2.9\" ry=\"5.4\" transform=\"rotate(120 12 12)\"/><ellipse cx=\"12\" cy=\"6.3\" rx=\"2.9\" ry=\"5.4\" transform=\"rotate(180 12 12)\"/><ellipse cx=\"12\" cy=\"6.3\" rx=\"2.9\" ry=\"5.4\" transform=\"rotate(240 12 12)\"/><ellipse cx=\"12\" cy=\"6.3\" rx=\"2.9\" ry=\"5.4\" transform=\"rotate(300 12 12)\"/>", dot: None },
    Shape { body: "<rect x=\"5\" y=\"5\" width=\"14\" height=\"14\" rx=\"2.6\" transform=\"rotate(45 12 12)\"/>", dot: None },
    Shape { body: "<circle cx=\"12.00\" cy=\"6.60\" r=\"4.4\"/><circle cx=\"17.40\" cy=\"12.00\" r=\"4.4\"/><circle cx=\"12.00\" cy=\"17.40\" r=\"4.4\"/><circle cx=\"6.60\" cy=\"12.00\" r=\"4.4\"/>", dot: None },
    Shape { body: "<path fill-rule=\"evenodd\" d=\"M12 2.6a9.4 9.4 0 1 1 0 18.8 9.4 9.4 0 0 1 0-18.8Zm0 4.6a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 0 0 0-9.6Z\"/>", dot: None },
    Shape { body: "<path d=\"M12 2.4 20.4 7.2v9.6L12 21.6 3.6 16.8V7.2Z\"/>", dot: None },
    Shape { body: "<path d=\"M12 2.6l2.7 5.9 6.4.7-4.8 4.3 1.3 6.3L12 16.6l-5.6 3.2 1.3-6.3-4.8-4.3 6.4-.7Z\" stroke-linejoin=\"round\"/>", dot: Some((12., 12.4)) },
    Shape { body: "<circle cx=\"12.00\" cy=\"5.20\" r=\"2.7\"/><circle cx=\"16.81\" cy=\"7.19\" r=\"2.7\"/><circle cx=\"18.80\" cy=\"12.00\" r=\"2.7\"/><circle cx=\"16.81\" cy=\"16.81\" r=\"2.7\"/><circle cx=\"12.00\" cy=\"18.80\" r=\"2.7\"/><circle cx=\"7.19\" cy=\"16.81\" r=\"2.7\"/><circle cx=\"5.20\" cy=\"12.00\" r=\"2.7\"/><circle cx=\"7.19\" cy=\"7.19\" r=\"2.7\"/><circle cx=\"12\" cy=\"12\" r=\"5\"/>", dot: None },
    Shape { body: "<polygon points=\"12,3.2 20.6,18.2 3.4,18.2\" stroke-width=\"2.6\" stroke-linejoin=\"round\"/>", dot: Some((12., 13.2)) },
    Shape { body: "<circle cx=\"12.00\" cy=\"7.00\" r=\"4.7\"/><circle cx=\"16.33\" cy=\"14.50\" r=\"4.7\"/><circle cx=\"7.67\" cy=\"14.50\" r=\"4.7\"/>", dot: None },
    Shape { body: "<rect x=\"2.4\" y=\"7.4\" width=\"19.2\" height=\"9.2\" rx=\"4.6\" transform=\"rotate(-45 12 12)\"/>", dot: None },
    Shape { body: "<path d=\"M12 2.4c2.4 3 7.6 8.2 7.6 12.4a7.6 7.6 0 0 1-15.2 0c0-4.2 5.2-9.4 7.6-12.4Z\"/>", dot: Some((12., 14.6)) },
    Shape { body: "<polygon points=\"8.25,2.95 15.75,2.95 21.05,8.25 21.05,15.75 15.75,21.05 8.25,21.05 2.95,15.75 2.95,8.25\"/>", dot: None },
];

/// Twelve pairs, light to deep.
const GENERIC_COLOURS: [(&str, &str); 12] = [
    ("#E07BAA", "#B4507F"),
    ("#9077D0", "#6A51AE"),
    ("#FF8E8B", "#D85252"),
    ("#62D3C4", "#2F9C8F"),
    ("#F2B950", "#CF891F"),
    ("#86CF7E", "#4C9F5A"),
    ("#6BB8F2", "#2F7FCB"),
    ("#FFA266", "#E0672B"),
    ("#C2DE6A", "#8AAE2F"),
    ("#8C97F2", "#5160CF"),
    ("#F58DAA", "#C94E76"),
    ("#63D6EA", "#2799B8"),
];

/// `hash`: `h * 31 + code`, kept to 32 bits, over the id's code points (their first unit).
fn hash(id: &str) -> u32 {
    let mut h: u32 = 0;
    for c in id.chars() {
        let mut units = [0u16; 2];
        let unit = c.encode_utf16(&mut units)[0];
        h = h.wrapping_mul(31).wrapping_add(unit as u32);
    }
    h
}

/// A creature as one path: runs of pixels side by side (`pixels`).
fn pixels(rows: &[&str]) -> String {
    pixels_of(rows, b'#')
}

/// The runs of one character (`#` the frame, `=` OpenCode's recessed block) as one path.
fn pixels_of(rows: &[&str], ink: u8) -> String {
    let mut d = String::new();
    for (y, row) in rows.iter().enumerate() {
        let b = row.as_bytes();
        let mut x = 0;
        while x < b.len() {
            if b[x] != ink {
                x += 1;
                continue;
            }
            let start = x;
            while x < b.len() && b[x] == ink {
                x += 1;
            }
            let n = (x - start) * 2;
            d.push_str(&format!("M{} {}h{n}v2h-{n}Z", start * 2, y * 2));
        }
    }
    d
}

/// The mark's SVG at `size`, at `t` milliseconds into its motion (`live`). `tones`: its account's
/// shades (Settings › Providers, tint.rs); without them, its own colours as ever.
pub fn svg(id: &str, provider: &str, size: f32, live: bool, t: f64, light: bool, tones: Option<&super::tint::Tones>) -> String {
    let h = hash(id);
    let index = ((h / 12) % 12) as usize;
    let shade = tones.map(|t| t.shade(index, light));
    if provider == "opencode" {
        let c = &OPENCODE_CREATURES[(h % 12) as usize];
        // Its graphite for the theme, or its account's shade; the block the same colour, recessed.
        let colour = shade.map_or(if light { OPENCODE_LIGHT[index] } else { OPENCODE_DARK[index] }, |s| s.fill.as_str());
        // Two frames, 400 ms each, while it works.
        let step = live && (t % 800.) >= 400.;
        let rows: Vec<&str> = (0..12).map(|y| if step { c.step.iter().find(|s| s.0 == y).map_or(c.rows[y], |s| s.1) } else { c.rows[y] }).collect();
        return format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24"{crisp}><g fill="{colour}"><path d="{d}"/><path fill-opacity="{OPENCODE_INNER}" d="{inner}"/></g></svg>"#,
            crisp = if size % 6. == 0. { r#" shape-rendering="crispEdges""# } else { "" },
            d = pixels_of(&rows, b'#'),
            inner = pixels_of(&rows, b'='),
        );
    }
    if provider == "claude" {
        let c = &CREATURES[(h % 12) as usize];
        let colour = shade.map_or(CLAUDE_COLOURS[index], |s| s.fill.as_str());
        // Two frames, 400 ms each, while it works.
        let step = live && (t % 800.) >= 400.;
        let rows: Vec<&str> = (0..12).map(|y| if step { c.step.iter().find(|s| s.0 == y).map_or(c.rows[y], |s| s.1) } else { c.rows[y] }).collect();
        // `body.synara-light .agent-mark.is-pixel { filter: saturate(1.15) brightness(0.86) }`; a
        // tinted one keeps its shade (`.is-tinted`: its shades keep 3:1 on the light page).
        let light = light && shade.is_none();
        let filter = if light { r#"<filter id="f" color-interpolation-filters="sRGB"><feColorMatrix type="saturate" values="1.15"/><feComponentTransfer><feFuncR type="linear" slope="0.86"/><feFuncG type="linear" slope="0.86"/><feFuncB type="linear" slope="0.86"/></feComponentTransfer></filter>"# } else { "" };
        let apply = if light { r#" filter="url(#f)""# } else { "" };
        return format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24"{crisp}><defs>{filter}</defs><g fill="{colour}"{apply}><path d="{d}"/></g></svg>"#, crisp = if size % 6. == 0. { r#" shape-rendering="crispEdges""# } else { "" }, d = pixels(&rows));
    }
    let shape = &SHAPES[(h % 12) as usize];
    let (from, to) = shade.map_or(GENERIC_COLOURS[index], |s| (s.from.as_str(), s.to.as_str()));
    // White, or dark on a shade too light for it (tint.rs `dot_ink`), chosen with the shades.
    let ink = tones.map_or("#fff", |t| t.ink(index, light));
    let (cx, cy) = shape.dot.unwrap_or((12., 12.));
    // The centre breathes: 1.6 s, ease-in-out, to 0.55 of its size and opacity at the middle, in
    // twenty steps as the web build's (agent-avatar.css): each step a picture rasterized once and
    // kept, not one a frame, every one of which stayed in the window's atlas.
    let (scale, opacity) = if live {
        let p = (((t % 1600.) / 80.).floor() * 80. / 1600.) as f32;
        let k = if p < 0.5 { p * 2. } else { 2. - p * 2. };
        let e = crate::timeline::worklog::rows::bezier(0.42, 0., 0.58, 1., k);
        (1. - 0.45 * e, 1. - 0.45 * e)
    } else {
        (1., 1.)
    };
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24"><defs><linearGradient id="g" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="{from}"/><stop offset="1" stop-color="{to}"/></linearGradient></defs><g fill="url(#g)" stroke="url(#g)" stroke-width="0">{body}</g><circle cx="{cx}" cy="{cy}" r="{r}" fill="{ink}" fill-opacity="{o}"/></svg>"##,
        body = shape.body,
        r = 2.3 * scale,
        o = 0.9 * opacity,
    )
}

#[cfg(test)]
mod tests {
    use super::super::tint::{DOT_CONTRAST, PRESETS, Tones, luminance};

    /// The function as it was before the switch existed, word for word.
    fn before(id: &str, provider: &str, size: f32, live: bool, t: f64, light: bool) -> String {
        let h = super::hash(id);
        if provider == "claude" {
            let c = &super::CREATURES[(h % 12) as usize];
            let colour = super::CLAUDE_COLOURS[((h / 12) % 12) as usize];
            // Two frames, 400 ms each, while it works.
            let step = live && (t % 800.) >= 400.;
            let rows: Vec<&str> = (0..12).map(|y| if step { c.step.iter().find(|s| s.0 == y).map_or(c.rows[y], |s| s.1) } else { c.rows[y] }).collect();
            // `body.synara-light .agent-mark.is-pixel { filter: saturate(1.15) brightness(0.86) }`.
            let filter = if light { r#"<filter id="f" color-interpolation-filters="sRGB"><feColorMatrix type="saturate" values="1.15"/><feComponentTransfer><feFuncR type="linear" slope="0.86"/><feFuncG type="linear" slope="0.86"/><feFuncB type="linear" slope="0.86"/></feComponentTransfer></filter>"# } else { "" };
            let apply = if light { r#" filter="url(#f)""# } else { "" };
            return format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24"{crisp}><defs>{filter}</defs><g fill="{colour}"{apply}><path d="{d}"/></g></svg>"#, crisp = if size % 6. == 0. { r#" shape-rendering="crispEdges""# } else { "" }, d = super::pixels(&rows));
        }
        let shape = &super::SHAPES[(h % 12) as usize];
        let (from, to) = super::GENERIC_COLOURS[((h / 12) % 12) as usize];
        let (cx, cy) = shape.dot.unwrap_or((12., 12.));
        // The centre breathes: 1.6 s, ease-in-out, to 0.55 of its size and opacity at the middle, in
        // twenty steps as the web build's (agent-avatar.css): each step a picture rasterized once and
        // kept, not one a frame, every one of which stayed in the window's atlas.
        let (scale, opacity) = if live {
            let p = (((t % 1600.) / 80.).floor() * 80. / 1600.) as f32;
            let k = if p < 0.5 { p * 2. } else { 2. - p * 2. };
            let e = crate::timeline::worklog::rows::bezier(0.42, 0., 0.58, 1., k);
            (1. - 0.45 * e, 1. - 0.45 * e)
        } else {
            (1., 1.)
        };
        format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24"><defs><linearGradient id="g" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="{from}"/><stop offset="1" stop-color="{to}"/></linearGradient></defs><g fill="url(#g)" stroke="url(#g)" stroke-width="0">{body}</g><circle cx="{cx}" cy="{cy}" r="{r}" fill="#fff" fill-opacity="{o}"/></svg>"##,
            body = shape.body,
            r = 2.3 * scale,
            o = 0.9 * opacity,
        )
    }


    #[test]
    fn untinted_marks_are_as_they_were() {
        // The switch off: the very same SVG as before, so the very same pixels, for creatures and
        // shapes, still and at every step of their motion, in both themes, at both sizes.
        for i in 0..200 {
            let id = format!("agent-{i}");
            for provider in ["claude", "codex", "grok", ""] {
                for (live, t) in [(false, 0.), (true, 0.), (true, 400.), (true, 640.), (true, 1200.)] {
                    for light in [false, true] {
                        for size in [16., 18.] {
                            assert_eq!(super::svg(&id, provider, size, live, t, light, None), before(&id, provider, size, live, t, light));
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn a_tinted_mark_takes_its_account_s_shade_and_its_centre_stays_readable() {
        for p in &PRESETS {
            let tones = Tones::new(p.mark, p.light_mark);
            for light in [false, true] {
                for i in 0..40 {
                    let id = format!("agent-{i}");
                    let h = super::hash(&id);
                    let shade = tones.shade(((h / 12) % 12) as usize, light);
                    let creature = super::svg(&id, "claude", 18., true, 0., light, Some(&tones));
                    assert!(creature.contains(&format!("fill=\"{}\"", shade.fill)) && !creature.contains("url(#f)"));
                    let shape = super::svg(&id, "codex", 18., false, 0., light, Some(&tones));
                    assert!(shape.contains(&shade.from) && shape.contains(&shade.to));
                    // The centre against the middle of the gradient under it.
                    let ink = tones.ink(((h / 12) % 12) as usize, light);
                    assert!(shape.contains(&format!("fill=\"{ink}\"")));
                    let middle = (luminance(&shade.from) + luminance(&shade.to)) / 2.;
                    let ink_l = luminance(if ink == "#fff" { "#ffffff" } else { ink });
                    let ratio = (ink_l.max(middle) + 0.05) / (ink_l.min(middle) + 0.05);
                    assert!(ratio >= DOT_CONTRAST, "{} {} {}: {ratio:.2}", p.id, if light { "light" } else { "dark" }, shade.from);
                }
            }
        }
    }

    #[test]
    fn hashes_as_javascript_does() {
        // ((0 * 31 + 97) * 31 + 98) >>> 0 for "ab".
        assert_eq!(super::hash("ab"), 97 * 31 + 98);
        assert!(super::svg("agent-1", "claude", 16., false, 0., false, None).contains("<path d=\"M"));
    }

    // ── OpenCode ─────────────────────────────────────────────────────────────────────────────

    /// w9-opencode-creatures.json, the creatures' one source (the web build's AgentAvatar.tsx
    /// takes the same data): rows, steps, the paths each frame draws, the palettes, test vectors.
    const SPEC: &str = include_str!("opencode-creatures.json");

    fn spec() -> serde_json::Value {
        serde_json::from_str(SPEC).unwrap()
    }

    fn strings(v: &serde_json::Value) -> Vec<String> {
        v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect()
    }

    /// A creature's frame: at rest, or with its step's rows.
    fn frame(c: &super::Creature, step: bool) -> Vec<&'static str> {
        (0..12).map(|y| if step { c.step.iter().find(|s| s.0 == y).map_or(c.rows[y], |s| s.1) } else { c.rows[y] }).collect()
    }

    #[test]
    fn opencode_s_creatures_are_twelve_two_tone_monoliths_on_the_grid() {
        let on_grid = |row: &str| row.len() == 12 && row.bytes().all(|b| b".#=".contains(&b));
        let mut seen = std::collections::HashSet::new();
        for (i, c) in super::OPENCODE_CREATURES.iter().enumerate() {
            assert!(c.rows.iter().all(|r| on_grid(r)), "creature {i}: 12 rows of 12, only . # =");
            assert!(!c.step.is_empty() && c.step.windows(2).all(|w| w[0].0 < w[1].0), "creature {i}: its steps in order, once each");
            for (y, row) in c.step {
                assert!(*y < 12 && on_grid(row), "creature {i}, step row {y}");
                assert_ne!(c.rows[*y], *row, "creature {i}: its step changes row {y}");
            }
            for step in [false, true] {
                let rows = frame(c, step);
                assert!(rows.iter().any(|r| r.contains('#')) && rows.iter().any(|r| r.contains('=')), "creature {i}: both tones in frame {}", step as u8);
            }
            assert!(seen.insert(c.rows), "creature {i} repeats another");
        }
    }

    #[test]
    fn opencode_s_creatures_and_palettes_are_the_spec_s_to_the_byte() {
        let spec = spec();
        assert_eq!(strings(&spec["palette"]["dark"]), super::OPENCODE_DARK);
        assert_eq!(strings(&spec["palette"]["light"]), super::OPENCODE_LIGHT);
        assert_eq!(spec["inner"]["fillOpacity"].as_f64(), super::OPENCODE_INNER.parse::<f64>().ok());
        let all = spec["creatures"].as_array().unwrap();
        assert_eq!(all.len(), 12);
        for (i, (c, want)) in super::OPENCODE_CREATURES.iter().zip(all).enumerate() {
            assert_eq!(want["index"].as_u64(), Some(i as u64));
            assert_eq!(strings(&want["rows"]), c.rows, "creature {i}'s rows");
            let step: std::collections::BTreeMap<usize, String> = want["step"].as_object().unwrap().iter().map(|(y, r)| (y.parse().unwrap(), r.as_str().unwrap().to_string())).collect();
            assert_eq!(step, c.step.iter().map(|(y, r)| (*y, r.to_string())).collect::<std::collections::BTreeMap<_, _>>(), "creature {i}'s step");
            // The very paths the web build draws, frame by frame, tone by tone.
            for (name, stepped) in [("rest", false), ("step", true)] {
                let rows = frame(c, stepped);
                assert_eq!(super::pixels_of(&rows, b'#'), want["paths"][name]["primary"].as_str().unwrap(), "creature {i}, {name}, frame");
                assert_eq!(super::pixels_of(&rows, b'='), want["paths"][name]["inner"].as_str().unwrap(), "creature {i}, {name}, block");
            }
        }
        // Claude's paths are the same function's, for `#`, byte for byte.
        for c in &super::CREATURES {
            assert_eq!(super::pixels(&c.rows), super::pixels_of(&c.rows, b'#'));
        }
    }

    #[test]
    fn opencode_s_test_vectors_pick_and_draw_as_the_spec_says() {
        let spec = spec();
        let keys: Vec<&str> = spec["creatures"].as_array().unwrap().iter().map(|c| c["key"].as_str().unwrap()).collect();
        let vectors = spec["fixtures"].as_array().unwrap();
        assert!(vectors.len() >= 6);
        let mut drawn = 0;
        for f in vectors {
            let id = f["id"].as_str().unwrap();
            let h = super::hash(id);
            let (creature, colour) = ((h % 12) as usize, ((h / 12) % 12) as usize);
            assert_eq!(h as u64, f["hash"].as_u64().unwrap(), "{id}'s hash");
            assert_eq!((creature as u64, colour as u64), (f["creature"].as_u64().unwrap(), f["colour"].as_u64().unwrap()), "{id}");
            assert_eq!(keys[creature], f["creatureKey"].as_str().unwrap(), "{id}");
            assert_eq!((super::OPENCODE_DARK[colour], super::OPENCODE_LIGHT[colour]), (f["dark"].as_str().unwrap(), f["light"].as_str().unwrap()), "{id}");
            if let Some(svg) = f["svgDark16Rest"].as_str() {
                assert_eq!(super::svg(id, "opencode", 16., false, 0., false, None), svg, "{id}: dark, 16, at rest");
                drawn += 1;
            }
            if let Some(svg) = f["svgLight18Step"].as_str() {
                assert_eq!(super::svg(id, "opencode", 18., true, 400., true, None), svg, "{id}: light, 18, its step");
                drawn += 1;
            }
        }
        assert_eq!(drawn, 2, "the spec's two SVGs");
    }

    #[test]
    fn an_opencode_creature_steps_while_it_works_and_wears_its_account_s_shade() {
        let at = |live: bool, t: f64| super::svg("agent-1", "opencode", 18., live, t, false, None);
        let rest = at(false, 0.);
        assert_eq!((at(true, 0.), at(true, 399.), at(true, 800.)), (rest.clone(), rest.clone(), rest.clone()));
        let step = at(true, 400.);
        assert_ne!(step, rest);
        assert_eq!((at(true, 799.), at(true, 1200.)), (step.clone(), step.clone()));
        assert_eq!(at(false, 400.), rest, "still, it rests");
        // Two pictures a cycle, whatever the clock says (paint.rs rasterizes each once).
        let frames: std::collections::BTreeSet<String> = (0..1600).map(|t| super::svg("a-1", "opencode", 18., true, t as f64, false, None)).collect();
        assert_eq!(frames.len(), 2);
        // Its own light palette, and none of Claude's light filter.
        let light = super::svg("agent-1", "opencode", 16., false, 0., true, None);
        assert!(light.contains(r##"<g fill="#6B5E52">"##) && !light.contains("filter"));
        // With the switch on, its account's shade on the frame, the same at .38 on the block.
        for p in &PRESETS {
            let tones = Tones::new(p.mark, p.light_mark);
            for light in [false, true] {
                for i in 0..24 {
                    let id = format!("agent-{i}");
                    let shade = tones.shade(((super::hash(&id) / 12) % 12) as usize, light);
                    let svg = super::svg(&id, "opencode", 18., true, 400., light, Some(&tones));
                    assert!(svg.contains(&format!("<g fill=\"{}\">", shade.fill)) && svg.contains(r#"<path fill-opacity="0.38" d="M"#) && !svg.contains("url(#"), "{} {id}", p.id);
                }
            }
        }
    }

    #[test]
    fn opencode_s_graphite_keeps_three_to_one_on_its_pages() {
        let ratio = |a: &str, b: &str| {
            let (x, y) = (luminance(a), luminance(b));
            (x.max(y) + 0.05) / (x.min(y) + 0.05)
        };
        for (dark, light) in super::OPENCODE_DARK.iter().zip(super::OPENCODE_LIGHT) {
            for ground in ["#050505", "#0d0d0d", "#141414"] {
                assert!(ratio(dark, ground) >= 3., "{dark} on {ground}: {:.2}", ratio(dark, ground));
            }
            for ground in ["#ffffff", "#f5f5f5"] {
                assert!(ratio(light, ground) >= 3., "{light} on {ground}: {:.2}", ratio(light, ground));
            }
        }
    }

    #[test]
    fn resvg_draws_the_recessed_block_at_its_inner_tone() {
        // As paint.rs rasterizes a mark: resvg at the mark's size. "agent-1" is Cubo in Pietra
        // (#A99C90): row 3 is `.#========#.`, so x 1 is frame, 2 to 9 the block, 0 a hole.
        let svg = super::svg("agent-1", "opencode", 24., false, 0., false, None);
        let tree = resvg::usvg::Tree::from_str(&svg, &resvg::usvg::Options::default()).unwrap();
        let mut pixmap = resvg::tiny_skia::Pixmap::new(24, 24).unwrap();
        resvg::render(&tree, resvg::tiny_skia::Transform::identity(), &mut pixmap.as_mut());
        let at = |x: u32, y: u32| pixmap.pixel(x * 2 + 1, y * 2 + 1).unwrap().demultiply();
        let (frame, block, hole) = (at(1, 3), at(4, 3), at(0, 3));
        assert_eq!((frame.red(), frame.green(), frame.blue(), frame.alpha()), (0xA9, 0x9C, 0x90, 255));
        assert!((block.alpha() as i32 - 97).abs() <= 1, "the block at .38: {}", block.alpha());
        assert!([(block.red(), 0xA9), (block.green(), 0x9C), (block.blue(), 0x90)].iter().all(|(c, w)| (*c as i32 - *w).abs() <= 1), "the block in the frame's colour");
        assert_eq!(hole.alpha(), 0);
    }
}
