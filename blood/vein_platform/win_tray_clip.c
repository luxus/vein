#ifdef _WIN32

#include "win_native_internal.h"
#include <shellapi.h>
#include <tlhelp32.h>
#include <limits.h>
#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>


// ---------------------------------------------------------------------------
// Win32 System Tray (Shell_NotifyIconW on a dedicated message-only thread)
// ---------------------------------------------------------------------------

#define TRAY_MSG_CALLBACK (WM_APP + 1)
#define TRAY_MSG_UPDATE   (WM_APP + 2)
#define TRAY_MSG_NOTIFY   (WM_APP + 3)
#define TRAY_CMD_PRICE    1001
#define TRAY_CMD_SEARCH   1002
#define TRAY_CMD_TOGGLE   1003
#define TRAY_CMD_SETTINGS 1004
#define TRAY_CMD_QUIT     1005

typedef struct WinTray {
    HANDLE thread;
    HANDLE ready_ev;
    HWND hwnd;
    HICON icon;
    CRITICAL_SECTION cs;
    char league[160];
    char tooltip[256];
    char notify_title[64];
    char notify_body[256];
    uint8_t queue[32];
    size_t head;
    size_t tail;
    int started;
    NOTIFYICONDATAW nid;
} WinTray;

static void win_tray_push(WinTray *t, uint8_t code) {
    EnterCriticalSection(&t->cs);
    size_t next = (t->tail + 1u) % 32u;
    if (next != t->head) {
        t->queue[t->tail] = code;
        t->tail = next;
    }
    LeaveCriticalSection(&t->cs);
}

