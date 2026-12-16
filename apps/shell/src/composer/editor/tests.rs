use super::{
    Command, ComposerEditor, EditorConstraints, EditorEvent, EditorPaste, EditorStyle, MentionSpan, Motion,
    PASTED_TEXT_FILE_CHARS, classify_text, next_grapheme, next_word, paste_payload, previous_grapheme,
    previous_word, text_first, within,
};
use gpui::{
    Bounds, Context, EntityInputHandler, Image, TestAppContext, Window, black, font, point, px,
    size,
};
use std::{cell::Cell, rc::Rc};

fn editor(test: impl FnOnce(&mut ComposerEditor, &mut Window, &mut Context<ComposerEditor>)) {
    let mut app = TestAppContext::single();
    let (view, cx) = app.add_window_view(build);
    cx.update(|w, cx| view.update(cx, |e, cx| test(e, w, cx)));
}
fn build(w: &mut Window, cx: &mut Context<ComposerEditor>) -> ComposerEditor {
    ComposerEditor::new(
        "Type".into(),
        EditorStyle {
            font: font("Menlo"),
            font_size: px(14.),
            line_height: px(20.),
            padding: px(2.),
            max_lines: 2,
            max_height: px(200.),
            text: black(),
            placeholder: black(),
            caret: black(),
            selection: black(),
            marked_underline: black(),
        },
        EditorConstraints {
            width: px(100.),
            max_height: px(200.),
            zoom: 1.,
        },
        w,
        cx,
    )
}

