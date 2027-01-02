#define _POSIX_C_SOURCE 200809L
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/input.h>
#include <poll.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>

static int contains_icase(const char *haystack, const char *needle) {
    size_t nlen = strlen(needle);
    if (nlen == 0) {
        return 1;
    }
    for (const char *p = haystack; *p != '\0'; p++) {
        size_t i = 0;
        while (i < nlen && p[i] != '\0' && tolower((unsigned char)p[i]) == tolower((unsigned char)needle[i])) {
            i++;
        }
        if (i == nlen) {
            return 1;
        }
    }
    return 0;
}

static int test_bit(const uint8_t *bits, size_t bits_len, int bit) {
    size_t byte_idx = (size_t)bit / 8;
    if (byte_idx >= bits_len) {
        return 0;
    }
    return (bits[byte_idx] & (1u << (bit % 8))) != 0;
}

static int is_evdev_keyboard(int fd) {
    char name[256];
    memset(name, 0, sizeof(name));
    if (ioctl(fd, EVIOCGNAME(sizeof(name) - 1), name) >= 0) {
        if (contains_icase(name, "vein")) {
            return 0;
        }
    }
    uint8_t keybits[(KEY_MAX / 8) + 1];
    memset(keybits, 0, sizeof(keybits));
    if (ioctl(fd, EVIOCGBIT(EV_KEY, sizeof(keybits)), keybits) < 0) {
        return 0;
    }
    return test_bit(keybits, sizeof(keybits), KEY_A) && test_bit(keybits, sizeof(keybits), KEY_D);
}

int vein_platform_evdev_count_keyboards(void) {
    DIR *dir = opendir("/dev/input");
    if (!dir) {
        return 0;
    }
    int count = 0;
    struct dirent *ent;
    while ((ent = readdir(dir)) != NULL) {
        if (strncmp(ent->d_name, "event", 5) != 0) {
            continue;
        }
        char path[320];
        int written = snprintf(path, sizeof(path), "/dev/input/%s", ent->d_name);
        if (written <= 0 || (size_t)written >= sizeof(path)) {
            continue;
        }
        int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
        if (fd < 0) {
            continue;
        }
        if (is_evdev_keyboard(fd)) {
            count++;
        }
        close(fd);
    }
    closedir(dir);
    return count;
}

// Queries physically held modifier keys across all readable non-vein keyboard devices via EVIOCGKEY.
// Returns a bitmask (bit 0..7 = LCtrl, RCtrl, LShift, RShift, LAlt, RAlt, LMeta, RMeta),
// or -1 if no keyboard device could be opened/read.
int32_t vein_platform_evdev_held_modifiers(void) {
    DIR *dir = opendir("/dev/input");
    if (!dir) {
        return -1;
    }
    int found = 0;
    int32_t mask = 0;
    struct dirent *ent;
    while ((ent = readdir(dir)) != NULL) {
        if (strncmp(ent->d_name, "event", 5) != 0) {
            continue;
        }
        char path[320];
        int written = snprintf(path, sizeof(path), "/dev/input/%s", ent->d_name);
        if (written <= 0 || (size_t)written >= sizeof(path)) {
            continue;
        }
        int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
        if (fd < 0) {
            continue;
        }
        if (is_evdev_keyboard(fd)) {
            uint8_t keystate[(KEY_MAX / 8) + 1];
            memset(keystate, 0, sizeof(keystate));
            if (ioctl(fd, EVIOCGKEY(sizeof(keystate)), keystate) >= 0) {
                found = 1;
                if (test_bit(keystate, sizeof(keystate), KEY_LEFTCTRL)) mask |= 1;
                if (test_bit(keystate, sizeof(keystate), KEY_RIGHTCTRL)) mask |= 2;
                if (test_bit(keystate, sizeof(keystate), KEY_LEFTSHIFT)) mask |= 4;
                if (test_bit(keystate, sizeof(keystate), KEY_RIGHTSHIFT)) mask |= 8;
                if (test_bit(keystate, sizeof(keystate), KEY_LEFTALT)) mask |= 16;
                if (test_bit(keystate, sizeof(keystate), KEY_RIGHTALT)) mask |= 32;
                if (test_bit(keystate, sizeof(keystate), KEY_LEFTMETA)) mask |= 64;
                if (test_bit(keystate, sizeof(keystate), KEY_RIGHTMETA)) mask |= 128;
            }
        }
        close(fd);
    }
    closedir(dir);
    return found ? mask : -1;
}

