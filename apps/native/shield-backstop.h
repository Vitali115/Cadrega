// Shared by the shell and the Electron addon. Install only in shielded processes.
#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#import <dispatch/dispatch.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <unistd.h>

static NSInteger shield_level(void) {
    return CGWindowLevelForKey(kCGDesktopWindowLevelKey) - 1;
}

static const char *shield_window_violation(NSInteger level, BOOL ignoresMouse, BOOL key, BOOL main,
                                           BOOL canKey, BOOL canMain) {
    if (level != shield_level()) return "window ordered at a level outside the shield";
    if (!ignoresMouse) return "window ordered with pointer input enabled";
    if (key || main || canKey || canMain) return "window ordered with key or main capability";
    return NULL;
}

// ---- A refusal's reason, said before the process ends.
//
// It was printed with C's stderr. A checked process's stderr can be a pipe that another process
// of its group has made non-blocking (Node does, for every holder of the pipe), and when that
// pipe is full the write is refused: the reason was lost, and after one refused write nothing
// printed that way arrived again for the rest of the process's life. On 2026-11-21 a helper
// ended with status 79 and no reason anywhere. So the reason is written to the descriptor
// itself, waiting a little for a pipe that does not take it, and if it still does not, left in a
// private file of the check's profile, where the supervisor reads it
// (scripts/check-audit-evidence.mjs `profileRefusalLines`). Whatever happens, the wait is
// bounded and the process ends with its status: the shield never hangs on a full pipe, nor on
// anything else (`shield_refuse` arms a deadline first, which ends the process by itself).
// Nothing else of the shield changes: not what it refuses, nor when, nor its statuses.

// At most this long for a pipe that does not take the line: SHIELD_REFUSAL_TRIES waits of
// SHIELD_REFUSAL_WAIT_MS each (20 ms).
#define SHIELD_REFUSAL_TRIES 10
#define SHIELD_REFUSAL_WAIT_MS 2
// A line of this length at most is one write on a pipe (PIPE_BUF): whole, or not at all.
#define SHIELD_REFUSAL_LINE 512
#define SHIELD_REFUSAL_FILE "shield-refusals.log"
// However the reason is said, the process ends with its status within this (`shield_refuse`).
#define SHIELD_REFUSAL_DEADLINE_MS 50

// Writes all of `bytes` to `fd` within the bound. A pipe or a socket is asked first whether it
// takes a write (it may be blocking, or non-blocking and full; a reader gone is not written to);
// anything else (a file, a terminal) is written as before. 1 when all of it was written.
static int shield_write_bounded(int fd, const char *bytes, size_t length) {
    struct stat kind;
    int waits = fstat(fd, &kind) == 0 && (S_ISFIFO(kind.st_mode) || S_ISSOCK(kind.st_mode));
    for (int attempt = 0; length && attempt < SHIELD_REFUSAL_TRIES; attempt++) {
        if (waits) {
            struct pollfd ready = { fd, POLLOUT, 0 };
            int polled = poll(&ready, 1, SHIELD_REFUSAL_WAIT_MS);
            if (polled < 0 && errno != EINTR) return 0;
            if (polled <= 0) continue;
            if (ready.revents & (POLLERR | POLLHUP | POLLNVAL)) return 0;
        }
        ssize_t wrote = write(fd, bytes, length);
        if (wrote > 0) {
            bytes += wrote;
            length -= (size_t)wrote;
        } else if (wrote < 0 && errno != EAGAIN && errno != EINTR) {
            return 0;
        }
    }
    return length == 0;
}

