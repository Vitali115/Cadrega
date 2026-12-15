// Drive the production hooks through NSObject selectors without starting AppKit.
#import "shield-backstop.h"

@interface ShieldTestApp : NSObject
@property (getter=isHidden) BOOL hidden;
@property (getter=isActive) BOOL active;
@property BOOL activateOnRestore;
@property NSApplicationActivationPolicy activationPolicy;
@property (strong) NSArray *windows;
@end

@implementation ShieldTestApp
- (void)hide:(id)sender { abort(); }
- (void)hideOtherApplications:(id)sender { abort(); }
- (void)unhide:(id)sender { abort(); }
- (void)unhideAllApplications:(id)sender { abort(); }
- (void)unhideWithoutActivation {
    printf("original unhide hidden=%d\n", self.hidden);
    self.hidden = NO;
    if (self.activateOnRestore) self.active = YES;
}
@end

@interface ShieldTestWindow : NSObject
@property (getter=isVisible) BOOL visible;
@property (getter=isKeyWindow) BOOL keyWindow;
@property (getter=isMainWindow) BOOL mainWindow;
@property NSInteger level;
@property BOOL ignoresMouseEvents;
@property NSWindowStyleMask styleMask;
@property NSWindowOcclusionState occlusionState;
@property (weak) ShieldTestWindow *parentWindow;
@property (strong) NSArray<ShieldTestWindow *> *childWindows;
@end

@implementation ShieldTestWindow
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
- (id)attachedSheet { return nil; }
- (id)sheetParent { return nil; }
- (void)orderWindow:(NSWindowOrderingMode)mode relativeTo:(NSInteger)relative {
    printf("orderWindow %ld relativeTo %ld\n", (long)mode, (long)relative);
    self.visible = mode != NSWindowOut;
}
- (void)orderFront:(id)sender { [self orderWindow:NSWindowAbove relativeTo:0]; }
- (void)orderOut:(id)sender { [self orderWindow:NSWindowOut relativeTo:0]; }
- (void)orderBack:(id)sender { [self orderWindow:NSWindowBelow relativeTo:0]; }
- (void)orderFrontRegardless { [self orderWindow:NSWindowAbove relativeTo:0]; }
- (void)addChildWindow:(ShieldTestWindow *)child ordered:(NSWindowOrderingMode)mode {
    self.childWindows = @[child];
    child.parentWindow = self;
}
- (void)setIsVisible:(BOOL)value { self.visible = value; }
- (void)makeKeyWindow { abort(); }
- (void)makeMainWindow { abort(); }
- (void)becomeKeyWindow { abort(); }
- (void)becomeMainWindow { abort(); }
- (void)makeKeyAndOrderFront:(id)sender { abort(); }
@end

static void show_inactive(ShieldTestApp *app, ShieldTestWindow *window) {
    // The audited AppKit unhide request occurs during this show. The bridge
    // orders below relative to the nonexistent main window (number zero), and
    // Electron orders front regardless. The fake original records both orders.
    [app unhideWithoutActivation];
    [window orderWindow:NSWindowBelow relativeTo:0];
    [window orderFrontRegardless];
}

// ---- A refusal's reason on a stderr that does not take it (shield-backstop.h
// `shield_say_refusal`). The scenario makes its own stderr: a pipe filled to the brim, as a
// checked process's is when nobody reads its log fast enough.
#include <pthread.h>
#include <signal.h>
#include <sys/socket.h>
#include <time.h>

static const char *REASON = "shield violation pid 1: AppKit backstop: a reason\n";

// Fills a pipe until it takes no more, a block and then a byte at a time.
static void fill(int fd) {
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    char block[1024];
    memset(block, '.', sizeof block);
    while (write(fd, block, sizeof block) > 0) {}
    while (write(fd, block, 1) > 0) {}
}

static double since_ms(struct timespec from) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (now.tv_sec - from.tv_sec) * 1000. + (now.tv_nsec - from.tv_nsec) / 1e6;
}

// Reads everything a pipe holds, until it holds no more.
static size_t drain(int fd, char *into, size_t room) {
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    size_t length = 0;
    for (ssize_t got; length < room && (got = read(fd, into + length, room - length)) > 0;) length += (size_t)got;
    return length;
}