int vein_platform_evdev_open_all(int32_t *fds_out, size_t max_fds) {
    if (!fds_out || max_fds == 0) {
        return 0;
    }
    DIR *dir = opendir("/dev/input");
    if (!dir) {
        return 0;
    }
    size_t opened = 0;
    struct dirent *ent;
    while (opened < max_fds && (ent = readdir(dir)) != NULL) {
        if (strncmp(ent->d_name, "event", 5) != 0) {
            continue;
        }
        char path[320];
        int written = snprintf(path, sizeof(path), "/dev/input/%s", ent->d_name);
        if (written <= 0 || (size_t)written >= sizeof(path)) {
            continue;
        }
        int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
        if (fd < 0) {
            continue;
        }
        if (is_evdev_keyboard(fd)) {
            fds_out[opened++] = (int32_t)fd;
        } else {
            close(fd);
        }
    }
    closedir(dir);
    return (int)opened;
}

// Polls open keyboard fds for one non-repeat EV_KEY event.
// Returns 1 when an event was written to *out_code / *out_value,
// 0 when no event is ready, -1 on invalid args, or -(index + 2) if fds[index] disconnected.
int vein_platform_evdev_poll(
    const int32_t *fds,
    size_t count,
    int32_t *out_code,
    int32_t *out_value
) {
    if (!out_code || !out_value || (count > 0 && !fds)) {
        return -1;
    }
    for (size_t i = 0; i < count; i++) {
        int fd = fds[i];
        if (fd < 0) {
            continue;
        }
        for (;;) {
            struct input_event ev;
            ssize_t n = read(fd, &ev, sizeof(ev));
            if (n < 0) {
                if (errno == EINTR) {
                    continue;
                }
                if (errno == EAGAIN || errno == EWOULDBLOCK) {
                    break;
                }
                return -(int)(i + 2);
            }
            if ((size_t)n < sizeof(ev)) {
                break;
            }
            if (ev.type == EV_KEY && ev.value != 2) {
                *out_code = (int32_t)ev.code;
                *out_value = (int32_t)ev.value;
                return 1;
            }
        }
    }
    return 0;
}

void vein_platform_evdev_close_all(const int32_t *fds, size_t count) {
    if (!fds) {
        return;
    }
    for (size_t i = 0; i < count; i++) {
        if (fds[i] >= 0) {
            close(fds[i]);
        }
    }
}

static int is_evdev_mouse_wheel(int fd) {
    char name[256];
    memset(name, 0, sizeof(name));
    if (ioctl(fd, EVIOCGNAME(sizeof(name) - 1), name) >= 0) {
        if (contains_icase(name, "vein")) {
            return 0;
        }
    }
    uint8_t evbits[(EV_MAX / 8) + 1];
    memset(evbits, 0, sizeof(evbits));
    if (ioctl(fd, EVIOCGBIT(0, sizeof(evbits)), evbits) < 0) {
        return 0;
    }
    if (!test_bit(evbits, sizeof(evbits), EV_REL)) {
        return 0;
    }
    uint8_t relbits[(REL_MAX / 8) + 1];
    memset(relbits, 0, sizeof(relbits));
    if (ioctl(fd, EVIOCGBIT(EV_REL, sizeof(relbits)), relbits) < 0) {
        return 0;
    }
    return test_bit(relbits, sizeof(relbits), REL_WHEEL);
}

static int is_evdev_gamepad(int fd) {
    char name[256];
    memset(name, 0, sizeof(name));
    if (ioctl(fd, EVIOCGNAME(sizeof(name) - 1), name) >= 0) {
        if (contains_icase(name, "vein")) {
            return 0;
        }
    }
    uint8_t keybits[(KEY_MAX / 8) + 1];
    memset(keybits, 0, sizeof(keybits));
    if (ioctl(fd, EVIOCGBIT(EV_KEY, sizeof(keybits)), keybits) < 0) {
        return 0;
    }
    return test_bit(keybits, sizeof(keybits), BTN_GAMEPAD) || test_bit(keybits, sizeof(keybits), BTN_SOUTH);
}

static int open_evdev_matching(int32_t *fds_out, size_t max_fds, int (*predicate)(int)) {
    if (!fds_out || max_fds == 0) {
        return 0;
    }
    DIR *dir = opendir("/dev/input");
    if (!dir) {
        return 0;
    }
    size_t opened = 0;
    struct dirent *ent;
    while (opened < max_fds && (ent = readdir(dir)) != NULL) {
        if (strncmp(ent->d_name, "event", 5) != 0) {
            continue;
        }
        char path[320];
        int written = snprintf(path, sizeof(path), "/dev/input/%s", ent->d_name);
        if (written <= 0 || (size_t)written >= sizeof(path)) {
            continue;
        }
        int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
        if (fd < 0) {
            continue;
        }
        if (predicate(fd)) {
            fds_out[opened++] = (int32_t)fd;
        } else {
            close(fd);
        }
    }
    closedir(dir);
    return (int)opened;
}