// The check's profile, as its launcher's proof names it (CADREGA_CHECK_DATA:
// {"path":…,"dev":…,"ino":…}): the folder opened, and it is that very folder, private and this
// user's. -1 when there is none, or it is not: then no file is written anywhere.
static int shield_check_profile(void) {
    const char *proof = getenv("CADREGA_CHECK_DATA");
    if (!proof) return -1;
    char path[1024];
    unsigned long long numbers[2];
    const char *names[] = { "\"dev\":\"", "\"ino\":\"" };
    const char *at = strstr(proof, "\"path\":\"");
    if (!at) return -1;
    at += strlen("\"path\":\"");
    const char *end = strchr(at, '"');
    // An escaped character in the path is not read: no file rather than a wrong one.
    if (!end || end == at || (size_t)(end - at) >= sizeof path || memchr(at, '\\', (size_t)(end - at))) return -1;
    memcpy(path, at, (size_t)(end - at));
    path[end - at] = 0;
    for (int i = 0; i < 2; i++) {
        const char *digits = strstr(proof, names[i]);
        if (!digits) return -1;
        digits += strlen(names[i]);
        char *after;
        errno = 0;
        numbers[i] = strtoull(digits, &after, 10);
        if (errno || after == digits || *after != '"') return -1;
    }
    int folder = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (folder < 0) return -1;
    struct stat info;
    if (fstat(folder, &info) != 0 || (unsigned long long)info.st_dev != numbers[0] || (unsigned long long)info.st_ino != numbers[1] ||
        info.st_uid != getuid() || (info.st_mode & 0777) != 0700) {
        close(folder);
        return -1;
    }
    return folder;
}

// The line left in the profile's private file, for a pipe that did not take it. 1 when it is there.
static int shield_keep_refusal(const char *line, size_t length) {
    int folder = shield_check_profile();
    if (folder < 0) return 0;
    // O_NONBLOCK: a FIFO put where the file would be is not waited for a reader (it fails to
    // open, or is refused below as not a file); on a file it changes nothing.
    int file = openat(folder, SHIELD_REFUSAL_FILE, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC, 0600);
    close(folder);
    if (file < 0) return 0;
    struct stat info;
    int kept = fstat(file, &info) == 0 && S_ISREG(info.st_mode) && info.st_nlink == 1 && info.st_uid == getuid() &&
        (info.st_mode & 0777) == 0600 && shield_write_bounded(file, line, length);
    close(file);
    return kept;
}

// Says a refusal's line (one line, its newline included): on stderr, or kept in the profile.
static void shield_say_refusal(const char *line) {
    size_t length = strlen(line);
    if (!shield_write_bounded(STDERR_FILENO, line, length)) shield_keep_refusal(line, length);
}

static void shield_deadline(int signal) {
    (void)signal;
    _exit(79);
}

// «Never hung», whatever the reason's way out meets (a pipe a neighbour fills between the
// question and the write, a file that is not one, anything not thought of): a timer of
// SHIELD_REFUSAL_DEADLINE_MS whose signal does one thing, end the process with its status.
// The process is ending anyway: the handler of SIGALRM and the timer it had, if any, are
// taken over for its last milliseconds, and the signal is let through to this thread.
static void shield_arm_deadline(void) {
    struct sigaction ends;
    memset(&ends, 0, sizeof ends);
    ends.sa_handler = shield_deadline;
    sigemptyset(&ends.sa_mask);
    sigaction(SIGALRM, &ends, NULL);
    sigset_t alarm;
    sigemptyset(&alarm);
    sigaddset(&alarm, SIGALRM);
    pthread_sigmask(SIG_UNBLOCK, &alarm, NULL);
    struct itimerval once;
    memset(&once, 0, sizeof once);
    once.it_value.tv_usec = SHIELD_REFUSAL_DEADLINE_MS * 1000;
    setitimer(ITIMER_REAL, &once, NULL);
}

// A refusal: its line said, within the deadline, and the process ended with status 79.
__attribute__((noreturn)) static void shield_refuse(const char *line) {
    shield_arm_deadline();
    shield_say_refusal(line);
    _exit(79);
}

// A line for a reason, cut if it is too long, and still ending its line.
static void shield_refusal_line(char *line, size_t room, const char *prefix, const char *why, const char *more) {
    int length = snprintf(line, room, "%s%s%s\n", prefix, why, more ? more : "");
    if (length >= (int)room) line[room - 2] = '\n';
}

