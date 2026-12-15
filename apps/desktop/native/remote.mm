// The other way to show a page in the GPUI shell: Chromium draws it on screen as usual, in a
// window nobody sees, and the shell shows that window's layers by their CAContext id with a
// CALayerHost, as Chromium's own browser process shows its GPU process's. Input goes back as
// real AppKit events, made here, so a scroll has its phases and its momentum.
// Clicks and keys need nothing native: Electron's sendInputEvent reaches the page at the
// display's rate in a window on screen (offscreen, it paced them to 60).
//
//   contextId(handle)                       the CALayerHost's context in that window, or 0
//   scroll(handle, phase, momentum, dx, dy, x, y)   CGEvent phases, as trackpad.mm's inject
//   mouse(handle, kind, x, y, clicks)       kind: "down", "up", "drag", "move"
//   magnify(handle, phase, magnification, x, y)   a pinch's step, as the trackpad's magnify
//
// A screen reader reads the shell's window, so each page's accessibility tree is grafted
// into it, as Chromium grafts a PWA's across processes and WebKit its web process's
// (docs/shell.md, "Accessibility"):
//
//   presenter(pid, window)                  the shell's pid and its window as a remote token
//   accessibilityToken(handle)              the page in that window as a remote token, or null
//   assistive(callback)                     whether VoiceOver or Switch Control is on, and when
//                                           that changes; returns the function to stop
//   describe(token, depth)                  for checks: the tree under a token, as the AX API
//                                           walks it (a promise of lines)
//
// Used by the helper's surfaces (shell-host.ts, docs/shell.md) and built by scripts/build.mjs.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>
#include <node_api.h>
#include <dlfcn.h>
#include <time.h>
#include <cstring>

static NSWindow *windowOf(napi_env env, napi_value value) {
  void *data = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, value, &data, &length) != napi_ok || length != sizeof(void *)) return nil;
  void *pointer = nullptr;
  std::memcpy(&pointer, data, sizeof(pointer));
  return pointer ? ((__bridge NSView *)pointer).window : nil;
}

static uint32_t find(CALayer *layer) {
  if ([NSStringFromClass([layer class]) isEqualToString:@"CALayerHost"]) return [[layer valueForKey:@"contextId"] unsignedIntValue];
  for (CALayer *sub in layer.sublayers) {
    uint32_t id = find(sub);
    if (id) return id;
  }
  return 0;
}

static napi_value ContextId(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSWindow *window = windowOf(env, argv[0]);
  napi_value result;
  napi_create_uint32(env, window ? find(window.contentView.layer) : 0, &result);
  return result;
}

static void post(NSWindow *window, CGEventRef event, double x, double y) {
  CGEventSetTimestamp(event, clock_gettime_nsec_np(CLOCK_UPTIME_RAW));
  // The window it is for, and where in it: not API, but what NSEvent reads them from.
  CGEventSetIntegerValueField(event, static_cast<CGEventField>(51), window.windowNumber);
  using SetLocation = void (*)(CGEventRef, CGPoint);
  static auto setLocation = reinterpret_cast<SetLocation>(dlsym(RTLD_DEFAULT, "CGEventSetWindowLocation"));
  if (setLocation) setLocation(event, CGPointMake(x, y));
  NSEvent *wrapped = [NSEvent eventWithCGEvent:event];
  CFRelease(event);
  // A scroll goes straight to the view under it: through NSApp or the window, AppKit keeps
  // the momentum after a gesture it did not see begin for itself, and Chromium never gets it.
  if (wrapped.type == NSEventTypeScrollWheel) {
    NSView *content = window.contentView;
    [[content hitTest:[content convertPoint:wrapped.locationInWindow fromView:nil]] ?: content scrollWheel:wrapped];
  } else {
    [NSApp sendEvent:wrapped];
  }
}

