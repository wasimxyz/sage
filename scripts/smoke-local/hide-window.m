// Keeps an app's windows off the screen, and the app out of the Dock and out
// of front. scripts/smoke-local.sh loads this library into the first Sage it
// starts, because the app as built always shows its window: only an automation
// build reads SAGE_EVAL_HIDE_WINDOW. The page still loads in a window that is
// never shown, and nothing in the app's own code changes.
#import <AppKit/AppKit.h>
#import <objc/runtime.h>

static void replace(Class owner, SEL name, id block) {
  Method method = class_getInstanceMethod(owner, name);
  if (method) {
    method_setImplementation(method, imp_implementationWithBlock(block));
  }
}

__attribute__((constructor)) static void hideWindows(void) {
  // Only Sage loads this, not the programs it starts.
  unsetenv("DYLD_INSERT_LIBRARIES");

  Class app = NSApplication.class;
  SEL setPolicy = @selector(setActivationPolicy:);
  BOOL (*original)(id, SEL, NSInteger) =
      (BOOL(*)(id, SEL, NSInteger))class_getMethodImplementation(app, setPolicy);
  replace(app, setPolicy, ^BOOL(id me, NSInteger policy) {
    // An accessory app has no Dock icon.
    return original(me, setPolicy, NSApplicationActivationPolicyAccessory);
  });
  replace(app, @selector(activateIgnoringOtherApps:), ^(id me, BOOL ignore) {});
  replace(app, @selector(activate), ^(id me) {});

  Class window = NSWindow.class;
  replace(window, @selector(makeKeyAndOrderFront:), ^(id me, id sender) {});
  replace(window, @selector(orderFront:), ^(id me, id sender) {});
  replace(window, @selector(orderFrontRegardless), ^(id me) {});
  replace(window, @selector(orderWindow:relativeTo:), ^(id me, NSInteger place, NSInteger other) {});

  // smoke-local.sh looks for this line, because macOS can leave the library
  // out without saying so.
  fprintf(stderr, "hide-window: on\n");
}
