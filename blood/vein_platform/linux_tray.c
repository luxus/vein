// Native Linux system tray via org.kde.StatusNotifierItem + com.canonical.dbusmenu
// using dlopen("libsystemd.so.0") sd-bus (zero compile-time dbus/systemd headers).
#include "linux_tray_internal.h"

#if defined(__linux__)

#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int load_sdbus(SdBusApi *api) {
    memset(api, 0, sizeof(*api));
    api->lib = dlopen("libsystemd.so.0", RTLD_LAZY | RTLD_LOCAL);
    if (!api->lib) {
        api->lib = dlopen("/run/current-system/sw/lib/libsystemd.so.0", RTLD_LAZY | RTLD_LOCAL);
    }
    if (!api->lib) {
        return -1;
    }
#define LOAD_SYM(field, sym) \
    do { \
        void *_p = dlsym(api->lib, sym); \
        if (!_p) { dlclose(api->lib); api->lib = NULL; return -1; } \
        memcpy(&(api->field), &_p, sizeof(_p)); \
    } while (0)

    LOAD_SYM(open_user, "sd_bus_open_user");
    LOAD_SYM(unref, "sd_bus_unref");
    LOAD_SYM(request_name, "sd_bus_request_name");
    LOAD_SYM(add_object, "sd_bus_add_object");
    LOAD_SYM(slot_unref, "sd_bus_slot_unref");
    LOAD_SYM(call_method, "sd_bus_call_method");
    LOAD_SYM(send, "sd_bus_send");
    LOAD_SYM(flush, "sd_bus_flush");
    LOAD_SYM(process, "sd_bus_process");
    LOAD_SYM(get_fd, "sd_bus_get_fd");
    LOAD_SYM(emit_signal, "sd_bus_emit_signal");
    LOAD_SYM(reply_method_return, "sd_bus_reply_method_return");
    LOAD_SYM(reply_method_errorf, "sd_bus_reply_method_errorf");
    LOAD_SYM(msg_new_method_return, "sd_bus_message_new_method_return");
    LOAD_SYM(msg_unref, "sd_bus_message_unref");
    LOAD_SYM(msg_is_method_call, "sd_bus_message_is_method_call");
    LOAD_SYM(msg_read_basic, "sd_bus_message_read_basic");
    LOAD_SYM(msg_append_basic, "sd_bus_message_append_basic");
    LOAD_SYM(msg_open_container, "sd_bus_message_open_container");
    LOAD_SYM(msg_close_container, "sd_bus_message_close_container");
    LOAD_SYM(msg_append_array, "sd_bus_message_append_array");
    LOAD_SYM(msg_enter_container, "sd_bus_message_enter_container");
    LOAD_SYM(msg_exit_container, "sd_bus_message_exit_container");
    LOAD_SYM(msg_skip, "sd_bus_message_skip");
    LOAD_SYM(error_free, "sd_bus_error_free");
#undef LOAD_SYM
    return 0;
}


static atomic_uint g_tray_counter = 0;

static int make_nb_pipe(int fds[2]) {
    if (pipe2(fds, O_NONBLOCK | O_CLOEXEC) != 0) return -1;
    return 0;
}


static void *tray_thread_main(void *arg) {
    LinuxTray *t = (LinuxTray *)arg;
    SdBusApi *api = &t->api;
    int bus_fd = api->get_fd(t->bus);

    while (!atomic_load(&t->stop)) {
        while (api->process(t->bus, NULL) > 0) {}
        api->flush(t->bus);

        struct pollfd pfds[2];
        pfds[0].fd = bus_fd;
        pfds[0].events = POLLIN;
        pfds[1].fd = t->ctrl_pipe[0];
        pfds[1].events = POLLIN;
        int rc = poll(pfds, 2, 250);
        if (rc < 0 && errno != EINTR) {
            break;
        }
        if (pfds[1].revents & POLLIN) {
            uint8_t drain[32];
            while (read(t->ctrl_pipe[0], drain, sizeof(drain)) > 0) {}
        }
        int do_emit = 0;
        uint32_t rev = 1;
        pthread_mutex_lock(&t->mu);
        if (t->dirty) {
            t->dirty = 0;
            rev = t->revision;
            do_emit = 1;
        }
        pthread_mutex_unlock(&t->mu);
        if (do_emit && !atomic_load(&t->stop)) {
            api->emit_signal(t->bus, "/StatusNotifierItem", "org.kde.StatusNotifierItem", "NewToolTip", "");
            api->emit_signal(t->bus, "/MenuBar", "com.canonical.dbusmenu", "LayoutUpdated", "ui", rev, (int32_t)0);
            api->flush(t->bus);
        }
    }
    return NULL;
}

