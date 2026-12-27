#include "linux_tray_internal.h"

#if defined(__linux__)

#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static double dist_to_seg(double px, double py, double ax, double ay, double bx, double by) {
    double vx = bx - ax;
    double vy = by - ay;
    double wx = px - ax;
    double wy = py - ay;
    double len2 = vx * vx + vy * vy;
    double t = len2 > 0.0 ? (wx * vx + wy * vy) / len2 : 0.0;
    if (t < 0.0) t = 0.0;
    if (t > 1.0) t = 1.0;
    double dx = px - (ax + t * vx);
    double dy = py - (ay + t * vy);
    return sqrt(dx * dx + dy * dy);
}

static uint8_t clamp_u8(double v) {
    if (v <= 0.0) return 0;
    if (v >= 255.0) return 255;
    return (uint8_t)(v + 0.5);
}

void vein_tray_render_argb32(uint8_t *out, uint32_t size) {
    double s = (double)size;
    double half = s * 0.5;
    double rad = s * 0.22;
    double inner_h = half - s * 0.05;
    double ax = s * 0.24, ay = s * 0.25;
    double mx = s * 0.50, my = s * 0.77;
    double bx = s * 0.76, by = s * 0.25;
    for (uint32_t y = 0; y < size; y++) {
        for (uint32_t x = 0; x < size; x++) {
            double px = (double)x + 0.5;
            double py = (double)y + 0.5;
            double qx = fabs(px - half) - (inner_h - rad);
            double qy = fabs(py - half) - (inner_h - rad);
            double ox = qx > 0.0 ? qx : 0.0;
            double oy = qy > 0.0 ? qy : 0.0;
            double inside_max = qx > qy ? qx : qy;
            double box_d = sqrt(ox * ox + oy * oy) + (inside_max < 0.0 ? inside_max : 0.0) - rad;
            double alpha = 0.5 - box_d;
            if (alpha < 0.0) alpha = 0.0;
            if (alpha > 1.0) alpha = 1.0;

            double r = 18.0, g = 11.0, b = 14.0;
            if (box_d > -s * 0.075) {
                double edge_t = (box_d + s * 0.075) / (s * 0.075);
                if (edge_t < 0.0) edge_t = 0.0;
                if (edge_t > 1.0) edge_t = 1.0;
                r = r * (1.0 - edge_t) + 110.0 * edge_t;
                g = g * (1.0 - edge_t) + 20.0 * edge_t;
                b = b * (1.0 - edge_t) + 32.0 * edge_t;
            }
            double d1 = dist_to_seg(px, py, ax, ay, mx, my);
            double d2 = dist_to_seg(px, py, bx, by, mx, my);
            double d = d1 < d2 ? d1 : d2;
            double norm = d / s;

            double aura = exp(-(norm * norm) / (0.115 * 0.115));
            double body = 1.0 - (norm - 0.050) / 0.030;
            if (body < 0.0) body = 0.0;
            if (body > 1.0) body = 1.0;
            double core = 1.0 - (norm - 0.014) / 0.024;
            if (core < 0.0) core = 0.0;
            if (core > 1.0) core = 1.0;

            r = r + 140.0 * aura * 0.55;
            g = g + 16.0 * aura * 0.35;
            b = b + 28.0 * aura * 0.40;
            r = r * (1.0 - body) + 229.0 * body;
            g = g * (1.0 - body) + 35.0 * body;
            b = b * (1.0 - body) + 56.0 * body;
            r = r * (1.0 - core) + 255.0 * core;
            g = g * (1.0 - core) + 122.0 * core;
            b = b * (1.0 - core) + 134.0 * core;

            size_t idx = ((size_t)y * (size_t)size + (size_t)x) * 4u;
            out[idx + 0] = clamp_u8(alpha * 255.0);
            out[idx + 1] = clamp_u8(r);
            out[idx + 2] = clamp_u8(g);
            out[idx + 3] = clamp_u8(b);
        }
    }
}