#[test]
fn utf8_and_grapheme_boundaries_survive_stale_and_reversed_ranges() {
    let text = "👨‍👩‍👧‍👦e\u{301}漢";
    for a in 0..text.len() + 4 {
        for b in 0..text.len() + 4 {
            assert!(text.get(within(text, &(a..b))).is_some());
        }
    }
    let family = "👨‍👩‍👧‍👦".len();
    assert_eq!(next_grapheme(text, 0), family);
    assert_eq!(next_grapheme(text, family), family + 3);
    assert_eq!(previous_grapheme(text, family), 0);
    assert_eq!(previous_word("one two", 7), 4);
    assert_eq!(next_word("one two", 3), 7);
}
#[test]
fn composition_echo_commit_cancel_and_submit() {
    let submits = Rc::new(Cell::new(0));
    let observed = submits.clone();
    editor(move |e, w, cx| {
        cx.subscribe_self(move |_, event, _| {
            if matches!(event, EditorEvent::Submit) {
                observed.set(observed.get() + 1)
            }
        })
        .detach();
        e.sync_external("abc", 4, false, cx);
        e.replace_and_mark_text_in_range(None, "😀に", Some(2..3), w, cx);
        assert_eq!(e.marked_text_range(w, cx), Some(3..6));
        assert_eq!(e.selected_text_range(false, w, cx).unwrap().range, 5..6);
        e.command(Command::Submit, cx);
        e.sync_external("abc😀に", 5, false, cx);
        assert_eq!(e.selection(), 7..10);
        assert_eq!(e.undo.len(), 1);
        assert!(e.marked.is_some());
        e.replace_text_in_range(None, "日", w, cx);
        assert_eq!(e.text(), "abc日");
        assert!(e.marked.is_none());
        e.history(false, cx);
        assert_eq!(e.text(), "abc");
        e.replace_and_mark_text_in_range(None, "未", None, w, cx);
        e.replace_and_mark_text_in_range(None, "", None, w, cx);
        assert_eq!(e.text(), "abc");
        assert!(e.marked.is_none());
        e.command(Command::Submit, cx);
    });
    assert_eq!(submits.get(), 1);
}
#[test]
fn wrapped_rows_preferred_x_and_ime_geometry_with_scroll() {
    editor(|e, w, cx| {
        e.sync_external("abcdefg\nx\nabcdefg\n", 0, false, cx);
        assert_eq!(e.rows.len(), 4);
        assert!(e.is_multiline());
        assert_eq!(e.measured_height(), px(44.));
        e.position(5, false, cx);
        e.motion(Motion::Down, false, cx);
        assert_eq!(e.state.caret, 9);
        e.motion(Motion::Down, false, cx);
        assert_eq!(e.state.caret, 15);
        assert!(e.scroll > px(0.));
        let bounds = Bounds::new(point(px(50.), px(90.)), size(px(100.), e.measured_height()));
        let caret = e.bounds_for_range(15..15, bounds, w, cx).unwrap();
        assert_eq!(e.character_index_for_point(caret.origin, w, cx), Some(15));
        assert!(bounds.contains(&caret.origin));
        e.motion(Motion::Up, true, cx);
        assert_eq!(e.selection(), 9..15);
        e.sync_external("ab 👨‍👩‍👧‍👦漢 e\u{301}\n", 2, false, cx);
        e.set_constraints(EditorConstraints {
            width: px(8.),
            ..e.constraints
        });
        assert!(e.rows.len() > 2);
        assert!(e.rows.iter().any(|r| r.line.text == "👨‍👩‍👧‍👦"));
        assert!(e.rows.iter().any(|r| r.line.text == "e\u{301}"));
        assert_eq!(e.rows.last().unwrap().start, e.text().len());
    });
}
#[test]
fn mouse_selection_history_and_read_only() {
    editor(|e, w, cx| {
        e.sync_external("one two\nend", 0, false, cx);
        let point_at = |e: &ComposerEditor, i: usize| e.origin(0) + point(e.rows[0].x(i), px(1.));
        e.mouse(point_at(e, 1), 1, false, cx);
        assert_eq!(e.selection(), 1..1);
        e.mouse(point_at(e, 5), 1, true, cx);
        assert_eq!(e.selection(), 1..5);
        e.mouse(point_at(e, 5), 2, false, cx);
        assert_eq!(e.selection(), 4..7);
        e.mouse(point_at(e, 5), 3, false, cx);
        assert_eq!(e.selection(), 0..7);
        e.sync_external("", 1, false, cx);
        e.replace_text_in_range(None, "a", w, cx);
        e.replace_text_in_range(None, "b", w, cx);
        e.command(Command::Newline, cx);
        e.history(false, cx);
        assert_eq!(e.text(), "ab");
        e.history(false, cx);
        assert_eq!(e.text(), "");
        e.history(true, cx);
        assert_eq!(e.text(), "ab");
        e.sync_external("ab", 3, true, cx);
        e.command(Command::SelectAll, cx);
        e.command(Command::Copy, cx);
        assert_eq!(
            cx.read_from_clipboard().and_then(|c| c.text()).as_deref(),
            Some("ab")
        );
        for cmd in [
            Command::Newline,
            Command::Cut,
            Command::Delete(Motion::Left),
            Command::Undo,
            Command::Paste,
        ] {
            e.command(cmd, cx);
        }
        e.replace_and_mark_text_in_range(None, "x", None, w, cx);
        e.replace_text_in_range(None, "x", w, cx);
        assert_eq!(e.text(), "ab");
        assert_eq!(e.selection(), 0..2);
        assert!(e.marked.is_none());
    });
}
#[test]
fn clipboard_threshold_counts_utf16_and_preserves_images() {
    let long = "😀".repeat(PASTED_TEXT_FILE_CHARS / 2);
    assert_eq!(
        paste_payload(long.clone().into()),
        Some(EditorPaste::LongText(long))
    );
    assert_eq!(
        paste_payload("abc".to_owned().into()),
        Some(EditorPaste::Text("abc".into()))
    );
    let image = Image::empty();
    assert_eq!(
        paste_payload(image.clone().into()),
        Some(EditorPaste::Image(image))
    );
}

