#include <libproc.h>
#include <fcntl.h>
#include <sys/socket.h>
#include <sys/un.h>
// AppKit observes the helper's actual key/main state, including changes outside Electron JS.
#import <AppKit/AppKit.h>
#include <unistd.h>
#import <objc/runtime.h>
#include "napi-helpers.h"
#import "../../native/shield-backstop.h"
#import "../../native/shield-window-fixture.h"
#import "shield-application.h"

// The reason, said as the shared backstop says its own (shield-backstop.h `shield_refuse`):
// written to the descriptor, with a short bounded wait for a pipe that does not take it, kept
// in the check's profile if it still does not, under a deadline that ends the process by
// itself. Then the status, whatever happened. `more`: which window, or what of the application.
[[noreturn]] static void fail_with(const char *why, const char *more) {
  shield_helper_refuse(why, more);
}

[[noreturn]] static void fail(const char *why) {
  fail_with(why, nullptr);
}



// LaunchServices asked again about this process, by its pid (diagnosis only): -1 without an answer.
static long fresh_process_policy(void) {
  NSRunningApplication *fresh = [NSRunningApplication runningApplicationWithProcessIdentifier:getpid()];
  return fresh ? (long)fresh.activationPolicy : -1L;
}

// The policy readings that differed, until the next sample, and how many this process has had (shield-application.h).
static ShieldProcessDoubt process_doubt;

static void inspect(const char *stage) {
  NSApplication *app = NSApp;
  NSArray<NSWindow *> *windows = app.windows;
  NSRunningApplication *process = NSRunningApplication.currentApplication;
  // Read once: judged from these values, and a refusal says these (shield-application.h).
  ShieldApplicationReading now;
  now.app = app != nil;
  now.windows = windows != nil;
  now.active = app.active;
  now.policy = (long)app.activationPolicy;
  now.process = process ? (long)process.activationPolicy : -1L;
  shield_judge_application(stage, now, fresh_process_policy, &process_doubt);
  for (NSWindow *window in windows) {
    if (window.keyWindow || window.mainWindow || window.canBecomeKeyWindow ||
        window.canBecomeMainWindow || !window.ignoresMouseEvents || window.level != shield_level()) {
      // Which window, for the reason's line (diagnosis only): the periodic look examines every
      // window of the process, visible or not.
      char words[256], more[320];
      shield_window_words(window, words, sizeof words);
      snprintf(more, sizeof more, "%s [stage=%.40s windows=%lu]", words, stage, static_cast<unsigned long>(windows.count));
      fail_with("window can take input or is above the shield's window level", more);
    }
  }
  fprintf(stderr, "helper shield pid %d: %s, Prohibited, active false, key-window false, main false (%lu windows, ignore pointer)\n",
          getpid(), stage, static_cast<unsigned long>(windows.count));
  if (strncmp(stage, "armed [", 7) == 0 || strcmp(stage, "ready") == 0)
    shield_log_application(app, stage);
}

// Chromium can ask AppKit to show a select menu without creating an Electron BrowserWindow.
static bool refusePopupMenus() {
  const Method context = class_getClassMethod(NSMenu.class, @selector(popUpContextMenu:withEvent:forView:));
  const Method positioned = class_getInstanceMethod(NSMenu.class, @selector(popUpMenuPositioningItem:atLocation:inView:));
  const Method cell = class_getInstanceMethod(NSPopUpButtonCell.class, @selector(performClickWithFrame:inView:));
  if (!context || !positioned || !cell) return false;
  method_setImplementation(context, imp_implementationWithBlock(^(id, NSMenu *, NSEvent *, NSView *) { fail("native context menu"); }));
  method_setImplementation(positioned, imp_implementationWithBlock(^BOOL(id, NSMenuItem *, NSPoint, NSView *) { fail("native popup menu"); }));
  method_setImplementation(cell, imp_implementationWithBlock(^(id, NSRect, NSView *) { fail("native popup button"); }));
  return true;
}

// Guard the AppKit panel factories too. Chromium can use these without going through an
// Electron dialog method (for example a page's file input or native color picker).
static bool refuseSystemPanels() {
  struct Panel {
    Class type;
    SEL factory;
    const char *reason;
  };
  const Panel panels[] = {
    { NSOpenPanel.class, @selector(openPanel), "refused system handoff (open panel)" },
    { NSSavePanel.class, @selector(savePanel), "refused system handoff (save panel)" },
    { NSColorPanel.class, @selector(sharedColorPanel), "refused system handoff (color panel)" },
    { NSFontPanel.class, @selector(sharedFontPanel), "refused system handoff (font panel)" },
    { NSPrintPanel.class, @selector(printPanel), "refused system handoff (print panel)" },
  };
  for (const auto &panel : panels) {
    Method method = class_getClassMethod(panel.type, panel.factory);
    if (!method) return false;
    const char *reason = panel.reason;
    method_setImplementation(method, imp_implementationWithBlock(^id(id) { fail(reason); }));
  }
  Method modal = class_getInstanceMethod(NSApplication.class, @selector(runModalForWindow:));
  Method share = class_getInstanceMethod(NSSharingService.class, @selector(performWithItems:));
  Method sharePicker = class_getInstanceMethod(NSSharingServicePicker.class, @selector(showRelativeToRect:ofView:preferredEdge:));
  if (!modal || !share || !sharePicker) return false;
  method_setImplementation(share, imp_implementationWithBlock(^(id, NSArray *) {
    fail("refused system handoff (share)");
  }));
  method_setImplementation(sharePicker, imp_implementationWithBlock(^(id, NSRect, NSView *, NSRectEdge) {
    fail("refused system handoff (share picker)");
  }));
  method_setImplementation(modal, imp_implementationWithBlock(^NSModalResponse(id, NSWindow *) {
    fail("refused system handoff (modal panel)");
  }));
  return true;
}