__attribute__((noreturn)) static void shield_halt_with(const char *why, const char *more) {
    char prefix[64], line[SHIELD_REFUSAL_LINE];
    snprintf(prefix, sizeof prefix, "shield violation pid %d: AppKit backstop: ", getpid());
    shield_refusal_line(line, sizeof line, prefix, why, more);
    shield_refuse(line);
}

__attribute__((noreturn)) static void shield_halt(const char *why) {
    shield_halt_with(why, NULL);
}

// Which window a reason is about, after the reason: its class, its level against the shield's,
// and what it is and can do. Diagnosis only: what is refused, and when, is as it was.
static void shield_window_words(NSWindow *window, char *into, size_t room) {
    snprintf(into, room, " [%s level=%ld shield=%ld key=%d main=%d can-key=%d can-main=%d ignores-pointer=%d visible=%d]",
             class_getName(object_getClass(window)), (long)window.level, (long)shield_level(), window.keyWindow, window.mainWindow,
             window.canBecomeKeyWindow, window.canBecomeMainWindow, window.ignoresMouseEvents, window.visible);
}

__attribute__((noreturn)) static void shield_halt_window(const char *why, NSWindow *window) {
    char words[256];
    shield_window_words(window, words, sizeof words);
    shield_halt_with(why, words);
}

static const char *shield_order_violation(NSWindow *window) {
    return shield_window_violation(window.level, window.ignoresMouseEvents,
                                   window.keyWindow, window.mainWindow,
                                   window.canBecomeKeyWindow, window.canBecomeMainWindow);
}

static void shield_check_order(NSWindow *window) {
    const char *why = shield_order_violation(window);
    if (why) shield_halt_window(why, window);
    for (NSWindow *child in window.childWindows) shield_check_order(child);
    if (window.attachedSheet) shield_check_order(window.attachedSheet);
}

static IMP shield_replace(Class type, SEL selector, id replacement) {
    Method method = class_getInstanceMethod(type, selector);
    if (!method) shield_halt(sel_getName(selector));
    return method_setImplementation(method, imp_implementationWithBlock(replacement));
}

static void shield_reject_action(Class type, SEL selector) {
    shield_replace(type, selector, ^(id self, id sender) { shield_halt(sel_getName(selector)); });
}

static void shield_reject_noarg(Class type, SEL selector) {
    shield_replace(type, selector, ^(id self) { shield_halt(sel_getName(selector)); });
}

// Chromium and GPUI both ask AppKit for the general board. This unique board is
// allocated for this process; no reads or writes go to the user's general board.
static _Thread_local BOOL shield_allocating_pasteboard;

static void shield_private_pasteboard(void) {
    Class type = object_getClass(NSPasteboard.class);
    SEL named = @selector(pasteboardWithName:);
    __block IMP namedOriginal;
    NSMutableDictionary *boards = [NSMutableDictionary dictionary];
    namedOriginal = shield_replace(type, named, ^id(id self, NSPasteboardName name) {
        if (shield_allocating_pasteboard)
            return ((id (*)(id, SEL, NSPasteboardName))namedOriginal)(self, named, name);
        if (!name) shield_halt("unnamed pasteboard request");
        @synchronized (boards) {
            NSPasteboard *board = boards[name];
            if (!board) {
                shield_allocating_pasteboard = YES;
                board = [NSPasteboard pasteboardWithUniqueName];
                shield_allocating_pasteboard = NO;
                if (!board) shield_halt("private pasteboard unavailable");
                boards[name] = board;
            }
            return board;
        }
    });
    SEL unique = @selector(pasteboardWithUniqueName);
    __block IMP uniqueOriginal;
    uniqueOriginal = shield_replace(type, unique, ^id(id self) {
        BOOL alreadyAllocating = shield_allocating_pasteboard;
        shield_allocating_pasteboard = YES;
        id board = ((id (*)(id, SEL))uniqueOriginal)(self, unique);
        shield_allocating_pasteboard = alreadyAllocating;
        if (!board) shield_halt("private pasteboard unavailable");
        return board;
    });
    shield_replace(type, @selector(generalPasteboard), ^id(id self) {
        return [NSPasteboard pasteboardWithName:NSPasteboardNameGeneral];
    });
}

