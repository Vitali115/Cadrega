// Two fingers on the trackpad as macOS tells them: when they touch, when they lift,
// and the momentum after. A page gets none of that from its wheel events: Chromium
// merges them behind a long task and drops what a gesture sent after it was consumed,
// so a gesture can only be guessed from them. A local monitor on the window sees each
// event first, on the main thread, with its phase, its exact delta and when it happened.
//
// `inject` makes such an event, for scripts/stress-switch: it goes the whole way, the
// monitor, AppKit and Chromium, with no window server, pointer or focus involved.
//
// Built by scripts/build.mjs like glass.mm, with clang against Node-API.
#import <AppKit/AppKit.h>
#include "napi-helpers.h"
#include <dlfcn.h>
#include <time.h>

static NSWindow *windowOf(napi_env env, napi_value value) {
  void *data = nullptr, *pointer = nullptr;
  size_t length = 0;
  if (!checked(env, napi_get_buffer_info(env, value, &data, &length))) return nil;
  if (length != sizeof(pointer)) { napi_throw_type_error(env, nullptr, "Invalid window handle"); return nil; }
  std::memcpy(&pointer, data, sizeof(pointer));
  if (!pointer) { napi_throw_type_error(env, nullptr, "Empty window handle"); return nil; }
  // Only Electron's getNativeWindowHandle is passed by the trusted main process.
  return ((__bridge NSView *)pointer).window;
}

/** watch(handle, (phase, momentum, dx, dy, t) => void): NSEventPhase values, deltas as a
 *  wheel event's, `t` in ms on the clock of event.timeStamp. Returns the function to stop. */
struct Watcher {
  napi_env env;
  napi_ref callback;
  id monitor;
};

static napi_value Stop(napi_env env, napi_callback_info info) {
  void *data = nullptr;
  NAPI_CHECK(napi_get_cb_info(env, info, nullptr, nullptr, nullptr, &data));
  auto *watcher = static_cast<Watcher *>(data);
  if (watcher->monitor) {
    [NSEvent removeMonitor:watcher->monitor];
    watcher->monitor = nil;
    NAPI_CHECK(napi_delete_reference(env, watcher->callback));
  }
  return nullptr;
}

static napi_value Watch(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  if (argc < 2) { napi_throw_type_error(env, nullptr, "watch(handle, callback)"); return nullptr; }
  NSWindow *window = windowOf(env, argv[0]);
  if (!window) return nullptr;
  auto *watcher = new Watcher{env, nullptr, nil};
  NAPI_CHECK(napi_create_reference(env, argv[1], 1, &watcher->callback));
  NSWindow *__weak weak = window;
  watcher->monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel handler:^NSEvent *(NSEvent *event) {
    // A mouse's wheel has no phases and no gesture to read.
    if (event.window != weak || !event.hasPreciseScrollingDeltas || (event.phase == NSEventPhaseNone && event.momentumPhase == NSEventPhaseNone)) return event;
    napi_env env = watcher->env;
    napi_handle_scope scope;
    if (napi_open_handle_scope(env, &scope) != napi_ok) return event;
    napi_value callback, global, args[5], result;
    if (napi_get_reference_value(env, watcher->callback, &callback) == napi_ok && napi_get_global(env, &global) == napi_ok) {
      napi_create_int32(env, static_cast<int32_t>(event.phase), &args[0]);
      napi_create_int32(env, static_cast<int32_t>(event.momentumPhase), &args[1]);
      napi_create_double(env, -event.scrollingDeltaX, &args[2]);
      napi_create_double(env, -event.scrollingDeltaY, &args[3]);
      napi_create_double(env, event.timestamp * 1000, &args[4]);
      if (napi_call_function(env, global, callback, 5, args, &result) != napi_ok) {
        napi_value thrown;
        napi_get_and_clear_last_exception(env, &thrown);
      }
    }
    napi_close_handle_scope(env, scope);
    return event;
  }];
  napi_value stop;
  NAPI_CHECK(napi_create_function(env, "stop", NAPI_AUTO_LENGTH, Stop, watcher, &stop));
  return stop;
}