static int reading;
static char heard[1 << 18];
// A reader that comes a few milliseconds late, then reads for a while: the logger let go.
static void *read_late(void *unused) {
    usleep(6000);
    size_t length = 0;
    for (int turn = 0; turn < 200 && !memmem(heard, length, REASON, strlen(REASON)); turn++) {
        length += drain(reading, heard + length, sizeof heard - 1 - length);
        usleep(500);
    }
    return NULL;
}

static void nothing(int signal) {
    (void)signal;
}

static int refusal_scenario(NSString *scenario, id app) {
    if ([scenario hasPrefix:@"refuse-held"]) {
        // The deadline alone: armed, and then the process does not come back from where it is
        // (here it waits for ever; in a refusal, from a write nobody foresaw). It must end
        // with the shield's status by itself. `-blocked`: with the signal blocked in this
        // thread, another handler in its place and a timer of the process's own already running.
        if ([scenario isEqualToString:@"refuse-held-blocked"]) {
            sigset_t alarm;
            sigemptyset(&alarm);
            sigaddset(&alarm, SIGALRM);
            pthread_sigmask(SIG_BLOCK, &alarm, NULL);
            signal(SIGALRM, nothing);
            struct itimerval far = { { 0, 0 }, { 30, 0 } };
            setitimer(ITIMER_REAL, &far, NULL);
        }
        shield_arm_deadline();
        for (;;) pause();
    }
    if ([scenario isEqualToString:@"say-stderr-closed"]) {
        close(STDERR_FILENO);
        struct timespec from;
        clock_gettime(CLOCK_MONOTONIC, &from);
        shield_say_refusal(REASON);
        printf("took_ms=%.1f\n", since_ms(from));
        return 0;
    }
    int ends[2];
    // A socket in the pipe's place, as a process started by Node has (libuv gives its children
    // socket pairs): full, and blocking.
    if ([scenario isEqualToString:@"say-socket-full"] ? socketpair(AF_UNIX, SOCK_STREAM, 0, ends) != 0 : pipe(ends) != 0) return 1;
    if ([scenario isEqualToString:@"say-fifo-at-name"] || [scenario isEqualToString:@"halt-fifo-at-name"]) {
        // A FIFO where the kept file would be: opening it to write waits for a reader, for ever.
        int folder = shield_check_profile();
        if (folder < 0 || mkfifoat(folder, SHIELD_REFUSAL_FILE, 0600) != 0) return 1;
        close(folder);
    }
    fill(ends[1]);
    if ([scenario isEqualToString:@"say-socket-full"]) fcntl(ends[1], F_SETFL, fcntl(ends[1], F_GETFL) & ~O_NONBLOCK);
    // A blocking pipe, full: a plain write would wait for ever.
    if ([scenario isEqualToString:@"say-blocking-pipe-full"]) fcntl(ends[1], F_SETFL, fcntl(ends[1], F_GETFL) & ~O_NONBLOCK);
    if ([scenario isEqualToString:@"say-no-reader"]) {
        // As the checked processes do (Node, Rust): a write to a pipe nobody holds is an error, not a signal.
        signal(SIGPIPE, SIG_IGN);
        close(ends[0]);
    }
    if (dup2(ends[1], STDERR_FILENO) < 0) return 1;
    struct timespec from;
    clock_gettime(CLOCK_MONOTONIC, &from);
    if ([scenario isEqualToString:@"halt-pipe-full"] || [scenario isEqualToString:@"halt-fifo-at-name"]) {
        // The real way out: a refused action, the reason, status 79.
        [app hide:nil];
        return 1;
    } else if ([scenario isEqualToString:@"halt-long-reason"]) {
        // A reason longer than a line holds: cut, and still one line.
        char reason[700];
        memset(reason, 'x', sizeof reason - 1);
        reason[sizeof reason - 1] = 0;
        shield_halt(reason);
    } else if ([scenario isEqualToString:@"say-pipe-drained"]) {
        reading = ends[0];
        pthread_t reader;
        pthread_create(&reader, NULL, read_late, NULL);
        shield_say_refusal(REASON);
        double took = since_ms(from);
        pthread_join(reader, NULL);
        printf("arrived=%d took_ms=%.1f\n", memmem(heard, sizeof heard, REASON, strlen(REASON)) != NULL, took);
    } else if ([scenario isEqualToString:@"say-after-full"]) {
        // One reason refused by the full pipe; the pipe is read; the next reason must arrive
        // (printed through C's stderr, nothing arrived again after one refused write).
        shield_say_refusal(REASON);
        drain(ends[0], heard, sizeof heard - 1);
        shield_say_refusal(REASON);
        size_t length = drain(ends[0], heard, sizeof heard - 1);
        printf("arrived=%d took_ms=%.1f\n", length == strlen(REASON) && memcmp(heard, REASON, length) == 0, since_ms(from));
    } else {
        shield_say_refusal(REASON);
        printf("took_ms=%.1f\n", since_ms(from));
    }
    return 0;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        setvbuf(stdout, NULL, _IONBF, 0);
        NSString *scenario = @(argv[1]);
        shield_install_app_visibility_hooks(ShieldTestApp.class);
        ShieldTestApp *app = [ShieldTestApp new];
        app.activationPolicy = NSApplicationActivationPolicyProhibited;
        shield_install_order_hooks(ShieldTestWindow.class, ^NSApplication *{ return (NSApplication *)(id)app; });
        ShieldTestWindow *window = [ShieldTestWindow new];
        app.windows = @[window];
        window.level = shield_level();
        window.ignoresMouseEvents = YES;

        if ([scenario hasPrefix:@"say-"] || [scenario hasPrefix:@"halt-"] || [scenario hasPrefix:@"refuse-"]) {
            return refusal_scenario(scenario, app);
        } else if ([scenario isEqualToString:@"show-inactive"] || [scenario isEqualToString:@"hidden"]) {
            app.hidden = [scenario isEqualToString:@"hidden"];
            show_inactive(app, window);
            if (!window.visible || app.hidden || window.keyWindow || window.mainWindow) return 1;
            [window orderOut:nil];
            if (window.visible) return 1;
        } else if ([scenario isEqualToString:@"gpui-order"]) {
            [window orderFront:nil];
            [window setIsVisible:YES];
            if (!window.visible || window.keyWindow || window.mainWindow) return 1;
        } else if ([scenario isEqualToString:@"unsafe-restore"]) {
            app.hidden = YES;
            ShieldTestWindow *other = [ShieldTestWindow new];
            other.level = NSNormalWindowLevel;
            app.windows = @[window, other];
            show_inactive(app, window);
        } else if ([scenario isEqualToString:@"wrong-policy"]) {
            app.activationPolicy = NSApplicationActivationPolicyRegular;
            show_inactive(app, window);
        } else if ([scenario isEqualToString:@"active-after-restore"]) {
            app.hidden = YES;
            app.activateOnRestore = YES;
            show_inactive(app, window);
        } else if ([scenario isEqualToString:@"hide"]) {
            [app hide:nil];
        } else if ([scenario isEqualToString:@"hide-others"]) {
            [app hideOtherApplications:nil];
        } else if ([scenario isEqualToString:@"unhide"]) {
            [app unhide:nil];
        } else if ([scenario isEqualToString:@"unhide-all"]) {
            [app unhideAllApplications:nil];
        } else if ([scenario isEqualToString:@"wrong-level"]) {
            window.level = NSNormalWindowLevel;
            [window orderFront:nil];
        } else if ([scenario isEqualToString:@"pointer-enabled"]) {
            window.ignoresMouseEvents = NO;
            [window orderFront:nil];
        } else if ([scenario isEqualToString:@"key-window"]) {
            window.keyWindow = YES;
            [window orderFront:nil];
        } else if ([scenario isEqualToString:@"make-key"]) {
            [window makeKeyAndOrderFront:nil];
        } else if ([scenario isEqualToString:@"make-main"]) {
            [window makeMainWindow];
        } else if ([scenario isEqualToString:@"visible-at-wrong-level"]) {
            window.level = NSNormalWindowLevel;
            [window setIsVisible:YES];
        } else if ([scenario isEqualToString:@"raise-visible"]) {
            [window orderFront:nil];
            window.level = NSNormalWindowLevel;
        } else if ([scenario isEqualToString:@"attach-wrong-level"]) {
            ShieldTestWindow *child = [ShieldTestWindow new];
            [window addChildWindow:child ordered:NSWindowAbove];
        } else {
            return 2;
        }
    }
    return 0;
}
