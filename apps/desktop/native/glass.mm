// Real glass behind a transparent window's elements (macOS). A page cannot blur
// what lies behind its window: CSS backdrop-filter sees only the page. Codex
// gets native glass from its own Electron fork; here a small N-API module puts
// an AppKit glass view under each element the page names, at its place and with
// its corners: Liquid Glass (NSGlassEffectView) on macOS 26, a behind-window
// NSVisualEffectView before it. The page paints its text and icons above.
//
// Built by scripts/build.mjs with clang against Node-API (stable across Node and
// Electron), symbols resolved from the process at load.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#include "napi-helpers.h"
#include <cmath>

static NSMutableDictionary<NSValue *, NSMutableDictionary<NSString *, NSView *> *> *windows;
static NSMutableDictionary<NSValue *, NSArray<NSString *> *> *orders;

static NSView *rootView(napi_env env, napi_value value) {
  void *data = nullptr, *pointer = nullptr;
  size_t length = 0;
  if (!checked(env, napi_get_buffer_info(env, value, &data, &length))) return nil;
  if (length != sizeof(pointer)) { napi_throw_type_error(env, nullptr, "Invalid window handle"); return nil; }
  std::memcpy(&pointer, data, sizeof(pointer));
  if (!pointer) { napi_throw_type_error(env, nullptr, "Empty window handle"); return nil; }
  // Only Electron's getNativeWindowHandle is passed by the trusted main process.
  return (__bridge NSView *)pointer;
}

static bool number(napi_env env, napi_value object, const char *key, double &out, double fallback = 0) {
  napi_value value;
  bool has = false;
  if (!checked(env, napi_has_named_property(env, object, key, &has))) return false;
  out = fallback;
  if (!has) return true;
  if (!checked(env, napi_get_named_property(env, object, key, &value)) ||
      !checked(env, napi_get_value_double(env, value, &out))) return false;
  if (!std::isfinite(out)) { napi_throw_type_error(env, nullptr, "Non-finite glass geometry"); return false; }
  return true;
}
struct Surface {
  __strong NSString *name;
  double x, y, width, height, radius, opacity, clear, tintAlpha, tintRed, tintGreen, tintBlue;
};
static bool surface(napi_env env, napi_value value, Surface &out) {
  napi_value id;
  if (!checked(env, napi_get_named_property(env, value, "id", &id))) return false;
  out.name = utf8(env, id);
  if (!out.name) return false;
  if (!out.name.length) { napi_throw_type_error(env, nullptr, "Empty glass ID"); return false; }
  return number(env, value, "x", out.x) && number(env, value, "y", out.y) &&
    number(env, value, "width", out.width) && number(env, value, "height", out.height) &&
    number(env, value, "radius", out.radius) && number(env, value, "opacity", out.opacity, 1) &&
    number(env, value, "clear", out.clear) && number(env, value, "tintAlpha", out.tintAlpha) &&
    number(env, value, "tintRed", out.tintRed) && number(env, value, "tintGreen", out.tintGreen) &&
    number(env, value, "tintBlue", out.tintBlue);
}

static BOOL liquid() {
  if (@available(macOS 26.0, *)) return YES;
  return NO;
}

static NSView *makeGlass(BOOL clear) {
  if (@available(macOS 26.0, *)) {
    NSGlassEffectView *glass = [[NSGlassEffectView alloc] initWithFrame:NSZeroRect];
    glass.style = clear ? NSGlassEffectViewStyleClear : NSGlassEffectViewStyleRegular;
    return glass;
  }
  NSVisualEffectView *effect = [[NSVisualEffectView alloc] initWithFrame:NSZeroRect];
  effect.material = NSVisualEffectMaterialHUDWindow;
  effect.blendingMode = NSVisualEffectBlendingModeBehindWindow;
  effect.state = NSVisualEffectStateActive;
  effect.wantsLayer = YES;
  effect.layer.masksToBounds = YES;
  return effect;
}

