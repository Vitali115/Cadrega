#!/usr/bin/env python3
"""Writes apps/ios/Cadrega.xcodeproj from this file alone: no xcodegen, no Ruby, no network.

The project uses Xcode's synchronized folders (objectVersion 77): each target names the folders it
builds, and every file inside them is compiled (Swift) or bundled (asset catalogs) without being
listed here. A new file in Sources/ or Tests/ needs no project change; run this script only when a
target, a folder, a framework or a build setting changes. Object identifiers are derived from fixed
names, so the same script always writes the same bytes.

The app's icon uses the desktop glyph on a solid charcoal ground in Resources/AppIcon.icon (synced by
scripts/sync-app-icon.sh), which Xcode compiles from the Resources folder under
ASSETCATALOG_COMPILER_APPICON_NAME; the launch screen and the usage descriptions are keys of
Config/Info.plist, which this script checks are there (REQUIRED_INFO_KEYS) before writing.

    python3 apps/ios/scripts/generate-xcodeproj.py
"""
import hashlib
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROJECT = os.path.join(ROOT, "Cadrega.xcodeproj")

BUNDLE_ID = "$(CADREGA_BUNDLE_ID)"
DEPLOYMENT = "26.0"
MARKETING_VERSION = "3.5.0"
BUILD = "1"

# Folders built by each target, relative to apps/ios.
APP_FOLDERS = ["Sources/ConnectBridge", "Sources/CadregaKit", "Sources/CadregaApp", "Resources"]
TEST_FOLDERS = ["Tests/CadregaTests"]
SDK_FRAMEWORKS = ["Security", "SystemConfiguration", "Network", "WebKit", "PhotosUI", "UniformTypeIdentifiers", "AVFoundation"]
XCFRAMEWORK = "Frameworks/CadregaConnectFFI.xcframework"
INFO_PLIST = "Config/Info.plist"
APP_ICON = "Resources/AppIcon.icon"
# Info.plist keys the app cannot run without: what it asks the person for, and its launch screen.
REQUIRED_INFO_KEYS = [
    "CadregaAPNsEnvironment",
    "NSCameraUsageDescription",
    "NSMicrophoneUsageDescription",
    "UIBackgroundModes",
    "NSPhotoLibraryAddUsageDescription",
    "NSLocalNetworkUsageDescription",
    "UILaunchScreen",
]


def oid(name):
    """A stable 24-hex-digit object id for a name."""
    return hashlib.sha1(("cadrega-ios:" + name).encode()).hexdigest()[:24].upper()


def q(value):
    """A pbxproj string: bare when it is a plain word, quoted otherwise."""
    if value and all(c.isalnum() or c in "._/" or c == "_" for c in value) and not value[0].isdigit() or value in ("YES", "NO"):
        return value
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def settings(values, indent="\t\t\t\t"):
    lines = []
    for key in sorted(values):
        value = values[key]
        if isinstance(value, list):
            inner = "".join(f"{indent}\t{q(v)},\n" for v in value)
            lines.append(f"{indent}{key} = (\n{inner}{indent});\n")
        else:
            lines.append(f"{indent}{key} = {q(str(value))};\n")
    return "".join(lines)


ids = {
    "project": oid("project"),
    "main": oid("group.main"),
    "products": oid("group.products"),
    "frameworks_group": oid("group.frameworks"),
    "config_group": oid("group.config"),
    "app": oid("target.app"),
    "tests": oid("target.tests"),
    "app_product": oid("product.app"),
    "tests_product": oid("product.tests"),
    "signing_config": oid("file.signingconfig"),
    "entitlements": oid("file.entitlements"),
    "vectors": oid("file.vectors"),
    "test_vectors": oid("build.vectors"),
    "info_plist": oid("file.infoplist"),
    "readme": oid("file.readme"),
    "xcframework": oid("file.xcframework"),
    "app_sources": oid("phase.app.sources"),
    "app_frameworks": oid("phase.app.frameworks"),
    "app_resources": oid("phase.app.resources"),
    "tests_sources": oid("phase.tests.sources"),
    "tests_frameworks": oid("phase.tests.frameworks"),
    "tests_resources": oid("phase.tests.resources"),
    "proxy": oid("proxy.tests.app"),
    "dependency": oid("dependency.tests.app"),
    "project_configs": oid("configs.project"),
    "app_configs": oid("configs.app"),
    "tests_configs": oid("configs.tests"),
}
for kind in ("project", "app", "tests"):
    for config in ("Debug", "Release"):
        ids[f"{kind}.{config}"] = oid(f"config.{kind}.{config}")