static napi_value Scroll(napi_env env, napi_callback_info info) {
  size_t argc = 7;
  napi_value argv[7];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSWindow *window = windowOf(env, argv[0]);
  if (!window || argc < 7) return nullptr;
  int32_t phase = 0, momentum = 0;
  double dx = 0, dy = 0, x = 0, y = 0;
  napi_get_value_int32(env, argv[1], &phase);
  napi_get_value_int32(env, argv[2], &momentum);
  napi_get_value_double(env, argv[3], &dx);
  napi_get_value_double(env, argv[4], &dy);
  napi_get_value_double(env, argv[5], &x);
  napi_get_value_double(env, argv[6], &y);
  CGEventRef event = CGEventCreateScrollWheelEvent2(nullptr, kCGScrollEventUnitPixel, 2, static_cast<int32_t>(dy), static_cast<int32_t>(dx), 0);
  if (!event) return nullptr;
  CGEventSetIntegerValueField(event, kCGScrollWheelEventIsContinuous, 1);
  CGEventSetIntegerValueField(event, kCGScrollWheelEventScrollPhase, phase);
  CGEventSetIntegerValueField(event, kCGScrollWheelEventMomentumPhase, momentum);
  CGEventSetDoubleValueField(event, kCGScrollWheelEventFixedPtDeltaAxis1, dy);
  CGEventSetDoubleValueField(event, kCGScrollWheelEventFixedPtDeltaAxis2, dx);
  CGEventSetDoubleValueField(event, kCGScrollWheelEventPointDeltaAxis1, dy);
  CGEventSetDoubleValueField(event, kCGScrollWheelEventPointDeltaAxis2, dx);
  post(window, event, x, y);
  return nullptr;
}

// A pinch's step as AppKit's magnify event (NSEventTypeMagnify), given to Chromium's view under
// (x, y): Chromium makes of it what it makes of the trackpad's (RenderWidgetHostViewCocoa
// `magnifyWithEvent:`): a pinch whose updates reach the page as `wheel` events with ctrlKey,
// deltaY −100·ln(1 + magnification), marked a zoom's, so one the page does not prevent scrolls
// nothing (and Electron keeps the visual zoom off). Phase as a CGEvent's: began 1, changed 2,
// ended 4, cancelled 8, which AppKit reads as NSEventPhaseBegan, Changed, Ended, Cancelled.
//
// AppKit has no constructor for a gesture event: the CGEvent's gesture fields are not API, but
// what NSEvent reads it from, as the window and the location in post() are (a kCGSEventGesture,
// 29, whose IOHID type is zoom, 8; its zoom value, 113; its phase, 132).
static napi_value Magnify(napi_env env, napi_callback_info info) {
  size_t argc = 5;
  napi_value argv[5];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSWindow *window = windowOf(env, argv[0]);
  if (!window || argc < 5) return nullptr;
  int32_t phase = 0;
  double magnification = 0, x = 0, y = 0;
  napi_get_value_int32(env, argv[1], &phase);
  napi_get_value_double(env, argv[2], &magnification);
  napi_get_value_double(env, argv[3], &x);
  napi_get_value_double(env, argv[4], &y);
  CGEventRef event = CGEventCreate(nullptr);
  if (!event) return nullptr;
  CGEventSetType(event, static_cast<CGEventType>(29));
  CGEventSetIntegerValueField(event, static_cast<CGEventField>(110), 8);
  CGEventSetDoubleValueField(event, static_cast<CGEventField>(113), magnification);
  CGEventSetIntegerValueField(event, static_cast<CGEventField>(132), phase);
  CGEventSetTimestamp(event, clock_gettime_nsec_np(CLOCK_UPTIME_RAW));
  CGEventSetIntegerValueField(event, static_cast<CGEventField>(51), window.windowNumber);
  using SetLocation = void (*)(CGEventRef, CGPoint);
  static auto setLocation = reinterpret_cast<SetLocation>(dlsym(RTLD_DEFAULT, "CGEventSetWindowLocation"));
  if (setLocation) setLocation(event, CGPointMake(x, y));
  NSEvent *wrapped = [NSEvent eventWithCGEvent:event];
  CFRelease(event);
  // Only an event AppKit reads as a magnify goes: on a system that read these fields otherwise,
  // nothing reaches the page rather than something else.
  if (wrapped.type != NSEventTypeMagnify) return nullptr;
  // Straight to the view under it, as a scroll: the window is mouse-through and never key.
  NSView *content = window.contentView;
  NSView *view = [content hitTest:[content convertPoint:wrapped.locationInWindow fromView:nil]] ?: content;
  [view magnifyWithEvent:wrapped];
  return nullptr;
}