static void shape(NSView *view, CGFloat radius, NSColor *tint) {
  if (@available(macOS 26.0, *)) {
    if ([view isKindOfClass:[NSGlassEffectView class]]) {
      NSGlassEffectView *glass = (NSGlassEffectView *)view;
      if (glass.cornerRadius != radius) glass.cornerRadius = radius;
      glass.tintColor = tint;
      return;
    }
  }
  view.layer.cornerRadius = radius;
  if (@available(macOS 11.0, *)) view.layer.cornerCurve = kCACornerCurveContinuous;
}

// update(handle, surfaces): surfaces [{id, x, y, width, height, radius, opacity?,
// clear?, tint*?}] in the window's points from its top-left, bottom first. Views
// not named again are removed.
static napi_value Update(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, args, nullptr, nullptr));
  if (argc < 2) { napi_throw_type_error(env, nullptr, "Missing glass arguments"); return nullptr; }
  NSView *root = rootView(env, args[0]);
  if (!root) return nullptr;
  uint32_t count = 0;
  NAPI_CHECK(napi_get_array_length(env, args[1], &count));
  if (count > 128) { napi_throw_range_error(env, nullptr, "Too many glass surfaces"); return nullptr; }
  std::vector<Surface> surfaces(count);
  NSMutableArray<NSString *> *names = [NSMutableArray array];
  for (uint32_t i = 0; i < count; i++) {
    napi_value value;
    NAPI_CHECK(napi_get_element(env, args[1], i, &value));
    if (!surface(env, value, surfaces[i])) return nullptr;
    if ([names containsObject:surfaces[i].name]) { napi_throw_type_error(env, nullptr, "Duplicate glass ID"); return nullptr; }
    [names addObject:surfaces[i].name];
  }
  if (!windows) windows = [NSMutableDictionary dictionary];
  NSValue *key = [NSValue valueWithPointer:(__bridge void *)root];
  NSMutableDictionary<NSString *, NSView *> *views = windows[key];
  if (!views) windows[key] = views = [NSMutableDictionary dictionary];
  NSMutableSet<NSString *> *seen = [NSMutableSet set];
  const CGFloat height = root.bounds.size.height;
  const BOOL flipped = root.isFlipped;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  for (const auto &s : surfaces) {
    NSString *name = s.name;
    const BOOL clear = s.clear != 0;
    NSView *view = views[name];
    if (!view) {
      view = makeGlass(clear);
      // Under everything the window draws: the page paints over it. Held by its
      // top, as the page measures it, while the window grows or shrinks.
      if (!flipped) view.autoresizingMask = NSViewMinYMargin;
      [root addSubview:view positioned:NSWindowBelow relativeTo:nil];
      views[name] = view;
    }
    const CGFloat w = MAX(0, s.width), h = MAX(0, s.height);
    const NSRect frame = NSMakeRect(s.x, flipped ? s.y : height - s.y - h, w, h);
    if (!NSEqualRects(view.frame, frame)) view.frame = frame;
    NSColor *tint = s.tintAlpha > 0 ? [NSColor colorWithSRGBRed:s.tintRed / 255.0
      green:s.tintGreen / 255.0 blue:s.tintBlue / 255.0 alpha:s.tintAlpha] : nil;
    shape(view, MAX(0, s.radius), tint);
    view.alphaValue = MIN(1, MAX(0, s.opacity));
    view.hidden = w <= 0 || h <= 0;
    [seen addObject:name];
  }
  for (NSString *name in views.allKeys) {
    if ([seen containsObject:name]) continue;
    [views[name] removeFromSuperview];
    [views removeObjectForKey:name];
  }
  // Stacked as listed (a card behind under the one in front), only when the order changes.
  if (!orders) orders = [NSMutableDictionary dictionary];
  if (![orders[key] isEqualToArray:names]) {
    orders[key] = names;
    NSSet *glass = [NSSet setWithArray:views.allValues];
    NSView *page = nil;
    for (NSView *sub in root.subviews)
      if (![glass containsObject:sub]) {
        page = sub;
        break;
      }
    for (NSString *name in names) [root addSubview:views[name] positioned:NSWindowBelow relativeTo:page];
  }
  [CATransaction commit];
  napi_value out;
  NAPI_CHECK(napi_get_undefined(env, &out));
  return out;
}