folder_ids = {folder: oid("folder." + folder) for folder in APP_FOLDERS + TEST_FOLDERS}
sdk_file_ids = {name: oid("sdk.file." + name) for name in SDK_FRAMEWORKS}
sdk_build_ids = {name: oid("sdk.build." + name) for name in SDK_FRAMEWORKS}
xcframework_build = oid("build.xcframework")

PROJECT_COMMON = {
    "ALWAYS_SEARCH_USER_PATHS": "NO",
    "ASSETCATALOG_COMPILER_GENERATE_SWIFT_ASSET_SYMBOL_EXTENSIONS": "YES",
    "CLANG_ANALYZER_NONNULL": "YES",
    "CLANG_CXX_LANGUAGE_STANDARD": "gnu++20",
    "CLANG_ENABLE_MODULES": "YES",
    "CLANG_ENABLE_OBJC_ARC": "YES",
    "CLANG_WARN_BLOCK_CAPTURE_AUTORELEASING": "YES",
    "CLANG_WARN_BOOL_CONVERSION": "YES",
    "CLANG_WARN_COMMA": "YES",
    "CLANG_WARN_CONSTANT_CONVERSION": "YES",
    "CLANG_WARN_DOCUMENTATION_COMMENTS": "YES",
    "CLANG_WARN_EMPTY_BODY": "YES",
    "CLANG_WARN_ENUM_CONVERSION": "YES",
    "CLANG_WARN_INFINITE_RECURSION": "YES",
    "CLANG_WARN_INT_CONVERSION": "YES",
    "CLANG_WARN_UNREACHABLE_CODE": "YES",
    "COPY_PHASE_STRIP": "NO",
    "ENABLE_STRICT_OBJC_MSGSEND": "YES",
    "ENABLE_USER_SCRIPT_SANDBOXING": "YES",
    "GCC_C_LANGUAGE_STANDARD": "gnu17",
    "GCC_NO_COMMON_BLOCKS": "YES",
    "GCC_WARN_64_TO_32_BIT_CONVERSION": "YES",
    "GCC_WARN_ABOUT_RETURN_TYPE": "YES_ERROR",
    "GCC_WARN_UNDECLARED_SELECTOR": "YES",
    "GCC_WARN_UNINITIALIZED_AUTOS": "YES_AGGRESSIVE",
    "GCC_WARN_UNUSED_FUNCTION": "YES",
    "GCC_WARN_UNUSED_VARIABLE": "YES",
    "IPHONEOS_DEPLOYMENT_TARGET": DEPLOYMENT,
    "LOCALIZATION_PREFERS_STRING_CATALOGS": "YES",
    # Neither target declares App Intents.
    "LM_SKIP_METADATA_EXTRACTION": "YES",
    "MTL_FAST_MATH": "YES",
    "SDKROOT": "iphoneos",
    "SWIFT_VERSION": "6.0",
}
PROJECT_DEBUG = {
    **PROJECT_COMMON,
    "DEBUG_INFORMATION_FORMAT": "dwarf",
    "ENABLE_TESTABILITY": "YES",
    "GCC_DYNAMIC_NO_PIC": "NO",
    "GCC_OPTIMIZATION_LEVEL": "0",
    "GCC_PREPROCESSOR_DEFINITIONS": ["DEBUG=1", "$(inherited)"],
    "MTL_ENABLE_DEBUG_INFO": "INCLUDE_SOURCE",
    "ONLY_ACTIVE_ARCH": "YES",
    "SWIFT_ACTIVE_COMPILATION_CONDITIONS": "DEBUG $(inherited)",
    "SWIFT_OPTIMIZATION_LEVEL": "-Onone",
}
PROJECT_RELEASE = {
    **PROJECT_COMMON,
    "DEBUG_INFORMATION_FORMAT": "dwarf-with-dsym",
    "ENABLE_NS_ASSERTIONS": "NO",
    "MTL_ENABLE_DEBUG_INFO": "NO",
    "SWIFT_COMPILATION_MODE": "wholemodule",
    "VALIDATE_PRODUCT": "YES",
}
APP = {
    "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon",
    "ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME": "AccentColor",
    "CODE_SIGN_ENTITLEMENTS": "Config/Cadrega.entitlements",
    "CODE_SIGN_STYLE": "Automatic",
    "CURRENT_PROJECT_VERSION": BUILD,
    "ENABLE_PREVIEWS": "YES",
    "GENERATE_INFOPLIST_FILE": "NO",
    "INFOPLIST_FILE": "Config/Info.plist",
    "IPHONEOS_DEPLOYMENT_TARGET": DEPLOYMENT,
    "LD_RUNPATH_SEARCH_PATHS": ["$(inherited)", "@executable_path/Frameworks"],
    "MARKETING_VERSION": MARKETING_VERSION,
    "PRODUCT_BUNDLE_IDENTIFIER": BUNDLE_ID,
    "PRODUCT_NAME": "$(TARGET_NAME)",
    "SUPPORTED_PLATFORMS": "iphoneos iphonesimulator",
    "SUPPORTS_MACCATALYST": "NO",
    "SWIFT_EMIT_LOC_STRINGS": "YES",
    "SWIFT_VERSION": "6.0",
    "TARGETED_DEVICE_FAMILY": "1,2",
}
TESTS = {
    "BUNDLE_LOADER": "$(TEST_HOST)",
    "CODE_SIGN_STYLE": "Automatic",
    "CURRENT_PROJECT_VERSION": BUILD,
    "GENERATE_INFOPLIST_FILE": "YES",
    "IPHONEOS_DEPLOYMENT_TARGET": DEPLOYMENT,
    "MARKETING_VERSION": MARKETING_VERSION,
    "PRODUCT_BUNDLE_IDENTIFIER": BUNDLE_ID + ".tests",
    "PRODUCT_NAME": "$(TARGET_NAME)",
    "SUPPORTED_PLATFORMS": "iphoneos iphonesimulator",
    "SWIFT_EMIT_LOC_STRINGS": "NO",
    "SWIFT_VERSION": "6.0",
    "TARGETED_DEVICE_FAMILY": "1,2",
    "TEST_HOST": "$(BUILT_PRODUCTS_DIR)/Cadrega.app/$(BUNDLE_EXECUTABLE_FOLDER_PATH)/Cadrega",
}


