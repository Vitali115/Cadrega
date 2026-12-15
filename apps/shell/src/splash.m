// The cold start's splash, drawn with Metal from the window's first frame (splash.metal is the
// picture, splash.rs says when it shows and when it goes).
//
// A view of its own, the last subview of the window's frame view: above the content and above
// the titlebar's (the traffic lights), edge to edge, clipped by the window's own corners. Its
// layer is a CAMetalLayer on the app's own ground. The first frame is drawn here, on the main
// thread, before the window is shown (`cadrega_splash_attach`), and presented with the
// transaction that shows it; the next ones on a thread of their own at the display's rate
// (CAMetalDisplayLink, 120 Hz on ProMotion), from the moment the window is shown
// (`cadrega_splash_shown`) until the iris has opened. Then the thread, the link, the view, its
// layer, the pipeline, the queue and the device are let go: nothing of the splash is left.
//
// Everything here runs on the main thread but the render thread's frames, which only read
// atomics and the layer, and hand what changes the window back to the main queue.
#import <AppKit/AppKit.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#import <ImageIO/ImageIO.h>
#include <math.h>
#include <os/lock.h>
#include <stdatomic.h>

// Told to Rust (splash.rs `cadrega_splash_event`), always on the main thread: the event, the
// story time it happened at, and a detail (the pipeline's readiness in ms for FIRST_FRAME).
enum {
    SPLASH_FIRST_FRAME = 1,
    SPLASH_EXIT = 2,
    SPLASH_GONE = 3,
    SPLASH_ABORTED = 4,
    SPLASH_NO_PIPELINE = 5,
    SPLASH_TIMEOUT = 6,
    SPLASH_SHOWN = 7,
    SPLASH_DISPLAY = 8,
    SPLASH_BACKSTOP = 9,
};
extern void cadrega_splash_event(int kind, double at, double detail);

// The exit's own pace (gpu.ts `EXIT`), the UI's settle under it, the fades.
static const double EXIT_SECONDS = 0.6;
static const double SETTLE_DELAY = 0.06;
static const double SETTLE_SECONDS = 0.6;
static const double SETTLE_SCALE = 0.985;
static const double FADE_SECONDS = 0.2;
static const double ABORT_SECONDS = 0.15;
// Reduce Motion's one frame: the mark standing (splash.metal `tb` past every step).
static const double STILL_TIME = 3.0;

typedef struct {
    float res[2];
    float time;
    float ex;
    float dpr;
    float still;
    float pad[2];
    float ground[4];
} SplashUniforms;

// Made once at the start (`cadrega_splash_prepare`), let go at the end.
static id<MTLDevice> device;
static id<MTLCommandQueue> queue;
static dispatch_group_t compiling;
static double prepareStart;
static _Atomic double pipelineReady = -1;
// The pipeline, made on Metal's queue and read on the main and render threads: behind a lock, and
// never kept once the splash has gone (a compile that ends after it is let go).
static os_unfair_lock pipelineLock = OS_UNFAIR_LOCK_INIT;
static id<MTLRenderPipelineState> pipelineStore;
static BOOL pipelineGone;
static id<MTLRenderPipelineState> currentPipeline(void) {
    os_unfair_lock_lock(&pipelineLock);
    id<MTLRenderPipelineState> made = pipelineStore;
    os_unfair_lock_unlock(&pipelineLock);
    return made;
}
// The compile options of the app and of its tests alike: what ships is what is tested.
static MTLCompileOptions *compileOptions(void) {
    MTLCompileOptions *options = [MTLCompileOptions new];
    if (@available(macOS 15.0, *)) {
        options.mathMode = MTLMathModeFast;
    }
    return options;
}

// The story's clock and its stops. `exitAt`: story seconds at which the iris starts opening
// (infinite until Rust says); `holdT`, `holdEx`: a check's frozen moment (splash.rs `Hold`).
static _Atomic double exitAt = INFINITY;
static _Atomic double holdT = -1;
static _Atomic double holdEx = -1;
static _Atomic int stopping = 0;
static _Atomic int exitBegun = 0;
// The frames the animation drew after the first: told at the end, with the time they took.
static _Atomic int framesDrawn = 0;
// Pixels per point of the drawable now (a window dragged to another display changes it).
static _Atomic float drawScale = 2;
// The app's ground, as Rust last said it (splash.rs `ground`): the values GPUI writes for its
// theme's `main`, and the one the frames draw, eased towards it on the render thread (only a
// change after the first frame is eased: the first is the ground itself).
static _Atomic float groundR = 0, groundG = 0, groundB = 0;
static float drawnGround[3] = {0, 0, 0};
static int drawnGroundSet;
// The window's own ground before the splash, given back at the end unless GPUI changed it since.
static NSColor *windowGround;
static NSColor *splashGround;
// The colour space the window is shown in (its display's): the ground's colours are given in it,
// so they are put on screen as they are, unmatched, as GPUI's own layer puts its pixels.
static CGColorSpaceRef groundSpace;
static double shownAt = -1;  // CACurrentMediaTime() when the window showed; main thread only
static _Atomic double shownAtShared = -1;  // the same, for the render thread
static int still;            // Reduce Motion
static int ended;            // torn down; main thread only
static int fading;           // a fade under way; main thread only