static napi_value Observe(napi_env, napi_callback_info) {
  NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
  NSNotificationCenter *workspaceCenter = workspace.notificationCenter;
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  if (!workspace || !workspaceCenter || !center || !NSWorkspaceApplicationKey ||
      !NSWorkspaceDidActivateApplicationNotification || !NSApplicationDidBecomeActiveNotification ||
      !NSWindowDidBecomeKeyNotification || !NSWindowDidBecomeMainNotification ||
      !NSApplicationWillTerminateNotification || !NSMenuDidBeginTrackingNotification)
    fail("notification registration unavailable");
  id activation = [workspaceCenter addObserverForName:NSWorkspaceDidActivateApplicationNotification
      object:nil queue:nil usingBlock:^(NSNotification *note) {
        NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
        if (app.processIdentifier == getpid()) fail("NSWorkspace reported our pid activated");
      }];
  id local = [center addObserverForName:NSApplicationDidBecomeActiveNotification
      object:nil queue:nil usingBlock:^(NSNotification *) { fail("AppKit reported activation"); }];
  id key = [center addObserverForName:NSWindowDidBecomeKeyNotification
      object:nil queue:nil usingBlock:^(NSNotification *) { fail("AppKit reported a key window"); }];
  id main = [center addObserverForName:NSWindowDidBecomeMainNotification
      object:nil queue:nil usingBlock:^(NSNotification *) { fail("AppKit reported a main window"); }];
  id quit = [center addObserverForName:NSApplicationWillTerminateNotification
      object:nil queue:nil usingBlock:^(NSNotification *) { inspect("terminating"); }];
  id menu = [center addObserverForName:NSMenuDidBeginTrackingNotification
      object:nil queue:nil usingBlock:^(NSNotification *) { fail("AppKit reported a tracking menu"); }];
  if (!activation || !local || !key || !main || !quit || !menu) fail("notification subscription failed");
  shield_log_application(NSApp, "before setting Prohibited policy");
  [center addObserverForName:NSApplicationDidHideNotification object:nil queue:nil
      usingBlock:^(NSNotification *) { shield_log_application(NSApp, "AppKit reported hide"); }];
  [workspaceCenter addObserverForName:NSWorkspaceDidHideApplicationNotification object:nil queue:nil
      usingBlock:^(NSNotification *note) {
        NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
        if (app.processIdentifier == getpid()) shield_log_application(NSApp, "workspace reported hide");
      }];
  shield_install_backstop();
  if (!refusePopupMenus() || !refuseSystemPanels()) fail("cannot disable native menus or panels");
  return nullptr;
}

static napi_value Inspect(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  char stage[128];
  if (!argc || napi_get_value_string_utf8(env, argv[0], stage, sizeof(stage), nullptr) != napi_ok)
    fail("observation has no stage");
  inspect(stage);
  return nullptr;
}

// The helper's own refusals (check-shield.ts `failShield`) say their line as the native ones do:
// the same writer, the same file kept in the profile, under the same deadline, which is armed
// here. The caller ends the process itself right after; if that takes longer than the
// deadline, the deadline ends it, with the same status.
static napi_value SayRefusal(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  char line[SHIELD_REFUSAL_LINE];
  size_t length = 0;
  shield_arm_deadline();
  if (!argc || napi_get_value_string_utf8(env, argv[0], line, sizeof line - 1, &length) != napi_ok || !length)
    fail("a refusal with no reason");
  // One line: what was cut ends its line still.
  if (line[length - 1] != '\n') {
    line[length] = '\n';
    line[length + 1] = 0;
  }
  shield_say_refusal(line);
  return nullptr;
}

static napi_value Lower(napi_env env, napi_callback_info info) {
  size_t argc = 1, length = 0;
  napi_value argv[1];
  void *bytes = nullptr;
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  if (!argc || napi_get_buffer_info(env, argv[0], &bytes, &length) != napi_ok || length != sizeof(void *))
    fail("cannot read the window handle");
  void *handle;
  memcpy(&handle, bytes, sizeof(handle));
  NSView *view = (__bridge NSView *)handle;
  NSWindow *window = view.window;
  if (!window) fail("native window unavailable");
  window.level = shield_level();
  return nullptr;
}

static napi_value ShieldLevel(napi_env env, napi_callback_info) {
  napi_value result;
  NAPI_CHECK(napi_create_int32(env, static_cast<int32_t>(shield_level()), &result));
  return result;
}