enum {
    TRAY_ACT_ACTIVATE = 1,
    TRAY_ACT_PRICE_CHECK = 2,
    TRAY_ACT_ITEM_SEARCH = 3,
    TRAY_ACT_TOGGLE = 4,
    TRAY_ACT_SETTINGS = 5,
    TRAY_ACT_QUIT = 6,
};

static const char *SNI_XML =
    "<!DOCTYPE node PUBLIC \"-//freedesktop//DTD D-BUS Object Introspection 1.0//EN\"\n"
    " \"http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd\">\n"
    "<node>\n"
    "  <interface name=\"org.kde.StatusNotifierItem\">\n"
    "    <property name=\"Category\" type=\"s\" access=\"read\"/>\n"
    "    <property name=\"Id\" type=\"s\" access=\"read\"/>\n"
    "    <property name=\"Title\" type=\"s\" access=\"read\"/>\n"
    "    <property name=\"Status\" type=\"s\" access=\"read\"/>\n"
    "    <property name=\"WindowId\" type=\"u\" access=\"read\"/>\n"
    "    <property name=\"ItemIsMenu\" type=\"b\" access=\"read\"/>\n"
    "    <property name=\"Menu\" type=\"o\" access=\"read\"/>\n"
    "    <property name=\"IconName\" type=\"s\" access=\"read\"/>\n"
    "    <property name=\"IconThemePath\" type=\"s\" access=\"read\"/>\n"
    "    <property name=\"OverlayIconName\" type=\"s\" access=\"read\"/>\n"
    "    <property name=\"AttentionIconName\" type=\"s\" access=\"read\"/>\n"
    "    <property name=\"IconPixmap\" type=\"a(iiay)\" access=\"read\"/>\n"
    "    <property name=\"ToolTip\" type=\"(sa(iiay)ss)\" access=\"read\"/>\n"
    "    <method name=\"Activate\"><arg name=\"x\" type=\"i\" direction=\"in\"/><arg name=\"y\" type=\"i\" direction=\"in\"/></method>\n"
    "    <method name=\"SecondaryActivate\"><arg name=\"x\" type=\"i\" direction=\"in\"/><arg name=\"y\" type=\"i\" direction=\"in\"/></method>\n"
    "    <method name=\"ContextMenu\"><arg name=\"x\" type=\"i\" direction=\"in\"/><arg name=\"y\" type=\"i\" direction=\"in\"/></method>\n"
    "    <method name=\"Scroll\"><arg name=\"delta\" type=\"i\" direction=\"in\"/><arg name=\"orientation\" type=\"s\" direction=\"in\"/></method>\n"
    "    <signal name=\"NewTitle\"/>\n"
    "    <signal name=\"NewIcon\"/>\n"
    "    <signal name=\"NewToolTip\"/>\n"
    "    <signal name=\"NewStatus\"><arg name=\"status\" type=\"s\"/></signal>\n"
    "  </interface>\n"
    "</node>\n";