#[test]
fn keyboard_dispatch_and_mention_notifications() {
    let mut app = TestAppContext::single();
    app.update(|cx| cx.bind_keys(super::bindings()));
    let (view, cx) = app.add_window_view(build);
    let events = Rc::new(std::cell::RefCell::new(Vec::new()));
    let seen = events.clone();
    cx.update(|w, cx| {
        view.update(cx, |e, cx| {
            cx.subscribe_self(move |_, event, _| match event {
                EditorEvent::MentionQuery(Some(span)) => seen.borrow_mut().push(span.query.clone()),
                EditorEvent::Newline => seen.borrow_mut().push("newline".into()),
                EditorEvent::StashShortcut => seen.borrow_mut().push("stash".into()),
                EditorEvent::ModelPickerShortcut => seen.borrow_mut().push("model".into()),
                EditorEvent::Cancel => seen.borrow_mut().push("escape".into()),
                _ => {}
            })
            .detach();
            e.focus.focus(w);
            e.replace_text_in_range(None, "😀 @pro", w, cx);
        })
    });
    cx.simulate_keystrokes("shift-enter alt-enter cmd-s ctrl-shift-m escape cmd-up shift-cmd-down");
    view.update(cx, |e, _| {
        assert_eq!(e.text(), "😀 @pro\n\n");
        assert_eq!(e.selection(), 0..e.text().len());
    });
    assert_eq!(
        events.borrow().as_slice(),
        ["pro", "newline", "newline", "stash", "model", "escape"]
    );
}

#[test]
fn separate_native_pasteboard_items_preserve_file_and_text() {
    use cocoa::{
        base::{BOOL, YES, id, nil},
        foundation::NSString,
    };
    use objc::{class, msg_send, sel, sel_impl};
    unsafe {
        let board: id = msg_send![class!(NSPasteboard), pasteboardWithUniqueName];
        let string = |s: &str| {
            let name = NSString::alloc(nil).init_str(s);
            let obj: id = msg_send![name, autorelease];
            obj
        };
        let url: id = msg_send![class!(NSURL),fileURLWithPath:string("/tmp/editor-fixture")];
        let objects: id = msg_send![class!(NSMutableArray),arrayWithObject:url];
        let _: () = msg_send![objects,addObject:string("composer")];
        let wrote: BOOL = msg_send![board,writeObjects:objects];
        let result = super::read_pasteboard(board, true);
        let _: () = msg_send![board, releaseGlobally];
        assert_eq!(wrote, YES);
        assert_eq!(
            result,
            Some(EditorPaste::Mixed(vec![
                EditorPaste::File("/tmp/editor-fixture".into()),
                EditorPaste::Text("composer".into())
            ]))
        );
    }
}

#[test]
fn folder_drop_appends_a_separate_quoted_path_after_the_prompt() {
    editor(|e, _, cx| {
        e.insert_paste_text("inspect", cx);
        e.append_folder(std::path::Path::new("/a folder"), cx);
        e.append_folder(std::path::Path::new("/b"), cx);
        assert_eq!(e.text(), "inspect \"/a folder\" /b ");
    });
}

#[test]
fn image_drag_reads_the_item_without_a_file_url() {
    use cocoa::{base::{id, nil}, foundation::NSString};
    use objc::{class, msg_send, sel, sel_impl};
    unsafe {
        let board: id = msg_send![class!(NSPasteboard), pasteboardWithUniqueName];
        let kind: id = NSString::alloc(nil).init_str("public.png");
        let bytes = [1u8, 2, 3];
        let data: id = msg_send![class!(NSData), dataWithBytes:bytes.as_ptr() length:bytes.len()];
        let _: cocoa::base::BOOL = msg_send![board, setData:data forType:kind];
        let image = super::read_drag_images(board);
        let _: () = msg_send![kind, release];
        let _: () = msg_send![board, releaseGlobally];
        assert!(matches!(image, Some(EditorPaste::Image(i)) if i.bytes == bytes));
    }
}