static napi_value AcceptsWindow(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value args[4], result;
  int32_t level;
  bool mouse, key, main;
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, args, nullptr, nullptr));
  if (argc != 4) return nullptr;
  NAPI_CHECK(napi_get_value_int32(env, args[0], &level));
  NAPI_CHECK(napi_get_value_bool(env, args[1], &mouse));
  NAPI_CHECK(napi_get_value_bool(env, args[2], &key));
  NAPI_CHECK(napi_get_value_bool(env, args[3], &main));
  NAPI_CHECK(napi_get_boolean(env, shield_accepts_fake_window(level, mouse, key, main), &result));
  return result;
}

static napi_value BackstopVersion(napi_env env, napi_callback_info) {
  napi_value result;
  NAPI_CHECK(napi_create_string_utf8(env, "cadrega-appkit-backstop-v1", NAPI_AUTO_LENGTH, &result));
  return result;
}

// Runs before Electron readiness or profile setup. The kernel identifies the
// server on the socket, and the shell authenticates its own child in return.
[[noreturn]] static void admissionFailure(const char *why, bool refused) {
  const char *checked = getenv("CADREGA_SHELL_HELPER_SHIELD");
  if (checked && strcmp(checked, "1") == 0) fail(why);
  fprintf(stderr, "helper admission: %s\n", why);
  fflush(stderr);
  _exit(refused ? 78 : 75);
}

static napi_value ConnectShell(napi_env env, napi_callback_info info) {
  size_t argc = 1, length = 0;
  napi_value arg, result, descriptor, lane, executable;
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr));
  sockaddr_un address = {};
  if (argc != 1 || napi_get_value_string_utf8(env, arg, nullptr, 0, &length) != napi_ok ||
      !length || length >= sizeof(address.sun_path)) admissionFailure("invalid shell admission socket", true);
  NAPI_CHECK(napi_get_value_string_utf8(env, arg, address.sun_path, sizeof(address.sun_path), &length));
  if (address.sun_path[0] != '/' || strlen(address.sun_path) != length) admissionFailure("invalid shell admission socket", true);
  address.sun_family = AF_UNIX;
  address.sun_len = SUN_LEN(&address);
  const pid_t parent = getppid();
  const int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  const timeval timeout = { 5, 0 };
  if (parent <= 1 || fd < 0 || fcntl(fd, F_SETFD, FD_CLOEXEC) < 0 ||
      setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout)) < 0 ||
      connect(fd, reinterpret_cast<sockaddr *>(&address), address.sun_len) < 0)
    admissionFailure("cannot connect to the shell admission socket", false);
  pid_t peer = 0;
  socklen_t size = sizeof(peer);
  if (getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &peer, &size) < 0 || getppid() != parent)
    admissionFailure("shell admission connection was lost", false);
  if (size != sizeof(peer) || peer != parent)
    admissionFailure("shell admission peer is not the helper's parent", true);
  char binary[PROC_PIDPATHINFO_MAXSIZE];
  if (proc_pidpath(parent, binary, sizeof(binary)) <= 0) admissionFailure("cannot identify the shell executable", false);
  char line[32];
  size_t used = 0;
  while (used < sizeof(line) - 1) {
    char byte;
    ssize_t count = read(fd, &byte, 1);
    if (count < 0 && errno == EINTR) continue;
    if (count != 1) admissionFailure("shell admission did not arrive before the connection closed or timed out", false);
    if (byte == '\n') break;
    line[used++] = byte;
  }
  line[used] = 0;
  const char *admitted = nullptr;
  if (strcmp(line, "cadrega-shell:bundle") == 0) admitted = "bundle";
  if (strcmp(line, "cadrega-shell:installed") == 0) admitted = "installed";
  if (strcmp(line, "cadrega-shell:check") == 0) admitted = "check";
  if (getppid() != parent) admissionFailure("shell admission parent went away", false);
  if (!admitted) admissionFailure("unknown shell admission", true);
  NAPI_CHECK(napi_create_object(env, &result));
  NAPI_CHECK(napi_create_int32(env, fd, &descriptor));
  NAPI_CHECK(napi_create_string_utf8(env, admitted, NAPI_AUTO_LENGTH, &lane));
  NAPI_CHECK(napi_set_named_property(env, result, "fd", descriptor));
  NAPI_CHECK(napi_set_named_property(env, result, "lane", lane));
  NAPI_CHECK(napi_create_string_utf8(env, binary, NAPI_AUTO_LENGTH, &executable));
  NAPI_CHECK(napi_set_named_property(env, result, "executable", executable));
  return result;
}

NAPI_MODULE_INIT() {
  const napi_property_descriptor methods[] = {
    {"backstopVersion", nullptr, BackstopVersion, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"shieldLevel", nullptr, ShieldLevel, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"acceptsWindow", nullptr, AcceptsWindow, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"connectShell", nullptr, ConnectShell, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"observe", nullptr, Observe, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"inspect", nullptr, Inspect, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"lower", nullptr, Lower, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"sayRefusal", nullptr, SayRefusal, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  NAPI_CHECK(napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods));
  return exports;
}
