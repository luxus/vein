#define _POSIX_C_SOURCE 200809L
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define XCB_COPY_FROM_PARENT 0u
#define XCB_WINDOW_CLASS_INPUT_ONLY 2u
#define XCB_PROP_MODE_REPLACE 0u
#define XCB_CURRENT_TIME 0u
#define XCB_ATOM_ATOM 4u
#define XCB_ATOM_STRING 31u
#define XCB_EVENT_MASK_NONE 0u
#define XCB_SELECTION_CLEAR 29u
#define XCB_SELECTION_REQUEST 30u
#define XCB_SELECTION_NOTIFY 31u
#define XCB_MAX_CLIP_BYTES (256u * 1024u)

typedef struct xcb_connection_t xcb_connection_t;
typedef uint32_t xcb_window_t;
typedef uint32_t xcb_colormap_t;
typedef uint32_t xcb_visualid_t;
typedef uint32_t xcb_atom_t;
typedef uint32_t xcb_timestamp_t;

typedef struct {
    unsigned int sequence;
} xcb_void_cookie_t;

typedef struct {
    unsigned int sequence;
} xcb_intern_atom_cookie_t;

typedef struct {
    unsigned int sequence;
} xcb_get_property_cookie_t;

typedef struct {
    uint8_t response_type;
    uint8_t pad0;
    uint16_t sequence;
    uint32_t pad[7];
    uint32_t full_sequence;
} xcb_generic_event_t;

typedef struct {
    xcb_window_t root;
    xcb_colormap_t default_colormap;
    uint32_t white_pixel;
    uint32_t black_pixel;
    uint32_t current_input_masks;
    uint16_t width_in_pixels;
    uint16_t height_in_pixels;
    uint16_t width_in_millimeters;
    uint16_t height_in_millimeters;
    uint16_t min_installed_maps;
    uint16_t max_installed_maps;
    xcb_visualid_t root_visual;
    uint8_t backing_stores;
    uint8_t save_unders;
    uint8_t root_depth;
    uint8_t allowed_depths_len;
} xcb_screen_t;

typedef struct {
    xcb_screen_t *data;
    int rem;
    int index;
} xcb_screen_iterator_t;

typedef struct {
    uint8_t response_type;
    uint8_t pad0;
    uint16_t sequence;
    uint32_t length;
    xcb_atom_t atom;
} xcb_intern_atom_reply_t;

typedef struct {
    uint8_t response_type;
    uint8_t format;
    uint16_t sequence;
    uint32_t length;
    xcb_atom_t type;
    uint32_t bytes_after;
    uint32_t value_len;
    uint8_t pad0[12];
} xcb_get_property_reply_t;

typedef struct {
    uint8_t response_type;
    uint8_t pad0;
    uint16_t sequence;
    xcb_timestamp_t time;
    xcb_window_t owner;
    xcb_atom_t selection;
} xcb_selection_clear_event_t;

typedef struct {
    uint8_t response_type;
    uint8_t pad0;
    uint16_t sequence;
    xcb_timestamp_t time;
    xcb_window_t owner;
    xcb_window_t requestor;
    xcb_atom_t selection;
    xcb_atom_t target;
    xcb_atom_t property;
} xcb_selection_request_event_t;

typedef struct {
    uint8_t response_type;
    uint8_t pad0;
    uint16_t sequence;
    xcb_timestamp_t time;
    xcb_window_t requestor;
    xcb_atom_t selection;
    xcb_atom_t target;
    xcb_atom_t property;
} xcb_selection_notify_event_t;