#[test]
fn a_draft_taller_than_its_box_scrolls_inside_it_and_keeps_the_caret_in_sight() {
    editor(|e, w, cx| {
        e.set_style(EditorStyle { max_lines: 256, max_height: px(100_000.), ..e.style.clone() });
        // The composer's field holds three rows of 20 and the padding: the rest scrolls.
        e.set_constraints(EditorConstraints { width: px(100.), zoom: 1., max_height: px(64.) });
        let text = (0..20).map(|i| format!("l{i}")).collect::<Vec<_>>().join("\n");
        e.sync_external(&text, 1, false, cx);
        assert_eq!(e.content_height(), px(4. + 20. * 20.), "the layout reads the whole text");
        assert_eq!(e.measured_height(), px(64.), "the box shown stops at the field's");
        assert_eq!(e.scroll, px(404. - 64.), "the caret at the end is in sight");
        let bounds = Bounds::new(point(px(10.), px(500.)), size(px(100.), e.measured_height()));
        let end = e.text().encode_utf16().count();
        let caret = e.bounds_for_range(end..end, bounds, w, cx).unwrap();
        assert!(bounds.contains(&caret.origin) && caret.bottom() <= bounds.bottom(), "{caret:?} in {bounds:?}");
        // The input method's rectangle for a row scrolled away stays in the box shown.
        let first = e.bounds_for_range(0..0, bounds, w, cx).unwrap();
        assert!(first.origin.y >= bounds.top() && first.bottom() <= bounds.bottom(), "{first:?}");
        assert_eq!(e.character_index_for_point(caret.origin, w, cx), Some(end));
        // The wheel: within the text, never past either end.
        e.scroll_by(px(-100.));
        assert_eq!(e.scroll, px(240.));
        e.scroll_by(px(-10_000.));
        assert_eq!(e.scroll, px(0.));
        e.scroll_by(px(10_000.));
        assert_eq!(e.scroll, px(340.));
        // The caret moved to the start brings the text back to it; typing at the end follows it.
        e.command(Command::Move(Motion::Start, false), cx);
        assert_eq!(e.scroll, px(0.));
        e.command(Command::Move(Motion::Finish, false), cx);
        e.replace_text_in_range(None, "\nmore", w, cx);
        assert_eq!(e.scroll, e.content_height() - e.measured_height());
        // A taller field shows more and scrolls less.
        e.set_constraints(EditorConstraints { width: px(100.), zoom: 1., max_height: px(1000.) });
        assert_eq!(e.measured_height(), e.content_height());
        assert_eq!(e.scroll, px(0.));
    });
}

#[test]
fn delete_shortcuts_take_a_word_or_the_rows_start() {
    let mut app = TestAppContext::single();
    app.update(|cx| cx.bind_keys(super::bindings()));
    let (view, cx) = app.add_window_view(build);
    cx.update(|w, cx| view.update(cx, |e, cx| {
        e.set_constraints(EditorConstraints { width: px(400.), ..e.constraints });
        e.focus.focus(w);
        e.replace_text_in_range(None, "one two three", w, cx);
    }));
    cx.simulate_keystrokes("alt-backspace");
    view.update(cx, |e, _| assert_eq!(e.text(), "one two "));
    cx.simulate_keystrokes("shift-backspace");
    view.update(cx, |e, _| assert_eq!(e.text(), "one two"));
    cx.simulate_keystrokes("cmd-left alt-delete");
    view.update(cx, |e, _| assert_eq!(e.text(), " two"));
    cx.update(|w, cx| view.update(cx, |e, cx| {
        e.sync_external("ab\ncd", 3, false, cx);
        let _ = w;
    }));
    cx.simulate_keystrokes("cmd-backspace");
    view.update(cx, |e, _| assert_eq!(e.text(), "ab\n", "⌘⌫ to the row's start"));
    cx.simulate_keystrokes("cmd-backspace");
    view.update(cx, |e, _| assert_eq!(e.text(), "ab", "at the start, the line break before"));
    cx.simulate_keystrokes("cmd-z");
    view.update(cx, |e, _| assert_eq!(e.text(), "ab\n"));
}

