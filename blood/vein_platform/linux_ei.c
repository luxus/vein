#define _POSIX_C_SOURCE 200809L
#include <dlfcn.h>
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <time.h>

#define EI_CAP_KEYBOARD 4u
#define EI_EV_CONNECT 1
#define EI_EV_DISCONNECT 2
#define EI_EV_SEAT_ADDED 3
#define EI_EV_DEVICE_ADDED 5
#define EI_EV_DEVICE_REMOVED 6
#define EI_EV_DEVICE_PAUSED 7
#define EI_EV_DEVICE_RESUMED 8

typedef struct ei EiCtx;
typedef struct ei_seat EiSeat;
typedef struct ei_device EiDevice;
typedef struct ei_event EiEvent;

typedef struct {
    int loaded;
    int failed;
    void *so;
    EiCtx *(*new_sender)(void *);
    void (*configure_name)(EiCtx *, const char *);
    int (*setup_backend_socket)(EiCtx *, const char *);
    int (*get_fd)(EiCtx *);
    void (*dispatch)(EiCtx *);
    EiEvent *(*get_event)(EiCtx *);
    int (*event_get_type)(EiEvent *);
    EiSeat *(*event_get_seat)(EiEvent *);
    EiDevice *(*event_get_device)(EiEvent *);
    EiEvent *(*event_unref)(EiEvent *);
    bool (*seat_has_capability)(EiSeat *, uint32_t);
    void (*seat_bind_capabilities)(EiSeat *, ...);
    bool (*device_has_capability)(EiDevice *, uint32_t);
    EiDevice *(*device_ref)(EiDevice *);
    EiDevice *(*device_unref)(EiDevice *);
    void (*device_start_emulating)(EiDevice *, uint32_t);
    void (*device_stop_emulating)(EiDevice *);
    void (*device_keyboard_key)(EiDevice *, uint32_t, bool);
    void (*device_frame)(EiDevice *, uint64_t);
    uint64_t (*now)(EiCtx *);
    EiCtx *(*unref)(EiCtx *);
} VeinEiApi;

typedef struct {
    EiCtx *ei;
    EiDevice *kbd;
    int alive;
} VeinEiHandle;

static pthread_mutex_t g_ei_mu = PTHREAD_MUTEX_INITIALIZER;
static VeinEiApi g_ei = { 0 };

static void *ei_load_sym(void *so, const char *name, int *ok) {
    void *sym = dlsym(so, name);
    if (!sym) {
        *ok = 0;
    }
    return sym;
}