@class CadregaSplashView, CadregaSplashRenderer;
static CadregaSplashView *splashView;
static CadregaSplashRenderer *renderer;
static NSWindow *__weak splashWindow;
static NSView *__weak splashApp;  // GPUI's view: the app under the splash
static dispatch_source_t safety;

// Story seconds since the window showed (a check's held moment while it holds). Under Reduce
// Motion the clock runs too (the exit's deadline is read on it); only its one frame stands still.
static double storyNow(void) {
    double held = atomic_load(&holdT);
    if (held >= 0) return held;
    return shownAt < 0 ? 0 : CACurrentMediaTime() - shownAt;
}

static void tell(int kind, double at, double detail) {
    if ([NSThread isMainThread]) {
        cadrega_splash_event(kind, at, detail);
    } else {
        dispatch_async(dispatch_get_main_queue(), ^{ cadrega_splash_event(kind, at, detail); });
    }
}

static void teardown(int kind);
static void fadeAndEnd(double seconds, int kind);
static void armBackstop(double at);
static void beginExitOnMain(void);
static CGColorRef groundColor(void);

// MARK: the view

@interface CadregaSplashView : NSView
@property(atomic) BOOL passThrough;
- (void)fitDrawable;
@end

@implementation CadregaSplashView

- (instancetype)initWithFrame:(NSRect)frame {
    if ((self = [super initWithFrame:frame])) {
        self.wantsLayer = YES;
        self.layerContentsRedrawPolicy = NSViewLayerContentsRedrawNever;
        self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [self setAccessibilityElement:NO];
    }
    return self;
}

- (CALayer *)makeBackingLayer {
    CAMetalLayer *layer = [CAMetalLayer layer];
    layer.device = device;
    layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    layer.framebufferOnly = YES;
    layer.opaque = NO;
    layer.maximumDrawableCount = 3;
    layer.displaySyncEnabled = YES;
    // No colour matching, as GPUI's own layer (metal_renderer.rs sets none): the ground's values
    // reach the display as the app's do under them, so where the iris opens there is no seam, on a
    // P3 display, an sRGB one or one with a profile of its own. Matched from sRGB, a ground of
    // #050505 came out lighter than the app's #050505 on a display whose curve is not sRGB's.
    layer.colorspace = NULL;
    // The app's ground until a drawable is presented: the picture's own first frame is that ground.
    CGColorRef ground = groundColor();
    layer.backgroundColor = ground;
    CGColorRelease(ground);
    return layer;
}

- (BOOL)wantsUpdateLayer { return YES; }
- (void)updateLayer {}
- (BOOL)isOpaque { return NO; }
- (BOOL)acceptsFirstResponder { return NO; }
- (BOOL)mouseDownCanMoveWindow { return YES; }

// While it covers the window, a press moves the window and reaches nothing under it; once the
// iris opens, presses go through to the app.
- (NSView *)hitTest:(NSPoint)point {
    return self.passThrough ? nil : [super hitTest:point];
}
- (void)mouseDown:(NSEvent *)event {
    [self.window performWindowDragWithEvent:event];
}

- (void)fitDrawable {
    CAMetalLayer *layer = (CAMetalLayer *)self.layer;
    CGFloat scale = self.window.backingScaleFactor > 0 ? self.window.backingScaleFactor : 2;
    layer.contentsScale = scale;
    atomic_store(&drawScale, (float)scale);
    NSSize size = self.bounds.size;
    layer.drawableSize = CGSizeMake(fmax(1, round(size.width * scale)), fmax(1, round(size.height * scale)));
}

- (void)setFrameSize:(NSSize)size {
    [super setFrameSize:size];
    [self fitDrawable];
}

- (void)viewDidChangeBackingProperties {
    [super viewDidChangeBackingProperties];
    [self fitDrawable];
}

@end

// MARK: a frame