static double vein_dist_to_seg(double px, double py, double ax, double ay, double bx, double by) {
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

static uint32_t vein_clamp_u32(double v) {
    if (v <= 0.0) return 0;
    if (v >= 255.0) return 255;
    return (uint32_t)(v + 0.5);
}

static HICON win_tray_create_icon(void) {
    const int size = 32;
    BITMAPV5HEADER bi;
    memset(&bi, 0, sizeof(bi));
    bi.bV5Size = sizeof(bi);
    bi.bV5Width = size;
    bi.bV5Height = -size;
    bi.bV5Planes = 1;
    bi.bV5BitCount = 32;
    bi.bV5Compression = BI_BITFIELDS;
    bi.bV5RedMask   = 0x00FF0000;
    bi.bV5GreenMask = 0x0000FF00;
    bi.bV5BlueMask  = 0x000000FF;
    bi.bV5AlphaMask = 0xFF000000;

    void *bits = NULL;
    HDC hdc = GetDC(NULL);
    HBITMAP color_bmp = CreateDIBSection(hdc, (BITMAPINFO *)&bi, DIB_RGB_COLORS, &bits, NULL, 0);
    ReleaseDC(NULL, hdc);
    if (!color_bmp || !bits) {
        if (color_bmp) DeleteObject(color_bmp);
        return NULL;
    }

    uint32_t *px_buf = (uint32_t *)bits;
    double s = (double)size;
    double half = s * 0.5;
    double rad = s * 0.22;
    double inner_h = half - s * 0.05;
    double ax = s * 0.24, ay = s * 0.25;
    double mx = s * 0.50, my = s * 0.77;
    double bx = s * 0.76, by = s * 0.25;
    for (int y = 0; y < size; y++) {
        for (int x = 0; x < size; x++) {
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
            double d1 = vein_dist_to_seg(px, py, ax, ay, mx, my);
            double d2 = vein_dist_to_seg(px, py, bx, by, mx, my);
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

            uint32_t au = vein_clamp_u32(alpha * 255.0);
            uint32_t ru = vein_clamp_u32(r);
            uint32_t gu = vein_clamp_u32(g);
            uint32_t bu = vein_clamp_u32(b);
            px_buf[y * size + x] = (au << 24) | (ru << 16) | (gu << 8) | bu;
        }
    }

    HBITMAP mask_bmp = CreateBitmap(size, size, 1, 1, NULL);
    ICONINFO ii;
    memset(&ii, 0, sizeof(ii));
    ii.fIcon = TRUE;
    ii.hbmColor = color_bmp;
    ii.hbmMask = mask_bmp;
    HICON icon = CreateIconIndirect(&ii);
    if (mask_bmp) DeleteObject(mask_bmp);
    DeleteObject(color_bmp);
    return icon;
}

static void win_tray_show_menu(WinTray *t, HWND hwnd) {
    char league_utf8[160];
    EnterCriticalSection(&t->cs);
    snprintf(league_utf8, sizeof(league_utf8), "%s", t->league);
    LeaveCriticalSection(&t->cs);

    WCHAR league_line[200];
    WCHAR league_w[160];
    if (utf8_to_wide(league_utf8, league_w, 160) < 0) {
        wcscpy(league_w, L"Standard");
    }
    _snwprintf(league_line, 200, L"League: %s", league_w);
    league_line[199] = L'\0';

    HMENU menu = CreatePopupMenu();
    if (!menu) return;
    AppendMenuW(menu, MF_STRING, TRAY_CMD_PRICE, L"Price Check");
    AppendMenuW(menu, MF_STRING, TRAY_CMD_SEARCH, L"Economy Search");
    AppendMenuW(menu, MF_STRING, TRAY_CMD_TOGGLE, L"Toggle Overlay");
    AppendMenuW(menu, MF_SEPARATOR, 0, NULL);
    AppendMenuW(menu, MF_STRING | MF_GRAYED | MF_DISABLED, 0, league_line);
    AppendMenuW(menu, MF_STRING, TRAY_CMD_SETTINGS, L"Settings...");
    AppendMenuW(menu, MF_SEPARATOR, 0, NULL);
    AppendMenuW(menu, MF_STRING, TRAY_CMD_QUIT, L"Quit Vein");

    POINT pt;
    GetCursorPos(&pt);
    SetForegroundWindow(hwnd);
    UINT cmd = (UINT)TrackPopupMenuEx(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_NONOTIFY, pt.x, pt.y, hwnd, NULL);
    PostMessageW(hwnd, WM_NULL, 0, 0);
    DestroyMenu(menu);

    switch (cmd) {
        case TRAY_CMD_PRICE:    win_tray_push(t, 2); break;
        case TRAY_CMD_SEARCH:   win_tray_push(t, 3); break;
        case TRAY_CMD_TOGGLE:   win_tray_push(t, 4); break;
        case TRAY_CMD_SETTINGS: win_tray_push(t, 5); break;
        case TRAY_CMD_QUIT:     win_tray_push(t, 6); break;
        default: break;
    }
}

static LRESULT CALLBACK win_tray_wndproc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    WinTray *t = (WinTray *)GetWindowLongPtrW(hwnd, GWLP_USERDATA);
    if (msg == WM_CREATE) {
        CREATESTRUCTW *cs = (CREATESTRUCTW *)lp;
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, (LONG_PTR)cs->lpCreateParams);
        return 0;
    }
    if (!t) {
        return DefWindowProcW(hwnd, msg, wp, lp);
    }
    if (msg == TRAY_MSG_CALLBACK) {
        UINT ev = LOWORD(lp);
        if (ev == WM_LBUTTONUP || ev == WM_LBUTTONDBLCLK) {
            win_tray_push(t, 1);
        } else if (ev == WM_RBUTTONUP || ev == WM_CONTEXTMENU) {
            win_tray_show_menu(t, hwnd);
        }
        return 0;
    }
    if (msg == TRAY_MSG_UPDATE) {
        char tip_utf8[256];
        EnterCriticalSection(&t->cs);
        snprintf(tip_utf8, sizeof(tip_utf8), "%s", t->tooltip);
        LeaveCriticalSection(&t->cs);
        if (utf8_to_wide(tip_utf8, t->nid.szTip, 128) >= 0) {
            t->nid.uFlags = NIF_TIP;
            Shell_NotifyIconW(NIM_MODIFY, &t->nid);
        }
        return 0;
    }
    if (msg == TRAY_MSG_NOTIFY) {
        char title_utf8[64];
        char body_utf8[256];
        EnterCriticalSection(&t->cs);
        snprintf(title_utf8, sizeof(title_utf8), "%s", t->notify_title);
        snprintf(body_utf8, sizeof(body_utf8), "%s", t->notify_body);
        LeaveCriticalSection(&t->cs);
        NOTIFYICONDATAW nid;
        memset(&nid, 0, sizeof(nid));
        nid.cbSize = sizeof(nid);
        nid.hWnd = t->hwnd;
        nid.uID = 1;
        nid.uFlags = NIF_INFO;
        nid.dwInfoFlags = NIIF_INFO;
        nid.uTimeout = 2500;
        if (utf8_to_wide(title_utf8, nid.szInfoTitle, 64) < 0) {
            wcscpy(nid.szInfoTitle, L"Vein");
        }
        if (utf8_to_wide(body_utf8, nid.szInfo, 256) < 0) {
            nid.szInfo[0] = L'\0';
        }
        Shell_NotifyIconW(NIM_MODIFY, &nid);
        return 0;
    }
    if (msg == WM_CLOSE) {
        Shell_NotifyIconW(NIM_DELETE, &t->nid);
        DestroyWindow(hwnd);
        return 0;
    }
    if (msg == WM_DESTROY) {
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static DWORD WINAPI win_tray_thread(LPVOID param) {
    WinTray *t = (WinTray *)param;
    static const WCHAR *CLS = L"VeinTrayWndClass";
    WNDCLASSW wc;
    memset(&wc, 0, sizeof(wc));
    wc.lpfnWndProc = win_tray_wndproc;
    wc.hInstance = GetModuleHandleW(NULL);
    wc.lpszClassName = CLS;
    RegisterClassW(&wc);

    t->hwnd = CreateWindowExW(0, CLS, L"vein_tray", 0, 0, 0, 0, 0, HWND_MESSAGE, NULL, wc.hInstance, t);
    if (!t->hwnd) {
        SetEvent(t->ready_ev);
        return 1;
    }
    t->icon = win_tray_create_icon();
    memset(&t->nid, 0, sizeof(t->nid));
    t->nid.cbSize = sizeof(t->nid);
    t->nid.hWnd = t->hwnd;
    t->nid.uID = 1;
    t->nid.uFlags = NIF_MESSAGE | NIF_TIP | (t->icon ? NIF_ICON : 0);
    t->nid.uCallbackMessage = TRAY_MSG_CALLBACK;
    t->nid.hIcon = t->icon;
    EnterCriticalSection(&t->cs);
    if (utf8_to_wide(t->tooltip, t->nid.szTip, 128) < 0) {
        wcscpy(t->nid.szTip, L"Vein");
    }
    LeaveCriticalSection(&t->cs);

    if (Shell_NotifyIconW(NIM_ADD, &t->nid)) {
        t->started = 1;
    }
    SetEvent(t->ready_ev);
    if (!t->started) {
        DestroyWindow(t->hwnd);
        if (t->icon) { DestroyIcon(t->icon); t->icon = NULL; }
        return 1;
    }

    MSG msg;
    while (GetMessageW(&msg, NULL, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    if (t->icon) { DestroyIcon(t->icon); t->icon = NULL; }
    return 0;
}

int64_t vein_platform_win_tray_start(const char *league, const char *tooltip) {
    WinTray *t = (WinTray *)calloc(1, sizeof(WinTray));
    if (!t) return 0;
    InitializeCriticalSection(&t->cs);
    snprintf(t->league, sizeof(t->league), "%s", league && league[0] ? league : "Standard");
    snprintf(t->tooltip, sizeof(t->tooltip), "%s", tooltip && tooltip[0] ? tooltip : "Vein");
    t->ready_ev = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!t->ready_ev) {
        DeleteCriticalSection(&t->cs);
        free(t);
        return 0;
    }
    t->thread = CreateThread(NULL, 0, win_tray_thread, t, 0, NULL);
    if (!t->thread) {
        CloseHandle(t->ready_ev);
        DeleteCriticalSection(&t->cs);
        free(t);
        return 0;
    }
    WaitForSingleObject(t->ready_ev, 5000);
    CloseHandle(t->ready_ev);
    t->ready_ev = NULL;
    if (!t->started) {
        DWORD wr = WaitForSingleObject(t->thread, 5000);
        CloseHandle(t->thread);
        if (wr == WAIT_OBJECT_0) {
            DeleteCriticalSection(&t->cs);
            free(t);
        }
        return 0;
    }
    return (int64_t)(intptr_t)t;
}

int32_t vein_platform_win_tray_poll(int64_t handle) {
    if (handle == 0) return 0;
    WinTray *t = (WinTray *)(intptr_t)handle;
    int32_t code = 0;
    EnterCriticalSection(&t->cs);
    if (t->head != t->tail) {
        code = (int32_t)t->queue[t->head];
        t->head = (t->head + 1u) % 32u;
    }
    LeaveCriticalSection(&t->cs);
    return code;
}

void vein_platform_win_tray_update(int64_t handle, const char *league, const char *tooltip) {
    if (handle == 0) return;
    WinTray *t = (WinTray *)(intptr_t)handle;
    EnterCriticalSection(&t->cs);
    if (league && league[0]) snprintf(t->league, sizeof(t->league), "%s", league);
    if (tooltip && tooltip[0]) snprintf(t->tooltip, sizeof(t->tooltip), "%s", tooltip);
    LeaveCriticalSection(&t->cs);
    if (t->hwnd) {
        PostMessageW(t->hwnd, TRAY_MSG_UPDATE, 0, 0);
    }
}

void vein_platform_win_tray_close(int64_t handle) {
    if (handle == 0) return;
    WinTray *t = (WinTray *)(intptr_t)handle;
    if (t->hwnd) {
        PostMessageW(t->hwnd, WM_CLOSE, 0, 0);
    }
    if (t->thread) {
        DWORD wr = WaitForSingleObject(t->thread, 5000);
        CloseHandle(t->thread);
        if (wr != WAIT_OBJECT_0) {
            return;
        }
    }
    DeleteCriticalSection(&t->cs);
    free(t);
}

int32_t vein_platform_win_notify(int64_t handle, const char *title, const char *body) {
    if (handle == 0) return 0;
    WinTray *t = (WinTray *)(intptr_t)handle;
    if (!t->hwnd) return 0;
    EnterCriticalSection(&t->cs);
    snprintf(t->notify_title, sizeof(t->notify_title), "%s", title && title[0] ? title : "Vein");
    snprintf(t->notify_body, sizeof(t->notify_body), "%s", body ? body : "");
    LeaveCriticalSection(&t->cs);
    return PostMessageW(t->hwnd, TRAY_MSG_NOTIFY, 0, 0) ? 1 : 0;
}

// --- LinuxNative tray stubs on Windows ---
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

// --- Win32 clipboard helpers ---

// Remote clipboard listeners (e.g. rdpclip.exe) and PoE 2 briefly hold OpenClipboard;
// retry instead of failing immediately on fast Ctrl+D presses.
static BOOL win_open_clipboard_retry(void) {
    for (int attempt = 0; attempt < 20; attempt++) {
        if (OpenClipboard(NULL)) {
            return TRUE;
        }
        Sleep(5);
    }
    return FALSE;
}

int32_t vein_platform_win_clip_write(const uint8_t *data, size_t len) {
    if ((!data && len > 0) || len > (size_t)INT_MAX) return -1;
    int wlen = 1;
    if (len > 0) {
        int needed = MultiByteToWideChar(CP_UTF8, 0, (const char *)data, (int)len, NULL, 0);
        if (needed <= 0) return -1;
        wlen = needed + 1;
    }
    HGLOBAL mem = GlobalAlloc(GMEM_MOVEABLE, (size_t)wlen * sizeof(wchar_t));
    if (!mem) return -1;
    wchar_t *dst = (wchar_t *)GlobalLock(mem);
    if (!dst) {
        GlobalFree(mem);
        return -1;
    }
    if (len == 0) {
        dst[0] = L'\0';
    } else {
        int written = MultiByteToWideChar(CP_UTF8, 0, (const char *)data, (int)len, dst, wlen - 1);
        dst[written > 0 ? written : 0] = L'\0';
    }
    GlobalUnlock(mem);
    if (!win_open_clipboard_retry()) {
        GlobalFree(mem);
        return -1;
    }
    EmptyClipboard();
    if (!SetClipboardData(CF_UNICODETEXT, mem)) {
        CloseClipboard();
        GlobalFree(mem);
        return -1;
    }
    CloseClipboard();
    return 0;
}

int32_t vein_platform_win_clip_read(uint8_t *out_buf, size_t out_cap) {
    if (!out_buf || out_cap == 0 || out_cap > (size_t)INT_MAX) return -1;
    if (!win_open_clipboard_retry()) return -1;
    HANDLE h = GetClipboardData(CF_UNICODETEXT);
    if (!h) {
        CloseClipboard();
        return 0;
    }
    const wchar_t *src = (const wchar_t *)GlobalLock(h);
    if (!src) {
        CloseClipboard();
        return 0;
    }
    int needed = WideCharToMultiByte(CP_UTF8, 0, src, -1, NULL, 0, NULL, NULL);
    int32_t rc = 0;
    if (needed > 1) {
        if ((size_t)needed > out_cap) {
            rc = -1;
        } else {
            int written = WideCharToMultiByte(CP_UTF8, 0, src, -1, (char *)out_buf, (int)out_cap, NULL, NULL);
            rc = written > 1 ? (int32_t)(written - 1) : -1;
        }
    }
    GlobalUnlock(h);
    CloseClipboard();
    return rc;
}

int32_t vein_platform_linux_clip_write(const uint8_t *data, size_t len, const char *x11_display) {
    (void)data; (void)len; (void)x11_display; return -1;
}
int32_t vein_platform_linux_clip_read(uint8_t *out_buf, size_t out_cap, const char *x11_display) {
    (void)out_buf; (void)out_cap; (void)x11_display; return -1;
}

int32_t vein_platform_win_prefers_reduced_motion(void) {
    BOOL anim = TRUE;
    if (!SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &anim, 0)) {
        return 0;
    }
    return anim ? 0 : 1;
}

int32_t vein_platform_win_cleanup_old_exe(const char *target_exe) {
    if (!target_exe || target_exe[0] == '\0') {
        return 0;
    }
    wchar_t wtarget[4096];
    if (utf8_to_wide(target_exe, wtarget, 4096) < 0) {
        return 0;
    }
    wchar_t wold[4104];
    int n = _snwprintf(wold, 4104, L"%ls.old", wtarget);
    if (n > 0 && n < 4104) {
        (void)DeleteFileW(wold);
    }
    return 0;
}

int32_t vein_platform_win_apply_update_and_restart(const char *staged_path, const char *target_exe, int32_t is_installer) {
    if (!staged_path || !target_exe || staged_path[0] == '\0' || target_exe[0] == '\0') {
        return -1;
    }
    wchar_t wstaged[4096];
    wchar_t wtarget[4096];
    if (utf8_to_wide(staged_path, wstaged, 4096) < 0 || utf8_to_wide(target_exe, wtarget, 4096) < 0) {
        return -1;
    }
    if (is_installer != 0) {
        wchar_t wcmd[4200];
        int cn = _snwprintf(wcmd, 4200, L"\"%ls\" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART", wstaged);
        STARTUPINFOW si;
        PROCESS_INFORMATION pi;
        memset(&si, 0, sizeof(si));
        si.cb = sizeof(si);
        memset(&pi, 0, sizeof(pi));
        if (cn > 0 && cn < 4200 && CreateProcessW(wstaged, wcmd, NULL, NULL, FALSE, CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS, NULL, NULL, &si, &pi)) {
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            return 0;
        }
        INT_PTR rc = (INT_PTR)ShellExecuteW(NULL, L"open", wstaged, L"/VERYSILENT /SUPPRESSMSGBOXES /NORESTART", NULL, SW_SHOWNORMAL);
        return rc > 32 ? 0 : -1;
    }
    wchar_t wold[4104];
    int n = _snwprintf(wold, 4104, L"%ls.old", wtarget);
    if (n <= 0 || n >= 4104) {
        return -1;
    }
    (void)DeleteFileW(wold);
    if (!MoveFileExW(wtarget, wold, MOVEFILE_REPLACE_EXISTING)) {
        return -1;
    }
    if (!CopyFileW(wstaged, wtarget, FALSE)) {
        (void)MoveFileExW(wold, wtarget, MOVEFILE_REPLACE_EXISTING);
        return -1;
    }
    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si));
    si.cb = sizeof(si);
    memset(&pi, 0, sizeof(pi));
    if (!CreateProcessW(wtarget, NULL, NULL, NULL, FALSE, CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS, NULL, NULL, &si, &pi)) {
        (void)MoveFileExW(wold, wtarget, MOVEFILE_REPLACE_EXISTING);
        return -1;
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    (void)DeleteFileW(wstaged);
    return 0;
}