def pbxproj():
    o = []
    w = o.append
    w("// !$*UTF8*$!\n{\n\tarchiveVersion = 1;\n\tclasses = {\n\t};\n\tobjectVersion = 77;\n\tobjects = {\n\n")

    w("/* Begin PBXBuildFile section */\n")
    for name in SDK_FRAMEWORKS:
        w(f"\t\t{sdk_build_ids[name]} /* {name}.framework in Frameworks */ = {{isa = PBXBuildFile; fileRef = {sdk_file_ids[name]} /* {name}.framework */; }};\n")
    w(f"\t\t{xcframework_build} /* CadregaConnectFFI.xcframework in Frameworks */ = {{isa = PBXBuildFile; fileRef = {ids['xcframework']} /* CadregaConnectFFI.xcframework */; }};\n")
    w(f"\t\t{ids['test_vectors']} /* mobile-push-vectors.json in Resources */ = {{isa = PBXBuildFile; fileRef = {ids['vectors']}; }};\n")
    w("/* End PBXBuildFile section */\n\n")

    w("/* Begin PBXContainerItemProxy section */\n")
    w(f"\t\t{ids['proxy']} /* PBXContainerItemProxy */ = {{\n\t\t\tisa = PBXContainerItemProxy;\n\t\t\tcontainerPortal = {ids['project']} /* Project object */;\n\t\t\tproxyType = 1;\n\t\t\tremoteGlobalIDString = {ids['app']};\n\t\t\tremoteInfo = Cadrega;\n\t\t}};\n")
    w("/* End PBXContainerItemProxy section */\n\n")

    w("/* Begin PBXFileReference section */\n")
    w(f"\t\t{ids['app_product']} /* Cadrega.app */ = {{isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = Cadrega.app; sourceTree = BUILT_PRODUCTS_DIR; }};\n")
    w(f"\t\t{ids['tests_product']} /* CadregaTests.xctest */ = {{isa = PBXFileReference; explicitFileType = wrapper.cfbundle; includeInIndex = 0; path = CadregaTests.xctest; sourceTree = BUILT_PRODUCTS_DIR; }};\n")
    w(f"\t\t{ids['entitlements']} /* Cadrega.entitlements */ = {{isa = PBXFileReference; lastKnownFileType = text.plist.entitlements; path = Cadrega.entitlements; sourceTree = \"<group>\"; }};\n")
    w(f"\t\t{ids['vectors']} /* mobile-push-vectors.json */ = {{isa = PBXFileReference; lastKnownFileType = text.json; path = ../../packages/contracts/src/mobile-push-vectors.json; sourceTree = SOURCE_ROOT; }};\n")
    w(f"\t\t{ids['info_plist']} /* Info.plist */ = {{isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = \"<group>\"; }};\n")
    w(f"\t\t{ids['signing_config']} /* Signing.xcconfig */ = {{isa = PBXFileReference; lastKnownFileType = text.xcconfig; path = Signing.xcconfig; sourceTree = \"<group>\"; }};\n")
    w(f"\t\t{ids['readme']} /* README.md */ = {{isa = PBXFileReference; lastKnownFileType = net.daringfireball.markdown; path = README.md; sourceTree = \"<group>\"; }};\n")
    w(f"\t\t{ids['xcframework']} /* CadregaConnectFFI.xcframework */ = {{isa = PBXFileReference; lastKnownFileType = wrapper.xcframework; name = CadregaConnectFFI.xcframework; path = {XCFRAMEWORK}; sourceTree = \"<group>\"; }};\n")
    for name in SDK_FRAMEWORKS:
        w(f"\t\t{sdk_file_ids[name]} /* {name}.framework */ = {{isa = PBXFileReference; lastKnownFileType = wrapper.framework; name = {name}.framework; path = System/Library/Frameworks/{name}.framework; sourceTree = SDKROOT; }};\n")
    w("/* End PBXFileReference section */\n\n")

    w("/* Begin PBXFileSystemSynchronizedRootGroup section */\n")
    for folder, ident in folder_ids.items():
        w(f"\t\t{ident} /* {folder} */ = {{\n\t\t\tisa = PBXFileSystemSynchronizedRootGroup;\n\t\t\tpath = {q(folder)};\n\t\t\tsourceTree = \"<group>\";\n\t\t}};\n")
    w("/* End PBXFileSystemSynchronizedRootGroup section */\n\n")

    w("/* Begin PBXFrameworksBuildPhase section */\n")
    files = "".join(f"\t\t\t\t{sdk_build_ids[n]} /* {n}.framework in Frameworks */,\n" for n in SDK_FRAMEWORKS)
    files += f"\t\t\t\t{xcframework_build} /* CadregaConnectFFI.xcframework in Frameworks */,\n"
    w(f"\t\t{ids['app_frameworks']} /* Frameworks */ = {{\n\t\t\tisa = PBXFrameworksBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tfiles = (\n{files}\t\t\t);\n\t\t\trunOnlyForDeploymentPostprocessing = 0;\n\t\t}};\n")
    w(f"\t\t{ids['tests_frameworks']} /* Frameworks */ = {{\n\t\t\tisa = PBXFrameworksBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tfiles = (\n\t\t\t);\n\t\t\trunOnlyForDeploymentPostprocessing = 0;\n\t\t}};\n")
    w("/* End PBXFrameworksBuildPhase section */\n\n")

    w("/* Begin PBXGroup section */\n")
    children = "".join(f"\t\t\t\t{ident} /* {folder} */,\n" for folder, ident in folder_ids.items())
    w(f"\t\t{ids['main']} = {{\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n\t\t\t\t{ids['readme']} /* README.md */,\n\t\t\t\t{ids['config_group']} /* Config */,\n\t\t\t\t{ids['vectors']} /* mobile-push-vectors.json */,\n{children}\t\t\t\t{ids['frameworks_group']} /* Frameworks */,\n\t\t\t\t{ids['products']} /* Products */,\n\t\t\t);\n\t\t\tsourceTree = \"<group>\";\n\t\t}};\n")
    w(f"\t\t{ids['config_group']} /* Config */ = {{\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n\t\t\t\t{ids['info_plist']} /* Info.plist */,\n\t\t\t\t{ids['entitlements']} /* Cadrega.entitlements */,\n\t\t\t\t{ids['signing_config']} /* Signing.xcconfig */,\n\t\t\t);\n\t\t\tpath = Config;\n\t\t\tsourceTree = \"<group>\";\n\t\t}};\n")
    fw = f"\t\t\t\t{ids['xcframework']} /* CadregaConnectFFI.xcframework */,\n" + "".join(f"\t\t\t\t{sdk_file_ids[n]} /* {n}.framework */,\n" for n in SDK_FRAMEWORKS)
    w(f"\t\t{ids['frameworks_group']} /* Frameworks */ = {{\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n{fw}\t\t\t);\n\t\t\tname = Frameworks;\n\t\t\tsourceTree = \"<group>\";\n\t\t}};\n")
    w(f"\t\t{ids['products']} /* Products */ = {{\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n\t\t\t\t{ids['app_product']} /* Cadrega.app */,\n\t\t\t\t{ids['tests_product']} /* CadregaTests.xctest */,\n\t\t\t);\n\t\t\tname = Products;\n\t\t\tsourceTree = \"<group>\";\n\t\t}};\n")
    w("/* End PBXGroup section */\n\n")

    def target(key, name, configs, phases, folders, product, product_type, dependencies):
        phase_list = "".join(f"\t\t\t\t{p},\n" for p in phases)
        deps = "".join(f"\t\t\t\t{d} /* PBXTargetDependency */,\n" for d in dependencies)
        groups = "".join(f"\t\t\t\t{folder_ids[f]} /* {f} */,\n" for f in folders)
        return (
            f"\t\t{ids[key]} /* {name} */ = {{\n\t\t\tisa = PBXNativeTarget;\n\t\t\tbuildConfigurationList = {ids[configs]} /* Build configuration list for PBXNativeTarget \"{name}\" */;\n"
            f"\t\t\tbuildPhases = (\n{phase_list}\t\t\t);\n\t\t\tbuildRules = (\n\t\t\t);\n\t\t\tdependencies = (\n{deps}\t\t\t);\n"
            f"\t\t\tfileSystemSynchronizedGroups = (\n{groups}\t\t\t);\n\t\t\tname = {name};\n\t\t\tpackageProductDependencies = (\n\t\t\t);\n"
            f"\t\t\tproductName = {name};\n\t\t\tproductReference = {ids[product]} /* {name}{'.app' if key == 'app' else '.xctest'} */;\n\t\t\tproductType = \"{product_type}\";\n\t\t}};\n"
        )

    w("/* Begin PBXNativeTarget section */\n")
    w(target("app", "Cadrega", "app_configs", [ids["app_sources"], ids["app_frameworks"], ids["app_resources"]], APP_FOLDERS, "app_product", "com.apple.product-type.application", []))
    w(target("tests", "CadregaTests", "tests_configs", [ids["tests_sources"], ids["tests_frameworks"], ids["tests_resources"]], TEST_FOLDERS, "tests_product", "com.apple.product-type.bundle.unit-test", [ids["dependency"]]))
    w("/* End PBXNativeTarget section */\n\n")

    w("/* Begin PBXProject section */\n")
    w(
        f"\t\t{ids['project']} /* Project object */ = {{\n\t\t\tisa = PBXProject;\n\t\t\tattributes = {{\n\t\t\t\tBuildIndependentTargetsInParallel = 1;\n\t\t\t\tLastSwiftUpdateCheck = 2720;\n\t\t\t\tLastUpgradeCheck = 2720;\n"
        f"\t\t\t\tTargetAttributes = {{\n\t\t\t\t\t{ids['app']} = {{\n\t\t\t\t\t\tCreatedOnToolsVersion = 27.2;\n\t\t\t\t\t\tSystemCapabilities = {{ com.apple.Push = {{ enabled = 1; }}; }};\n\t\t\t\t\t}};\n\t\t\t\t\t{ids['tests']} = {{\n\t\t\t\t\t\tCreatedOnToolsVersion = 27.2;\n\t\t\t\t\t\tTestTargetID = {ids['app']};\n\t\t\t\t\t}};\n\t\t\t\t}};\n\t\t\t}};\n"
        f"\t\t\tbuildConfigurationList = {ids['project_configs']} /* Build configuration list for PBXProject \"Cadrega\" */;\n\t\t\tdevelopmentRegion = it;\n\t\t\thasScannedForEncodings = 0;\n"
        f"\t\t\tknownRegions = (\n\t\t\t\tit,\n\t\t\t\ten,\n\t\t\t\tBase,\n\t\t\t);\n\t\t\tmainGroup = {ids['main']};\n\t\t\tminimizedProjectReferenceProxies = 1;\n\t\t\tpreferredProjectObjectVersion = 77;\n"
        f"\t\t\tproductRefGroup = {ids['products']} /* Products */;\n\t\t\tprojectDirPath = \"\";\n\t\t\tprojectRoot = \"\";\n\t\t\ttargets = (\n\t\t\t\t{ids['app']} /* Cadrega */,\n\t\t\t\t{ids['tests']} /* CadregaTests */,\n\t\t\t);\n\t\t}};\n"
    )
    w("/* End PBXProject section */\n\n")

    w("/* Begin PBXResourcesBuildPhase section */\n")
    for key in ("app_resources", "tests_resources"):
        files = f"\t\t\t\t{ids['test_vectors']} /* mobile-push-vectors.json in Resources */,\n" if key == "tests_resources" else ""
        w(f"\t\t{ids[key]} /* Resources */ = {{\n\t\t\tisa = PBXResourcesBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tfiles = (\n{files}\t\t\t);\n\t\t\trunOnlyForDeploymentPostprocessing = 0;\n\t\t}};\n")
    w("/* End PBXResourcesBuildPhase section */\n\n")

    w("/* Begin PBXSourcesBuildPhase section */\n")
    for key in ("app_sources", "tests_sources"):
        w(f"\t\t{ids[key]} /* Sources */ = {{\n\t\t\tisa = PBXSourcesBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tfiles = (\n\t\t\t);\n\t\t\trunOnlyForDeploymentPostprocessing = 0;\n\t\t}};\n")
    w("/* End PBXSourcesBuildPhase section */\n\n")

    w("/* Begin PBXTargetDependency section */\n")
    w(f"\t\t{ids['dependency']} /* PBXTargetDependency */ = {{\n\t\t\tisa = PBXTargetDependency;\n\t\t\ttarget = {ids['app']} /* Cadrega */;\n\t\t\ttargetProxy = {ids['proxy']} /* PBXContainerItemProxy */;\n\t\t}};\n")
    w("/* End PBXTargetDependency section */\n\n")

    w("/* Begin XCBuildConfiguration section */\n")
    blocks = [
        ("project", "Debug", PROJECT_DEBUG),
        ("project", "Release", PROJECT_RELEASE),
        ("app", "Debug", APP),
        ("app", "Release", APP),
        ("tests", "Debug", TESTS),
        ("tests", "Release", TESTS),
    ]
    for kind, config, values in blocks:
        base = f"\t\t\tbaseConfigurationReference = {ids['signing_config']} /* Signing.xcconfig */;\n" if kind == "project" else ""
        w(f"\t\t{ids[kind + '.' + config]} /* {config} */ = {{\n\t\t\tisa = XCBuildConfiguration;\n{base}\t\t\tbuildSettings = {{\n{settings(values)}\t\t\t}};\n\t\t\tname = {config};\n\t\t}};\n")
    w("/* End XCBuildConfiguration section */\n\n")

    w("/* Begin XCConfigurationList section */\n")
    for kind, key, label in (("project", "project_configs", 'PBXProject "Cadrega"'), ("app", "app_configs", 'PBXNativeTarget "Cadrega"'), ("tests", "tests_configs", 'PBXNativeTarget "CadregaTests"')):
        w(
            f"\t\t{ids[key]} /* Build configuration list for {label} */ = {{\n\t\t\tisa = XCConfigurationList;\n\t\t\tbuildConfigurations = (\n"
            f"\t\t\t\t{ids[kind + '.Debug']} /* Debug */,\n\t\t\t\t{ids[kind + '.Release']} /* Release */,\n\t\t\t);\n\t\t\tdefaultConfigurationIsVisible = 0;\n\t\t\tdefaultConfigurationName = Release;\n\t\t}};\n"
        )
    w("/* End XCConfigurationList section */\n")
    w(f"\t}};\n\trootObject = {ids['project']} /* Project object */;\n}}\n")
    return "".join(o)


