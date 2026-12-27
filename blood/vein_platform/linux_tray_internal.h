#ifndef VEIN_PLATFORM_LINUX_TRAY_INTERNAL_H
#define VEIN_PLATFORM_LINUX_TRAY_INTERNAL_H

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#if defined(__linux__)

#include <pthread.h>
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>

typedef struct sd_bus sd_bus;
typedef struct sd_bus_slot sd_bus_slot;
typedef struct sd_bus_message sd_bus_message;
typedef struct sd_bus_error {
    const char *name;
    const char *message;
    int _need_free;
} sd_bus_error;
typedef int (*sd_bus_message_handler_t)(sd_bus_message *m, void *userdata, sd_bus_error *ret_error);

typedef struct SdBusApi {
    void *lib;
    int (*open_user)(sd_bus **ret);
    sd_bus *(*unref)(sd_bus *bus);
    int (*request_name)(sd_bus *bus, const char *name, uint64_t flags);
    int (*add_object)(sd_bus *bus, sd_bus_slot **slot, const char *path, sd_bus_message_handler_t cb, void *userdata);
    sd_bus_slot *(*slot_unref)(sd_bus_slot *slot);
    int (*call_method)(sd_bus *bus, const char *dest, const char *path, const char *iface, const char *member,
                       sd_bus_error *ret_error, sd_bus_message **reply, const char *types, ...);
    int (*send)(sd_bus *bus, sd_bus_message *m, uint64_t *cookie);
    int (*flush)(sd_bus *bus);
    int (*process)(sd_bus *bus, sd_bus_message **r);
    int (*get_fd)(sd_bus *bus);
    int (*emit_signal)(sd_bus *bus, const char *path, const char *iface, const char *member, const char *types, ...);
    int (*reply_method_return)(sd_bus_message *call, const char *types, ...);
    int (*reply_method_errorf)(sd_bus_message *call, const char *name, const char *format, ...);
    int (*msg_new_method_return)(sd_bus_message *call, sd_bus_message **m);
    sd_bus_message *(*msg_unref)(sd_bus_message *m);
    int (*msg_is_method_call)(sd_bus_message *m, const char *iface, const char *member);
    int (*msg_read_basic)(sd_bus_message *m, char type, void *p);
    int (*msg_append_basic)(sd_bus_message *m, char type, const void *p);
    int (*msg_open_container)(sd_bus_message *m, char type, const char *contents);
    int (*msg_close_container)(sd_bus_message *m);
    int (*msg_append_array)(sd_bus_message *m, char type, const void *ptr, size_t size);
    int (*msg_enter_container)(sd_bus_message *m, char type, const char *contents);
    int (*msg_exit_container)(sd_bus_message *m);
    int (*msg_skip)(sd_bus_message *m, const char *types);
    void (*error_free)(sd_bus_error *e);
} SdBusApi;

typedef struct LinuxTray {
    SdBusApi api;
    sd_bus *bus;
    sd_bus_slot *sni_slot;
    sd_bus_slot *menu_slot;
    int ctrl_pipe[2];
    int action_pipe[2];
    pthread_t thread;
    pthread_mutex_t mu;
    atomic_int stop;
    int dirty;
    uint32_t revision;
    char bus_name[128];
    char league[160];
    char tooltip[256];
    uint8_t icon32[32 * 32 * 4];
    uint8_t icon64[64 * 64 * 4];
} LinuxTray;

void vein_tray_render_argb32(uint8_t *out, uint32_t size);
void vein_tray_copy_str_safe(char *dst, size_t cap, const char *src);
void vein_tray_push_action(LinuxTray *t, uint8_t code);
int vein_tray_sni_handler(sd_bus_message *m, void *userdata, sd_bus_error *ret_error);
int vein_tray_menu_handler(sd_bus_message *m, void *userdata, sd_bus_error *ret_error);

#endif
#endif