int32_t vein_platform_linux_open_url(const char *url) {
    (void)url; return -1;
}
int32_t vein_platform_linux_prefers_reduced_motion(void) { return 0; }
int32_t vein_platform_linux_apply_update_and_restart(const char *staged_path, const char *target_path) {
    (void)staged_path; (void)target_path; return -1;
}

// --- Dynamic XInput gamepad polling (no xinput link-time dependency) ---

typedef struct {
    uint16_t wButtons;
    uint8_t  bLeftTrigger;
    uint8_t  bRightTrigger;
    int16_t  sThumbLX;
    int16_t  sThumbLY;
    int16_t  sThumbRX;
    int16_t  sThumbRY;
} VeinXInputGamepad;

typedef struct {
    uint32_t          dwPacketNumber;
    VeinXInputGamepad Gamepad;
} VeinXInputState;

typedef DWORD (WINAPI *VeinXInputGetStateFn)(DWORD dwUserIndex, VeinXInputState *pState);

typedef struct {
    int                  loaded;
    VeinXInputGetStateFn get_state;
    uint32_t             last_packet[4];
    uint8_t              connected[4];
    uint64_t             last_probe_ms[4];
} VeinXInputCtx;

static VeinXInputCtx g_xinput = { 0 };

static VeinXInputGetStateFn vein_load_xinput(void) {
    if (g_xinput.loaded) {
        return g_xinput.get_state;
    }
    g_xinput.loaded = 1;
    HMODULE mod = LoadLibraryW(L"xinput1_4.dll");
    if (!mod) {
        mod = LoadLibraryW(L"xinput9_1_0.dll");
    }
    if (!mod) {
        return NULL;
    }
    g_xinput.get_state = (VeinXInputGetStateFn)(void *)GetProcAddress(mod, "XInputGetState");
    return g_xinput.get_state;
}