/** now(): the time, on the clock of `t`. */
static napi_value Now(napi_env env, napi_callback_info) {
  napi_value now;
  NAPI_CHECK(napi_create_double(env, clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6, &now));
  return now;
}

/** inject(handle, phase, momentum, dx, dy, x, y, command): `phase` and `momentum` as
 *  CGEvent has them (began 1, changed 2, ended 4, cancelled 8, may begin 128; begin 1, go
 *  on 2, end 3), deltas as a wheel event's, x and y in the window's points from its top
 *  left, and whether ⌘ is held. */
static napi_value Inject(napi_env env, napi_callback_info info) {
  size_t argc = 8;
  napi_value argv[8];
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  if (argc < 8) { napi_throw_type_error(env, nullptr, "inject(handle, phase, momentum, dx, dy, x, y, command)"); return nullptr; }
  NSWindow *window = windowOf(env, argv[0]);
  if (!window) return nullptr;
  int32_t phase = 0, momentum = 0;
  double dx = 0, dy = 0, x = 0, y = 0;
  NAPI_CHECK(napi_get_value_int32(env, argv[1], &phase));
  NAPI_CHECK(napi_get_value_int32(env, argv[2], &momentum));
  NAPI_CHECK(napi_get_value_double(env, argv[3], &dx));
  NAPI_CHECK(napi_get_value_double(env, argv[4], &dy));
  NAPI_CHECK(napi_get_value_double(env, argv[5], &x));
  NAPI_CHECK(napi_get_value_double(env, argv[6], &y));
  bool command = false;
  NAPI_CHECK(napi_get_value_bool(env, argv[7], &command));
  CGEventRef event = CGEventCreateScrollWheelEvent2(nullptr, kCGScrollEventUnitPixel, 2, static_cast<int32_t>(-dy), static_cast<int32_t>(-dx), 0);
  if (!event) return nullptr;
  CGEventSetTimestamp(event, clock_gettime_nsec_np(CLOCK_UPTIME_RAW));
  if (command) CGEventSetFlags(event, kCGEventFlagMaskCommand);
  CGEventSetIntegerValueField(event, kCGScrollWheelEventIsContinuous, 1);
  CGEventSetIntegerValueField(event, kCGScrollWheelEventScrollPhase, phase);
  CGEventSetIntegerValueField(event, kCGScrollWheelEventMomentumPhase, momentum);
  CGEventSetDoubleValueField(event, kCGScrollWheelEventFixedPtDeltaAxis1, -dy);
  CGEventSetDoubleValueField(event, kCGScrollWheelEventFixedPtDeltaAxis2, -dx);
  CGEventSetDoubleValueField(event, kCGScrollWheelEventPointDeltaAxis1, -dy);
  CGEventSetDoubleValueField(event, kCGScrollWheelEventPointDeltaAxis2, -dx);
  // The window it is for, and where in it: not API, but what NSEvent reads them from.
  CGEventSetIntegerValueField(event, static_cast<CGEventField>(51), window.windowNumber);
  using SetLocation = void (*)(CGEventRef, CGPoint);
  static auto setLocation = reinterpret_cast<SetLocation>(dlsym(RTLD_DEFAULT, "CGEventSetWindowLocation"));
  if (setLocation) setLocation(event, CGPointMake(x, y));
  NSEvent *wrapped = [NSEvent eventWithCGEvent:event];
  CFRelease(event);
  [NSApp sendEvent:wrapped];
  return nullptr;
}

NAPI_MODULE_INIT() {
  napi_value function;
  NAPI_CHECK(napi_create_function(env, "watch", NAPI_AUTO_LENGTH, Watch, nullptr, &function));
  NAPI_CHECK(napi_set_named_property(env, exports, "watch", function));
  NAPI_CHECK(napi_create_function(env, "now", NAPI_AUTO_LENGTH, Now, nullptr, &function));
  NAPI_CHECK(napi_set_named_property(env, exports, "now", function));
  NAPI_CHECK(napi_create_function(env, "inject", NAPI_AUTO_LENGTH, Inject, nullptr, &function));
  NAPI_CHECK(napi_set_named_property(env, exports, "inject", function));
  return exports;
}