static int load_ei_api(void) {
    pthread_mutex_lock(&g_ei_mu);
    if (g_ei.loaded) {
        pthread_mutex_unlock(&g_ei_mu);
        return 1;
    }
    if (g_ei.failed) {
        pthread_mutex_unlock(&g_ei_mu);
        return 0;
    }
    void *so = dlopen("libei.so.1", RTLD_LAZY | RTLD_LOCAL);
    if (!so) {
        g_ei.failed = 1;
        pthread_mutex_unlock(&g_ei_mu);
        return 0;
    }
    int ok = 1;
    g_ei.so = so;
    g_ei.new_sender = (EiCtx *(*)(void *))ei_load_sym(so, "ei_new_sender", &ok);
    g_ei.configure_name = (void (*)(EiCtx *, const char *))ei_load_sym(so, "ei_configure_name", &ok);
    g_ei.setup_backend_socket = (int (*)(EiCtx *, const char *))ei_load_sym(so, "ei_setup_backend_socket", &ok);
    g_ei.get_fd = (int (*)(EiCtx *))ei_load_sym(so, "ei_get_fd", &ok);
    g_ei.dispatch = (void (*)(EiCtx *))ei_load_sym(so, "ei_dispatch", &ok);
    g_ei.get_event = (EiEvent *(*)(EiCtx *))ei_load_sym(so, "ei_get_event", &ok);
    g_ei.event_get_type = (int (*)(EiEvent *))ei_load_sym(so, "ei_event_get_type", &ok);
    g_ei.event_get_seat = (EiSeat *(*)(EiEvent *))ei_load_sym(so, "ei_event_get_seat", &ok);
    g_ei.event_get_device = (EiDevice *(*)(EiEvent *))ei_load_sym(so, "ei_event_get_device", &ok);
    g_ei.event_unref = (EiEvent *(*)(EiEvent *))ei_load_sym(so, "ei_event_unref", &ok);
    g_ei.seat_has_capability = (bool (*)(EiSeat *, uint32_t))ei_load_sym(so, "ei_seat_has_capability", &ok);
    g_ei.seat_bind_capabilities = (void (*)(EiSeat *, ...))ei_load_sym(so, "ei_seat_bind_capabilities", &ok);
    g_ei.device_has_capability = (bool (*)(EiDevice *, uint32_t))ei_load_sym(so, "ei_device_has_capability", &ok);
    g_ei.device_ref = (EiDevice *(*)(EiDevice *))ei_load_sym(so, "ei_device_ref", &ok);
    g_ei.device_unref = (EiDevice *(*)(EiDevice *))ei_load_sym(so, "ei_device_unref", &ok);
    g_ei.device_start_emulating = (void (*)(EiDevice *, uint32_t))ei_load_sym(so, "ei_device_start_emulating", &ok);
    g_ei.device_stop_emulating = (void (*)(EiDevice *))ei_load_sym(so, "ei_device_stop_emulating", &ok);
    g_ei.device_keyboard_key = (void (*)(EiDevice *, uint32_t, bool))ei_load_sym(so, "ei_device_keyboard_key", &ok);
    g_ei.device_frame = (void (*)(EiDevice *, uint64_t))ei_load_sym(so, "ei_device_frame", &ok);
    g_ei.now = (uint64_t (*)(EiCtx *))ei_load_sym(so, "ei_now", &ok);
    g_ei.unref = (EiCtx *(*)(EiCtx *))ei_load_sym(so, "ei_unref", &ok);
    if (!ok) {
        (void)dlclose(so);
        g_ei.so = NULL;
        g_ei.failed = 1;
        pthread_mutex_unlock(&g_ei_mu);
        return 0;
    }
    g_ei.loaded = 1;
    pthread_mutex_unlock(&g_ei_mu);
    return 1;
}

static long elapsed_ms_since(const struct timespec *start) {
    struct timespec now;
    (void)clock_gettime(CLOCK_MONOTONIC, &now);
    return (now.tv_sec - start->tv_sec) * 1000L + (now.tv_nsec - start->tv_nsec) / 1000000L;
}

static int drain_ei_handshake(EiCtx *ei, EiDevice **out_kbd, int *out_resumed, int *out_dead) {
    EiEvent *ev;
    while ((ev = g_ei.get_event(ei)) != NULL) {
        int type = g_ei.event_get_type(ev);
        if (type == EI_EV_DISCONNECT) {
            *out_dead = 1;
            (void)g_ei.event_unref(ev);
            return -1;
        }
        if (type == EI_EV_SEAT_ADDED) {
            EiSeat *seat = g_ei.event_get_seat(ev);
            if (seat) {
                g_ei.seat_bind_capabilities(seat, EI_CAP_KEYBOARD, (void *)NULL);
            }
        } else if (type == EI_EV_DEVICE_ADDED) {
            EiDevice *dev = g_ei.event_get_device(ev);
            if (dev && !*out_kbd && g_ei.device_has_capability(dev, EI_CAP_KEYBOARD)) {
                *out_kbd = g_ei.device_ref(dev);
            }
        } else if (type == EI_EV_DEVICE_REMOVED) {
            EiDevice *dev = g_ei.event_get_device(ev);
            if (dev && dev == *out_kbd) {
                (void)g_ei.device_unref(*out_kbd);
                *out_kbd = NULL;
                *out_resumed = 0;
            }
        } else if (type == EI_EV_DEVICE_PAUSED) {
            EiDevice *dev = g_ei.event_get_device(ev);
            if (dev && dev == *out_kbd) {
                *out_resumed = 0;
            }
        } else if (type == EI_EV_DEVICE_RESUMED) {
            EiDevice *dev = g_ei.event_get_device(ev);
            if (dev && dev == *out_kbd) {
                *out_resumed = 1;
            }
        }
        (void)g_ei.event_unref(ev);
    }
    return 0;
}

