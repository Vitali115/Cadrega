#import <AppKit/AppKit.h>
#import <Network/Network.h>

// Both callback blocks retain the context until their last possible delivery.
@interface CadregaPathContext : NSObject {
@public
    void *sender;
    void (*notify)(void *, bool);
    void (*releaseSender)(void *);
}
@end
@implementation CadregaPathContext
- (void)dealloc { releaseSender(sender); }
@end

@interface CadregaBrokerWatch : NSObject
@property(strong) id wakeObserver;
@property(strong) nw_path_monitor_t monitor;
@end
@implementation CadregaBrokerWatch
- (void)dealloc {
    [[[NSWorkspace sharedWorkspace] notificationCenter] removeObserver:self.wakeObserver];
    nw_path_monitor_cancel(self.monitor);
}
@end

void *cadrega_broker_watch(void *sender, void (*notify)(void *, bool), void (*releaseSender)(void *)) {
    CadregaPathContext *context = [CadregaPathContext new];
    context->sender = sender;
    context->notify = notify;
    context->releaseSender = releaseSender;
    CadregaBrokerWatch *watch = [CadregaBrokerWatch new];
    watch.wakeObserver = [[[NSWorkspace sharedWorkspace] notificationCenter]
        addObserverForName:NSWorkspaceDidWakeNotification object:nil queue:[NSOperationQueue mainQueue]
        usingBlock:^(NSNotification *note) { context->notify(context->sender, true); }];
    watch.monitor = nw_path_monitor_create();
    __block nw_path_t previous = nil;
    nw_path_monitor_set_update_handler(watch.monitor, ^(nw_path_t path) {
        if (previous && !nw_path_is_equal(previous, path)) context->notify(context->sender, false);
        previous = path;
    });
    nw_path_monitor_set_queue(watch.monitor, dispatch_get_main_queue());
    nw_path_monitor_start(watch.monitor);
    return (__bridge_retained void *)watch;
}
void cadrega_broker_unwatch(void *watch) { (void)CFBridgingRelease(watch); }