typedef struct {
    int loaded;
    int failed;
    void *so;
    xcb_connection_t *(*connect)(const char *, int *);
    void (*disconnect)(xcb_connection_t *);
    int (*connection_has_error)(xcb_connection_t *);
    int (*get_file_descriptor)(xcb_connection_t *);
    const void *(*get_setup)(xcb_connection_t *);
    xcb_screen_iterator_t (*setup_roots_iterator)(const void *);
    uint32_t (*generate_id)(xcb_connection_t *);
    xcb_void_cookie_t (*create_window)(xcb_connection_t *, uint8_t, xcb_window_t, xcb_window_t, int16_t, int16_t, uint16_t, uint16_t, uint16_t, uint16_t, xcb_visualid_t, uint32_t, const void *);
    xcb_void_cookie_t (*destroy_window)(xcb_connection_t *, xcb_window_t);
    xcb_intern_atom_cookie_t (*intern_atom)(xcb_connection_t *, uint8_t, uint16_t, const char *);
    xcb_intern_atom_reply_t *(*intern_atom_reply)(xcb_connection_t *, xcb_intern_atom_cookie_t, void **);
    xcb_void_cookie_t (*convert_selection)(xcb_connection_t *, xcb_window_t, xcb_atom_t, xcb_atom_t, xcb_atom_t, xcb_timestamp_t);
    xcb_void_cookie_t (*set_selection_owner)(xcb_connection_t *, xcb_window_t, xcb_atom_t, xcb_timestamp_t);
    xcb_get_property_cookie_t (*get_property)(xcb_connection_t *, uint8_t, xcb_window_t, xcb_atom_t, xcb_atom_t, uint32_t, uint32_t);
    xcb_get_property_reply_t *(*get_property_reply)(xcb_connection_t *, xcb_get_property_cookie_t, void **);
    void *(*get_property_value)(const xcb_get_property_reply_t *);
    int (*get_property_value_length)(const xcb_get_property_reply_t *);
    xcb_void_cookie_t (*change_property)(xcb_connection_t *, uint8_t, xcb_window_t, xcb_atom_t, xcb_atom_t, uint8_t, uint32_t, const void *);
    xcb_void_cookie_t (*send_event)(xcb_connection_t *, uint8_t, xcb_window_t, uint32_t, const char *);
    xcb_generic_event_t *(*poll_for_event)(xcb_connection_t *);
    int (*flush)(xcb_connection_t *);
} VeinXcbApi;

static pthread_mutex_t g_xcb_mu = PTHREAD_MUTEX_INITIALIZER;
static VeinXcbApi g_xcb = { 0 };

static void *xcb_sym(void *so, const char *name, int *ok) {
    void *s = dlsym(so, name);
    if (!s) {
        *ok = 0;
    }
    return s;
}

static int load_xcb_api(void) {
    pthread_mutex_lock(&g_xcb_mu);
    if (g_xcb.loaded) {
        pthread_mutex_unlock(&g_xcb_mu);
        return 1;
    }
    if (g_xcb.failed) {
        pthread_mutex_unlock(&g_xcb_mu);
        return 0;
    }
    void *so = dlopen("libxcb.so.1", RTLD_LAZY | RTLD_LOCAL);
    if (!so) {
        g_xcb.failed = 1;
        pthread_mutex_unlock(&g_xcb_mu);
        return 0;
    }
    int ok = 1;
    g_xcb.so = so;
    g_xcb.connect = (xcb_connection_t *(*)(const char *, int *))xcb_sym(so, "xcb_connect", &ok);
    g_xcb.disconnect = (void (*)(xcb_connection_t *))xcb_sym(so, "xcb_disconnect", &ok);
    g_xcb.connection_has_error = (int (*)(xcb_connection_t *))xcb_sym(so, "xcb_connection_has_error", &ok);
    g_xcb.get_file_descriptor = (int (*)(xcb_connection_t *))xcb_sym(so, "xcb_get_file_descriptor", &ok);
    g_xcb.get_setup = (const void *(*)(xcb_connection_t *))xcb_sym(so, "xcb_get_setup", &ok);
    g_xcb.setup_roots_iterator = (xcb_screen_iterator_t (*)(const void *))xcb_sym(so, "xcb_setup_roots_iterator", &ok);
    g_xcb.generate_id = (uint32_t (*)(xcb_connection_t *))xcb_sym(so, "xcb_generate_id", &ok);
    g_xcb.create_window = (xcb_void_cookie_t (*)(xcb_connection_t *, uint8_t, xcb_window_t, xcb_window_t, int16_t, int16_t, uint16_t, uint16_t, uint16_t, uint16_t, xcb_visualid_t, uint32_t, const void *))xcb_sym(so, "xcb_create_window", &ok);
    g_xcb.destroy_window = (xcb_void_cookie_t (*)(xcb_connection_t *, xcb_window_t))xcb_sym(so, "xcb_destroy_window", &ok);
    g_xcb.intern_atom = (xcb_intern_atom_cookie_t (*)(xcb_connection_t *, uint8_t, uint16_t, const char *))xcb_sym(so, "xcb_intern_atom", &ok);
    g_xcb.intern_atom_reply = (xcb_intern_atom_reply_t *(*)(xcb_connection_t *, xcb_intern_atom_cookie_t, void **))xcb_sym(so, "xcb_intern_atom_reply", &ok);
    g_xcb.convert_selection = (xcb_void_cookie_t (*)(xcb_connection_t *, xcb_window_t, xcb_atom_t, xcb_atom_t, xcb_atom_t, xcb_timestamp_t))xcb_sym(so, "xcb_convert_selection", &ok);
    g_xcb.set_selection_owner = (xcb_void_cookie_t (*)(xcb_connection_t *, xcb_window_t, xcb_atom_t, xcb_timestamp_t))xcb_sym(so, "xcb_set_selection_owner", &ok);
    g_xcb.get_property = (xcb_get_property_cookie_t (*)(xcb_connection_t *, uint8_t, xcb_window_t, xcb_atom_t, xcb_atom_t, uint32_t, uint32_t))xcb_sym(so, "xcb_get_property", &ok);
    g_xcb.get_property_reply = (xcb_get_property_reply_t *(*)(xcb_connection_t *, xcb_get_property_cookie_t, void **))xcb_sym(so, "xcb_get_property_reply", &ok);
    g_xcb.get_property_value = (void *(*)(const xcb_get_property_reply_t *))xcb_sym(so, "xcb_get_property_value", &ok);
    g_xcb.get_property_value_length = (int (*)(const xcb_get_property_reply_t *))xcb_sym(so, "xcb_get_property_value_length", &ok);
    g_xcb.change_property = (xcb_void_cookie_t (*)(xcb_connection_t *, uint8_t, xcb_window_t, xcb_atom_t, xcb_atom_t, uint8_t, uint32_t, const void *))xcb_sym(so, "xcb_change_property", &ok);
    g_xcb.send_event = (xcb_void_cookie_t (*)(xcb_connection_t *, uint8_t, xcb_window_t, uint32_t, const char *))xcb_sym(so, "xcb_send_event", &ok);
    g_xcb.poll_for_event = (xcb_generic_event_t *(*)(xcb_connection_t *))xcb_sym(so, "xcb_poll_for_event", &ok);
    g_xcb.flush = (int (*)(xcb_connection_t *))xcb_sym(so, "xcb_flush", &ok);
    if (!ok) {
        (void)dlclose(so);
        g_xcb.so = NULL;
        g_xcb.failed = 1;
        pthread_mutex_unlock(&g_xcb_mu);
        return 0;
    }
    g_xcb.loaded = 1;
    pthread_mutex_unlock(&g_xcb_mu);
    return 1;
}

