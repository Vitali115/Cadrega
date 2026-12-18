//! Exercise the real motion clock and both consumers of its geometry. There
//! are 36 intervals in a 300 ms flight at 120 Hz, plus the take-off frame.
use super::{ChromeMotion, Positions, State, smooth};
use crate::composer::{Placement, host::{docked_span, footer_span}};
use crate::layout::{DIVIDER, EDGE, Frame, PANEL_EDGE, RAIL, View};
use crate::motion::Rect;
use crate::poses::{self, Pose, SUMMARY_INSET};
use crate::surfaces::{Place, Surfaces};
use std::time::{Duration, Instant};

fn frame(width: f32, rail: bool, sidebar_open: bool) -> Frame {
    Frame { width, height: 900., sidebar: 320., sidebar_open, rail, panel: 820., panel_open: false,
        view: View::Side, swapped: false, aside: 0., moving: None, chrome: None }
}

fn fly(to: Frame) -> Vec<Frame> {
    let mut m = ChromeMotion::default();
    let t = Instant::now();
    m.settle(State { rail: to.rail, collapsed: to.sidebar_open });
    m.go(State { rail: to.rail, collapsed: !to.sidebar_open }, &Positions::new(), Positions::new(), &[], &[], t);
    (0..=36).map(|k| {
        let n = m.step(t + Duration::from_secs_f64(k as f64 / 120.));
        assert_eq!(n.is_some(), k < 36);
        Frame { chrome: n.map(|n| m.chrome(&n)), ..to }
    }).collect()
}

fn near(a: f32, b: f32) {
    assert!((a - b).abs() < 0.002, "{a} ≠ {b}");
}

fn center(f: Frame, summary: bool) -> f32 {
    let c = f.regions().chat.unwrap();
    let span = footer_span(Placement::Main, false, c.w, f.width);
    let dock = Some(poses::moving_dock(&f, c.w, if summary { 1. } else { 0. }));
    let (left, w) = docked_span(span, dock);
    c.x + left + w / 2.
}

#[test]
fn normal_full_at_120_hz_never_kicks_the_composer_or_the_summary_backwards() {
    for width in [1000., 1035., 1240., 1354., 1355., 1440., 1590., 2048.] {
        for rail in [true, false] {
            for opening in [true, false] {
                let to = frame(width, rail, opening);
                let from = Frame { sidebar_open: !opening, ..to };
                let right = width - if rail { EDGE } else { 0. };
                let dir = if opening { 1. } else { -1. };
                let mut last = [center(from, false), center(from, true)];
                for (i, f) in fly(to).into_iter().enumerate() {
                    let r = f.regions();
                    let chat = r.chat.unwrap();
                    let p = smooth(i as f32 / 36.);
                    let x = from.regions().workspace.lerp(to.regions().workspace, p).x;
                    near(chat.x, x);
                    near(chat.x + chat.w, right);
                    near(r.sidebar.x + r.sidebar.w, x);
                    let card = poses::summary_place(Pose::NormalFull, chat, r.workspace, None, f.height);
                    near(card.x + card.w, right - SUMMARY_INSET);
                    // One width throughout: the chrome only moves it, never resizes its window.
                    near(card.w, poses::SUMMARY_W);
                    for (n, summary) in [false, true].into_iter().enumerate() {
                        let at = center(f, summary);
                        let a = center(from, summary);
                        near(at, a + (center(to, summary) - a) * p);
                        let step = (at - last[n]) * dir;
                        assert!((-0.002..=18.).contains(&step), "frame {i} step {step}, summary {summary}, {f:?}");
                        if i == 0 { near(at, last[n]); }
                        last[n] = at;
                    }
                    // Left title and bar move from/to the tools' edge. Actions
                    // at the far end have no second translation to apply.
                    if let Some(row) = crate::titlebar::row(f) {
                        let usage = row.buttons.iter().find(|t| t.id == "tb-usage").unwrap();
                        let open = f.sidebar + if rail { RAIL - 76. } else { -78. };
                        near(usage.left, open + (166. - open) * f.phase().c);
                        assert!(row.buttons.iter().all(|t| t.left >= 94. && t.left + crate::titlebar::TOOL < right));
                    }
                    for pad in [20., 12.] {
                        let title = chat.x + crate::titlebar::inset(f.phase(), pad, false);
                        let open = f.sidebar + RAIL * f.phase().p + pad;
                        near(title, open + (220. - open) * f.phase().c);
                    }
                }
            }
        }
    }
}