static const char *MENU_XML =
    "<!DOCTYPE node PUBLIC \"-//freedesktop//DTD D-BUS Object Introspection 1.0//EN\"\n"
    " \"http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd\">\n"
    "<node>\n"
    "  <interface name=\"com.canonical.dbusmenu\">\n"
    "    <property name=\"Version\" type=\"u\" access=\"read\"/>\n"
    "    <property name=\"TextDirection\" type=\"s\" access=\"read\"/>\n"
    "    <property name=\"Status\" type=\"s\" access=\"read\"/>\n"
    "    <property name=\"IconThemePath\" type=\"as\" access=\"read\"/>\n"
    "    <method name=\"GetLayout\">\n"
    "      <arg name=\"parentId\" type=\"i\" direction=\"in\"/>\n"
    "      <arg name=\"recursionDepth\" type=\"i\" direction=\"in\"/>\n"
    "      <arg name=\"propertyNames\" type=\"as\" direction=\"in\"/>\n"
    "      <arg name=\"revision\" type=\"u\" direction=\"out\"/>\n"
    "      <arg name=\"layout\" type=\"(ia{sv}av)\" direction=\"out\"/>\n"
    "    </method>\n"
    "    <method name=\"GetGroupProperties\">\n"
    "      <arg name=\"ids\" type=\"ai\" direction=\"in\"/>\n"
    "      <arg name=\"propertyNames\" type=\"as\" direction=\"in\"/>\n"
    "      <arg name=\"properties\" type=\"a(ia{sv})\" direction=\"out\"/>\n"
    "    </method>\n"
    "    <method name=\"AboutToShow\">\n"
    "      <arg name=\"id\" type=\"i\" direction=\"in\"/>\n"
    "      <arg name=\"needUpdate\" type=\"b\" direction=\"out\"/>\n"
    "    </method>\n"
    "    <method name=\"Event\">\n"
    "      <arg name=\"id\" type=\"i\" direction=\"in\"/>\n"
    "      <arg name=\"eventId\" type=\"s\" direction=\"in\"/>\n"
    "      <arg name=\"data\" type=\"v\" direction=\"in\"/>\n"
    "      <arg name=\"timestamp\" type=\"u\" direction=\"in\"/>\n"
    "    </method>\n"
    "    <method name=\"EventGroup\">\n"
    "      <arg name=\"events\" type=\"a(isvu)\" direction=\"in\"/>\n"
    "      <arg name=\"idErrors\" type=\"ai\" direction=\"out\"/>\n"
    "    </method>\n"
    "    <signal name=\"LayoutUpdated\">\n"
    "      <arg name=\"revision\" type=\"u\"/>\n"
    "      <arg name=\"parent\" type=\"i\"/>\n"
    "    </signal>\n"
    "  </interface>\n"
    "</node>\n";


void vein_tray_copy_str_safe(char *dst, size_t cap, const char *src) {
    if (cap == 0) return;
    if (!src) { dst[0] = '\0'; return; }
    snprintf(dst, cap, "%s", src);
}

void vein_tray_push_action(LinuxTray *t, uint8_t code) {
    ssize_t n;
    do {
        n = write(t->action_pipe[1], &code, 1);
    } while (n < 0 && errno == EINTR);
}


static int append_dict_str(SdBusApi *api, sd_bus_message *m, const char *k, const char *v) {
    int r = api->msg_open_container(m, 'e', "sv");
    if (r < 0) return r;
    r = api->msg_append_basic(m, 's', k);
    if (r < 0) return r;
    r = api->msg_open_container(m, 'v', "s");
    if (r < 0) return r;
    r = api->msg_append_basic(m, 's', v ? v : "");
    if (r < 0) return r;
    r = api->msg_close_container(m);
    if (r < 0) return r;
    return api->msg_close_container(m);
}

static int append_dict_u32(SdBusApi *api, sd_bus_message *m, const char *k, uint32_t v) {
    int r = api->msg_open_container(m, 'e', "sv");
    if (r < 0) return r;
    r = api->msg_append_basic(m, 's', k);
    if (r < 0) return r;
    r = api->msg_open_container(m, 'v', "u");
    if (r < 0) return r;
    r = api->msg_append_basic(m, 'u', &v);
    if (r < 0) return r;
    r = api->msg_close_container(m);
    if (r < 0) return r;
    return api->msg_close_container(m);
}

static int append_dict_bool(SdBusApi *api, sd_bus_message *m, const char *k, int v) {
    int r = api->msg_open_container(m, 'e', "sv");
    if (r < 0) return r;
    r = api->msg_append_basic(m, 's', k);
    if (r < 0) return r;
    r = api->msg_open_container(m, 'v', "b");
    if (r < 0) return r;
    r = api->msg_append_basic(m, 'b', &v);
    if (r < 0) return r;
    r = api->msg_close_container(m);
    if (r < 0) return r;
    return api->msg_close_container(m);
}