int64_t vein_platform_ei_open(const char *socket_path) {
    if (!socket_path || socket_path[0] == '\0') {
        return 0;
    }
    if (!load_ei_api()) {
        return 0;
    }
    EiCtx *ei = g_ei.new_sender(NULL);
    if (!ei) {
        return 0;
    }
    g_ei.configure_name(ei, "vein");
    if (g_ei.setup_backend_socket(ei, socket_path) != 0) {
        (void)g_ei.unref(ei);
        return 0;
    }
    int fd = g_ei.get_fd(ei);
    if (fd < 0) {
        (void)g_ei.unref(ei);
        return 0;
    }

    struct timespec start;
    (void)clock_gettime(CLOCK_MONOTONIC, &start);
    EiDevice *kbd = NULL;
    int resumed = 0;
    int dead = 0;

    while (!(kbd && resumed) && !dead) {
        long elapsed = elapsed_ms_since(&start);
        if (elapsed >= 350L) {
            break;
        }
        struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
        int rc;
        do {
            rc = poll(&pfd, 1u, (int)(350L - elapsed));
        } while (rc < 0 && errno == EINTR);
        if (rc < 0) {
            break;
        }
        if (rc == 0) {
            break;
        }
        if (pfd.revents & (POLLHUP | POLLERR | POLLNVAL)) {
            break;
        }
        g_ei.dispatch(ei);
        if (drain_ei_handshake(ei, &kbd, &resumed, &dead) != 0) {
            break;
        }
    }

    if (!(kbd && resumed) || dead) {
        if (kbd) {
            (void)g_ei.device_unref(kbd);
        }
        (void)g_ei.unref(ei);
        return 0;
    }

    VeinEiHandle *h = (VeinEiHandle *)calloc(1u, sizeof(*h));
    if (!h) {
        (void)g_ei.device_unref(kbd);
        (void)g_ei.unref(ei);
        return 0;
    }
    g_ei.device_start_emulating(kbd, 1u);
    h->ei = ei;
    h->kbd = kbd;
    h->alive = 1;
    return (int64_t)(uintptr_t)h;
}

int32_t vein_platform_ei_emit(int64_t handle, int32_t keycode, int32_t pressed) {
    if (handle == 0 || keycode < 0) {
        return -1;
    }
    VeinEiHandle *h = (VeinEiHandle *)(uintptr_t)handle;
    if (!h->alive || !h->ei || !h->kbd) {
        return -1;
    }
    g_ei.device_keyboard_key(h->kbd, (uint32_t)keycode, pressed != 0);
    g_ei.device_frame(h->kbd, g_ei.now(h->ei));
    g_ei.dispatch(h->ei);

    int fd = g_ei.get_fd(h->ei);
    if (fd >= 0) {
        struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
        int pr;
        do {
            pr = poll(&pfd, 1u, 0);
        } while (pr < 0 && errno == EINTR);
        if (pr > 0) {
            if (pfd.revents & (POLLHUP | POLLERR | POLLNVAL)) {
                h->alive = 0;
                return -1;
            }
            g_ei.dispatch(h->ei);
        }
    }

    EiEvent *ev;
    while ((ev = g_ei.get_event(h->ei)) != NULL) {
        int type = g_ei.event_get_type(ev);
        if (type == EI_EV_DISCONNECT) {
            h->alive = 0;
        } else if (type == EI_EV_DEVICE_REMOVED && g_ei.event_get_device(ev) == h->kbd) {
            h->alive = 0;
        }
        (void)g_ei.event_unref(ev);
    }
    return h->alive ? 0 : -1;
}

void vein_platform_ei_close(int64_t handle) {
    if (handle == 0) {
        return;
    }
    VeinEiHandle *h = (VeinEiHandle *)(uintptr_t)handle;
    if (h->alive && h->kbd) {
        g_ei.device_stop_emulating(h->kbd);
    }
    if (h->kbd) {
        (void)g_ei.device_unref(h->kbd);
    }
    if (h->ei) {
        (void)g_ei.unref(h->ei);
    }
    free(h);
}