static long elapsed_ms(const struct timespec *start) {
    struct timespec now;
    (void)clock_gettime(CLOCK_MONOTONIC, &now);
    return (now.tv_sec - start->tv_sec) * 1000L + (now.tv_nsec - start->tv_nsec) / 1000000L;
}

static xcb_atom_t intern_atom_sync(xcb_connection_t *c, const char *name) {
    size_t n = strlen(name);
    xcb_intern_atom_cookie_t ck = g_xcb.intern_atom(c, 0u, (uint16_t)n, name);
    xcb_intern_atom_reply_t *rep = g_xcb.intern_atom_reply(c, ck, NULL);
    if (!rep) {
        return 0u;
    }
    xcb_atom_t atom = rep->atom;
    free(rep);
    return atom;
}

static xcb_window_t create_input_window(xcb_connection_t *c) {
    const void *setup = g_xcb.get_setup(c);
    if (!setup) {
        return 0u;
    }
    xcb_screen_iterator_t it = g_xcb.setup_roots_iterator(setup);
    if (!it.data || it.rem <= 0) {
        return 0u;
    }
    xcb_window_t win = g_xcb.generate_id(c);
    (void)g_xcb.create_window(
        c,
        XCB_COPY_FROM_PARENT,
        win,
        it.data->root,
        0,
        0,
        1u,
        1u,
        0u,
        XCB_WINDOW_CLASS_INPUT_ONLY,
        it.data->root_visual,
        0u,
        NULL
    );
    return win;
}