static int append_dict_empty_as(SdBusApi *api, sd_bus_message *m, const char *k) {
    int r = api->msg_open_container(m, 'e', "sv");
    if (r < 0) return r;
    r = api->msg_append_basic(m, 's', k);
    if (r < 0) return r;
    r = api->msg_open_container(m, 'v', "as");
    if (r < 0) return r;
    r = api->msg_open_container(m, 'a', "s");
    if (r < 0) return r;
    r = api->msg_close_container(m);
    if (r < 0) return r;
    r = api->msg_close_container(m);
    if (r < 0) return r;
    return api->msg_close_container(m);
}

static int append_icon_pixmap_value(LinuxTray *t, sd_bus_message *m) {
    SdBusApi *api = &t->api;
    int r = api->msg_open_container(m, 'a', "(iiay)");
    if (r < 0) return r;

    int32_t sizes[2] = { 32, 64 };
    const uint8_t *bufs[2] = { t->icon32, t->icon64 };
    size_t lens[2] = { sizeof(t->icon32), sizeof(t->icon64) };
    for (int i = 0; i < 2; i++) {
        r = api->msg_open_container(m, 'r', "iiay");
        if (r < 0) return r;
        r = api->msg_append_basic(m, 'i', &sizes[i]);
        if (r < 0) return r;
        r = api->msg_append_basic(m, 'i', &sizes[i]);
        if (r < 0) return r;
        r = api->msg_append_array(m, 'y', bufs[i], lens[i]);
        if (r < 0) return r;
        r = api->msg_close_container(m);
        if (r < 0) return r;
    }
    return api->msg_close_container(m);
}

static int append_tooltip_value(LinuxTray *t, sd_bus_message *m) {
    SdBusApi *api = &t->api;
    char tip[256];
    pthread_mutex_lock(&t->mu);
    vein_tray_copy_str_safe(tip, sizeof(tip), t->tooltip);
    pthread_mutex_unlock(&t->mu);

    int r = api->msg_open_container(m, 'r', "sa(iiay)ss");
    if (r < 0) return r;
    r = api->msg_append_basic(m, 's', "");
    if (r < 0) return r;
    r = api->msg_open_container(m, 'a', "(iiay)");
    if (r < 0) return r;
    r = api->msg_close_container(m);
    if (r < 0) return r;
    r = api->msg_append_basic(m, 's', "vein");
    if (r < 0) return r;
    r = api->msg_append_basic(m, 's', tip);
    if (r < 0) return r;
    return api->msg_close_container(m);
}