// Polls XInput slots 0..3 with dwPacketNumber skip and 1000ms absent-slot throttle.
// Returns 1 when a slot reported a new state, 0 otherwise.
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
    if (!out_slot || !out_buttons || !out_lt || !out_rt || !out_lx || !out_ly || !out_rx || !out_ry) {
        return 0;
    }
    VeinXInputGetStateFn get_state = vein_load_xinput();
    if (!get_state) {
        return 0;
    }
    uint64_t tick = now_ms > 0uLL ? now_ms : (uint64_t)GetTickCount64();
    for (DWORD slot = 0; slot < 4; slot++) {
        if (!g_xinput.connected[slot] && g_xinput.last_probe_ms[slot] != 0uLL &&
            tick >= g_xinput.last_probe_ms[slot] && (tick - g_xinput.last_probe_ms[slot]) < 1000uLL) {
            continue;
        }
        g_xinput.last_probe_ms[slot] = tick;
        VeinXInputState st;
        memset(&st, 0, sizeof(st));
        DWORD res = get_state(slot, &st);
        if (res != ERROR_SUCCESS) {
            if (g_xinput.connected[slot]) {
                g_xinput.connected[slot] = 0u;
                g_xinput.last_packet[slot] = 0u;
                *out_slot = (int32_t)slot;
                *out_buttons = 0;
                *out_lt = 0;
                *out_rt = 0;
                *out_lx = 0;
                *out_ly = 0;
                *out_rx = 0;
                *out_ry = 0;
                return 1;
            }
            continue;
        }
        if (g_xinput.connected[slot] && st.dwPacketNumber == g_xinput.last_packet[slot]) {
            continue;
        }
        g_xinput.connected[slot] = 1u;
        g_xinput.last_packet[slot] = st.dwPacketNumber;
        *out_slot = (int32_t)slot;
        *out_buttons = (int32_t)st.Gamepad.wButtons;
        *out_lt = (int32_t)st.Gamepad.bLeftTrigger;
        *out_rt = (int32_t)st.Gamepad.bRightTrigger;
        *out_lx = (int32_t)st.Gamepad.sThumbLX;
        *out_ly = (int32_t)st.Gamepad.sThumbLY;
        *out_rx = (int32_t)st.Gamepad.sThumbRX;
        *out_ry = (int32_t)st.Gamepad.sThumbRY;
        return 1;
    }
    return 0;
}

