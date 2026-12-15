// Uses NSObject only. This exercises the same property reads as the ordering hook.
@interface CadregaShieldWindowFixture : NSObject
@property NSInteger level;
@property BOOL ignoresMouseEvents;
@property(getter=isKeyWindow) BOOL keyWindow;
@property(getter=isMainWindow) BOOL mainWindow;
@end

@implementation CadregaShieldWindowFixture
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

static BOOL shield_accepts_fake_window(NSInteger level, BOOL ignoresMouse, BOOL key, BOOL main) {
    @autoreleasepool {
        CadregaShieldWindowFixture *fake = [CadregaShieldWindowFixture new];
        fake.level = level;
        fake.ignoresMouseEvents = ignoresMouse;
        fake.keyWindow = key;
        fake.mainWindow = main;
        BOOL accepted = shield_order_violation((NSWindow *)(NSObject *)fake) == NULL;
#if !__has_feature(objc_arc)
        [fake release];
#endif
        return accepted;
    }
}