static int append_sni_prop(LinuxTray *t, sd_bus_message *m, const char *prop, int in_dict) {
    SdBusApi *api = &t->api;
    if (in_dict) {
        int r = api->msg_open_container(m, 'e', "sv");
        if (r < 0) return r;
        r = api->msg_append_basic(m, 's', prop);
        if (r < 0) return r;
    }
    int r = 0;
    if (strcmp(prop, "Category") == 0) {
        r = api->msg_open_container(m, 'v', "s");
        if (r >= 0) r = api->msg_append_basic(m, 's', "ApplicationStatus");
        if (r >= 0) r = api->msg_close_container(m);
    } else if (strcmp(prop, "Id") == 0) {
        r = api->msg_open_container(m, 'v', "s");
        if (r >= 0) r = api->msg_append_basic(m, 's', "dev.vein");
        if (r >= 0) r = api->msg_close_container(m);
    } else if (strcmp(prop, "Title") == 0) {
        r = api->msg_open_container(m, 'v', "s");
        if (r >= 0) r = api->msg_append_basic(m, 's', "Vein");
        if (r >= 0) r = api->msg_close_container(m);
    } else if (strcmp(prop, "Status") == 0) {
        r = api->msg_open_container(m, 'v', "s");
        if (r >= 0) r = api->msg_append_basic(m, 's', "Active");
        if (r >= 0) r = api->msg_close_container(m);
    } else if (strcmp(prop, "WindowId") == 0) {
        uint32_t zero = 0;
        r = api->msg_open_container(m, 'v', "u");
        if (r >= 0) r = api->msg_append_basic(m, 'u', &zero);
        if (r >= 0) r = api->msg_close_container(m);
    } else if (strcmp(prop, "ItemIsMenu") == 0) {
        int f = 0;
        r = api->msg_open_container(m, 'v', "b");
        if (r >= 0) r = api->msg_append_basic(m, 'b', &f);
        if (r >= 0) r = api->msg_close_container(m);
    } else if (strcmp(prop, "Menu") == 0) {
        r = api->msg_open_container(m, 'v', "o");
        if (r >= 0) r = api->msg_append_basic(m, 'o', "/MenuBar");
        if (r >= 0) r = api->msg_close_container(m);
    } else if (strcmp(prop, "IconName") == 0 || strcmp(prop, "IconThemePath") == 0 ||
               strcmp(prop, "OverlayIconName") == 0 || strcmp(prop, "AttentionIconName") == 0) {
        r = api->msg_open_container(m, 'v', "s");
        if (r >= 0) r = api->msg_append_basic(m, 's', "");
        if (r >= 0) r = api->msg_close_container(m);
    } else if (strcmp(prop, "IconPixmap") == 0) {
        r = api->msg_open_container(m, 'v', "a(iiay)");
        if (r >= 0) r = append_icon_pixmap_value(t, m);
        if (r >= 0) r = api->msg_close_container(m);
    } else if (strcmp(prop, "ToolTip") == 0) {
        r = api->msg_open_container(m, 'v', "(sa(iiay)ss)");
        if (r >= 0) r = append_tooltip_value(t, m);
        if (r >= 0) r = api->msg_close_container(m);
    } else {
        return -ENOENT;
    }
    if (r < 0) return r;
    if (in_dict) {
        return api->msg_close_container(m);
    }
    return 0;
}

int vein_tray_sni_handler(sd_bus_message *m, void *userdata, sd_bus_error *ret_error) {
    (void)ret_error;
    LinuxTray *t = (LinuxTray *)userdata;
    SdBusApi *api = &t->api;

    if (api->msg_is_method_call(m, "org.freedesktop.DBus.Introspectable", "Introspect")) {
        return api->reply_method_return(m, "s", SNI_XML) >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "org.kde.StatusNotifierItem", "Activate")) {
        vein_tray_push_action(t, TRAY_ACT_ACTIVATE);
        return api->reply_method_return(m, "") >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "org.kde.StatusNotifierItem", "SecondaryActivate")) {
        vein_tray_push_action(t, TRAY_ACT_TOGGLE);
        return api->reply_method_return(m, "") >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "org.kde.StatusNotifierItem", "ContextMenu") ||
        api->msg_is_method_call(m, "org.kde.StatusNotifierItem", "Scroll")) {
        return api->reply_method_return(m, "") >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "org.freedesktop.DBus.Properties", "Get")) {
        const char *iface = NULL, *prop = NULL;
        if (api->msg_read_basic(m, 's', &iface) < 0 || api->msg_read_basic(m, 's', &prop) < 0) {
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.InvalidArgs", "bad args");
        }
        if (strcmp(iface, "org.kde.StatusNotifierItem") != 0) {
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.UnknownInterface", "unknown iface");
        }
        sd_bus_message *reply = NULL;
        if (api->msg_new_method_return(m, &reply) < 0) return -1;
        int r = append_sni_prop(t, reply, prop, 0);
        if (r < 0) {
            api->msg_unref(reply);
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.UnknownProperty", "unknown prop");
        }
        r = api->send(t->bus, reply, NULL);
        api->msg_unref(reply);
        return r >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "org.freedesktop.DBus.Properties", "GetAll")) {
        const char *iface = NULL;
        if (api->msg_read_basic(m, 's', &iface) < 0) {
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.InvalidArgs", "bad args");
        }
        if (strcmp(iface, "org.kde.StatusNotifierItem") != 0) {
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.UnknownInterface", "unknown iface");
        }
        static const char *const props[] = {
            "Category", "Id", "Title", "Status", "WindowId", "ItemIsMenu", "Menu",
            "IconName", "IconThemePath", "OverlayIconName", "AttentionIconName",
            "IconPixmap", "ToolTip",
        };
        sd_bus_message *reply = NULL;
        if (api->msg_new_method_return(m, &reply) < 0) return -1;
        int r = api->msg_open_container(reply, 'a', "{sv}");
        for (size_t i = 0; r >= 0 && i < sizeof(props) / sizeof(props[0]); i++) {
            r = append_sni_prop(t, reply, props[i], 1);
        }
        if (r >= 0) r = api->msg_close_container(reply);
        if (r >= 0) r = api->send(t->bus, reply, NULL);
        api->msg_unref(reply);
        return r >= 0 ? 1 : -1;
    }
    return 0;
}