static napi_value Mouse(napi_env env, napi_callback_info info) {
  size_t argc = 5;
  napi_value argv[5];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSWindow *window = windowOf(env, argv[0]);
  if (!window || argc < 5) return nullptr;
  char kind[8] = {0};
  size_t length = 0;
  napi_get_value_string_utf8(env, argv[1], kind, sizeof(kind), &length);
  double x = 0, y = 0;
  int32_t clicks = 1;
  napi_get_value_double(env, argv[2], &x);
  napi_get_value_double(env, argv[3], &y);
  napi_get_value_int32(env, argv[4], &clicks);
  CGEventType type = !strcmp(kind, "down") ? kCGEventLeftMouseDown : !strcmp(kind, "up") ? kCGEventLeftMouseUp : !strcmp(kind, "drag") ? kCGEventLeftMouseDragged : kCGEventMouseMoved;
  // A point on screen too, as AppKit wants one: the window's frame, from its top left.
  NSRect frame = [window contentRectForFrameRect:window.frame];
  CGFloat top = NSScreen.screens.firstObject.frame.size.height;
  CGPoint screen = CGPointMake(frame.origin.x + x, top - (frame.origin.y + frame.size.height) + y);
  CGEventRef event = CGEventCreateMouseEvent(nullptr, type, screen, kCGMouseButtonLeft);
  if (!event) return nullptr;
  CGEventSetIntegerValueField(event, kCGMouseEventClickState, clicks);
  post(window, event, x, y);
  return nullptr;
}

// Accessibility.
//
// AppKit's NSAccessibilityRemoteUIElement (private; what Chromium's remote_accessibility_api.mm
// and WebKit's WebViewImpl use) joins two processes' trees. The process that owns an element
// makes a token of it; the process that shows it makes a remote element of the token, registers
// the owner's pid and lists the element among its own children, and a client walking into it
// is sent to the owner. The owner, for its part, names the presenter's pid on the element (what
// it posts then reaches whoever listens to the presenter) and answers the presenter's window,
// made from the presenter's token, as the element's parent, window and top level.

@interface NSAccessibilityRemoteUIElement : NSObject
+ (void)setRemoteUIApp:(BOOL)flag;
+ (NSData *)remoteTokenForLocalUIElement:(id)element;
- (id)initWithRemoteToken:(NSData *)token;
@end
@interface NSObject (CadregaRemoteAccessibility)
// AppKit's, on any element.
- (void)accessibilitySetPresenterProcessIdentifier:(pid_t)pid;
// Chromium's RenderWidgetHostViewCocoa: the element its accessibilityParent answers.
- (void)setAccessibilityParentElement:(id)parent;
@end

/** The shell's window, from its token, and the shell's pid: nil and 0 until the shell says them. */
static NSAccessibilityRemoteUIElement *shellWindow;
static pid_t shellPid;
/** The surfaces' windows: their pages hang from the shell's window. */
static NSHashTable<NSWindow *> *graftedWindows;

/** The page in a surface's window: Chromium's view for it, whose accessibility child is the
 * page's tree. One per window; a browser tab gets a new one when it goes to another site. */
static NSView *pageIn(NSView *view) {
  static Class page = NSClassFromString(@"RenderWidgetHostViewCocoa");
  if (!view || !page) return nil;
  if ([view isKindOfClass:page]) return view;
  for (NSView *sub in view.subviews)
    if (NSView *found = pageIn(sub)) return found;
  return nil;
}

/** A page hangs from the shell's window: that is its parent, its window and its top level, and
 * the shell presents it. Chromium points the page at the views of its own window again whenever
 * it attaches it, so this is checked each time the page's token is asked for. */
static void graft(NSView *page) {
  if (!shellWindow || !page.window) return;
  [graftedWindows addObject:page.window];
  if ([page accessibilityParent] == shellWindow) return;
  if ([page respondsToSelector:@selector(setAccessibilityParentElement:)]) [page setAccessibilityParentElement:shellWindow];
  [page setAccessibilityParent:shellWindow];
  [page setAccessibilityWindow:shellWindow];
  [page setAccessibilityTopLevelUIElement:shellWindow];
  [page accessibilitySetPresenterProcessIdentifier:shellPid];
}

/** While the person is in the shell, the helper's interface is the shell's (a "remote UI app"),
 * as Chromium's browser process says while one of its windows shown by an app shim is key. When
 * one of the helper's own windows has the person (a dialog, a sign-in), it is an app of its own
 * again: the flag breaks accessibility in a process's own windows (crbug.com/41485830). */
