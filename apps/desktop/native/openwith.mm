// The apps macOS offers for a file, as the Finder's «Apri con» lists them: the
// default first, then the others by name. Electron has no API for it; Codex's
// image viewer shows this list under «Apri». Built by scripts/build.mjs like
// glass.mm, with clang against Node-API.
#import <AppKit/AppKit.h>
#include "napi-helpers.h"

static napi_value AppsFor(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  NAPI_CHECK(napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  napi_value list;
  NAPI_CHECK(napi_create_array(env, &list));
  if (argc < 1) return list;
  NSString *path = utf8(env, argv[0]);
  if (!path) return nullptr;
  NSURL *file = [NSURL fileURLWithPath:path];
  NSWorkspace *workspace = [NSWorkspace sharedWorkspace];
  NSURL *preferred = [workspace URLForApplicationToOpenURL:file];
  NSMutableArray<NSURL *> *apps = [NSMutableArray array];
  if (preferred) [apps addObject:preferred];
  if (@available(macOS 12.0, *)) {
    NSArray<NSURL *> *all = [workspace URLsForApplicationsToOpenURL:file];
    NSMutableArray<NSURL *> *others = [NSMutableArray array];
    for (NSURL *app in all)
      if (![app isEqual:preferred] && ![others containsObject:app]) [others addObject:app];
    [others sortUsingComparator:^NSComparisonResult(NSURL *a, NSURL *b) {
      return [[[NSFileManager defaultManager] displayNameAtPath:a.path]
          localizedStandardCompare:[[NSFileManager defaultManager] displayNameAtPath:b.path]];
    }];
    [apps addObjectsFromArray:others];
  }
  uint32_t index = 0;
  NSSize edge = NSMakeSize(64, 64);
  for (NSURL *app in apps) {
    // The app's own icon file, drawn at 64 px (32 pt at 2×) as a PNG: in
    // colour, as Codex's list shows it, whatever icon style the system uses
    // (iconForFile draws the dark or tinted variant then). The system's icon
    // when the bundle names none.
    NSImage *image = nil;
    NSBundle *bundle = [NSBundle bundleWithURL:app];
    NSString *iconFile = [bundle objectForInfoDictionaryKey:@"CFBundleIconFile"];
    if (iconFile.length) {
      if (!iconFile.pathExtension.length) iconFile = [iconFile stringByAppendingPathExtension:@"icns"];
      NSString *iconPath = [bundle pathForResource:iconFile ofType:nil];
      if (iconPath) image = [[NSImage alloc] initWithContentsOfFile:iconPath];
    }
    if (!image) image = [workspace iconForFile:app.path];
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:nullptr
        pixelsWide:(NSInteger)edge.width pixelsHigh:(NSInteger)edge.height bitsPerSample:8
        samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace
        bytesPerRow:0 bitsPerPixel:0];
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
    [image drawInRect:NSMakeRect(0, 0, edge.width, edge.height) fromRect:NSZeroRect
            operation:NSCompositingOperationCopy fraction:1.0];
    [NSGraphicsContext restoreGraphicsState];
    NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    NSString *name = [[[NSFileManager defaultManager] displayNameAtPath:app.path] stringByDeletingPathExtension];
    napi_value item, value;
    NAPI_CHECK(napi_create_object(env, &item));
    NAPI_CHECK(napi_create_string_utf8(env, app.path.UTF8String, NAPI_AUTO_LENGTH, &value));
    NAPI_CHECK(napi_set_named_property(env, item, "path", value));
    NAPI_CHECK(napi_create_string_utf8(env, name.UTF8String, NAPI_AUTO_LENGTH, &value));
    NAPI_CHECK(napi_set_named_property(env, item, "name", value));
    NAPI_CHECK(napi_get_boolean(env, preferred && [app isEqual:preferred], &value));
    NAPI_CHECK(napi_set_named_property(env, item, "default", value));
    if (png) {
      NSString *base64 = [png base64EncodedStringWithOptions:0];
      NSString *url = [@"data:image/png;base64," stringByAppendingString:base64];
      NAPI_CHECK(napi_create_string_utf8(env, url.UTF8String, NAPI_AUTO_LENGTH, &value));
      NAPI_CHECK(napi_set_named_property(env, item, "icon", value));
    }
    NAPI_CHECK(napi_set_element(env, list, index++, item));
  }
  return list;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
      {"appsFor", nullptr, AppsFor, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  NAPI_CHECK(napi_define_properties(env, exports, 1, properties));
  return exports;
}

NAPI_MODULE(cadrega_openwith, Init)