static void encodeFrame(id<MTLRenderPipelineState> made, id<CAMetalDrawable> drawable, double t, double ex, float dpr) {
    if (!made || !drawable) return;
    id<MTLTexture> texture = drawable.texture;
    id<MTLCommandBuffer> buffer = [queue commandBuffer];
    MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
    pass.colorAttachments[0].texture = texture;
    // The triangle covers every pixel: nothing to load.
    pass.colorAttachments[0].loadAction = MTLLoadActionDontCare;
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    id<MTLRenderCommandEncoder> encoder = [buffer renderCommandEncoderWithDescriptor:pass];
    float target[3] = {atomic_load(&groundR), atomic_load(&groundG), atomic_load(&groundB)};
    for (int i = 0; i < 3; i++) {
        // A style read after the first frame: its ground reached in a few frames, not at once.
        drawnGround[i] = drawnGroundSet ? drawnGround[i] + (target[i] - drawnGround[i]) * 0.25f : target[i];
    }
    drawnGroundSet = 1;
    SplashUniforms uniforms = {
        {(float)texture.width, (float)texture.height}, (float)t, (float)ex, dpr, (float)still, {0, 0},
        {drawnGround[0], drawnGround[1], drawnGround[2], 1},
    };
    [encoder setRenderPipelineState:made];
    [encoder setFragmentBytes:&uniforms length:sizeof uniforms atIndex:0];
    [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
    [encoder endEncoding];
    [buffer presentDrawable:drawable];
    [buffer commit];
}

/// The ground as a colour in the window's own colour space (`groundSpace`): matched to the display
/// it is the same values, as the frames and GPUI's pixels are. sRGB before a window is known.
static CGColorRef groundColor(void) {
    CGFloat components[4] = {atomic_load(&groundR), atomic_load(&groundG), atomic_load(&groundB), 1};
    CGColorSpaceRef space = groundSpace ? CGColorSpaceRetain(groundSpace) : CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGColorRef color = CGColorCreate(space, components);
    CGColorSpaceRelease(space);
    return color;
}

/// The colour space `window` is shown in: its own, its screen's, the main screen's; NULL for none.
static CGColorSpaceRef windowSpace(NSWindow *window) {
    NSColorSpace *space = window.colorSpace ?: window.screen.colorSpace ?: NSScreen.mainScreen.colorSpace;
    CGColorSpaceRef made = space.CGColorSpace;
    // Only an RGB space takes the ground's three components.
    if (!made || CGColorSpaceGetModel(made) != kCGColorSpaceModelRGB) return NULL;
    return CGColorSpaceRetain(made);
}

/// The exit's progress at story time `t`: 0 until the iris starts, 1 once it is open; a check's
/// held exit stops it there.
static double exitProgress(double t) {
    double at = atomic_load(&exitAt);
    if (!isfinite(at)) return 0;
    double ex = fmin(fmax((t - at) / EXIT_SECONDS, 0), 1);
    double held = atomic_load(&holdEx);
    return held >= 0 ? fmin(ex, held) : ex;
}

/// One frame of the animation, on the render thread.
static void animate(id<CAMetalDrawable> drawable, double t, float dpr) {
    if (atomic_load(&stopping)) return;
    double ex = exitProgress(t);
    id<MTLRenderPipelineState> made = currentPipeline();
    if (!made || !drawable) {
        // No picture could be made (its shader did not compile): the window stands on the app's
        // ground alone, and fades out when the iris would have opened, never left covered.
        if (!made && ex > 0 && !atomic_exchange(&exitBegun, 1)) {
            dispatch_async(dispatch_get_main_queue(), ^{
                tell(SPLASH_EXIT, storyNow(), 0);
                fadeAndEnd(FADE_SECONDS, SPLASH_GONE);
            });
        }
        return;
    }
    if (ex > 0 && !atomic_exchange(&exitBegun, 1)) {
        dispatch_async(dispatch_get_main_queue(), ^{ beginExitOnMain(); });
    }
    encodeFrame(made, drawable, t, ex, dpr);
    atomic_fetch_add(&framesDrawn, 1);
    if (ex >= 1 && atomic_load(&holdEx) < 0 && !atomic_exchange(&stopping, 1)) {
        dispatch_async(dispatch_get_main_queue(), ^{ teardown(SPLASH_GONE); });
    }
}

// MARK: the render thread

API_AVAILABLE(macos(14.0))
@interface CadregaSplashLinkTarget : NSObject <CAMetalDisplayLinkDelegate>
@end

@implementation CadregaSplashLinkTarget
- (void)metalDisplayLink:(CAMetalDisplayLink *)link needsUpdate:(CAMetalDisplayLinkUpdate *)update {
    if (atomic_load(&stopping)) {
        // Its own run loop, on its own thread: the loop below ends at once.
        CFRunLoopStop(CFRunLoopGetCurrent());
        return;
    }
    // The story's time when this frame will be on screen, not when it is drawn.
    double held = atomic_load(&holdT);
    double t = held >= 0 ? held : update.targetPresentationTimestamp - atomic_load(&shownAtShared);
    animate(update.drawable, t, atomic_load(&drawScale));
}
@end

@interface CadregaSplashRenderer : NSObject
@property(nonatomic, strong) CAMetalLayer *layer;
// The link's delegate is weak: the target is held here for the thread's life.
@property(nonatomic, strong) id target;
@property(nonatomic, strong) dispatch_semaphore_t done;
@end

@implementation CadregaSplashRenderer

- (void)run {
    @autoreleasepool {
        if (@available(macOS 14.0, *)) {
            CadregaSplashLinkTarget *target = [CadregaSplashLinkTarget new];
            self.target = target;
            CAMetalDisplayLink *link = [[CAMetalDisplayLink alloc] initWithMetalLayer:self.layer];
            link.preferredFrameRateRange = CAFrameRateRangeMake(60, 120, 120);
            link.preferredFrameLatency = 1;
            link.delegate = target;
            [link addToRunLoop:[NSRunLoop currentRunLoop] forMode:NSDefaultRunLoopMode];
            // Short slices: the stop is read between them as well as in the frames (a window out
            // of sight may get none), so the thread ends within 20 ms of it.
            while (!atomic_load(&stopping)) {
                @autoreleasepool {
                    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.02, false);
                }
            }
            [link invalidate];
            link.delegate = nil;
            self.target = nil;
        } else {
            // Before macOS 14: the layer's own pace, a drawable at a time.
            while (!atomic_load(&stopping)) {
                @autoreleasepool {
                    id<CAMetalDrawable> drawable = [self.layer nextDrawable];
                    double held = atomic_load(&holdT);
                    double t = held >= 0 ? held : CACurrentMediaTime() - atomic_load(&shownAtShared);
                    animate(drawable, t, atomic_load(&drawScale));
                }
            }
        }
    }
    dispatch_semaphore_signal(self.done);
}