static void followActivation() {
  [NSAccessibilityRemoteUIElement setRemoteUIApp:!NSApp.isActive];
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  [center addObserverForName:NSApplicationDidBecomeActiveNotification object:nil queue:nil usingBlock:^(NSNotification *) {
    [NSAccessibilityRemoteUIElement setRemoteUIApp:NO];
  }];
  [center addObserverForName:NSApplicationDidResignActiveNotification object:nil queue:nil usingBlock:^(NSNotification *) {
    [NSAccessibilityRemoteUIElement setRemoteUIApp:YES];
  }];
}

/** A page's elements answer, as their window and top level, the window their view is in: here
 * one nobody sees, of an app that is never active, and VoiceOver does not follow focus into
 * elements of a window it does not see as the focused one. Chromium answers a remote window for
 * a page another process shows (RenderWidgetHostViewMac's remote_window_accessible_), but only
 * for its own app shims, so for the grafted pages the elements' -window answers the shell's.
 * It serves AXWindow, AXTopLevelUIElement and the window a live region's announcement is posted
 * to, nothing else; the elements of any other window are left as they are. */
static IMP pageElementWindow;
static id windowShown(id self, SEL command) {
  id window = ((id (*)(id, SEL))pageElementWindow)(self, command);
  return shellWindow && window && [graftedWindows containsObject:window] ? shellWindow : window;
}
static void redirectWindows() {
  Class cocoa = NSClassFromString(@"BrowserAccessibilityCocoa");
  Method method = cocoa ? class_getInstanceMethod(cocoa, @selector(window)) : nullptr;
  if (!method) {
    NSLog(@"remote: BrowserAccessibilityCocoa has no -window; a page's elements name the helper's window as theirs");
    return;
  }
  pageElementWindow = method_getImplementation(method);
  // On that class alone, if it inherits the method: no other element changes.
  if (!class_addMethod(cocoa, @selector(window), (IMP)windowShown, method_getTypeEncoding(method)))
    method_setImplementation(method, (IMP)windowShown);
}

static napi_value Presenter(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t pid = 0;
  void *bytes = nullptr;
  size_t length = 0;
  if (argc < 2 || napi_get_value_int32(env, argv[0], &pid) != napi_ok || napi_get_buffer_info(env, argv[1], &bytes, &length) != napi_ok) {
    napi_throw_type_error(env, nullptr, "presenter(pid, windowToken)");
    return nullptr;
  }
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    graftedWindows = [NSHashTable weakObjectsHashTable];
    followActivation();
    redirectWindows();
  });
  shellPid = pid;
  shellWindow = length ? [[NSAccessibilityRemoteUIElement alloc] initWithRemoteToken:[NSData dataWithBytes:bytes length:length]] : nil;
  return nullptr;
}

static napi_value AccessibilityToken(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], out;
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSWindow *window = argc ? windowOf(env, argv[0]) : nil;
  NSView *page = pageIn(window.contentView);
  NSData *token = nil;
  if (page) {
    graft(page);
    token = [NSAccessibilityRemoteUIElement remoteTokenForLocalUIElement:page];
  }
  if (token.length) napi_create_buffer_copy(env, token.length, token.bytes, nullptr, &out);
  else napi_get_null(env, &out);
  return out;
}

/** assistive(callback): `callback(on)` at once, and each time VoiceOver or Switch Control is
 * turned on or off. Both are system-wide, so the helper knows without the shell telling it. */
@interface CadregaAssistive : NSObject
@end
@implementation CadregaAssistive {
 @public
  napi_env env;
  napi_ref callback;
  BOOL said, on;
}
+ (BOOL)now {
  NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
  return workspace.voiceOverEnabled || workspace.switchControlEnabled;
}
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
  dispatch_async(dispatch_get_main_queue(), ^{ [self tell]; });
}
- (void)tell {
  BOOL now = [CadregaAssistive now];
  if (!callback || (said && now == on)) return;
  said = YES;
  on = now;
  napi_handle_scope scope;
  if (napi_open_handle_scope(env, &scope) != napi_ok) return;
  napi_value fn, global, argument, result;
  if (napi_get_reference_value(env, callback, &fn) == napi_ok && napi_get_global(env, &global) == napi_ok) {
    napi_get_boolean(env, on, &argument);
    if (napi_call_function(env, global, fn, 1, &argument, &result) != napi_ok) {
      napi_value thrown;
      napi_get_and_clear_last_exception(env, &thrown);
    }
  }
  napi_close_handle_scope(env, scope);
}
@end