int64_t vein_platform_linux_tray_start(const char *league, const char *tooltip) {
    LinuxTray *t = (LinuxTray *)calloc(1, sizeof(LinuxTray));
    if (!t) return 0;
    t->ctrl_pipe[0] = t->ctrl_pipe[1] = -1;
    t->action_pipe[0] = t->action_pipe[1] = -1;
    t->revision = 1;
    pthread_mutex_init(&t->mu, NULL);
    vein_tray_copy_str_safe(t->league, sizeof(t->league), league && league[0] ? league : "Standard");
    vein_tray_copy_str_safe(t->tooltip, sizeof(t->tooltip), tooltip && tooltip[0] ? tooltip : "Vein");
    vein_tray_render_argb32(t->icon32, 32u);
    vein_tray_render_argb32(t->icon64, 64u);

    if (load_sdbus(&t->api) != 0) goto fail;
    if (make_nb_pipe(t->ctrl_pipe) != 0) goto fail;
    if (make_nb_pipe(t->action_pipe) != 0) goto fail;
    if (t->api.open_user(&t->bus) < 0 || !t->bus) goto fail;

    unsigned int seq = atomic_fetch_add(&g_tray_counter, 1u) + 1u;
    snprintf(t->bus_name, sizeof(t->bus_name), "org.kde.StatusNotifierItem-%ld-%u", (long)getpid(), seq);

    if (t->api.add_object(t->bus, &t->sni_slot, "/StatusNotifierItem", vein_tray_sni_handler, t) < 0) goto fail;
    if (t->api.add_object(t->bus, &t->menu_slot, "/MenuBar", vein_tray_menu_handler, t) < 0) goto fail;
    if (t->api.request_name(t->bus, t->bus_name, 0) < 0) goto fail;

    sd_bus_error err = { 0, 0, 0 };
    sd_bus_message *reply = NULL;
    (void)t->api.call_method(
        t->bus,
        "org.kde.StatusNotifierWatcher",
        "/StatusNotifierWatcher",
        "org.kde.StatusNotifierWatcher",
        "RegisterStatusNotifierItem",
        &err,
        &reply,
        "s",
        t->bus_name
    );
    if (reply) t->api.msg_unref(reply);
    t->api.error_free(&err);
    t->api.flush(t->bus);

    if (pthread_create(&t->thread, NULL, tray_thread_main, t) != 0) goto fail;
    return (int64_t)(intptr_t)t;

fail:
    if (t->sni_slot) t->api.slot_unref(t->sni_slot);
    if (t->menu_slot) t->api.slot_unref(t->menu_slot);
    if (t->bus) t->api.unref(t->bus);
    if (t->api.lib) dlclose(t->api.lib);
    if (t->ctrl_pipe[0] >= 0) close(t->ctrl_pipe[0]);
    if (t->ctrl_pipe[1] >= 0) close(t->ctrl_pipe[1]);
    if (t->action_pipe[0] >= 0) close(t->action_pipe[0]);
    if (t->action_pipe[1] >= 0) close(t->action_pipe[1]);
    pthread_mutex_destroy(&t->mu);
    free(t);
    return 0;
}

int32_t vein_platform_linux_tray_fd(int64_t handle) {
    if (handle == 0) return -1;
    LinuxTray *t = (LinuxTray *)(intptr_t)handle;
    return t->action_pipe[0];
}

int32_t vein_platform_linux_tray_poll(int64_t handle) {
    if (handle == 0) return 0;
    LinuxTray *t = (LinuxTray *)(intptr_t)handle;
    uint8_t b = 0;
    ssize_t n;
    do {
        n = read(t->action_pipe[0], &b, 1);
    } while (n < 0 && errno == EINTR);
    return n == 1 ? (int32_t)b : 0;
}

void vein_platform_linux_tray_update(int64_t handle, const char *league, const char *tooltip) {
    if (handle == 0) return;
    LinuxTray *t = (LinuxTray *)(intptr_t)handle;
    pthread_mutex_lock(&t->mu);
    if (league && league[0]) vein_tray_copy_str_safe(t->league, sizeof(t->league), league);
    if (tooltip && tooltip[0]) vein_tray_copy_str_safe(t->tooltip, sizeof(t->tooltip), tooltip);
    t->revision++;
    t->dirty = 1;
    pthread_mutex_unlock(&t->mu);
    uint8_t wake = 1;
    ssize_t n;
    do {
        n = write(t->ctrl_pipe[1], &wake, 1);
    } while (n < 0 && errno == EINTR);
}

void vein_platform_linux_tray_close(int64_t handle) {
    if (handle == 0) return;
    LinuxTray *t = (LinuxTray *)(intptr_t)handle;
    atomic_store(&t->stop, 1);
    uint8_t wake = 1;
    ssize_t n;
    do {
        n = write(t->ctrl_pipe[1], &wake, 1);
    } while (n < 0 && errno == EINTR);
    pthread_join(t->thread, NULL);
    if (t->sni_slot) t->api.slot_unref(t->sni_slot);
    if (t->menu_slot) t->api.slot_unref(t->menu_slot);
    if (t->bus) t->api.unref(t->bus);
    if (t->api.lib) dlclose(t->api.lib);
    if (t->ctrl_pipe[0] >= 0) close(t->ctrl_pipe[0]);
    if (t->ctrl_pipe[1] >= 0) close(t->ctrl_pipe[1]);
    if (t->action_pipe[0] >= 0) close(t->action_pipe[0]);
    if (t->action_pipe[1] >= 0) close(t->action_pipe[1]);
    pthread_mutex_destroy(&t->mu);
    free(t);
}

