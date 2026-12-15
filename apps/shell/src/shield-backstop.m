#import "../../native/shield-backstop.h"
#import "../../native/shield-window-fixture.h"

void cadrega_install_shield_backstop(void) {
    shield_install_backstop();
}

int cadrega_shield_accepts_window(long level, int ignoresMouse, int key, int main) {
    return shield_accepts_fake_window(level, ignoresMouse, key, main);
}

long cadrega_shield_level(void) { return shield_level(); }