def scheme():
    ref = lambda key, name, product: (
        f'            <BuildableReference\n               BuildableIdentifier = "primary"\n               BlueprintIdentifier = "{ids[key]}"\n'
        f'               BuildableName = "{product}"\n               BlueprintName = "{name}"\n               ReferencedContainer = "container:Cadrega.xcodeproj">\n            </BuildableReference>\n'
    )
    app = ref("app", "Cadrega", "Cadrega.app")
    tests = ref("tests", "CadregaTests", "CadregaTests.xctest").replace("            ", "               ")
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "2720"
   version = "1.7">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES"
      buildArchitectures = "Automatic">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
{app}         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES"
      shouldAutocreateTestPlan = "YES">
      <Testables>
         <TestableReference
            skipped = "NO"
            parallelizable = "NO">
{tests}         </TestableReference>
      </Testables>
   </TestAction>
   <LaunchAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      launchStyle = "0"
      useCustomWorkingDirectory = "NO"
      ignoresPersistentStateOnLaunch = "NO"
      debugDocumentVersioning = "YES"
      debugServiceExtension = "internal"
      allowLocationSimulation = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
{app.replace("            ", "         ", 1)}      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction
      buildConfiguration = "Release"
      shouldUseLaunchSchemeArgsEnv = "YES"
      savedToolIdentifier = ""
      useCustomWorkingDirectory = "NO"
      debugDocumentVersioning = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
{app.replace("            ", "         ", 1)}      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction
      buildConfiguration = "Debug">
   </AnalyzeAction>
   <ArchiveAction
      buildConfiguration = "Release"
      revealArchiveInOrganizer = "YES">
   </ArchiveAction>