static NSArray<NSString *> *assistivePaths() { return @[ @"voiceOverEnabled", @"switchControlEnabled" ]; }

// The observer stays for the process's life: stopping twice must not free it twice.
static napi_value StopAssistive(napi_env env, napi_callback_info info) {
  void *data = nullptr;
  napi_get_cb_info(env, info, nullptr, nullptr, nullptr, &data);
  CadregaAssistive *observer = (__bridge CadregaAssistive *)data;
  if (!observer || !observer->callback) return nullptr;
  for (NSString *path in assistivePaths()) [NSWorkspace.sharedWorkspace removeObserver:observer forKeyPath:path];
  napi_delete_reference(env, observer->callback);
  observer->callback = nullptr;
  return nullptr;
}

static napi_value Assistive(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], stop;
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  CadregaAssistive *observer = [CadregaAssistive new];
  observer->env = env;
  if (argc < 1 || napi_create_reference(env, argv[0], 1, &observer->callback) != napi_ok) {
    napi_throw_type_error(env, nullptr, "assistive(callback)");
    return nullptr;
  }
  for (NSString *path in assistivePaths()) [NSWorkspace.sharedWorkspace addObserver:observer forKeyPath:path options:0 context:nullptr];
  [observer tell];
  napi_create_function(env, "stop", NAPI_AUTO_LENGTH, StopAssistive, (__bridge_retained void *)observer, &stop);
  return stop;
}

// describe(token, depth): for checks, the tree under a token as an assistive technology reads
// it, through the AX API. A process may read its own tree without being trusted, from another
// thread than its main one (which answers); so this resolves the token here, in its owner.

using CreateWithToken = AXUIElementRef (*)(CFDataRef);

static NSString *axString(AXUIElementRef element, CFStringRef attribute) {
  CFTypeRef value = nullptr;
  if (AXUIElementCopyAttributeValue(element, attribute, &value) != kAXErrorSuccess || !value) return @"";
  id object = CFBridgingRelease(value);
  NSString *text = [object isKindOfClass:NSString.class] ? object : [object description];
  text = [[text componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet] componentsJoinedByString:@" "];
  return text.length > 60 ? [[text substringToIndex:[text rangeOfComposedCharacterSequenceAtIndex:57].location] stringByAppendingString:@"…"] : text;
}

static pid_t axPidOf(AXUIElementRef element, CFStringRef attribute) {
  CFTypeRef value = nullptr;
  pid_t pid = 0;
  if (AXUIElementCopyAttributeValue(element, attribute, &value) == kAXErrorSuccess && value) {
    if (CFGetTypeID(value) == AXUIElementGetTypeID()) AXUIElementGetPid((AXUIElementRef)value, &pid);
    CFRelease(value);
  }
  return pid;
}

static void axWalk(AXUIElementRef element, int depth, int limit, int &budget, NSMutableArray<NSString *> *lines) {
  if (budget-- <= 0) return;
  CFTypeRef position = nullptr, size = nullptr, children = nullptr;
  CGPoint at = CGPointZero;
  CGSize extent = CGSizeZero;
  if (AXUIElementCopyAttributeValue(element, kAXPositionAttribute, &position) == kAXErrorSuccess && position) {
    AXValueGetValue((AXValueRef)position, (AXValueType)kAXValueCGPointType, &at);
    CFRelease(position);
  }
  if (AXUIElementCopyAttributeValue(element, kAXSizeAttribute, &size) == kAXErrorSuccess && size) {
    AXValueGetValue((AXValueRef)size, (AXValueType)kAXValueCGSizeType, &extent);
    CFRelease(size);
  }
  NSString *role = axString(element, kAXRoleAttribute), *name = axString(element, kAXTitleAttribute);
  if (!name.length) name = axString(element, kAXDescriptionAttribute);
  if (!name.length) name = axString(element, kAXValueAttribute);
  [lines addObject:[NSString stringWithFormat:@"%*s%@ \"%@\" [%.0f %.0f %.0f %.0f] window pid %d", depth * 2, "", role.length ? role : @"?", name, at.x,
                                              at.y, extent.width, extent.height, axPidOf(element, kAXWindowAttribute)]];
  if (depth >= limit || AXUIElementCopyAttributeValue(element, kAXChildrenAttribute, &children) != kAXErrorSuccess || !children) return;
  for (CFIndex i = 0; i < CFArrayGetCount((CFArrayRef)children); i++)
    axWalk((AXUIElementRef)CFArrayGetValueAtIndex((CFArrayRef)children, i), depth + 1, limit, budget, lines);
  CFRelease(children);
}