// Finds the executable directory of a live Path of Exile 2 process on Windows.
int32_t vein_platform_win_poe2_exe_dir(uint8_t *out_buf, size_t out_cap) {
    if (!out_buf || out_cap == 0) {
        return -1;
    }
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) {
        return -1;
    }
    PROCESSENTRY32W pe;
    memset(&pe, 0, sizeof(pe));
    pe.dwSize = sizeof(pe);
    int32_t found = -1;
    if (Process32FirstW(snap, &pe)) {
        do {
            char name[512];
            int nlen = WideCharToMultiByte(CP_UTF8, 0, pe.szExeFile, -1, name, sizeof(name), NULL, NULL);
            if (nlen <= 0 || !ascii_contains_icase(name, "pathofexile")) {
                continue;
            }
            HANDLE proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pe.th32ProcessID);
            if (!proc) {
                continue;
            }
            wchar_t wpath[4096];
            DWORD sz = 4096;
            if (QueryFullProcessImageNameW(proc, 0, wpath, &sz) && sz > 0) {
                wchar_t *last_sep = NULL;
                for (DWORD i = 0; i < sz; i++) {
                    if (wpath[i] == L'\\' || wpath[i] == L'/') {
                        last_sep = &wpath[i];
                    }
                }
                if (last_sep) {
                    *last_sep = L'\0';
                    int utf8_len = WideCharToMultiByte(CP_UTF8, 0, wpath, -1, (char *)out_buf, (int)out_cap, NULL, NULL);
                    if (utf8_len > 1) {
                        found = (int32_t)(utf8_len - 1);
                    }
                }
            }
            CloseHandle(proc);
            if (found > 0) {
                break;
            }
        } while (Process32NextW(snap, &pe));
    }
    CloseHandle(snap);
    return found;
}

#endif