</Scheme>
"""


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


def check_resources():
    import plistlib
    with open(os.path.join(ROOT, INFO_PLIST), "rb") as handle:
        info = plistlib.load(handle)
    missing = [key for key in REQUIRED_INFO_KEYS if key not in info]
    if missing:
        raise SystemExit(f"apps/ios/{INFO_PLIST} lacks {', '.join(missing)}")
    if "audio" not in info["UIBackgroundModes"]:
        raise SystemExit("Active voice calls require the audio background mode")
    if not os.path.isfile(os.path.join(ROOT, APP_ICON, "icon.json")):
        raise SystemExit(f"missing apps/ios/{APP_ICON}: run apps/ios/scripts/sync-app-icon.sh")


def main():
    for folder in APP_FOLDERS + TEST_FOLDERS:
        if not os.path.isdir(os.path.join(ROOT, folder)):
            raise SystemExit(f"missing folder apps/ios/{folder}")
    check_resources()
    write(os.path.join(PROJECT, "project.pbxproj"), pbxproj())
    write(os.path.join(PROJECT, "project.xcworkspace", "contents.xcworkspacedata"),
          '<?xml version="1.0" encoding="UTF-8"?>\n<Workspace\n   version = "1.0">\n   <FileRef\n      location = "self:">\n   </FileRef>\n</Workspace>\n')
    write(os.path.join(PROJECT, "xcshareddata", "xcschemes", "Cadrega.xcscheme"), scheme())
    print("wrote", os.path.relpath(PROJECT, os.getcwd()))


if __name__ == "__main__":
    main()