struct Description {
  napi_async_work work;
  napi_deferred deferred;
  NSData *token;
  int depth;
  NSArray<NSString *> *lines;
};

static napi_value Describe(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2], promise, name;
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  void *bytes = nullptr;
  size_t length = 0;
  int32_t depth = 8;
  if (argc < 1 || napi_get_buffer_info(env, argv[0], &bytes, &length) != napi_ok) {
    napi_throw_type_error(env, nullptr, "describe(token, depth)");
    return nullptr;
  }
  if (argc > 1) napi_get_value_int32(env, argv[1], &depth);
  auto *description = new Description{nullptr, nullptr, [NSData dataWithBytes:bytes length:length], depth, nil};
  napi_create_promise(env, &description->deferred, &promise);
  napi_create_string_utf8(env, "describe", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(
      env, nullptr, name,
      [](napi_env, void *data) {
        auto *description = static_cast<Description *>(data);
        NSMutableArray<NSString *> *lines = [NSMutableArray array];
        static auto create = reinterpret_cast<CreateWithToken>(dlsym(RTLD_DEFAULT, "_AXUIElementCreateWithRemoteToken"));
        AXUIElementRef root = create ? create((__bridge CFDataRef)description->token) : nullptr;
        if (root) {
          AXUIElementSetMessagingTimeout(root, 2);
          [lines addObject:[NSString stringWithFormat:@"parent pid %d, top level pid %d", axPidOf(root, kAXParentAttribute), axPidOf(root, kAXTopLevelUIElementAttribute)]];
          int budget = 400;
          axWalk(root, 0, description->depth, budget, lines);
          CFRelease(root);
        } else {
          [lines addObject:@"no element for this token"];
        }
        description->lines = lines;
      },
      [](napi_env env, napi_status, void *data) {
        auto *description = static_cast<Description *>(data);
        napi_value list, line;
        napi_create_array(env, &list);
        uint32_t index = 0;
        for (NSString *text in description->lines) {
          napi_create_string_utf8(env, text.UTF8String, NAPI_AUTO_LENGTH, &line);
          napi_set_element(env, list, index++, line);
        }
        napi_resolve_deferred(env, description->deferred, list);
        napi_delete_async_work(env, description->work);
        delete description;
      },
      description, &description->work);
  napi_queue_async_work(env, description->work);
  return promise;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "contextId", NAPI_AUTO_LENGTH, ContextId, nullptr, &fn);
  napi_set_named_property(env, exports, "contextId", fn);
  napi_create_function(env, "scroll", NAPI_AUTO_LENGTH, Scroll, nullptr, &fn);
  napi_set_named_property(env, exports, "scroll", fn);
  napi_create_function(env, "magnify", NAPI_AUTO_LENGTH, Magnify, nullptr, &fn);
  napi_set_named_property(env, exports, "magnify", fn);
  napi_create_function(env, "mouse", NAPI_AUTO_LENGTH, Mouse, nullptr, &fn);
  napi_set_named_property(env, exports, "mouse", fn);
  napi_create_function(env, "presenter", NAPI_AUTO_LENGTH, Presenter, nullptr, &fn);
  napi_set_named_property(env, exports, "presenter", fn);
  napi_create_function(env, "accessibilityToken", NAPI_AUTO_LENGTH, AccessibilityToken, nullptr, &fn);
  napi_set_named_property(env, exports, "accessibilityToken", fn);
  napi_create_function(env, "assistive", NAPI_AUTO_LENGTH, Assistive, nullptr, &fn);
  napi_set_named_property(env, exports, "assistive", fn);
  napi_create_function(env, "describe", NAPI_AUTO_LENGTH, Describe, nullptr, &fn);
  napi_set_named_property(env, exports, "describe", fn);
  return exports;
}