static int append_menu_props_dict(LinuxTray *t, sd_bus_message *m, int32_t id, const char *league) {
    SdBusApi *api = &t->api;
    int r = api->msg_open_container(m, 'a', "{sv}");
    if (r < 0) return r;
    if (id == 0) {
        r = append_dict_str(api, m, "children-display", "submenu");
    } else if (id == 1) {
        r = append_dict_str(api, m, "label", "Price Check");
        if (r >= 0) r = append_dict_bool(api, m, "enabled", 1);
    } else if (id == 2) {
        r = append_dict_str(api, m, "label", "Economy Search");
        if (r >= 0) r = append_dict_bool(api, m, "enabled", 1);
    } else if (id == 3) {
        r = append_dict_str(api, m, "label", "Toggle Overlay");
        if (r >= 0) r = append_dict_bool(api, m, "enabled", 1);
    } else if (id == 4 || id == 7) {
        r = append_dict_str(api, m, "type", "separator");
    } else if (id == 5) {
        char lbl[192];
        snprintf(lbl, sizeof(lbl), "League: %s", league);
        r = append_dict_str(api, m, "label", lbl);
        if (r >= 0) r = append_dict_bool(api, m, "enabled", 0);
    } else if (id == 6) {
        r = append_dict_str(api, m, "label", "Settings…");
        if (r >= 0) r = append_dict_bool(api, m, "enabled", 1);
    } else if (id == 8) {
        r = append_dict_str(api, m, "label", "Quit Vein");
        if (r >= 0) r = append_dict_bool(api, m, "enabled", 1);
    }
    if (r < 0) return r;
    return api->msg_close_container(m);
}

static int append_menu_node(LinuxTray *t, sd_bus_message *m, int32_t id, const char *league, int with_children) {
    SdBusApi *api = &t->api;
    int r = api->msg_open_container(m, 'r', "ia{sv}av");
    if (r < 0) return r;
    r = api->msg_append_basic(m, 'i', &id);
    if (r < 0) return r;
    r = append_menu_props_dict(t, m, id, league);
    if (r < 0) return r;
    r = api->msg_open_container(m, 'a', "v");
    if (r < 0) return r;
    if (with_children && id == 0) {
        for (int32_t cid = 1; cid <= 8; cid++) {
            r = api->msg_open_container(m, 'v', "(ia{sv}av)");
            if (r >= 0) r = append_menu_node(t, m, cid, league, 0);
            if (r >= 0) r = api->msg_close_container(m);
            if (r < 0) return r;
        }
    }
    r = api->msg_close_container(m);
    if (r < 0) return r;
    return api->msg_close_container(m);
}