/// Waits for the thread to end, its link invalidated on its own run loop (`stopping` set before):
/// true if it did within `seconds`. Never on the main thread.
- (BOOL)waitForEnd:(double)seconds {
    return dispatch_semaphore_wait(self.done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC))) == 0;
}

@end

// MARK: the exit, the settle, the end

/// The app under the iris settles in: a touch of scale on GPUI's view, about its centre, gone
/// with the iris. Its layer holds the native chrome and the pages' layers alike (surfaces.rs
/// `root`), so they move as one; the glass beside it is not touched: a backdrop in a transformed
/// group draws nothing, and the content view's `sublayerTransform` turned the whole app black.
static void settle(NSView *app) {
    CALayer *layer = app.layer;
    if (!layer) return;
    CGSize size = layer.bounds.size;
    CGPoint anchor = layer.anchorPoint;
    CGFloat ox = size.width * (0.5 - anchor.x), oy = size.height * (0.5 - anchor.y);
    CATransform3D from = CATransform3DConcat(
        CATransform3DConcat(CATransform3DMakeTranslation(-ox, -oy, 0), CATransform3DMakeScale(SETTLE_SCALE, SETTLE_SCALE, 1)),
        CATransform3DMakeTranslation(ox, oy, 0));
    CABasicAnimation *animation = [CABasicAnimation animationWithKeyPath:@"transform"];
    animation.fromValue = [NSValue valueWithCATransform3D:from];
    animation.toValue = [NSValue valueWithCATransform3D:CATransform3DIdentity];
    animation.beginTime = [layer convertTime:CACurrentMediaTime() fromLayer:nil] + SETTLE_DELAY;
    animation.duration = SETTLE_SECONDS;
    animation.fillMode = kCAFillModeBackwards;
    // ≈ the prototype's 1 − (1 − k)⁴.
    animation.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.25:1:0.5:1];
    animation.removedOnCompletion = YES;
    [layer addAnimation:animation forKey:@"cadrega.splash.settle"];
}

static void beginExitOnMain(void) {
    if (ended || !splashView) return;
    // The layer's own ground stood in for a frame not yet drawn: under the iris it would hide
    // the app as the picture clears, so it goes as the iris starts (every frame until now was
    // opaque, every pixel of it drawn).
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    splashView.layer.backgroundColor = NULL;
    [CATransaction commit];
    splashView.passThrough = YES;
    NSView *app = splashApp;
    if (app && !still) settle(app);
    tell(SPLASH_EXIT, storyNow(), 0);
}