static void shield_log_order(NSApplication *app, NSWindow *window, SEL selector) {
    fprintf(stderr, "shield AppKit pid %d: %s hidden=%d active=%d policy=%ld level=%ld visible=%d occlusion=0x%lx\n",
            getpid(), sel_getName(selector), app.hidden, app.active, (long)app.activationPolicy,
            (long)window.level, window.visible, (unsigned long)window.occlusionState);
}

static void shield_log_application(NSApplication *app, const char *stage) {
    fprintf(stderr, "shield AppKit pid %d: %s hidden=%d active=%d policy=%ld windows=%lu\n",
            getpid(), stage, app.hidden, app.active, (long)app.activationPolicy, (unsigned long)app.windows.count);
}

static void shield_install_order_hooks(Class window, NSApplication *(^application)(void)) {
    SEL order = @selector(orderWindow:relativeTo:);
    __block IMP orderOriginal;
    orderOriginal = shield_replace(window, order, ^(NSWindow *self, NSWindowOrderingMode mode, NSInteger relative) {
        shield_log_order(application(), self, order);
        if (mode != NSWindowOut) shield_check_order(self);
        ((void (*)(id, SEL, NSWindowOrderingMode, NSInteger))orderOriginal)(self, order, mode, relative);
    });
    SEL front = @selector(orderFront:);
    __block IMP frontOriginal;
    frontOriginal = shield_replace(window, front, ^(NSWindow *self, id sender) {
        shield_log_order(application(), self, front);
        shield_check_order(self);
        ((void (*)(id, SEL, id))frontOriginal)(self, front, sender);
    });
    SEL back = @selector(orderBack:);
    __block IMP backOriginal;
    backOriginal = shield_replace(window, back, ^(NSWindow *self, id sender) {
        shield_log_order(application(), self, back);
        shield_check_order(self);
        ((void (*)(id, SEL, id))backOriginal)(self, back, sender);
    });
    SEL regardless = @selector(orderFrontRegardless);
    __block IMP regardlessOriginal;
    regardlessOriginal = shield_replace(window, regardless, ^(NSWindow *self) {
        shield_log_order(application(), self, regardless);
        shield_check_order(self);
        ((void (*)(id, SEL))regardlessOriginal)(self, regardless);
    });
    SEL out = @selector(orderOut:);
    __block IMP outOriginal;
    outOriginal = shield_replace(window, out, ^(NSWindow *self, id sender) {
        shield_log_order(application(), self, out);
        ((void (*)(id, SEL, id))outOriginal)(self, out, sender);
    });
    SEL children = @selector(addChildWindow:ordered:);
    __block IMP childrenOriginal;
    childrenOriginal = shield_replace(window, children, ^(NSWindow *self, NSWindow *child, NSWindowOrderingMode mode) {
        shield_log_order(application(), child, children);
        shield_check_order(child);
        ((void (*)(id, SEL, NSWindow *, NSWindowOrderingMode))childrenOriginal)(self, children, child, mode);
    });
    SEL level = @selector(setLevel:);
    __block IMP levelOriginal;
    levelOriginal = shield_replace(window, level, ^(NSWindow *self, NSInteger value) {
        if ((self.visible || self.parentWindow || self.sheetParent) && value != shield_level()) shield_halt_window("visible window level change", self);
        ((void (*)(id, SEL, NSInteger))levelOriginal)(self, level, value);
    });
    SEL mouse = @selector(setIgnoresMouseEvents:);
    __block IMP mouseOriginal;
    mouseOriginal = shield_replace(window, mouse, ^(NSWindow *self, BOOL value) {
        if ((self.visible || self.parentWindow || self.sheetParent) && !value) shield_halt_window("visible window pointer input enabled", self);
        ((void (*)(id, SEL, BOOL))mouseOriginal)(self, mouse, value);
    });
    SEL style = @selector(setStyleMask:);
    __block IMP styleOriginal;
    styleOriginal = shield_replace(window, style, ^(NSWindow *self, NSWindowStyleMask value) {
        if ((self.styleMask ^ value) & NSWindowStyleMaskFullScreen) shield_halt_window("full-screen style change", self);
        ((void (*)(id, SEL, NSWindowStyleMask))styleOriginal)(self, style, value);
    });
    SEL visibility = sel_registerName("setIsVisible:");
    if (class_getInstanceMethod(window, visibility)) {
        __block IMP visibleOriginal;
        visibleOriginal = shield_replace(window, visibility, ^(NSWindow *self, BOOL visible) {
            shield_log_order(application(), self, visibility);
            if (visible) shield_check_order(self);
            ((void (*)(id, SEL, BOOL))visibleOriginal)(self, visibility, visible);
        });
    }
    shield_reject_noarg(window, @selector(makeKeyWindow));
    shield_reject_noarg(window, @selector(makeMainWindow));
    shield_reject_noarg(window, @selector(becomeKeyWindow));
    shield_reject_noarg(window, @selector(becomeMainWindow));
    shield_replace(window, @selector(makeKeyAndOrderFront:), ^(NSWindow *self, id sender) {
        shield_log_order(application(), self, @selector(makeKeyAndOrderFront:));
        shield_halt("makeKeyAndOrderFront:");
    });
}