int vein_platform_evdev_open_mice(int32_t *fds_out, size_t max_fds) {
    return open_evdev_matching(fds_out, max_fds, is_evdev_mouse_wheel);
}

// Polls open mouse fds for one EV_REL + REL_WHEEL event (ignoring REL_WHEEL_HI_RES).
// Returns 1 on event, 0 when none ready, -1 on invalid args, or -(index + 2) on disconnect.
int vein_platform_evdev_poll_wheel(const int32_t *fds, size_t count, int32_t *out_delta) {
    if (!out_delta || (count > 0 && !fds)) {
        return -1;
    }
    for (size_t i = 0; i < count; i++) {
        int fd = fds[i];
        if (fd < 0) {
            continue;
        }
        for (;;) {
            struct input_event ev;
            ssize_t n = read(fd, &ev, sizeof(ev));
            if (n < 0) {
                if (errno == EINTR) {
                    continue;
                }
                if (errno == EAGAIN || errno == EWOULDBLOCK) {
                    break;
                }
                return -(int)(i + 2);
            }
            if ((size_t)n < sizeof(ev)) {
                break;
            }
            if (ev.type == EV_REL && ev.code == REL_WHEEL && ev.value != 0) {
                *out_delta = (int32_t)ev.value;
                return 1;
            }
        }
    }
    return 0;
}

int vein_platform_evdev_open_gamepads(int32_t *fds_out, size_t max_fds) {
    return open_evdev_matching(fds_out, max_fds, is_evdev_gamepad);
}

int vein_platform_evdev_gamepad_grab(const int32_t *fds, size_t count, int32_t grab) {
    if (count > 0 && !fds) {
        return -1;
    }
    int ok_count = 0;
    uintptr_t flag = grab ? 1u : 0u;
    for (size_t i = 0; i < count; i++) {
        int fd = fds[i];
        if (fd < 0) {
            continue;
        }
        int rc;
        do {
            rc = ioctl(fd, EVIOCGRAB, (void *)flag);
        } while (rc < 0 && errno == EINTR);
        if (rc == 0) {
            ok_count++;
        }
    }
    return ok_count;
}

int vein_platform_evdev_gamepad_abs_info(int32_t fd, int32_t axis_code, int32_t *out_min, int32_t *out_max) {
    if (fd < 0 || axis_code < 0 || axis_code > ABS_MAX || !out_min || !out_max) {
        return -1;
    }
    struct input_absinfo info;
    memset(&info, 0, sizeof(info));
    if (ioctl(fd, EVIOCGABS((unsigned int)axis_code), &info) < 0) {
        return -1;
    }
    *out_min = (int32_t)info.minimum;
    *out_max = (int32_t)info.maximum;
    return 0;
}

// Polls open gamepad fds for one EV_KEY (value != 2) or EV_ABS (sticks/triggers/hat0) event.
// Returns 1 on event, 0 when none ready, -1 on invalid args, or -(index + 2) on disconnect.
int vein_platform_evdev_gamepad_poll(
    const int32_t *fds,
    size_t count,
    int32_t *out_dev_idx,
    int32_t *out_type,
    int32_t *out_code,
    int32_t *out_value
) {
    if (!out_dev_idx || !out_type || !out_code || !out_value || (count > 0 && !fds)) {
        return -1;
    }
    for (size_t i = 0; i < count; i++) {
        int fd = fds[i];
        if (fd < 0) {
            continue;
        }
        for (;;) {
            struct input_event ev;
            ssize_t n = read(fd, &ev, sizeof(ev));
            if (n < 0) {
                if (errno == EINTR) {
                    continue;
                }
                if (errno == EAGAIN || errno == EWOULDBLOCK) {
                    break;
                }
                return -(int)(i + 2);
            }
            if ((size_t)n < sizeof(ev)) {
                break;
            }
            if (ev.type == EV_KEY && ev.value != 2) {
                *out_dev_idx = (int32_t)i;
                *out_type = (int32_t)EV_KEY;
                *out_code = (int32_t)ev.code;
                *out_value = (int32_t)ev.value;
                return 1;
            }
            if (ev.type == EV_ABS) {
                uint16_t c = ev.code;
                if (c == ABS_X || c == ABS_Y || c == ABS_RX || c == ABS_RY ||
                    c == ABS_Z || c == ABS_RZ || c == ABS_HAT0X || c == ABS_HAT0Y) {
                    *out_dev_idx = (int32_t)i;
                    *out_type = (int32_t)EV_ABS;
                    *out_code = (int32_t)c;
                    *out_value = (int32_t)ev.value;
                    return 1;
                }
            }
        }
    }
    return 0;
}