static void teardown(int kind) {
    if (ended) return;
    ended = 1;
    atomic_store(&stopping, 1);
    if (safety) {
        dispatch_source_cancel(safety);
        safety = nil;
    }
    CadregaSplashRenderer *ending = renderer;
    renderer = nil;
    [splashView removeFromSuperview];
    splashView = nil;
    NSWindow *window = splashWindow;
    if (window && window.backgroundColor == splashGround && windowGround) {
        window.backgroundColor = windowGround;
    }
    windowGround = nil;
    splashGround = nil;
    if (groundSpace) {
        CGColorSpaceRelease(groundSpace);
        groundSpace = NULL;
    }
    splashWindow = nil;
    splashApp = nil;
    // The pipeline is no one's from now: a compile that ends later keeps nothing.
    os_unfair_lock_lock(&pipelineLock);
    pipelineGone = YES;
    pipelineStore = nil;
    os_unfair_lock_unlock(&pipelineLock);
    double at = storyNow();
    int frames = atomic_load(&framesDrawn);
    // The render thread's end waited for off the main thread; the queue and the device let go
    // once it has ended (kept, rather than freed under a frame, if it never did).
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        // Longer than the thread may wait for a compile still running (2 s) before its loop.
        BOOL finished = !ending || [ending waitForEnd:2.5];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (finished) {
                queue = nil;
                device = nil;
            }
            compiling = nil;
            tell(kind, at, frames);
        });
    });
}

/// The view faded out in `seconds`, then everything let go: Reduce Motion's exit, and an
/// abort's (a question in front, a core that stopped).
static void fadeAndEnd(double seconds, int kind) {
    // One fade at a time: a second would replace the first's animation, whose completion would
    // then tear down at once, mid-fade.
    if (ended || !splashView || fading) return;
    fading = 1;
    splashView.passThrough = YES;
    // No more frames; the thread's end is waited for by the teardown, off the main thread.
    atomic_store(&stopping, 1);
    CALayer *layer = splashView.layer;
    [CATransaction begin];
    [CATransaction setAnimationDuration:seconds];
    [CATransaction setAnimationTimingFunction:[CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut]];
    [CATransaction setCompletionBlock:^{ teardown(kind); }];
    CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
    fade.fromValue = @(layer.presentationLayer ? layer.presentationLayer.opacity : 1);
    fade.toValue = @0;
    layer.opacity = 0;
    [layer addAnimation:fade forKey:@"opacity"];
    [CATransaction commit];
}

// MARK: what Rust calls

/// The device, the library compiled from `source` and the pipeline, made on Metal's own queues
/// while the rest of the app starts.
void cadrega_splash_prepare(const char *source, size_t length) {
    if (device) return;
    prepareStart = CACurrentMediaTime();
    device = MTLCreateSystemDefaultDevice();
    if (!device) return;
    queue = [device newCommandQueue];
    compiling = dispatch_group_create();
    dispatch_group_enter(compiling);
    NSString *text = [[NSString alloc] initWithBytes:source length:length encoding:NSUTF8StringEncoding];
    MTLCompileOptions *options = compileOptions();
    dispatch_group_t group = compiling;
    id<MTLDevice> made = device;
    [made newLibraryWithSource:text options:options completionHandler:^(id<MTLLibrary> library, NSError *error) {
        if (!library) {
            NSLog(@"cadrega splash: the shader does not compile: %@", error);
            tell(SPLASH_NO_PIPELINE, -1, -1);
            dispatch_group_leave(group);
            return;
        }
        MTLRenderPipelineDescriptor *descriptor = [MTLRenderPipelineDescriptor new];
        descriptor.vertexFunction = [library newFunctionWithName:@"splash_vs"];
        descriptor.fragmentFunction = [library newFunctionWithName:@"splash_fs"];
        descriptor.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
        [made newRenderPipelineStateWithDescriptor:descriptor completionHandler:^(id<MTLRenderPipelineState> state, NSError *failure) {
            if (!state) {
                NSLog(@"cadrega splash: no pipeline: %@", failure);
                tell(SPLASH_NO_PIPELINE, -1, -1);
            }
            os_unfair_lock_lock(&pipelineLock);
            if (!pipelineGone) pipelineStore = state;
            os_unfair_lock_unlock(&pipelineLock);
            atomic_store(&pipelineReady, (CACurrentMediaTime() - prepareStart) * 1000);
            dispatch_group_leave(group);
        }];
    }];
}

int cadrega_splash_reduce_motion(void) {
    return [[NSWorkspace sharedWorkspace] accessibilityDisplayShouldReduceMotion] ? 1 : 0;
}

