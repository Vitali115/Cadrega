"""Exercise side-composer routing without running the macOS shell."""
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

review = Path(__file__).resolve().parent
shell = review.parent / "src"
clean, = sys.argv[1:]  # Path to the clean command launcher.


def method(file, signature):
    source = (shell / file).read_text()
    indent = "    " if "\n    " + signature in source else ""
    start = source.index(indent + signature)
    end = source.index("\n" + indent + "}", start) + len(indent) + 2
    return source[start:end]


keyboard = (shell / "keyboard.rs").read_text().split("pub const OVERLAY", 1)[1]
keyboard = "pub const OVERLAY" + keyboard.split("/// The keyboard as", 1)[0]

fixture = """
use serde_json::Value;
use std::collections::HashMap;

mod column { pub const COMPOSER: &str = "composer"; }
mod side { pub const SIDE_COMPOSER: &str = "composer:side"; }
mod notch { pub const NOTCH: &str = "notch"; }
use side::SIDE_COMPOSER;

#[derive(Default)]
struct Line {
    generation: u64,
    generations: HashMap<String, u64>,
    epochs: HashMap<String, u64>,
    chats: HashMap<String, String>,
}
impl Line { WIRE }
TYPED

#[derive(Default)]
struct Helper(Line);
impl Helper {
    fn set_chat(&mut self, id: &str, chat: &str) {
        self.0.chats.insert(id.into(), chat.into());
    }
}
#[derive(Default)]
struct Text;
impl Text { fn reset(&mut self) {} }
#[derive(Default)]
struct Surfaces {
    focused: Option<String>,
    text: Text,
    context: Value,
}
impl Surfaces {
    fn finish_composition(&self, _: &Helper, _: &str) {}
    fn context(&mut self, _: &Helper, _: &str, v: Value) {
        if v.get("composer").is_some() { self.context = v; }
    }
}

#[derive(Default)]
struct Sidebar { directory: String }
#[derive(Default)]
struct Side {
    told: Option<(String, i32, i32, i32)>,
    generation: u64,
    since: u64,
    band: Option<()>,
}
struct Rect { w: f32, h: f32 }
#[derive(Default)]
struct Shell { side: Side, surfaces: Surfaces, helper: Helper, sidebar: Sidebar }
impl Shell { SIDE_TELL }

KEYBOARD

#[test]
fn a_ready_side_composer_stamps_its_conversation_on_text_return_and_paste() {
    let mut shell = Shell::default();
    let mut open = serde_json::json!({"type":"surface.open","id":SIDE_COMPOSER});
    assert!(shell.helper.0.wire(&mut open));
    shell.side_tell("child", Rect {w:640.,h:480.}, 1.);
    assert_eq!(shell.surfaces.context["composer"]["front"], "child");
    for mut packet in [
        serde_json::json!({"type":"surface.commit","id":SIDE_COMPOSER,"text":"x"}),
        serde_json::json!({"type":"surface.input","id":SIDE_COMPOSER,"event":{"type":"rawKeyDown","keyCode":"Enter"}}),
        serde_json::json!({"type":"surface.key","id":SIDE_COMPOSER,"commands":["paste"]}),
    ] {
        assert!(shell.helper.0.wire(&mut packet));
        assert_eq!(packet.get("chat").and_then(Value::as_str), Some("child"), "{packet}");
    }
}

#[test]
fn a_side_chats_handoff_has_a_keyboard_path_before_the_first_footer_is_placed() {
    let scene = Scene {layer:false, settings:false, pano:false, front:"side:child",
        composer:SIDE_COMPOSER, bot:None, composer_meant:false};
    let pages = |id: &str| Some(Page{generation:1, ready:true, placed:id == column::COMPOSER});
    let old = Pressed::Page{id:column::COMPOSER.into(), generation:1, chat:"parent".into()};
    let got = owner(&scene, Some(&old), pages);
    assert_ne!(got, Some(column::COMPOSER), "an edit for the child must not reach the parent");
    assert_eq!(got, Some(SIDE_COMPOSER), "nobody takes the first key during the handoff");
}
"""
fixture = (fixture.replace("WIRE", method("helper.rs", "fn wire("))
           .replace("TYPED", method("helper.rs", "fn typed("))
           .replace("SIDE_TELL", method("side.rs", "fn side_tell("))
           .replace("KEYBOARD", keyboard))
with TemporaryDirectory(dir=review) as folder:
    root = Path(folder)
    (root / "src").mkdir()
    (root / "src/lib.rs").write_text("#![cfg(test)]\n" + fixture)
    (root / "Cargo.toml").write_text('[package]\nname="chat-doppia-review"\nversion="0.0.0"\nedition="2024"\n[workspace]\n[dependencies]\nserde_json="1"\n')
    run = subprocess.run([clean, "cargo", "test", "--offline", "--manifest-path", str(root / "Cargo.toml"), "--target-dir", str(root / "target")])
    raise SystemExit(run.returncode)