static void shield_check_restore(NSApplication *app) {
    NSArray<NSWindow *> *windows = app.windows;
    if (!windows || app.active || app.activationPolicy != NSApplicationActivationPolicyProhibited)
        shield_halt("passive unhide requires an inactive Prohibited application");
    // AppKit may restore windows that were ordered before the application hid.
    for (NSWindow *window in windows) shield_check_order(window);
}

static void shield_install_app_visibility_hooks(Class app) {
    shield_reject_action(app, @selector(hide:));
    shield_reject_action(app, @selector(hideOtherApplications:));
    shield_reject_action(app, @selector(unhide:));
    shield_reject_action(app, @selector(unhideAllApplications:));
    SEL unhide = @selector(unhideWithoutActivation);
    __block IMP original;
    original = shield_replace(app, unhide, ^(NSApplication *self) {
        shield_log_application(self, "before unhideWithoutActivation");
        shield_check_restore(self);
        ((void (*)(id, SEL))original)(self, unhide);
        shield_log_application(self, "after unhideWithoutActivation");
        shield_check_restore(self);
    });
}

static void shield_install_backstop(void) {
    shield_private_pasteboard();
    Class window = NSWindow.class;
    Class app = NSApplication.class;
    // Both AppKit menus and Electron's default app menu can offer this role.
    shield_replace(app, @selector(setServicesMenu:), ^(id self, id menu) {
        static dispatch_once_t reported;
        dispatch_once(&reported, ^{
            fprintf(stderr, "shield pid %d: neutralized: publish the Services submenu\n", getpid());
        });
    });
    shield_reject_action(app, @selector(orderFrontStandardAboutPanel:));
    shield_reject_action(app, @selector(orderFrontStandardAboutPanelWithOptions:));

    shield_replace(NSView.class, @selector(beginDraggingSessionWithItems:event:source:), ^id(id self, NSArray *items, NSEvent *event, id source) {
        shield_halt("native drag");
    });
    shield_replace(NSView.class, @selector(dragImage:at:offset:event:pasteboard:source:slideBack:), ^(id self, id image, NSPoint point, NSSize offset, id event, id pasteboard, id source, BOOL slideBack) {
        shield_halt("legacy native drag");
    });
    SEL windowDrag = @selector(beginDraggingSessionWithItems:event:source:);
    if (class_getInstanceMethod(window, windowDrag)) {
        shield_replace(window, windowDrag, ^id(id self, NSArray *items, NSEvent *event, id source) {
            shield_halt("native window drag");
        });
    }
    shield_replace(window, @selector(dragImage:at:offset:event:pasteboard:source:slideBack:), ^(id self, id image, NSPoint point, NSSize offset, id event, id pasteboard, id source, BOOL slideBack) {
        shield_halt("legacy window drag");
    });
    SEL dragFile = @selector(dragFile:fromRect:slideBack:event:);
    SEL dragPromise = @selector(dragPromisedFilesOfTypes:fromRect:source:slideBack:event:);
    for (Class type in @[NSView.class, window]) {
        if (!class_getInstanceMethod(type, dragFile)) continue;
        shield_replace(type, dragFile, ^BOOL(id self, id filename, NSRect rect, BOOL slideBack, id event) {
            shield_halt("native file drag");
        });
    }
    for (Class type in @[NSView.class, window]) {
        if (!class_getInstanceMethod(type, dragPromise)) continue;
        shield_replace(type, dragPromise, ^BOOL(id self, id types, NSRect rect, id source, BOOL slideBack, id event) {
            shield_halt("native promised-file drag");
        });
    }
    shield_replace(app, @selector(beginModalSessionForWindow:), ^NSModalSession(id self, id window) {
        shield_halt("beginning a modal session");
    });
    shield_replace(NSColorSampler.class, @selector(showSamplerWithSelectionHandler:), ^(id self, id handler) {
        shield_halt("system colour sampler");
    });
    shield_reject_action(app, @selector(orderFrontCharacterPalette:));
    shield_replace(NSRunningApplication.class, @selector(activateWithOptions:), ^BOOL(id self, NSApplicationActivationOptions options) {
        shield_halt("activation of a running application");
    });
    SEL activateFrom = @selector(activateFromApplication:options:);
    if (class_getInstanceMethod(NSRunningApplication.class, activateFrom)) {
        shield_replace(NSRunningApplication.class, activateFrom, ^BOOL(id self, id application, NSApplicationActivationOptions options) {
            shield_halt("activation from a running application");
        });
    }
    shield_replace(window, @selector(beginSheet:completionHandler:), ^(id self, id sheet, id completion) {
        shield_halt("beginning a system sheet");
    });

    shield_replace(window, @selector(beginCriticalSheet:completionHandler:), ^(id self, id sheet, id completion) {
        shield_halt("beginning a critical system sheet");
    });

    shield_install_order_hooks(window, ^NSApplication *{ return NSApp; });
    shield_reject_action(window, @selector(toggleFullScreen:));
    shield_reject_action(window, @selector(miniaturize:));
    shield_reject_action(window, @selector(deminiaturize:));
    shield_reject_action(window, @selector(performMiniaturize:));
    shield_reject_action(window, @selector(zoom:));
    shield_reject_action(window, @selector(performZoom:));
    shield_install_app_visibility_hooks(app);
    shield_replace(app, @selector(activateIgnoringOtherApps:), ^(id self, BOOL steal) {
        shield_halt("application activation");
    });
    SEL activate = sel_registerName("activate");
    if (class_getInstanceMethod(app, activate)) shield_reject_noarg(app, activate);
    SEL policy = @selector(setActivationPolicy:);
    __block IMP policyOriginal;
    policyOriginal = shield_replace(app, policy, ^BOOL(NSApplication *self, NSApplicationActivationPolicy value) {
        if (value != NSApplicationActivationPolicyProhibited) shield_halt("non-prohibited activation policy");
        return ((BOOL (*)(id, SEL, NSApplicationActivationPolicy))policyOriginal)(self, policy, value);
    });
    SEL presentation = @selector(setPresentationOptions:);
    __block IMP presentationOriginal;
    presentationOriginal = shield_replace(app, presentation, ^(NSApplication *self, NSApplicationPresentationOptions value) {
        if (self.presentationOptions != value) shield_halt("application presentation options change");
        ((void (*)(id, SEL, NSApplicationPresentationOptions))presentationOriginal)(self, presentation, value);
    });
}