/// The splash on the window that holds `gpuiView`, its first frame presented with the
/// transaction that will show the window. `wait_ms`: how long to wait for the pipeline here
/// (its first frame is the app's ground either way: the layer's own until one is drawn).
int cadrega_splash_attach(void *gpuiView, int reduce, double hold_t, double hold_ex, int wait_ms) {
    NSView *view = (__bridge NSView *)gpuiView;
    NSWindow *window = view.window;
    NSView *frameView = window.contentView.superview;
    if (!device || !window || !frameView || splashView) return 0;
    still = reduce;
    atomic_store(&holdT, hold_t);
    atomic_store(&holdEx, hold_ex);
    dispatch_group_wait(compiling, dispatch_time(DISPATCH_TIME_NOW, (int64_t)wait_ms * NSEC_PER_MSEC));
    splashWindow = window;
    splashApp = view;
    windowGround = window.backgroundColor;
    // The ground in the window's own colour space, for the window's ground, the layer's and the
    // frames alike: the same values on screen as the app's (`groundColor`).
    if (groundSpace) CGColorSpaceRelease(groundSpace);
    groundSpace = windowSpace(window);
    CGColorRef ground = groundColor();
    splashGround = [NSColor colorWithCGColor:ground] ?: [NSColor colorWithSRGBRed:atomic_load(&groundR) green:atomic_load(&groundG) blue:atomic_load(&groundB) alpha:1];
    CGColorRelease(ground);
    window.backgroundColor = splashGround;
    splashView = [[CadregaSplashView alloc] initWithFrame:frameView.bounds];
    [frameView addSubview:splashView positioned:NSWindowAbove relativeTo:nil];
    [splashView fitDrawable];
    id<MTLRenderPipelineState> made = currentPipeline();
    if (made) {
        CAMetalLayer *layer = (CAMetalLayer *)splashView.layer;
        layer.presentsWithTransaction = YES;
        id<CAMetalDrawable> drawable = [layer nextDrawable];
        if (drawable) {
            id<MTLTexture> texture = drawable.texture;
            id<MTLCommandBuffer> buffer = [queue commandBuffer];
            MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
            pass.colorAttachments[0].texture = texture;
            pass.colorAttachments[0].loadAction = MTLLoadActionDontCare;
            pass.colorAttachments[0].storeAction = MTLStoreActionStore;
            id<MTLRenderCommandEncoder> encoder = [buffer renderCommandEncoderWithDescriptor:pass];
            double t = hold_t >= 0 ? hold_t : (still ? STILL_TIME : 0);
            drawnGround[0] = atomic_load(&groundR);
            drawnGround[1] = atomic_load(&groundG);
            drawnGround[2] = atomic_load(&groundB);
            drawnGroundSet = 1;
            SplashUniforms uniforms = {
                {(float)texture.width, (float)texture.height}, (float)t, 0, (float)layer.contentsScale, (float)still, {0, 0},
                {drawnGround[0], drawnGround[1], drawnGround[2], 1},
            };
            [encoder setRenderPipelineState:made];
            [encoder setFragmentBytes:&uniforms length:sizeof uniforms atIndex:0];
            [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
            [encoder endEncoding];
            [buffer commit];
            [buffer waitUntilScheduled];
            [drawable present];
        }
        layer.presentsWithTransaction = NO;
    }
    return 1;
}

/// The window is on screen: the story's clock starts, and with it the frames (none under
/// Reduce Motion, whose one frame stands) and the safety timeout.
void cadrega_splash_shown(double timeout_seconds) {
    if (!splashView || ended) return;
    shownAt = CACurrentMediaTime();
    atomic_store(&shownAtShared, shownAt);
    tell(SPLASH_SHOWN, 0, atomic_load(&pipelineReady));
    // The display's own rate (120 on ProMotion), to read the frames drawn against.
    NSScreen *screen = splashWindow.screen;
    if (@available(macOS 12.0, *)) tell(SPLASH_DISPLAY, 0, screen ? (double)screen.maximumFramesPerSecond : 0);
    if (!currentPipeline()) {
        // Still compiling (the first drawn frame comes from the thread, which waits for it), or
        // compiled to nothing: then the ground alone, with no thread, faded at the exit as Reduce
        // Motion's still frame is. The detail says which.
        BOOL done = compiling && dispatch_group_wait(compiling, DISPATCH_TIME_NOW) == 0;
        // Read again once the compile is known to have ended: one that succeeded in between
        // keeps its animation.
        BOOL none = done && !currentPipeline();
        tell(SPLASH_NO_PIPELINE, 0, none ? 1 : 0);
        if (none) still = 1;
    } else {
        tell(SPLASH_FIRST_FRAME, 0, atomic_load(&pipelineReady));
    }
    if (!still) {
        renderer = [CadregaSplashRenderer new];
        renderer.layer = (CAMetalLayer *)splashView.layer;
        renderer.done = dispatch_semaphore_create(0);
        dispatch_group_t group = compiling;
        CadregaSplashRenderer *made = renderer;
        NSThread *thread = [[NSThread alloc] initWithBlock:^{
            // Two seconds at most for a compile still running: its frames then wait for nothing
            // (the exit fades the ground if it never ends).
            if (group) dispatch_group_wait(group, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC));
            [made run];
        }];
        thread.name = @"cadrega.splash";
        thread.qualityOfService = NSQualityOfServiceUserInteractive;
        [thread start];
    }
    if (timeout_seconds > 0 && atomic_load(&holdT) < 0 && atomic_load(&holdEx) < 0) {
        safety = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
        dispatch_source_set_timer(safety, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(timeout_seconds * NSEC_PER_SEC)), DISPATCH_TIME_FOREVER, 100 * NSEC_PER_MSEC);
        dispatch_source_set_event_handler(safety, ^{
            if (ended) return;
            double now = storyNow();
            if (atomic_load(&exitBegun) || atomic_load(&exitAt) <= now) return;
            tell(SPLASH_TIMEOUT, now, 0);
            if (still) {
                if (!atomic_exchange(&exitBegun, 1)) fadeAndEnd(FADE_SECONDS, SPLASH_GONE);
            } else {
                atomic_store(&exitAt, now);
                armBackstop(now);
            }
        });
        dispatch_resume(safety);
    }
}

