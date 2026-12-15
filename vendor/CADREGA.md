# Vendored crates

Two crates of the native shell's ([docs/native-shell.md](../docs/native-shell.md)) are here with a change of ours, taken in by
`[patch.crates-io]` in the workspace's Cargo.toml. Each is the published crate as it is on
crates.io, without its examples and tests, with the change marked in its source by a comment
naming this file. To take a newer version: copy the new one in the same way, apply the change
again (below, in full), and run `cargo test -p cadrega-shell` and the shell's fidelity check
(`scripts/shell/fidelity.mjs`).

## gpui 0.2.2: single-line truncation cache invalidation

In `src/elements/text.rs`, `TextLayoutInner` previously cached `wrap_width` without tracking
`truncate_width`. For `WhiteSpace::Nowrap` text with `TextOverflow::Truncate` inside a flexible
container (`flex_1().min_w_0().truncate()`), Taffy's intrinsic `MaxContent` pass cached the full
untruncated layout with `wrap_width == None`, and the subsequent definite-width pass short-circuited
on `wrap_width.is_none()`, clipping mid-glyph instead of inserting `…`. Conversely, for an
auto-sized `.min_w_0().truncate()` child inside a `flex_1()` container (whose `flex_basis: 0%`
causes Taffy to probe at `0 px` before resolving growth), short-circuiting on
`truncate_width.is_none()` reused the `0 px` `"…"` layout during the later `MaxContent` pass, and
mutating the captured `runs` vector in place inside `line_wrapper.truncate_line` left later wider
passes with truncated run lengths. Tracking `truncate_width` on `TextLayoutInner`, hitting the
cache only on an exact `truncate_width` match (or an untruncated cached layout whose shaped width
already fits within the requested definite `truncate_width`), and cloning `runs` per measure pass
restores both full short labels and clean ellipsis truncation.

## gpui 0.2.2 frame diagnostic

The optional `frame-probe` Cargo feature counts display ticks, actual draws, next-frame callbacks,
animation requests, notifications and explicit refreshes. `track_caller` preserves the shell
call site through the context adapters. The shell enables and reads counters only in its
diagnostic window. Ordinary builds compile out the probes. The test platform also accepts
explicit display ticks and returns `HandleError::Unavailable` for its simulated native window.

## gpui 0.2.2 asynchronous macOS quit requests

Expose `App::on_quit_requested` and `App::finish_quit_request` in `src/app.rs`, with the two corresponding hooks in `Platform`. The AppKit delegate in `src/platform/mac/platform.rs` implements `applicationShouldTerminate:`. The callback may let termination proceed immediately or return `NSTerminateLater`. The application replies once it has settled its editor windows. Initiate `terminate:` from a timer in the common and modal-panel run-loop modes. AppKit can wait inside that call while the main dispatch queue delivers the answer. Dispatch `replyToApplicationShouldTerminate:` on the main queue after releasing the GPUI app borrow because AppKit can synchronously call the existing termination hook. `App::finish_quit_request_when` passes a one-shot decision to that queue. The main-thread callback evaluates it immediately before the Objective-C reply. The shell rechecks the ticket, its deadline and the Mach sleep offset there. An obsolete queued decision can leave a newer termination request pending. The original `applicationWillTerminate:` still owns final cleanup.

## gpui 0.2.2: a frame presented with the window's layers