#[test]
fn a_paste_prefers_text_over_its_picture_and_reads_windows_line_breaks() {
    let image = EditorPaste::Image(Image::empty());
    assert_eq!(text_first(vec![image.clone(), EditorPaste::Text("A1\tB1".into())]), vec![EditorPaste::Text("A1\tB1".into())]);
    assert_eq!(text_first(vec![image.clone(), EditorPaste::Text("  ".into())]).len(), 2, "blank text is no text");
    assert_eq!(text_first(vec![image.clone()]), vec![image]);
    assert_eq!(classify_text("a\r\nb\rc".into()), EditorPaste::Text("a\nb\nc".into()));
    editor(|e, _, cx| {
        e.insert_paste_text("x\r\ny", cx);
        assert_eq!(e.text(), "x\ny");
    });
    // One pasteboard item holding a spreadsheet's cells as text and as a picture of them.
    use cocoa::{base::{id, nil}, foundation::NSString};
    use objc::{class, msg_send, sel, sel_impl};
    unsafe {
        let board: id = msg_send![class!(NSPasteboard), pasteboardWithUniqueName];
        let _: i64 = msg_send![board, clearContents];
        let png: id = NSString::alloc(nil).init_str("public.png");
        let utf8: id = NSString::alloc(nil).init_str("public.utf8-plain-text");
        let bytes = [9u8, 8, 7];
        let data: id = msg_send![class!(NSData), dataWithBytes:bytes.as_ptr() length:bytes.len()];
        let words: id = NSString::alloc(nil).init_str("A1\tB1");
        let _: cocoa::base::BOOL = msg_send![board, setData:data forType:png];
        let _: cocoa::base::BOOL = msg_send![board, setString:words forType:utf8];
        let pasted = super::read_pasteboard(board, true);
        let dragged = super::read_drag_images(board);
        let _: () = msg_send![png, release];
        let _: () = msg_send![utf8, release];
        let _: () = msg_send![words, release];
        let _: () = msg_send![board, releaseGlobally];
        assert_eq!(pasted, Some(EditorPaste::Text("A1\tB1".into())), "a paste is the text");
        assert!(matches!(dragged, Some(EditorPaste::Image(i)) if i.bytes == bytes), "a drag of it is the picture");
    }
}

#[test]
fn a_mention_leaves_the_field_as_an_edit_with_its_caret_and_undo() {
    editor(|e, w, cx| {
        e.set_constraints(EditorConstraints { width: px(400.), ..e.constraints });
        e.sync_external("ciao @pro dopo", 1, false, cx);
        e.position(9, false, cx);
        let span = MentionSpan { range: 5..9, query: "pro".into() };
        assert!(e.take_mention(&span, cx));
        assert_eq!(e.text(), "ciao  dopo");
        assert_eq!(e.selection(), 5..5, "the caret where the mention was");
        // Synced back by the store with the same text: the caret stays.
        e.sync_external("ciao  dopo", 2, false, cx);
        assert_eq!(e.selection(), 5..5);
        e.history(false, cx);
        assert_eq!(e.text(), "ciao @pro dopo", "⌘Z brings it back");
        assert!(!e.take_mention(&MentionSpan { range: 0..3, query: "x".into() }, cx), "a stale span takes nothing");
        let _ = w;
    });
}

#[test]
fn a_wrapped_row_never_starts_with_the_space_that_ended_the_one_before() {
    editor(|e, _, cx| {
        e.sync_external("aaaa bbbb cccc dddd eeee ffff gggg", 1, false, cx);
        for width in (30..160).step_by(3) {
            e.set_constraints(EditorConstraints { width: px(width as f32), ..e.constraints });
            for (i, row) in e.rows.iter().enumerate().skip(1) {
                assert!(!row.line.text.starts_with(' '), "row {i} at {width}: {:?}", row.line.text);
            }
            assert_eq!(e.rows.iter().map(|r| r.line.text.to_string()).collect::<String>(), e.text());
        }
    });
}

#[test]
fn a_press_beside_the_text_brings_the_keyboard_and_the_caret() {
    editor(|e, w, cx| {
        e.sync_external("one\ntwo", 1, false, cx);
        e.bounds = Bounds::new(point(px(20.), px(30.)), size(px(100.), e.measured_height()));
        assert!(!e.focus.is_focused(w));
        // Above the text's box (the field's top padding): the first row.
        e.press(point(px(10.), px(5.)), w, cx);
        assert!(e.focus.is_focused(w));
        assert_eq!(e.selection(), 0..0);
        // Below it: the last row's end.
        e.press(point(px(400.), px(400.)), w, cx);
        assert_eq!(e.selection(), 7..7);
    });
}