static void dispatch_menu_click(LinuxTray *t, int32_t id) {
    switch (id) {
        case 1: vein_tray_push_action(t, TRAY_ACT_PRICE_CHECK); break;
        case 2: vein_tray_push_action(t, TRAY_ACT_ITEM_SEARCH); break;
        case 3: vein_tray_push_action(t, TRAY_ACT_TOGGLE); break;
        case 6: vein_tray_push_action(t, TRAY_ACT_SETTINGS); break;
        case 8: vein_tray_push_action(t, TRAY_ACT_QUIT); break;
        default: break;
    }
}

int vein_tray_menu_handler(sd_bus_message *m, void *userdata, sd_bus_error *ret_error) {
    (void)ret_error;
    LinuxTray *t = (LinuxTray *)userdata;
    SdBusApi *api = &t->api;

    if (api->msg_is_method_call(m, "org.freedesktop.DBus.Introspectable", "Introspect")) {
        return api->reply_method_return(m, "s", MENU_XML) >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "org.freedesktop.DBus.Properties", "Get")) {
        const char *iface = NULL, *prop = NULL;
        if (api->msg_read_basic(m, 's', &iface) < 0 || api->msg_read_basic(m, 's', &prop) < 0) {
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.InvalidArgs", "bad args");
        }
        if (strcmp(iface, "com.canonical.dbusmenu") != 0) {
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.UnknownInterface", "unknown iface");
        }
        sd_bus_message *reply = NULL;
        if (api->msg_new_method_return(m, &reply) < 0) return -1;
        int r = -ENOENT;
        if (strcmp(prop, "Version") == 0) {
            uint32_t ver = 3;
            r = api->msg_open_container(reply, 'v', "u");
            if (r >= 0) r = api->msg_append_basic(reply, 'u', &ver);
            if (r >= 0) r = api->msg_close_container(reply);
        } else if (strcmp(prop, "TextDirection") == 0) {
            r = api->msg_open_container(reply, 'v', "s");
            if (r >= 0) r = api->msg_append_basic(reply, 's', "ltr");
            if (r >= 0) r = api->msg_close_container(reply);
        } else if (strcmp(prop, "Status") == 0) {
            r = api->msg_open_container(reply, 'v', "s");
            if (r >= 0) r = api->msg_append_basic(reply, 's', "normal");
            if (r >= 0) r = api->msg_close_container(reply);
        } else if (strcmp(prop, "IconThemePath") == 0) {
            r = api->msg_open_container(reply, 'v', "as");
            if (r >= 0) r = api->msg_open_container(reply, 'a', "s");
            if (r >= 0) r = api->msg_close_container(reply);
            if (r >= 0) r = api->msg_close_container(reply);
        }
        if (r < 0) {
            api->msg_unref(reply);
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.UnknownProperty", "unknown prop");
        }
        r = api->send(t->bus, reply, NULL);
        api->msg_unref(reply);
        return r >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "org.freedesktop.DBus.Properties", "GetAll")) {
        const char *iface = NULL;
        if (api->msg_read_basic(m, 's', &iface) < 0) {
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.InvalidArgs", "bad args");
        }
        if (strcmp(iface, "com.canonical.dbusmenu") != 0) {
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.UnknownInterface", "unknown iface");
        }
        sd_bus_message *reply = NULL;
        if (api->msg_new_method_return(m, &reply) < 0) return -1;
        int r = api->msg_open_container(reply, 'a', "{sv}");
        if (r >= 0) r = append_dict_u32(api, reply, "Version", 3u);
        if (r >= 0) r = append_dict_str(api, reply, "TextDirection", "ltr");
        if (r >= 0) r = append_dict_str(api, reply, "Status", "normal");
        if (r >= 0) r = append_dict_empty_as(api, reply, "IconThemePath");
        if (r >= 0) r = api->msg_close_container(reply);
        if (r >= 0) r = api->send(t->bus, reply, NULL);
        api->msg_unref(reply);
        return r >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "com.canonical.dbusmenu", "GetLayout")) {
        int32_t parent_id = 0, depth = -1;
        if (api->msg_read_basic(m, 'i', &parent_id) < 0 || api->msg_read_basic(m, 'i', &depth) < 0) {
            return api->reply_method_errorf(m, "org.freedesktop.DBus.Error.InvalidArgs", "bad args");
        }
        char league[160];
        uint32_t rev = 1;
        pthread_mutex_lock(&t->mu);
        vein_tray_copy_str_safe(league, sizeof(league), t->league);
        rev = t->revision;
        pthread_mutex_unlock(&t->mu);

        sd_bus_message *reply = NULL;
        if (api->msg_new_method_return(m, &reply) < 0) return -1;
        int r = api->msg_append_basic(reply, 'u', &rev);
        if (r >= 0) r = append_menu_node(t, reply, parent_id, league, parent_id == 0 && depth != 0);
        if (r >= 0) r = api->send(t->bus, reply, NULL);
        api->msg_unref(reply);
        return r >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "com.canonical.dbusmenu", "GetGroupProperties")) {
        char league[160];
        pthread_mutex_lock(&t->mu);
        vein_tray_copy_str_safe(league, sizeof(league), t->league);
        pthread_mutex_unlock(&t->mu);

        sd_bus_message *reply = NULL;
        if (api->msg_new_method_return(m, &reply) < 0) return -1;
        int r = api->msg_open_container(reply, 'a', "(ia{sv})");
        if (api->msg_enter_container(m, 'a', "i") > 0) {
            int32_t id = 0;
            while (r >= 0 && api->msg_read_basic(m, 'i', &id) > 0) {
                r = api->msg_open_container(reply, 'r', "ia{sv}");
                if (r >= 0) r = api->msg_append_basic(reply, 'i', &id);
                if (r >= 0) r = append_menu_props_dict(t, reply, id, league);
                if (r >= 0) r = api->msg_close_container(reply);
            }
            api->msg_exit_container(m);
        }
        if (r >= 0) r = api->msg_close_container(reply);
        if (r >= 0) r = api->send(t->bus, reply, NULL);
        api->msg_unref(reply);
        return r >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "com.canonical.dbusmenu", "AboutToShow")) {
        int need = 0;
        return api->reply_method_return(m, "b", need) >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "com.canonical.dbusmenu", "Event")) {
        int32_t id = 0;
        const char *ev = NULL;
        if (api->msg_read_basic(m, 'i', &id) >= 0 && api->msg_read_basic(m, 's', &ev) >= 0) {
            if (ev && strcmp(ev, "clicked") == 0) {
                dispatch_menu_click(t, id);
            }
        }
        return api->reply_method_return(m, "") >= 0 ? 1 : -1;
    }
    if (api->msg_is_method_call(m, "com.canonical.dbusmenu", "EventGroup")) {
        if (api->msg_enter_container(m, 'a', "(isvu)") > 0) {
            while (api->msg_enter_container(m, 'r', "isvu") > 0) {
                int32_t id = 0;
                const char *ev = NULL;
                if (api->msg_read_basic(m, 'i', &id) >= 0 && api->msg_read_basic(m, 's', &ev) >= 0) {
                    if (ev && strcmp(ev, "clicked") == 0) {
                        dispatch_menu_click(t, id);
                    }
                    api->msg_skip(m, "vu");
                }
                api->msg_exit_container(m);
            }
            api->msg_exit_container(m);
        }
        sd_bus_message *reply = NULL;
        if (api->msg_new_method_return(m, &reply) < 0) return -1;
        int r = api->msg_open_container(reply, 'a', "i");
        if (r >= 0) r = api->msg_close_container(reply);
        if (r >= 0) r = api->send(t->bus, reply, NULL);
        api->msg_unref(reply);
        return r >= 0 ? 1 : -1;
    }
    return 0;
}


#endif