int32_t vein_platform_linux_notify(const char *summary, const char *body, int32_t timeout_ms) {
    void *lib = dlopen("libsystemd.so.0", RTLD_LAZY | RTLD_LOCAL);
    if (!lib) {
        lib = dlopen("/run/current-system/sw/lib/libsystemd.so.0", RTLD_LAZY | RTLD_LOCAL);
    }
    if (!lib) return 0;

    int (*open_user)(sd_bus **ret) = NULL;
    sd_bus *(*unref)(sd_bus *bus) = NULL;
    int (*msg_new_method_call)(sd_bus *bus, sd_bus_message **m, const char *dest, const char *path,
                               const char *iface, const char *member) = NULL;
    int (*msg_append_basic)(sd_bus_message *m, char type, const void *p) = NULL;
    int (*msg_open_container)(sd_bus_message *m, char type, const char *contents) = NULL;
    int (*msg_close_container)(sd_bus_message *m) = NULL;
    int (*call)(sd_bus *bus, sd_bus_message *m, uint64_t usec, sd_bus_error *ret_error, sd_bus_message **reply) = NULL;
    sd_bus_message *(*msg_unref)(sd_bus_message *m) = NULL;
    void (*error_free)(sd_bus_error *e) = NULL;

#define LOAD_N(field, sym) \
    do { \
        void *_p = dlsym(lib, sym); \
        if (!_p) { dlclose(lib); return 0; } \
        memcpy(&(field), &_p, sizeof(_p)); \
    } while (0)

    LOAD_N(open_user, "sd_bus_open_user");
    LOAD_N(unref, "sd_bus_unref");
    LOAD_N(msg_new_method_call, "sd_bus_message_new_method_call");
    LOAD_N(msg_append_basic, "sd_bus_message_append_basic");
    LOAD_N(msg_open_container, "sd_bus_message_open_container");
    LOAD_N(msg_close_container, "sd_bus_message_close_container");
    LOAD_N(call, "sd_bus_call");
    LOAD_N(msg_unref, "sd_bus_message_unref");
    LOAD_N(error_free, "sd_bus_error_free");
#undef LOAD_N

    sd_bus *bus = NULL;
    sd_bus_message *msg = NULL;
    sd_bus_message *reply = NULL;
    sd_bus_error err = { 0, 0, 0 };
    int32_t ok = 0;

    if (open_user(&bus) < 0 || !bus) goto done;
    if (msg_new_method_call(
            bus,
            &msg,
            "org.freedesktop.Notifications",
            "/org/freedesktop/Notifications",
            "org.freedesktop.Notifications",
            "Notify") < 0 || !msg) {
        goto done;
    }

    const char *app_name = "Vein";
    uint32_t replaces_id = 0;
    const char *app_icon = "vein";
    const char *sum = (summary && summary[0]) ? summary : "Vein";
    const char *txt = body ? body : "";
    int32_t expire = timeout_ms > 0 ? timeout_ms : 2500;

    if (msg_append_basic(msg, 's', app_name) < 0) goto done;
    if (msg_append_basic(msg, 'u', &replaces_id) < 0) goto done;
    if (msg_append_basic(msg, 's', app_icon) < 0) goto done;
    if (msg_append_basic(msg, 's', sum) < 0) goto done;
    if (msg_append_basic(msg, 's', txt) < 0) goto done;
    if (msg_open_container(msg, 'a', "s") < 0) goto done;
    if (msg_close_container(msg) < 0) goto done;
    if (msg_open_container(msg, 'a', "{sv}") < 0) goto done;
    if (msg_close_container(msg) < 0) goto done;
    if (msg_append_basic(msg, 'i', &expire) < 0) goto done;

    int r = call(bus, msg, 1000000ULL, &err, &reply);
    if (r >= 0) {
        ok = 1;
    }

done:
    if (reply) msg_unref(reply);
    if (msg) msg_unref(msg);
    error_free(&err);
    if (bus) unref(bus);
    dlclose(lib);
    return ok;
}

#else

#include <stdint.h>

int64_t vein_platform_linux_tray_start(const char *league, const char *tooltip) {
    (void)league; (void)tooltip; return 0;
}
int32_t vein_platform_linux_tray_fd(int64_t handle) { (void)handle; return -1; }
int32_t vein_platform_linux_tray_poll(int64_t handle) { (void)handle; return 0; }
void vein_platform_linux_tray_update(int64_t handle, const char *league, const char *tooltip) {
    (void)handle; (void)league; (void)tooltip;
}
void vein_platform_linux_tray_close(int64_t handle) { (void)handle; }
int32_t vein_platform_linux_notify(const char *summary, const char *body, int32_t timeout_ms) {
    (void)summary; (void)body; (void)timeout_ms; return 0;
}

#endif