static int32_t wait_selection_notify(xcb_connection_t *c, xcb_window_t win, xcb_atom_t clip, xcb_atom_t target, xcb_atom_t prop) {
    (void)g_xcb.convert_selection(c, win, clip, target, prop, XCB_CURRENT_TIME);
    (void)g_xcb.flush(c);
    int fd = g_xcb.get_file_descriptor(c);
    struct timespec start;
    (void)clock_gettime(CLOCK_MONOTONIC, &start);
    for (;;) {
        xcb_generic_event_t *ev;
        while ((ev = g_xcb.poll_for_event(c)) != NULL) {
            uint8_t kind = (uint8_t)(ev->response_type & 0x7fu);
            if (kind == XCB_SELECTION_NOTIFY) {
                xcb_selection_notify_event_t *sn = (xcb_selection_notify_event_t *)ev;
                int32_t ok = (sn->property != 0u) ? 1 : 0;
                free(ev);
                return ok;
            }
            free(ev);
        }
        long el = elapsed_ms(&start);
        if (el >= 300L) {
            return 0;
        }
        struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
        int pr;
        do {
            pr = poll(&pfd, 1u, (int)(300L - el));
        } while (pr < 0 && errno == EINTR);
        if (pr <= 0) {
            return 0;
        }
    }
}

int32_t vein_platform_x11_clip_read(const char *display, uint8_t *out_buf, size_t out_cap) {
    if (!display || display[0] == '\0' || !out_buf || out_cap == 0 || out_cap > (size_t)INT_MAX) {
        return -1;
    }
    if (!load_xcb_api()) {
        return -1;
    }
    xcb_connection_t *c = g_xcb.connect(display, NULL);
    if (!c || g_xcb.connection_has_error(c)) {
        if (c) {
            g_xcb.disconnect(c);
        }
        return -1;
    }
    xcb_window_t win = create_input_window(c);
    xcb_atom_t clip = intern_atom_sync(c, "CLIPBOARD");
    xcb_atom_t utf8 = intern_atom_sync(c, "UTF8_STRING");
    xcb_atom_t prop = intern_atom_sync(c, "VEIN_CLIP");
    if (win == 0u || clip == 0u || utf8 == 0u || prop == 0u) {
        if (win != 0u) {
            (void)g_xcb.destroy_window(c, win);
        }
        g_xcb.disconnect(c);
        return -1;
    }

    int32_t got = wait_selection_notify(c, win, clip, utf8, prop);
    if (got == 0) {
        got = wait_selection_notify(c, win, clip, XCB_ATOM_STRING, prop);
    }
    int32_t result = 0;
    if (got == 1) {
        uint32_t long_len = (uint32_t)((out_cap + 3u) / 4u);
        xcb_get_property_cookie_t ck = g_xcb.get_property(c, 1u, win, prop, 0u, 0u, long_len);
        xcb_get_property_reply_t *rep = g_xcb.get_property_reply(c, ck, NULL);
        if (rep) {
            int n = g_xcb.get_property_value_length(rep);
            void *val = g_xcb.get_property_value(rep);
            if (n > 0 && val) {
                size_t copy_n = (size_t)n < out_cap ? (size_t)n : out_cap;
                memcpy(out_buf, val, copy_n);
                result = (int32_t)copy_n;
            }
            free(rep);
        }
    }
    (void)g_xcb.destroy_window(c, win);
    (void)g_xcb.flush(c);
    g_xcb.disconnect(c);
    return result;
}

static void send_selection_notify(xcb_connection_t *c, const xcb_selection_request_event_t *sr, xcb_atom_t prop) {
    xcb_selection_notify_event_t sn;
    memset(&sn, 0, sizeof(sn));
    sn.response_type = XCB_SELECTION_NOTIFY;
    sn.time = sr->time;
    sn.requestor = sr->requestor;
    sn.selection = sr->selection;
    sn.target = sr->target;
    sn.property = prop;
    (void)g_xcb.send_event(c, 0u, sr->requestor, XCB_EVENT_MASK_NONE, (const char *)&sn);
    (void)g_xcb.flush(c);
}