#[test]
fn the_caret_blinks_in_halves_and_shows_whole_after_a_move() {
    use std::time::Duration;
    assert!(super::blink_on(Duration::from_millis(0)));
    assert!(super::blink_on(Duration::from_millis(529)));
    assert!(!super::blink_on(Duration::from_millis(531)));
    assert!(super::blink_on(Duration::from_millis(1061)));
    editor(|e, _, cx| {
        e.blink_epoch = std::time::Instant::now() - Duration::from_millis(600);
        e.position(0, false, cx);
        assert!(e.blink_epoch.elapsed() < Duration::from_millis(100), "a move restarts the blink lit");
    });
}

#[test]
fn edit_menu_shortcuts_work_alongside_global_app_bindings() {
    let mut app = TestAppContext::single();
    // Exact registration order from main.rs: app::bindings() runs after editor::bindings()
    // and maps cmd-a/cmd-c/cmd-v/cmd-x/cmd-z/shift-cmd-z to the shared Edit menu actions.
    app.update(|cx| {
        cx.bind_keys(crate::textfield::bindings());
        cx.bind_keys(super::bindings());
        cx.bind_keys(crate::app::bindings());
    });
    let (view, cx) = app.add_window_view(build);
    cx.update(|w, cx| view.update(cx, |e, cx| {
        e.set_constraints(EditorConstraints { width: px(400.), ..e.constraints });
        e.focus.focus(w);
        e.replace_text_in_range(None, "ciao cadrega", w, cx);
    }));
    cx.simulate_keystrokes("cmd-a");
    view.update(cx, |e, _| assert_eq!(e.selection(), 0.."ciao cadrega".len(), "cmd-a selects all"));
    cx.simulate_keystrokes("cmd-c");
    assert_eq!(cx.read_from_clipboard().and_then(|c| c.text()), Some("ciao cadrega".into()), "cmd-c copies");
    cx.simulate_keystrokes("cmd-x");
    view.update(cx, |e, _| assert_eq!(e.text(), "", "cmd-x cuts"));
    cx.simulate_keystrokes("cmd-z");
    view.update(cx, |e, _| assert_eq!(e.text(), "ciao cadrega", "cmd-z undoes"));
    cx.simulate_keystrokes("shift-cmd-z");
    view.update(cx, |e, _| assert_eq!(e.text(), "", "shift-cmd-z redoes"));
    cx.simulate_keystrokes("cmd-z");
    view.update(cx, |e, _| assert_eq!(e.text(), "ciao cadrega"));
    // Direct Edit menu action dispatch (as macOS OsAction sends via performKeyEquivalent:).
    cx.dispatch_action(crate::textfield::SelectAll);
    view.update(cx, |e, _| assert_eq!(e.selection(), 0.."ciao cadrega".len()));
    cx.dispatch_action(crate::textfield::Cut);
    view.update(cx, |e, _| assert_eq!(e.text(), ""));
    cx.dispatch_action(crate::app::Undo);
    view.update(cx, |e, _| assert_eq!(e.text(), "ciao cadrega"));
}

/// A keystroke shapes again only the paragraph it changed: the others are taken back from the
/// cache, at their new places, and read as a fresh shape would. The wrap width or the font's size
/// changed, every paragraph is shaped again.
#[test]
fn a_keystroke_shapes_only_the_paragraph_it_changed() {
    editor(|e, w, cx| {
        let paragraphs: Vec<String> = (0..12).map(|i| format!("paragrafo {i} con abbastanza parole da andare a capo")).collect();
        e.sync_external(&paragraphs.join("\n"), 1, false, cx);
        let shaped = e.paragraphs_shaped();
        let rows = e.rows.len();
        assert!(rows > 12, "long paragraphs wrap: {rows} rows");
        // The caret at the end of the 6th paragraph: one character typed there.
        let at = paragraphs[..6].iter().map(|p| p.len() + 1).sum::<usize>() - 1;
        e.state.anchor = at;
        e.state.caret = at;
        e.replace_text_in_range(None, "x", w, cx);
        assert_eq!(e.paragraphs_shaped(), shaped + 1, "only the paragraph typed in is shaped again");
        // What the cache gave back reads as a fresh shape of the whole text.
        let fresh = super::layout::shape(
            e.text(),
            (e.constraints.width - e.pad() * 2.).max(px(1.)),
            e.style.font_size * e.zoom(),
            e.run(e.style.text),
            &e.system,
        );
        assert_eq!(e.rows.len(), fresh.len());
        for (kept, made) in e.rows.iter().zip(&fresh) {
            assert_eq!((kept.start, kept.end()), (made.start, made.end()));
            assert_eq!(kept.line.text, made.line.text);
            assert_eq!(kept.x(kept.end()), made.x(made.end()));
        }
        // A newline in the middle of the 3rd paragraph splits it: its two halves are new, the
        // rest is kept.
        let middle = paragraphs[..2].iter().map(|p| p.len() + 1).sum::<usize>() + 10;
        e.state.anchor = middle;
        e.state.caret = middle;
        let before = e.paragraphs_shaped();
        e.command(Command::Newline, cx);
        assert_eq!(e.paragraphs_shaped(), before + 2);
        // Another width: every paragraph again.
        let before = e.paragraphs_shaped();
        let count = e.text().split('\n').count();
        assert_eq!(count, 13);
        e.set_constraints(EditorConstraints { width: px(160.), max_height: px(200.), zoom: 1. });
        assert_eq!(e.paragraphs_shaped(), before + count);
    });
}