// --- WindowsNative stubs on Linux ---

int32_t vein_platform_win_cursor_pos(int32_t *out_x, int32_t *out_y) {
    (void)out_x; (void)out_y;
    return -1;
}
int32_t vein_platform_win_monitor_dpi(int32_t x, int32_t y) {
    (void)x; (void)y;
    return 96;
}
int32_t vein_platform_win_is_poe2_foreground(void) { return 0; }
int32_t vein_platform_win_send_vk(int32_t vk, int32_t extended, int32_t pressed) {
    (void)vk; (void)extended; (void)pressed;
    return -1;
}
int32_t vein_platform_win_key_down(int32_t vk) { (void)vk; return 0; }
int32_t vein_platform_win_open_url(const char *url) { (void)url; return -1; }
int32_t vein_platform_win_exe_path(uint8_t *out_buf, size_t out_cap) {
    (void)out_buf; (void)out_cap;
    return -1;
}
int32_t vein_platform_win_register_chrome_host(const char *host_name, const char *manifest_path) {
    (void)host_name; (void)manifest_path;
    return -1;
}
int32_t vein_platform_win_pipe_send(const char *pipe_name, const uint8_t *req, size_t req_len, uint8_t *out_buf, size_t out_cap) {
    (void)pipe_name; (void)req; (void)req_len; (void)out_buf; (void)out_cap;
    return -1;
}
int64_t vein_platform_win_pipe_server_open(const char *pipe_name) { (void)pipe_name; return 0; }
int32_t vein_platform_win_pipe_server_poll(int64_t handle, uint8_t *out_buf, size_t out_cap) {
    (void)handle; (void)out_buf; (void)out_cap;
    return -1;
}
void vein_platform_win_pipe_server_close(int64_t handle) { (void)handle; }
int64_t vein_platform_win_tray_start(const char *league, const char *tooltip) {
    (void)league; (void)tooltip;
    return 0;
}
int32_t vein_platform_win_tray_poll(int64_t handle) { (void)handle; return 0; }
void vein_platform_win_tray_update(int64_t handle, const char *league, const char *tooltip) {
    (void)handle; (void)league; (void)tooltip;
}
void vein_platform_win_tray_close(int64_t handle) { (void)handle; }
int32_t vein_platform_win_notify(int64_t handle, const char *title, const char *body) {
    (void)handle; (void)title; (void)body;
    return 0;
}
int32_t vein_platform_win_focus_own_window(void) { return 0; }
int64_t vein_platform_win_hotkey_start(void) { return 0; }
void vein_platform_win_hotkey_clear(int64_t handle) { (void)handle; }
int32_t vein_platform_win_hotkey_add(int64_t handle, int32_t id, int32_t vk, int32_t mods_mask, int32_t scope) {
    (void)handle; (void)id; (void)vk; (void)mods_mask; (void)scope;
    return 0;
}
void vein_platform_win_hotkey_set_paused(int64_t handle, int32_t paused) {
    (void)handle; (void)paused;
}
void vein_platform_win_hotkey_set_stash_scroll(int64_t handle, int32_t enabled, int32_t reverse) {
    (void)handle; (void)enabled; (void)reverse;
}
int32_t vein_platform_win_hotkey_poll(int64_t handle, int32_t *out_id, int32_t *out_mods_mask) {
    (void)handle; (void)out_id; (void)out_mods_mask;
    return 0;
}
void vein_platform_win_hotkey_stop(int64_t handle) { (void)handle; }
int32_t vein_platform_win_gamepad_poll(
    uint64_t now_ms,
    int32_t *out_slot,
    int32_t *out_buttons,
    int32_t *out_lt,
    int32_t *out_rt,
    int32_t *out_lx,
    int32_t *out_ly,
    int32_t *out_rx,
    int32_t *out_ry
) {
    (void)now_ms; (void)out_slot; (void)out_buttons;
    (void)out_lt; (void)out_rt; (void)out_lx; (void)out_ly; (void)out_rx; (void)out_ry;
    return 0;
}
int32_t vein_platform_win_poe2_exe_dir(uint8_t *out_buf, size_t out_cap) {
    (void)out_buf; (void)out_cap;
    return -1;
}