/// The splash ends on the main thread's own clock if its frames did not end it: the iris was due
/// to be open at `at` + EXIT_SECONDS, and a window that gets no frames (minimised, out of sight,
/// a link that never fired) is never left covered. A check's held moment is left alone.
static void armBackstop(double at) {
    if (atomic_load(&holdT) >= 0 || atomic_load(&holdEx) >= 0) return;
    double due = at + EXIT_SECONDS + 0.35;
    double wait = fmax(0, due - storyNow());
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(wait * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (ended || !splashView || storyNow() < atomic_load(&exitAt) + EXIT_SECONDS + 0.3) return;
        tell(SPLASH_BACKSTOP, storyNow(), 0);
        atomic_store(&exitBegun, 1);
        fadeAndEnd(FADE_SECONDS, SPLASH_GONE);
    });
}

/// Story seconds since the window showed (a check's held moment while it holds).
double cadrega_splash_now(void) { return storyNow(); }

/// The app's ground (sRGB, 0 to 1): set before the first frame, and again as the style is read.
/// Under Reduce Motion, whose one frame stands, that frame is drawn again on it.
void cadrega_splash_ground(float r, float g, float b) {
    atomic_store(&groundR, r);
    atomic_store(&groundG, g);
    atomic_store(&groundB, b);
    if (!still || !splashView || ended || atomic_load(&exitBegun)) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        id<MTLRenderPipelineState> made = currentPipeline();
        if (ended || !splashView || atomic_load(&exitBegun) || !made) return;
        CAMetalLayer *layer = (CAMetalLayer *)splashView.layer;
        drawnGroundSet = 0;
        encodeFrame(made, [layer nextDrawable], STILL_TIME, 0, (float)layer.contentsScale);
    });
}

/// The iris starts opening at story time `at`: a deadline that only moves earlier (splash.rs
/// sets one when the core is ready, and an earlier one when the view is drawn), never once the
/// exit began. Under Reduce Motion the view fades instead, when `at` comes.
void cadrega_splash_exit_at(double at) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (ended || !splashView || atomic_load(&exitBegun) || at >= atomic_load(&exitAt)) return;
        atomic_store(&exitAt, at);
        if (!still) {
            armBackstop(at);
            return;
        }
        double wait = fmax(0, at - storyNow());
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(wait * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            if (ended || atomic_load(&exitAt) > storyNow() + 0.001 || atomic_exchange(&exitBegun, 1)) return;
            tell(SPLASH_EXIT, storyNow(), 0);
            fadeAndEnd(FADE_SECONDS, SPLASH_GONE);
        });
    });
}

/// Something the person has to read is in front (a question, a core that stopped): the splash
/// goes at once, faded.
void cadrega_splash_abort(void) {
    dispatch_async(dispatch_get_main_queue(), ^{ fadeAndEnd(ABORT_SECONDS, SPLASH_ABORTED); });
}

// MARK: checks (splash.rs tests)