The native timeline places pages (web islands) in its list's flow as Core Animation layers
over GPUI's drawing, moved as the list scrolls. GPUI presents its Metal drawable on its own,
outside the transaction that moves those layers, so the window server may show the list
scrolled and the page not yet (or the other way), a frame apart. `Window::set_present_with_layers`
(`src/window.rs`, `PlatformWindow`'s default does nothing) makes the display link's frame
(`step`, `src/platform/mac/window.rs`) one `CATransaction`, the shell's own transaction nested
in it, with the renderer's `presents_with_transaction` on for that frame: the drawable is
presented in the transaction, and the list and its pages reach the screen in the same frame.
It costs the wait for the GPU to schedule the frame (`waitUntilScheduled`); the shell turns it
on only while an island shows.

## gpui 0.2.2 (Apache-2.0, Zed Industries): a window zoom

The web build is one page that Chromium zooms as a whole (⌘+ and ⌘−; the person's is 110 %).
In the shell the pages are still Chromium's, zoomed by it, and the chrome is GPUI's, which has
no zoom: drawn at 100 % beside pages at 110 %, nothing meets. Scaling every length of the
chrome by hand would touch every `px()` of the shell and every pointer position it reads;
GPUI's own transform does not exist for windows. Chromium zooms by multiplying the device
scale factor (zoom-for-DSF): the page is laid out in CSS pixels, rasterised at the zoomed
scale, and told of the pointer in CSS pixels. GPUI already has the device scale factor; the
change multiplies it by a window's zoom, in the four places where the platform's points meet
GPUI's logical pixels:

- `Window::zoom()` and `Window::set_zoom(z)` (`src/window.rs`): the scale factor is the
  display's times `z`, the viewport the content size divided by `z`, and the window is laid
  out again. Text, SVGs and paths are rasterised at the size they are seen, so they stay crisp
  (not a bitmap scaled up), and layout rounds to device pixels as before.
- `bounds_changed`: the same when the window moves to another display or is resized.
- `dispatch_event`: the pointer's positions (move, down, up, exit, scroll, file drops) and
  the trackpad's pixel deltas divided by `z`, so what is under the fingers stays there.
- `PlatformInputHandler` (`src/platform.rs`): the caret's bounds for the input method times
  `z`, a point asked of it divided by `z`.

`Window::bounds()` and displays stay in the platform's points. With a zoom of 1 nothing
changes. The shell's own boundaries with points (its layers, the helper's windows, popovers,
the AX API, the checks' events) convert themselves (zoom.rs).

Also, a float literal in `src/taffy.rs` made explicit (`0.0_f32`), which a newer compiler
warns about in a path dependency.

## gpui 0.2.2: glyphs without font smoothing

The web build sets `-webkit-font-smoothing: antialiased` on the body: Chromium draws every
glyph's coverage as the outline gives it. GPUI rasterises a glyph mask with CoreGraphics in an
alpha-only context and leaves font smoothing at its default, on, which on a Mac darkens the
stems: the same Inter at the same size and place carries 17 % more ink natively, in the dark
theme and the light alike (the native timeline's prototype: [docs/native-shell.md](../docs/native-shell.md),
"Native timeline and composer"; the measure was in the shell's former diary, `docs/shell.md`
before `ae51a878e`, "The timeline: native text, feasibility"). `FONT_SMOOTHING` (`src/platform/mac/text_system.rs`, re-exported from
`src/platform.rs`), true by default, is read when a glyph is rasterised; false sets
`setAllowsFontSmoothing:` and `setShouldSmoothFonts:` off on the context, and the native ink
is the page's (1.000 of it in the dark theme, 0.95 to 1.00 in the light). Masks are cached:
set it before any text is drawn. The shell turns it off as it starts (main.rs), for the chrome
as for the prototype: the chrome's text is the pages' (`CADREGA_FONT_SMOOTHING=1` draws it as
GPUI does, for comparisons).

## gpui 0.2.2: an element's opacity, public

`Window::with_element_opacity` (`src/window.rs`) is public: the sidebar's list fades its rows
at its edges over glass by where each is painted (kit/edges.rs), as the stylesheet's mask does,
and only an element's paint knows where it is.

## gpui 0.2.2: pictures of a part of the frame

GPUI cannot scale an element, and the Panoramica scales a chat's column: the native timeline
is shown there by a picture of itself ([docs/native-shell.md](../docs/native-shell.md), "Native
timeline and composer"; `docs/shell.md` before `ae51a878e`, "The timeline: pictures for the
Panoramica"). `Window::paint_picture(bounds, shown, f)` (`src/window.rs`) keeps what `f` paints
apart: its paint operations, as a cached view's are kept (a range of the frame's scene when
`shown`, or taken out of the scene when not, so the frame does not draw them:
`Scene::mark`/`take_since`, `src/scene.rs`), with a fingerprint of them that changes whenever
what they draw does and not with the draw order the rest of the frame gives them
(`scene::fingerprint`). `Window::take_picture(mark, done)` asks for it: once the frame is drawn
(`draw_pictures`, after the swap), its operations are replayed alone into a scene of their own
and given to `PlatformWindow::draw_picture` (`src/platform.rs`; nothing by default). On macOS
the Metal renderer (`src/platform/mac/metal_renderer.rs`) draws that scene, on a transparent
ground, into a texture of the drawable's size kept for the purpose, copies `bounds` of it into a
texture of its own with its mipmaps (a blit and `generateMipmaps`, in the same command buffer),
and hands it to `done` as a `KeptPicture` from the command buffer's completion, off the main
thread. Nothing is read back: the picture stays on the GPU. `draw_primitives` takes a target
texture and the ground's alpha instead of the drawable, so the frame and the pictures share it.
The main thread pays the replay and the encoding (0.6 to 1.1 ms for a timeline of 570 to 1,130
operations); the window's own drawable is never read, so it stays framebuffer-only.

A kept picture is a polychrome texture of the sprite atlas (`src/platform/mac/metal_atlas.rs`,
`MetalAtlas::keep`) that nothing else is allocated in (`kept`), so it is drawn as an image is:
`Window::paint_kept_picture(bounds, part, corners, picture)` (`src/window.rs`) puts a polychrome
sprite of `part` of it in the frame's scene, at the element's opacity and content mask, its
`pad` set to `KEPT_PICTURE`; drawn at its own size (within half a pixel) it lands on whole
pixels. The sprite shader (`src/platform/mac/shaders.metal`) samples with a mip filter (an atlas
texture has one level, so nothing else changes) and divides a kept picture's colours by their
alpha, as they are premultiplied and the blend multiplies again. `Window::release_kept_picture`
lets one go once the next frame is drawn (the frame on screen may still draw it:
`PlatformAtlas::release_kept`, after the swap in `Window::draw`); a frame drawn again after it
went draws nothing there (`MetalAtlas::metal_texture` is an Option). Why on the GPU and in the
frame: the shell first showed pictures as Core Animation layers over GPUI's drawable, and a
layer's change and a drawable reach the screen apart, so the picture and the live list it
stands for were never sure to swap in the same frame (`docs/shell.md` before `ae51a878e`, back
from the Panoramica; today [docs/native-shell.md](../docs/native-shell.md), "Surfaces").

## taffy 0.9.0 (MIT, Dioxus Labs): gaps kept beside auto margins

`distribute_remaining_free_space` (`src/compute/flexbox.rs`): when free space is positive and
an item has an auto margin, the margins take the space but the items' offsets, which carry the
line's gaps, were never set, so every gap of that line was lost. At 100 % a line that fits
exactly has no free space and kept its gaps; at a fractional zoom the same line has a hair of
it and lost them (a tab's "×" ran into its title). The change sets the offsets as the other
branch does with `flex-start`: none before the first item, a gap before each of the others.

## gpui 0.2.2: the pointer gone from a window, or covered in it

A hover in GPUI is the hit test of the last pointer position a window heard, and a window hears
positions only from its moves: once the pointer left the window (no tracking area on a normal
window, and a `MouseExited` changed nothing), or went onto a popover over it (a window of the
app's own, never key, whose part of the window may still hear the moves under it as the key
window's), what it was on stayed hovered. Three changes, marked in the source:

- `src/platform/mac/window.rs`: a normal window has a tracking area for entered and exited
  (always active, its visible rect), so its view hears `mouseExited:`.
- `Window::dispatch_event` (`src/window.rs`): an exit with no button held is a move to
  `Window::POINTER_AWAY`, out of everything, so every hover ends and its listeners hear it (a
  held button's drag goes on with the moves AppKit still gives); `Window::pointer_away` makes
  that move from outside.
- `Window::set_covered(rects)`: parts of the window other windows of the app cover and take the
  pointer in, in logical pixels. A move with no button held into one is a move away; set while
  the pointer is in one, the pointer goes away at once. The shell's popovers set them
  (`apps/shell/src/popover.rs`).

## gpui 0.2.2: presses in the titlebar's band, and the window dragged from drag areas

With a transparent titlebar and the content under it, AppKit kept every press in the
titlebar's band (the window's top 28 points) for itself, to drag or zoom the window, though its
hit test named GPUI's view there: the view never heard them. The chat header's "⋯", the tab
strip's tabs and "+", the Panoramica's chips and ×, the image viewer's top buttons did nothing
pressed in their upper half (the lower half, below the band, worked). Seen by the owner on
2026-11-04 as "the view button at the top does not work"; checks had seen it as "AppKit keeps a
script's presses" there. AppKit leaves a press in the band to a view only where the view says it
is opaque for window moves (`_opaqueRectForWindowMoveWhenInTitlebar`, AppKit's own controls
answer with their bounds); `mouseDownCanMoveWindow` alone did not change it (checked). GPUI's drag
areas (`window_control_area(WindowControlArea::Drag)`), which the shell already marks (its top
band, the chat's header, the sidebar's top row), did nothing on macOS. Three changes, marked:

- `src/platform/mac/window.rs`: the view is opaque for window moves over all its bounds and
  answers `mouseDownCanMoveWindow` with NO, so every press is GPUI's; `start_window_move` asks
  the window server to drag the window from the press being handled
  (`performWindowDragWithEvent:`, once the press is handled).
- `src/elements/div.rs`: an element with a click, a press or a drag of its own marks its
  hitbox pressable (`Window::insert_pressable_hitbox`).
- `Window::dispatch_mouse_event` (`src/window.rs`): a left press that nothing stopped, where
  the topmost of the hitboxes under the pointer that is a drag area or pressable is a drag area
  (`Window::drags_window_at_mouse`, public: a press that moves the window is nobody else's),
  moves the window; pressed twice, it does what the titlebar's double click does
  (`titlebar_double_click`, the person's setting). A drag area is dragged from wherever it is,
  not only in the band, and a press on something pressable over it is that thing's alone.

## gpui 0.2.2: the held move ended by a native drag

While a button is held, GPUI sends the window the last move again every 16 ms
(`synthetic_drag`, `src/platform/mac/window.rs`: a selection scrolls on so while the pointer is
held past an edge), until that button's release, or the next such move, changes
`synthetic_drag_counter`. A native drag started from the view (`beginDraggingSessionWithItems:`:
a chat's row to the composer, a tab pulled out, a link or an image dragged out of a page,
`apps/shell/src/dnd.rs`) keeps both from the view: AppKit's drag session takes the moves and the
release. The task then never stopped, and the window heard the drag's first move, button down,
60 times a second until the next press in it: the hover and the cursor stayed where the drag
began, the page under it was sent a held move at every beat, and the window never rested. The
view (`GPUIView`) has one more method, `cadregaEndSyntheticDrag`, which adds one to the counter
(`end_synthetic_drag`, registered beside the titlebar's two); the shell sends it as its drag
starts and again as it ends. A selector rather than a method of `PlatformWindow`: the shell's
drag view is a subview of GPUI's and reaches it as its superview, with no `Window` in hand.
To apply again: the `decl.add_method` and the function, both marked.

## gpui 0.2.2: the text an input method asks for, autoreleased

`attributed_substring_for_proposed_range` (`src/platform/mac/window.rs`,
`attributedSubstringForProposedRange:actualRange:`) returned an `NSAttributedString` made with
`alloc` and `init`, which the caller does not own: every question an input method, dictation or
Look Up asked of the text left one string behind. It is autoreleased before it is returned
(one line, marked).

## gpui 0.2.2: an image let go gives its place back

`MetalAtlas::remove` (`src/platform/mac/metal_atlas.rs`), which `Window::drop_image` calls,
counted a tile out of its texture and did no more unless the texture was then empty: the tile's
place stayed taken in the texture's allocator, and its key stayed in `tiles_by_key` (asked for
again, the key answered with a tile whose texture could have gone since). An emptied texture was
freed there and then. The shell puts a new image in the atlas for every frame of a moving Bot
face, up to 30 a second, and lets the one before go (`apps/shell/src/faces.rs`): sharing a
texture with anything that stays, the frames filled it with places never given back, and
another 1024 × 1024 texture was made each time one was full; alone in one, the texture was
freed and made again at every frame. Three changes in `remove`, marked, with `DEFAULT_ATLAS_SIZE` moved out of
`push_texture` to the module for them:

- the key is taken out of `tiles_by_key` first, whatever else the texture holds;
- the tile's place goes back to the allocator (`deallocate`, with the tile's id, which is
  etagere's `AllocId` as `allocate` gave it). etagere takes a bucket back once every tile of it
  has gone, and a shelf once nothing is above it;
- a texture left empty is kept if it is of the default size and no other empty one of its kind
  is kept already (`MetalAtlasTexture::is_spare`); any other is freed as before. So the next
  frame is drawn into the texture the last one left, and at most one empty texture per kind
  (4 MB of colour) waits.

What makes it safe: a tile is in `tiles_by_key` from `allocate` to `remove` and nowhere else, so
each is given back once, to the texture it came from; a kept picture's texture (`keep`) has no
key and is not touched. Nothing holds a tile across frames but the frame drawn, and a place
given back is written again only while the next frame is painted (the shell caches no view's
paint). A frame drawn before may still be on the GPU then, and reads what was written: a moving
Bot's face showed another one's, moving beside it, for a frame at a time (`docs/shell.md` before
`ae51a878e`, «Cards that go at once, faces that keep their place»). The shell keeps a picture it let go in the atlas
until every frame that may have read it has completed (`apps/shell/src/kit/faces.rs`,
`frame_drawn`), by the window's GPU frames (below). To apply again: `remove`, `is_spare` and the
constant's move.

## gpui 0.2.2: a window's GPU frames, committed and completed

`MetalRenderer` counts the frames it commits to the GPU and the last of them to have completed
(`GpuFrames` in `src/platform/mac/metal_renderer.rs`: a serial taken before each commit, `draw`'s
and `draw_picture`'s, and given to the command buffer's completion handler, which already
released its instance buffer). `PlatformWindow::gpu_frames` (`src/platform.rs`, `(0, 0)` where a
platform does not count) and `Window::gpu_frames` (`src/window.rs`) give both. One command queue
per renderer: its frames complete in the order they were committed. Why: a picture the app lets
go (`App::drop_image`) gives its atlas place to the next picture at once (above), and GPUI writes
pictures into the atlas while it paints, whether or not a frame before is still on the GPU, and
whether or not the frame painted is ever presented (`Window::dispatch_key_event` draws a dirty
window and leaves the present to the next display tick). Counting the app's own draws says nothing
of the GPU; these two numbers do. To apply again: the struct, its field and the two serials in
`metal_renderer.rs`, the trait's method and the mac window's, and `Window::gpu_frames`.

## gpui 0.2.2: a font kept at each size it is laid out at

`MacTextSystemState::layout_line` (`src/platform/mac/text_system.rs`) set every run's font
with `native_font().clone_with_font_size(size)`: a new `CTFont` for each run of each line laid
out. Core Text keeps what it measured of a font's ASCII glyphs with the font object
(`TFont::InitASCIIDataCache`), so each copy was measured again, its glyphs' outlines made for
it, before its first line was set. Sampled on 2026-11-12 while a window with an open chat was
resized (every block in view laid out again at each width), that was 37 % of the shell's main
thread, and Core Text's line setting as a whole 56 %.

The font at a size is now made once and kept (`sized_font`, a map by font and size in the
text system's state, `SIZED_FONTS` entries at most, all let go past that: an animated size must
not grow it). What is laid out is the same: the same font, the same size, one object in place
of many. Measured before and after on the same data (a window resized in 40 steps, a 120 Hz
display, High Power): 1.96 s → 1.30 s at 28 ms a step and the frames 22 ms → 12 ms apart, the
shell's processor time 1.9 s → 1.0 s; the window's picture after it the same in every pixel.
`rasterize_glyph` still copies its font (it holds the state for reading only, and a glyph is
rasterised once and kept in the atlas). To apply again: the field, the constant, `sized_font`
and its one use in `layout_line`, all marked.

## A count of the atlas's tiles, behind a feature off by default

`ATLAS_TILES_MADE` (`src/platform.rs`), one more each time `MetalAtlas::get_or_insert_with`
makes a tile (`src/platform/mac/metal_atlas.rs`), in any window's atlas (a tip's or a menu's
window has its own). Both the static and its increment are compiled only with the crate's
`atlas-count` feature (`Cargo.toml`), off by default: the shell asks for it with its own
`atlas-count` feature, which only the measuring scene builds with
(`cargo build --release -p cadrega-shell --features atlas-count`, scripts/shell/strip-scene.mjs
`scene=cost`). In every other build, the released app included, the library compiles to the
main line's code: zero difference in behaviour. With it, the shell writes the count on each
frame's line of `CADREGA_FRAME_LOG`, so a check can tell a motion that draws text at sizes or
places never drawn before (each a glyph rasterised and kept) from one that draws what the atlas
already has. To apply again: the feature, the static and its one increment, all marked.

Gli avvisi macOS possono indicare il pulsante per Invio con `PromptButton::Default`, il fuoco iniziale di Spazio con `Focused` e il pulsante localizzato per Esc con `Cancel`. Con `DefaultCancel` Invio ed Esc azionano lo stesso pulsante. L’adattatore mantiene Invio sul pulsante predefinito e intercetta Esc solo nella sua sheet, rimuovendo il monitor alla risposta. L’adattatore conserva gli indici delle risposte quando aggiunge i pulsanti a NSAlert.

## gpui 0.2.2: a shell check that cannot activate on macOS

Only the shell's explicit shield calls `Application::without_activation` before running
AppKit. GPUI sets Prohibited before the event loop starts, skips the usual Regular policy
at launch completion, and denies application activation and key/main status for its
windows, and skips native file panels, alert sheets, the character palette and
tab-to-window activation. It opens no external URL or file and uses a private pasteboard. Those windows sit below the desktop and ignore pointer input. The default is
the ordinary Regular policy with windows eligible to become key or main.


A shielded attempt to open a URL or file, reveal it in Finder, relaunch, register a
URL handler, publish a recent document or open the character palette exits with
79 and names the operation. GPUI leaves the Services submenu disabled and logs
its neutralization without asking AppKit to populate it. The shared backstop
blocks registration of that submenu and opening the standard About panel.


The shield also refuses application hide/unhide and activation, window full screen, zoom
or minimisation and system file/modal prompts. The shell installs the shared AppKit
backstop before entering GPUI. These paths keep their original behavior when the
application allows activation. Shielded pop-ups skip GPUI's all-Spaces and
fullscreen-auxiliary window flags. They still render at the shield's level.

Under prohibited activation, `Window::prompt` passes the original prompt and
its logical button roles to the callback provided by the verified check shell
before allocating NSAlert. The shell gets a one-use answer from the launcher's
private socket. Without that callback the GPUI gate exits 79. The activation-
allowed path always presents the native alert.

## gpui 0.2.2: what GPUI says never panics

std's `eprintln!`, `eprint!`, `println!` and `print!` panic when their output cannot be written.
A window on another Computer gives its stderr to its log through a pipe its helper shares, which
Node makes non-blocking: full, a write fails, and a panic in a frame ends the window (it did on
2026-11-21, on a line of the shell's own). GPUI prints a few lines of its own (the shield's in
`src/platform/mac/platform.rs` and `window.rs`, an unknown appearance, an element's place while
debugging), so `src/gpui.rs` shadows the four macros for the whole crate, before its modules,
with ones that drop what cannot be written, as `apps/shell/src/main.rs` does for the shell.
`apps/shell/src/say.rs` reads the sources and fails if the shadows go, or if a `dbg!` or a
`std::eprintln!` by its path appears. taffy is not shadowed: it prints only under its `debug`
feature, under `cfg(test)` and in `print_tree`, which the same test keeps off.

## gpui 0.2.2: a launch that leaves the activation policy to the app (macOS)

`Application::in_background` (Cadrega Collaudo started by its scripts, apps/shell/src/collaudo.rs)
sets a process-wide flag before AppKit runs: at launch completion GPUI does not make the app
Regular, so a bundle declared LSUIElement stays out of the Dock and the app switcher. Nothing else
changes: windows, activation and every system handoff behave as in an ordinary launch (unlike
`without_activation`, which is one-way and refuses them). The app makes itself Regular when it wants
to (`setActivationPolicy:` from apps/shell/src/app.rs `person_took_over`). Without the call: zero
difference. To apply again: the static, its setter, the one condition in `did_finish_launching`, and
the `Application` method, all marked.
