// The optional WaylandHost extension remains callable on other desktop hosts
// and on Linux builds without the desktop development headers.
#include <stdint.h>
#ifdef __linux__
#include "ui_linux.h"
#endif

#if !defined(UI_LINUX_HAS_SHELL) || !UI_LINUX_HAS_SHELL
void blood_linux_stage_layer(const void *request, uint64_t count) {
    (void)request; (void)count;
}
uint64_t blood_linux_layer_active(uint64_t handle) {
    (void)handle;
    return 0;
}
void blood_linux_set_input_rect(uint64_t handle, int32_t x, int32_t y, int32_t w, int32_t h) {
    (void)handle; (void)x; (void)y; (void)w; (void)h;
}
void blood_linux_set_layer_keyboard(uint64_t handle, uint32_t mode) {
    (void)handle; (void)mode;
}
#endif