/// Compiles `source` on this Mac's device: an empty `error` if it compiles, else the compiler's.
int cadrega_splash_compile_check(const char *source, size_t length, char *error, size_t capacity) {
    @autoreleasepool {
        id<MTLDevice> gpu = MTLCreateSystemDefaultDevice();
        if (!gpu) {
            snprintf(error, capacity, "no Metal device");
            return 0;
        }
        NSString *text = [[NSString alloc] initWithBytes:source length:length encoding:NSUTF8StringEncoding];
        NSError *failure = nil;
        id<MTLLibrary> library = [gpu newLibraryWithSource:text options:compileOptions() error:&failure];
        if (!library) {
            snprintf(error, capacity, "%s", failure.localizedDescription.UTF8String ?: "unknown");
            return 0;
        }
        if (![library newFunctionWithName:@"splash_vs"] || ![library newFunctionWithName:@"splash_fs"]) {
            snprintf(error, capacity, "an entry point is missing");
            return 0;
        }
        // Compiled with warnings: a library and the compiler's words beside it, told as they are.
        if (capacity) error[0] = 0;
        if (failure && capacity) snprintf(error, capacity, "%s", failure.localizedDescription.UTF8String ?: "");
        return 1;
    }
}

/// One frame drawn off screen (`width` × `height` pixels at `dpr`) on the ground `r`, `g`, `b`, its
/// RGBA bytes (premultiplied, as the layer gets them) in `out`: the picture's tests read it.
int cadrega_splash_render_check(const char *source, size_t length, int width, int height, float dpr, float t, float ex, float stillFlag, float r, float g, float b, unsigned char *out) {
    @autoreleasepool {
        id<MTLDevice> gpu = MTLCreateSystemDefaultDevice();
        if (!gpu) return 0;
        NSString *text = [[NSString alloc] initWithBytes:source length:length encoding:NSUTF8StringEncoding];
        NSError *failure = nil;
        id<MTLLibrary> library = [gpu newLibraryWithSource:text options:compileOptions() error:&failure];
        if (!library) return 0;
        MTLRenderPipelineDescriptor *descriptor = [MTLRenderPipelineDescriptor new];
        descriptor.vertexFunction = [library newFunctionWithName:@"splash_vs"];
        descriptor.fragmentFunction = [library newFunctionWithName:@"splash_fs"];
        descriptor.colorAttachments[0].pixelFormat = MTLPixelFormatRGBA8Unorm;
        id<MTLRenderPipelineState> state = [gpu newRenderPipelineStateWithDescriptor:descriptor error:&failure];
        if (!state) return 0;
        MTLTextureDescriptor *textureDescriptor = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:width height:height mipmapped:NO];
        textureDescriptor.usage = MTLTextureUsageRenderTarget;
        textureDescriptor.storageMode = MTLStorageModeShared;
        id<MTLTexture> texture = [gpu newTextureWithDescriptor:textureDescriptor];
        id<MTLCommandQueue> commands = [gpu newCommandQueue];
        id<MTLCommandBuffer> buffer = [commands commandBuffer];
        MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = texture;
        pass.colorAttachments[0].loadAction = MTLLoadActionDontCare;
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        id<MTLRenderCommandEncoder> encoder = [buffer renderCommandEncoderWithDescriptor:pass];
        SplashUniforms uniforms = {{(float)width, (float)height}, t, ex, dpr, stillFlag, {0, 0}, {r, g, b, 1}};
        [encoder setRenderPipelineState:state];
        [encoder setFragmentBytes:&uniforms length:sizeof uniforms atIndex:0];
        [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        [encoder endEncoding];
        [buffer commit];
        [buffer waitUntilCompleted];
        [texture getBytes:out bytesPerRow:(NSUInteger)width * 4 fromRegion:MTLRegionMake2D(0, 0, width, height) mipmapLevel:0];
        return 1;
    }
}

/// Writes `width` × `height` RGBA bytes (premultiplied) to `path` as a PNG: a test's look at frames.
int cadrega_splash_write_png(const char *path, int width, int height, const unsigned char *rgba) {
    @autoreleasepool {
        CGColorSpaceRef srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGDataProviderRef data = CGDataProviderCreateWithData(NULL, rgba, (size_t)width * height * 4, NULL);
        CGImageRef image = CGImageCreate(width, height, 8, 32, (size_t)width * 4, srgb, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrderDefault, data, NULL, false, kCGRenderingIntentDefault);
        NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
        CGImageDestinationRef destination = CGImageDestinationCreateWithURL((__bridge CFURLRef)url, CFSTR("public.png"), 1, NULL);
        BOOL ok = destination != NULL;
        if (ok) {
            CGImageDestinationAddImage(destination, image, NULL);
            ok = CGImageDestinationFinalize(destination);
            CFRelease(destination);
        }
        CGImageRelease(image);
        CGDataProviderRelease(data);
        CGColorSpaceRelease(srgb);
        return ok ? 1 : 0;
    }
}