// What this machine draws: "liquid" (macOS 26 glass) or "vibrancy".
static napi_value Kind(napi_env env, napi_callback_info) {
  napi_value out;
  NAPI_CHECK(napi_create_string_utf8(env, liquid() ? "liquid" : "vibrancy", NAPI_AUTO_LENGTH, &out));
  return out;
}

// For checks: the glass views under a window, bottom first, with their frames.
static napi_value Describe(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, args, nullptr, nullptr));
  napi_value list;
  NAPI_CHECK(napi_create_array(env, &list));
  NSView *root = argc ? rootView(env, args[0]) : nil;
  if (!root) return list;
  uint32_t index = 0;
  for (NSView *view in root.subviews) {
    napi_value item, value;
    NAPI_CHECK(napi_create_object(env, &item));
    NAPI_CHECK(napi_create_string_utf8(env, NSStringFromClass(view.class).UTF8String, NAPI_AUTO_LENGTH, &value));
    NAPI_CHECK(napi_set_named_property(env, item, "class", value));
    const NSRect f = view.frame;
    const double y = root.isFlipped ? f.origin.y : root.bounds.size.height - f.origin.y - f.size.height;
    const double numbers[] = {f.origin.x, y, f.size.width, f.size.height};
    const char *names[] = {"x", "y", "width", "height"};
    for (int k = 0; k < 4; k++) {
      NAPI_CHECK(napi_create_double(env, numbers[k], &value));
      NAPI_CHECK(napi_set_named_property(env, item, names[k], value));
    }
    double radius = view.layer.cornerRadius;
    if (@available(macOS 26.0, *))
      if ([view isKindOfClass:[NSGlassEffectView class]]) radius = ((NSGlassEffectView *)view).cornerRadius;
    NAPI_CHECK(napi_create_double(env, radius, &value));
    NAPI_CHECK(napi_set_named_property(env, item, "radius", value));
    NAPI_CHECK(napi_get_boolean(env, view.hidden, &value));
    NAPI_CHECK(napi_set_named_property(env, item, "hidden", value));
    NAPI_CHECK(napi_set_element(env, list, index++, item));
  }
  return list;
}

// Remove retained AppKit views before Electron destroys their owner.
static napi_value Release(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1], out;
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, args, nullptr, nullptr));
  if (argc < 1) { napi_throw_type_error(env, nullptr, "Missing window handle"); return nullptr; }
  NSView *root = rootView(env, args[0]);
  if (!root) return nullptr;
  NSValue *key = [NSValue valueWithPointer:(__bridge void *)root];
  for (NSView *view in [windows[key] allValues]) [view removeFromSuperview];
  [windows removeObjectForKey:key];
  [orders removeObjectForKey:key];
  NAPI_CHECK(napi_get_undefined(env, &out));
  return out;
}
static void Cleanup(void *) {
  for (NSDictionary *views in windows.allValues)
    for (NSView *view in views.allValues) [view removeFromSuperview];
  windows = nil;
  orders = nil;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
      {"release", nullptr, Release, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"update", nullptr, Update, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"kind", nullptr, Kind, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"describe", nullptr, Describe, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  NAPI_CHECK(napi_define_properties(env, exports, 4, properties));
  NAPI_CHECK(napi_add_env_cleanup_hook(env, Cleanup, nullptr));
  return exports;
}

NAPI_MODULE(cadrega_glass, Init)