#[test]
fn split_and_full_at_120_hz_share_the_live_edges_even_across_a_width_limit() {
    for opening in [true, false] {
        for swapped in [true, false] {
            for view in [View::Side, View::Full] {
                let to = Frame { panel_open: true, view, swapped, ..frame(1360., true, opening) };
                let from = Frame { sidebar_open: !opening, ..to }.regions();
                let end = to.regions();
                for (k, f) in fly(to).into_iter().enumerate() {
                    let r = f.regions();
                    let (strip, body) = (r.strip.unwrap(), r.body.unwrap());
                    let p = smooth(k as f32 / 36.);
                    let expected = from.body.unwrap().lerp(end.body.unwrap(), p);
                    near(body.x, expected.x);
                    near(body.w, expected.w);
                    near(strip.x, body.x);
                    near(strip.w, body.w);
                    near(r.workspace.x + r.workspace.w, f.width - EDGE);
                    if let Some(chat) = r.chat {
                        let d = r.divider.unwrap();
                        near(d.x, from.divider.unwrap().lerp(end.divider.unwrap(), p).x);
                        near(chat.w + DIVIDER + PANEL_EDGE + body.w, r.workspace.w);
                        let last = if swapped { chat } else { body };
                        near(last.x + last.w, f.width - EDGE);
                    } else {
                        near(body.x + body.w, f.width - EDGE);
                        for pose in [Pose::FullChat, Pose::FullTab] {
                            let card = poses::summary_place(pose, r.workspace, r.workspace, r.strip, f.height);
                            near(card.x + card.w, f.width - EDGE - if pose == Pose::FullChat { SUMMARY_INSET } else { poses::SUMMARY_TAB_INSET });
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn panoramica_glides_at_120_hz_even_when_windows_change_rows() {
    let mut changed_row = false;
    for opening in [false, true] {
        for tabs in 1..=12 {
            let to = Frame { panel_open: true, panel: 540., ..frame(1430., false, opening) };
            let mut grids = crate::pano::Grids::default();
            let start = grids.layout(Frame { sidebar_open: !opening, ..to }, true, tabs);
            let end = grids.layout(to, true, tabs);
            changed_row |= start.iter().zip(end.iter()).any(|(a, b)| a.1 != b.1);
            for (i, f) in fly(to).into_iter().enumerate() {
                let grid = grids.layout(f, true, tabs);
                let workspace = f.regions().workspace;
                for (j, &(r, row)) in grid.iter().enumerate() {
                    near(row, start[j].1 + (end[j].1 - start[j].1) * smooth(i as f32 / 36.));
                    let Rect { x, y, w, h } = start[j].0.lerp(end[j].0, smooth(i as f32 / 36.));
                    near(r.x, x);
                    near(r.y, y);
                    near(r.w, w);
                    near(r.h, h);
                    assert!(r.x >= workspace.x + 23.99 && r.x + r.w <= f.width - 23.99);
                }
            }
        }
    }
    assert!(changed_row);
}

#[test]
fn reversing_the_sidebar_keeps_the_live_velocity_acceleration_and_page() {
    let mut m = ChromeMotion::default();
    let t = Instant::now();
    let state = |collapsed| State { rail: true, collapsed };
    m.settle(state(false));
    m.go(state(true), &Positions::new(), Positions::new(), &[], &[], t);
    let at = t + Duration::from_millis(126);
    let n = m.step(at).unwrap();
    let before = Frame { chrome: Some(m.chrome(&n)), ..frame(1360., true, false) };
    let (v, a) = (m.cv, m.ca);
    m.go(state(false), &Positions::new(), Positions::new(), &[], &[], at);
    let n = m.step(at).unwrap();
    let after = Frame { chrome: Some(m.chrome(&n)), sidebar_open: true, ..before };
    near(m.cv, v);
    near(m.ca, a);
    near(center(before, true), center(after, true));
    near(before.page_frame().regions().workspace.w, after.page_frame().regions().workspace.w);
    let mut x = center(after, true);
    let mut returning = false;
    for k in 1..=36 {
        let n = m.step(at + Duration::from_secs_f64(k as f64 / 120.));
        let f = Frame { chrome: n.map(|n| m.chrome(&n)), ..after };
        let next = center(f, true);
        if k == 1 { assert!(next < x); }
        if returning { assert!(next >= x - 0.002); }
        returning |= next > x;
        x = next;
    }
    assert!(returning);
    assert!(!m.moving());
    near(x, center(frame(1360., true, true), true));
}

#[test]
fn electron_at_120_hz_only_receives_endpoint_sizes_including_zoomed_browser_tabs() {
    use crate::{helper::Helper, protocol::SurfaceQuery};
    use std::io::{BufRead, BufReader};
    for opening in [true, false] {
        for view in [View::Full, View::Side] {
            let to = Frame { view, panel_open: true, ..frame(1360., false, opening) };
            let from = Frame { sidebar_open: !opening, ..to };
            let (helper, wire) = Helper::piped();
            let mut pages = Surfaces::new();
            pages.set_zoom(1.25);
            let b = from.regions().body.unwrap();
            pages.open_browser(&helper, "tab:web", "web", "a", None, (b.w, b.h));
            pages.open(&helper, "tab:app", SurfaceQuery::Tab { tab: "app".into(), conversation: "a".into() }, (b.w, b.h));
            for f in fly(to) {
                let b = f.regions().body.unwrap();
                let wide = f.page_frame().regions().body.unwrap();
                let place = Place::at_home(b.x, b.y, b.w, b.h).reveal(wide.w, 1.);
                near(place.shown().2, b.w);
                near(place.origin().0 + place.size.0, f.width);
                for id in ["tab:web", "tab:app"] {
                    pages.resize(&helper, id, place.size);
                }
            }
            drop(helper);
            let sizes: Vec<_> = BufReader::new(wire).lines().map(|line| serde_json::from_str::<serde_json::Value>(&line.unwrap()).unwrap())
                .filter(|m| m["type"] == "surface.size").collect();
            assert_eq!(sizes.len(), 2, "{sizes:?}");
            let w = to.regions().body.unwrap().w;
            for (id, zoom) in [("tab:web", 1.25), ("tab:app", 1.)] {
                let msg = sizes.iter().find(|m| m["id"].as_str().and_then(|v| v.split('#').next()) == Some(id)).unwrap();
                near(msg["width"].as_f64().unwrap() as f32, (w * zoom).round());
            }
        }
    }
}