static void serve_clipboard_owner(const char *display, const uint8_t *data, size_t len, int sync_wfd, int32_t timeout_ms) {
    xcb_connection_t *c = g_xcb.connect(display, NULL);
    if (!c || g_xcb.connection_has_error(c)) {
        uint8_t fail = 0u;
        (void)write(sync_wfd, &fail, 1u);
        close(sync_wfd);
        if (c) {
            g_xcb.disconnect(c);
        }
        return;
    }
    xcb_window_t win = create_input_window(c);
    xcb_atom_t clip = intern_atom_sync(c, "CLIPBOARD");
    xcb_atom_t targets = intern_atom_sync(c, "TARGETS");
    xcb_atom_t utf8 = intern_atom_sync(c, "UTF8_STRING");
    if (win == 0u || clip == 0u || targets == 0u || utf8 == 0u) {
        uint8_t fail = 0u;
        (void)write(sync_wfd, &fail, 1u);
        close(sync_wfd);
        if (win != 0u) {
            (void)g_xcb.destroy_window(c, win);
        }
        g_xcb.disconnect(c);
        return;
    }
    (void)g_xcb.set_selection_owner(c, win, clip, XCB_CURRENT_TIME);
    (void)g_xcb.flush(c);
    uint8_t ok = 1u;
    (void)write(sync_wfd, &ok, 1u);
    close(sync_wfd);

    int fd = g_xcb.get_file_descriptor(c);
    struct timespec start;
    (void)clock_gettime(CLOCK_MONOTONIC, &start);
    xcb_atom_t target_list[3] = { targets, utf8, XCB_ATOM_STRING };
    int running = 1;
    while (running) {
        int wait_ms = -1;
        if (timeout_ms > 0) {
            long el = elapsed_ms(&start);
            if (el >= (long)timeout_ms) {
                break;
            }
            wait_ms = (int)((long)timeout_ms - el);
        }
        struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
        int pr;
        do {
            pr = poll(&pfd, 1u, wait_ms);
        } while (pr < 0 && errno == EINTR);
        if (pr <= 0 || (pfd.revents & (POLLHUP | POLLERR | POLLNVAL))) {
            break;
        }
        xcb_generic_event_t *ev;
        while ((ev = g_xcb.poll_for_event(c)) != NULL) {
            uint8_t kind = (uint8_t)(ev->response_type & 0x7fu);
            if (kind == XCB_SELECTION_CLEAR) {
                running = 0;
            } else if (kind == XCB_SELECTION_REQUEST) {
                xcb_selection_request_event_t *sr = (xcb_selection_request_event_t *)ev;
                xcb_atom_t out_prop = sr->property ? sr->property : sr->target;
                if (sr->target == targets) {
                    (void)g_xcb.change_property(c, XCB_PROP_MODE_REPLACE, sr->requestor, out_prop, XCB_ATOM_ATOM, 32u, 3u, target_list);
                    send_selection_notify(c, sr, out_prop);
                } else if (sr->target == utf8 || sr->target == XCB_ATOM_STRING) {
                    (void)g_xcb.change_property(c, XCB_PROP_MODE_REPLACE, sr->requestor, out_prop, sr->target, 8u, (uint32_t)len, data);
                    send_selection_notify(c, sr, out_prop);
                } else {
                    send_selection_notify(c, sr, 0u);
                }
            }
            free(ev);
        }
    }
    (void)g_xcb.destroy_window(c, win);
    (void)g_xcb.flush(c);
    g_xcb.disconnect(c);
}

int32_t vein_platform_x11_clip_write_timed(const char *display, const uint8_t *data, size_t len, int32_t timeout_ms) {
    if (!display || display[0] == '\0' || (len > 0 && !data) || len > XCB_MAX_CLIP_BYTES) {
        return -1;
    }
    if (!load_xcb_api()) {
        return -1;
    }
    int pfd[2];
    if (pipe(pfd) != 0) {
        return -1;
    }
    (void)fcntl(pfd[0], F_SETFD, FD_CLOEXEC);
    (void)fcntl(pfd[1], F_SETFD, FD_CLOEXEC);

    pid_t pid = fork();
    if (pid < 0) {
        close(pfd[0]);
        close(pfd[1]);
        return -1;
    }
    if (pid == 0) {
        close(pfd[0]);
        pid_t grand = fork();
        if (grand < 0) {
            uint8_t fail = 0u;
            (void)write(pfd[1], &fail, 1u);
            close(pfd[1]);
            _exit(1);
        }
        if (grand > 0) {
            close(pfd[1]);
            _exit(0);
        }
        serve_clipboard_owner(display, data, len, pfd[1], timeout_ms);
        _exit(0);
    }

    close(pfd[1]);
    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) {
            break;
        }
    }
    uint8_t ok = 0u;
    struct pollfd poll_in = { .fd = pfd[0], .events = POLLIN, .revents = 0 };
    int pr;
    do {
        pr = poll(&poll_in, 1u, 400);
    } while (pr < 0 && errno == EINTR);
    if (pr > 0) {
        ssize_t n;
        do {
            n = read(pfd[0], &ok, 1u);
        } while (n < 0 && errno == EINTR);
    }
    close(pfd[0]);
    return ok == 1u ? 0 : -1;
}

int32_t vein_platform_x11_clip_write(const char *display, const uint8_t *data, size_t len) {
    return vein_platform_x11_clip_write_timed(display, data, len, 0);
}