/// An open composition says so to whoever holds the shared flag (the window's deferred save),
/// and the flag falls when the composition is committed, unmarked or replaced.
#[test]
fn the_composing_flag_follows_the_marked_text() {
    use std::sync::atomic::Ordering;
    editor(|e, w, cx| {
        let flag = e.composing_flag();
        assert!(!flag.load(Ordering::Acquire));
        e.replace_and_mark_text_in_range(None, "か", None, w, cx);
        assert!(e.composing() && flag.load(Ordering::Acquire));
        e.replace_and_mark_text_in_range(None, "かな", None, w, cx);
        assert!(flag.load(Ordering::Acquire));
        e.unmark_text(w, cx);
        assert!(!e.composing() && !flag.load(Ordering::Acquire), "committed as it is");
        assert_eq!(e.text(), "かな");
        e.replace_and_mark_text_in_range(None, "に", None, w, cx);
        e.replace_text_in_range(None, "日", w, cx);
        assert!(!flag.load(Ordering::Acquire), "committed as another text");
    });
}

/// The caret's blink wakes nothing while the field is not drawn: its clock stops at its next
/// tick, and the next frame that draws it with the keyboard starts it again.
#[cfg(test)]
#[test]
fn the_blink_stops_when_the_field_is_not_drawn() {
    let mut app = TestAppContext::single();
    let (view, cx) = app.add_window_view(build);
    cx.update(|w, _| w.activate_window());
    cx.run_until_parked();
    assert!(cx.update(|w, _| w.is_window_active()), "the window in front");
    cx.update(|w, cx| {
        view.update(cx, |e, cx| {
            e.focus.focus(w);
            e.painted = true;
            e.tick_blink(w, cx);
            assert!(e.blinking(), "focused in the window in front: it blinks");
        })
    });
    // Drawn since the start: the first tick lights the caret again.
    cx.executor().advance_clock(super::BLINK);
    cx.update(|_, cx| view.update(cx, |e, _| assert!(e.blinking())));
    // Not drawn since that tick: the next one stops the clock.
    cx.update(|_, cx| view.update(cx, |e, _| e.painted = false));
    cx.executor().advance_clock(super::BLINK);
    cx.update(|_, cx| view.update(cx, |e, _| assert!(!e.blinking(), "nothing drawn: no frame asked")));
    // Drawn again with the keyboard: it blinks again.
    cx.update(|w, cx| {
        view.update(cx, |e, cx| {
            e.painted = true;
            e.tick_blink(w, cx);
            assert!(e.blinking());
        })
    });
}

#[test]
fn slash_only_at_start_without_arguments_under_caret() {
    assert_eq!(super::slash_query("/", 1), Some(""));
    assert_eq!(super::slash_query("/pla text", 4), Some("pla"));
    assert_eq!(super::slash_query("x /go", 5), None);
    assert_eq!(super::slash_query("/a/b", 4), None);
    assert_eq!(super::slash_query("/go ", 4), None);
}
