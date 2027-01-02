#ifdef _WIN32

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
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

#include "win_native_internal.h"

static volatile LONG g_win_tmp_seq = 0;

static int ensure_private_dir_w(const wchar_t *path) {
    wchar_t buf[32768];
    size_t len = wcslen(path);
    if (len == 0 || len >= 32768) {
        return -1;
    }
    memcpy(buf, path, (len + 1) * sizeof(wchar_t));
    size_t start = 1;
    if (len >= 3 && buf[1] == L':' && (buf[2] == L'\\' || buf[2] == L'/')) {
        start = 3;
    }
    for (size_t i = start; i < len; i++) {
        if (buf[i] == L'\\' || buf[i] == L'/') {
            wchar_t saved = buf[i];
            buf[i] = L'\0';
            if (buf[0] != L'\0' && !CreateDirectoryW(buf, NULL)) {
                if (GetLastError() != ERROR_ALREADY_EXISTS) {
                    return -1;
                }
            }
            buf[i] = saved;
        }
    }
    if (!CreateDirectoryW(buf, NULL) && GetLastError() != ERROR_ALREADY_EXISTS) {
        return -1;
    }
    return 0;
}
// --- NativeFs (Windows) ---

int vein_platform_fs_mkdir_private(const char *path) {
    wchar_t wpath[4096];
    if (utf8_to_wide(path, wpath, 4096) < 0) {
        return -1;
    }
    return ensure_private_dir_w(wpath);
}

int vein_platform_fs_write_atomic_private(const char *dir_path, const char *file_path, const uint8_t *data, size_t data_len) {
    if (!dir_path || !file_path || !data) {
        return -1;
    }
    wchar_t wdir[4096];
    wchar_t wfile[4096];
    if (utf8_to_wide(dir_path, wdir, 4096) < 0 || utf8_to_wide(file_path, wfile, 4096) < 0) {
        return -1;
    }
    if (ensure_private_dir_w(wdir) != 0) {
        return -1;
    }
    wchar_t wtmp[4096];
    LONG seq = InterlockedIncrement(&g_win_tmp_seq);
    int n = _snwprintf(wtmp, 4096, L"%ls\\.settings.tmp.%lu.%ld", wdir, (unsigned long)GetCurrentProcessId(), (long)seq);
    if (n <= 0 || n >= 4096) {
        return -1;
    }
    HANDLE h = CreateFileW(
        wtmp,
        GENERIC_WRITE,
        0,
        NULL,
        CREATE_NEW,
        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
        NULL
    );
    if (h == INVALID_HANDLE_VALUE) {
        return -1;
    }
    size_t off = 0;
    while (off < data_len) {
        size_t remain = data_len - off;
        DWORD chunk = remain > 0x7fffffffu ? 0x7fffffffu : (DWORD)remain;
        DWORD put = 0;
        if (!WriteFile(h, data + off, chunk, &put, NULL) || put == 0) {
            CloseHandle(h);
            DeleteFileW(wtmp);
            return -1;
        }
        off += (size_t)put;
    }
    if (!FlushFileBuffers(h)) {
        CloseHandle(h);
        DeleteFileW(wtmp);
        return -1;
    }
    CloseHandle(h);
    if (!MoveFileExW(wtmp, wfile, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        DeleteFileW(wtmp);
        return -1;
    }
    return 0;
}

int vein_platform_fs_append(const char *path, const uint8_t *data, size_t data_len) {
    if (!path || !data) {
        return -1;
    }
    wchar_t wpath[4096];
    if (utf8_to_wide(path, wpath, 4096) < 0) {
        return -1;
    }
    HANDLE h = CreateFileW(
        wpath,
        FILE_APPEND_DATA,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        NULL,
        OPEN_ALWAYS,
        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
        NULL
    );
    if (h == INVALID_HANDLE_VALUE) {
        return -1;
    }
    size_t off = 0;
    while (off < data_len) {
        DWORD chunk = (data_len - off) > 0x7fffffffu ? 0x7fffffffu : (DWORD)(data_len - off);
        DWORD put = 0;
        if (!WriteFile(h, data + off, chunk, &put, NULL) || put == 0) {
            CloseHandle(h);
            return -1;
        }
        off += (size_t)put;
    }
    CloseHandle(h);
    return 0;
}

// --- LinuxNative stubs on Windows ---

int vein_platform_unix_request(const char *sock_path, const uint8_t *req, size_t req_len, uint8_t *out_buf, size_t out_cap, int timeout_ms) {
    (void)sock_path; (void)req; (void)req_len; (void)out_buf; (void)out_cap; (void)timeout_ms;
    return -1;
}
int vein_platform_unix_server_bind(const char *sock_path) { (void)sock_path; return -1; }
int vein_platform_unix_server_poll(int server_fd, uint8_t *out_buf, size_t out_cap) {
    (void)server_fd; (void)out_buf; (void)out_cap;
    return -1;
}
void vein_platform_unix_close(int fd, const char *unlink_path) { (void)fd; (void)unlink_path; }
int vein_platform_uinput_writable(void) { return -1; }
int vein_platform_uinput_open(void) { return -1; }
int vein_platform_uinput_emit(int fd, int keycode, int pressed) { (void)fd; (void)keycode; (void)pressed; return -1; }
void vein_platform_uinput_close(int fd) { (void)fd; }
int64_t vein_platform_ei_open(const char *socket_path) { (void)socket_path; return 0; }
int32_t vein_platform_ei_emit(int64_t handle, int32_t keycode, int32_t pressed) {
    (void)handle; (void)keycode; (void)pressed;
    return -1;
}
void vein_platform_ei_close(int64_t handle) { (void)handle; }
int32_t vein_platform_set_wayland_display_override(const char *name) { (void)name; return 0; }
int vein_platform_evdev_count_keyboards(void) { return 0; }
int32_t vein_platform_evdev_held_modifiers(void) { return -1; }
int vein_platform_evdev_open_all(int32_t *fds_out, size_t cap) { (void)fds_out; (void)cap; return 0; }
int vein_platform_evdev_poll(const int32_t *fds, size_t count, int32_t *out_code, int32_t *out_value) {
    (void)fds; (void)count; (void)out_code; (void)out_value;
    return 0;
}
void vein_platform_evdev_close_all(const int32_t *fds, size_t count) { (void)fds; (void)count; }
int vein_platform_evdev_open_mice(int32_t *fds_out, size_t max_fds) { (void)fds_out; (void)max_fds; return 0; }
int vein_platform_evdev_poll_wheel(const int32_t *fds, size_t count, int32_t *out_delta) {
    (void)fds; (void)count; (void)out_delta;
    return 0;
}
int vein_platform_evdev_open_gamepads(int32_t *fds_out, size_t max_fds) { (void)fds_out; (void)max_fds; return 0; }
int vein_platform_evdev_gamepad_grab(const int32_t *fds, size_t count, int32_t grab) {
    (void)fds; (void)count; (void)grab;
    return 0;
}
int vein_platform_evdev_gamepad_abs_info(int32_t fd, int32_t axis_code, int32_t *out_min, int32_t *out_max) {
    (void)fd; (void)axis_code; (void)out_min; (void)out_max;
    return -1;
}
int vein_platform_evdev_gamepad_poll(
    const int32_t *fds,
    size_t count,
    int32_t *out_dev_idx,
    int32_t *out_type,
    int32_t *out_code,
    int32_t *out_value
) {
    (void)fds; (void)count; (void)out_dev_idx; (void)out_type; (void)out_code; (void)out_value;
    return 0;
}

// --- WindowsNative ---

int32_t vein_platform_win_cursor_pos(int32_t *out_x, int32_t *out_y) {
    if (!out_x || !out_y) {
        return -1;
    }
    POINT pt;
    pt.x = 0;
    pt.y = 0;
    if (!GetCursorPos(&pt)) {
        return -1;
    }
    *out_x = (int32_t)pt.x;
    *out_y = (int32_t)pt.y;
    return 0;
}

typedef HRESULT (WINAPI *VeinGetDpiForMonitorFn)(HMONITOR, int, UINT *, UINT *);

int32_t vein_platform_win_monitor_dpi(int32_t x, int32_t y) {
    POINT pt;
    pt.x = (LONG)x;
    pt.y = (LONG)y;
    HMONITOR mon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
    if (mon) {
        HMODULE shcore = LoadLibraryExW(L"shcore.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (shcore) {
            VeinGetDpiForMonitorFn get_dpi =
                (VeinGetDpiForMonitorFn)(void *)GetProcAddress(shcore, "GetDpiForMonitor");
            UINT dx = 96u;
            UINT dy = 96u;
            HRESULT hr = get_dpi ? get_dpi(mon, 0, &dx, &dy) : E_FAIL;
            FreeLibrary(shcore);
            if (SUCCEEDED(hr) && dx >= 48u) {
                return (int32_t)dx;
            }
        }
    }
    UINT sys_dpi = GetDpiForSystem();
    if (sys_dpi >= 48u) {
        return (int32_t)sys_dpi;
    }
    return 96;
}

int32_t vein_platform_win_is_poe2_foreground(void) {
    HWND hwnd = GetForegroundWindow();
    if (!hwnd) {
        return 0;
    }
    wchar_t wtitle[256];
    int tlen = GetWindowTextW(hwnd, wtitle, 256);
    if (tlen > 0) {
        char title[1024];
        int n = WideCharToMultiByte(CP_UTF8, 0, wtitle, tlen, title, sizeof(title) - 1, NULL, NULL);
        if (n > 0) {
            title[n] = '\0';
            if (ascii_contains_icase(title, "path of exile 2")) {
                return 1;
            }
        }
    }
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid == 0) {
        return 0;
    }
    HANDLE proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!proc) {
        return 0;
    }
    wchar_t wpath[1024];
    DWORD sz = 1024;
    int match = 0;
    if (QueryFullProcessImageNameW(proc, 0, wpath, &sz) && sz > 0) {
        char path[4096];
        int n = WideCharToMultiByte(CP_UTF8, 0, wpath, (int)sz, path, sizeof(path) - 1, NULL, NULL);
        if (n > 0) {
            path[n] = '\0';
            const char *base = path;
            for (const char *p = path; *p != '\0'; p++) {
                if (*p == '\\' || *p == '/') {
                    base = p + 1;
                }
            }
            if (ascii_contains_icase(base, "pathofexile")) {
                match = 1;
            }
        }
    }
    CloseHandle(proc);
    return match;
}

// Must match win_hotkeys.c so the WH_KEYBOARD_LL hook ignores only Vein's own synthetic input.
#define VEIN_SENDINPUT_TAG ((ULONG_PTR)0x5645494Eu)

typedef struct {
    DWORD pid;
    HWND hwnd;
} OwnWindowFind;

static BOOL CALLBACK find_own_window_proc(HWND hwnd, LPARAM lp) {
    OwnWindowFind *find = (OwnWindowFind *)lp;
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid != find->pid || !IsWindowVisible(hwnd)) {
        return TRUE;
    }
    wchar_t cls[64];
    int n = GetClassNameW(hwnd, cls, 64);
    if (n > 0 && wcscmp(cls, L"BloodUiWindowClass") == 0) {
        find->hwnd = hwnd;
        return FALSE;
    }
    return TRUE;
}

int32_t vein_platform_win_focus_own_window(void) {
    OwnWindowFind find;
    find.pid = GetCurrentProcessId();
    find.hwnd = NULL;
    EnumWindows(find_own_window_proc, (LPARAM)&find);
    HWND hwnd = find.hwnd;
    if (!hwnd) {
        return 0;
    }
    HWND fg = GetForegroundWindow();
    if (fg == hwnd) {
        SetFocus(hwnd);
        return 1;
    }
    DWORD cur_tid = GetCurrentThreadId();
    DWORD fg_tid = fg ? GetWindowThreadProcessId(fg, NULL) : 0;
    BOOL attached = FALSE;
    if (fg_tid != 0 && fg_tid != cur_tid) {
        attached = AttachThreadInput(cur_tid, fg_tid, TRUE);
    }
    SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
    BringWindowToTop(hwnd);
    SetForegroundWindow(hwnd);
    SetActiveWindow(hwnd);
    SetFocus(hwnd);
    if (attached) {
        AttachThreadInput(cur_tid, fg_tid, FALSE);
    }
    if (GetForegroundWindow() != hwnd) {
        SwitchToThisWindow(hwnd, TRUE);
        SetForegroundWindow(hwnd);
        SetFocus(hwnd);
    }
    return GetForegroundWindow() == hwnd ? 1 : 0;
}

int32_t vein_platform_win_send_vk(int32_t vk, int32_t extended, int32_t pressed) {
    if (vk <= 0 || vk > 0xFFFF) {
        return -1;
    }
    INPUT in;
    memset(&in, 0, sizeof(in));
    in.type = INPUT_KEYBOARD;
    in.ki.wVk = (WORD)vk;
    in.ki.wScan = (WORD)MapVirtualKeyW((UINT)vk, MAPVK_VK_TO_VSC);
    in.ki.dwFlags = (extended ? KEYEVENTF_EXTENDEDKEY : 0) | (pressed ? 0 : KEYEVENTF_KEYUP);
    in.ki.dwExtraInfo = VEIN_SENDINPUT_TAG;
    UINT sent = SendInput(1, &in, (int)sizeof(INPUT));
    return sent == 1 ? 0 : -1;
}

int32_t vein_platform_win_key_down(int32_t vk) {
    if (vk <= 0 || vk > 0xFFFF) {
        return 0;
    }
    return GetAsyncKeyState(vk) < 0 ? 1 : 0;
}

int32_t vein_platform_win_open_url(const char *url) {
    wchar_t wurl[4096];
    if (utf8_to_wide(url, wurl, 4096) < 0) {
        return -1;
    }
    INT_PTR rc = (INT_PTR)ShellExecuteW(NULL, L"open", wurl, NULL, NULL, SW_SHOWNORMAL);
    return rc > 32 ? 0 : -1;
}

int32_t vein_platform_win_exe_path(uint8_t *out_buf, size_t out_cap) {
    if (!out_buf || out_cap == 0) {
        return -1;
    }
    wchar_t wpath[4096];
    DWORD len = GetModuleFileNameW(NULL, wpath, 4096);
    if (len == 0 || len >= 4096) {
        return -1;
    }
    int n = WideCharToMultiByte(CP_UTF8, 0, wpath, (int)len, (char *)out_buf, (int)out_cap, NULL, NULL);
    return n > 0 ? (int32_t)n : -1;
}

int32_t vein_platform_win_register_chrome_host(const char *host_name, const char *manifest_path) {
    if (!host_name || !manifest_path) {
        return -1;
    }
    for (const char *p = host_name; *p != '\0'; p++) {
        char c = *p;
        int ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                 c == '.' || c == '_' || c == '-';
        if (!ok) {
            return -1;
        }
    }
    wchar_t whost[256];
    wchar_t wmanifest[4096];
    if (utf8_to_wide(host_name, whost, 256) < 0 || utf8_to_wide(manifest_path, wmanifest, 4096) < 0) {
        return -1;
    }
    for (wchar_t *p = wmanifest; *p != L'\0'; p++) {
        if (*p == L'/') {
            *p = L'\\';
        }
    }
    const wchar_t *manifest_clean = wmanifest;
    if (wcsncmp(manifest_clean, L"\\\\?\\", 4) == 0) {
        manifest_clean += 4;
    }
    static const wchar_t *const keys[] = {
        L"Software\\Google\\Chrome\\NativeMessagingHosts",
        L"Software\\Chromium\\NativeMessagingHosts",
        L"Software\\Microsoft\\Edge\\NativeMessagingHosts",
        L"Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts",
        L"Software\\Vivaldi\\NativeMessagingHosts",
    };
    DWORD byte_len = (DWORD)((wcslen(manifest_clean) + 1) * sizeof(wchar_t));
    int32_t written = 0;
    for (size_t i = 0; i < 5; i++) {
        wchar_t subkey[512];
        int sn = _snwprintf(subkey, 512, L"%ls\\%ls", keys[i], whost);
        if (sn <= 0 || sn >= 512) {
            continue;
        }
        HKEY hkey = NULL;
        if (RegCreateKeyExW(HKEY_CURRENT_USER, subkey, 0, NULL, REG_OPTION_NON_VOLATILE, KEY_SET_VALUE, NULL, &hkey, NULL) == ERROR_SUCCESS) {
            if (RegSetValueExW(hkey, NULL, 0, REG_SZ, (const BYTE *)manifest_clean, byte_len) == ERROR_SUCCESS) {
                written++;
            }
            RegCloseKey(hkey);
        }
    }
    return written > 0 ? written : -1;
}

int32_t vein_platform_win_pipe_send(
    const char *pipe_name,
    const uint8_t *req,
    size_t req_len,
    uint8_t *out_buf,
    size_t out_cap
) {
    if (!pipe_name || !req || req_len == 0 || !out_buf || out_cap == 0) {
        return -1;
    }
    wchar_t wpipe[512];
    if (utf8_to_wide(pipe_name, wpipe, 512) < 0) {
        return -1;
    }
    HANDLE h = INVALID_HANDLE_VALUE;
    for (int attempt = 0; attempt < 3; attempt++) {
        h = CreateFileW(wpipe, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, 0, NULL);
        if (h != INVALID_HANDLE_VALUE) {
            break;
        }
        if (GetLastError() != ERROR_PIPE_BUSY) {
            return -1;
        }
        if (!WaitNamedPipeW(wpipe, 500)) {
            return -1;
        }
    }
    if (h == INVALID_HANDLE_VALUE) {
        return -1;
    }
    size_t off = 0;
    while (off < req_len) {
        DWORD chunk = (req_len - off) > 0x7fffffffu ? 0x7fffffffu : (DWORD)(req_len - off);
        DWORD put = 0;
        if (!WriteFile(h, req + off, chunk, &put, NULL) || put == 0) {
            CloseHandle(h);
            return -1;
        }
        off += (size_t)put;
    }
    DWORD got = 0;
    DWORD want = out_cap > 256 ? 256 : (DWORD)out_cap;
    if (!ReadFile(h, out_buf, want, &got, NULL)) {
        CloseHandle(h);
        return -1;
    }
    CloseHandle(h);
    return (int32_t)got;
}

typedef struct {
    HANDLE pipe;
    HANDLE ev;
    OVERLAPPED ov;
    bool pending;
    wchar_t name[512];
} WinPipeServer;

static bool pipe_rearm(WinPipeServer *srv) {
    if (!srv) {
        return false;
    }
    HANDLE old_pipe = srv->pipe;
    bool old_pending = srv->pending;
    if (old_pipe != INVALID_HANDLE_VALUE && old_pending) {
        CancelIoEx(old_pipe, &srv->ov);
        DWORD cancel_dummy = 0;
        (void)GetOverlappedResult(old_pipe, &srv->ov, &cancel_dummy, TRUE);
    }
    srv->pipe = INVALID_HANDLE_VALUE;
    ResetEvent(srv->ev);
    memset(&srv->ov, 0, sizeof(srv->ov));
    srv->ov.hEvent = srv->ev;
    srv->pending = false;

    HANDLE h = CreateNamedPipeW(
        srv->name,
        PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
        PIPE_UNLIMITED_INSTANCES,
        512,
        512,
        0,
        NULL
    );
    if (h == INVALID_HANDLE_VALUE) {
        if (old_pipe != INVALID_HANDLE_VALUE) {
            DisconnectNamedPipe(old_pipe);
            CloseHandle(old_pipe);
        }
        return false;
    }
    srv->pipe = h;
    BOOL ok = ConnectNamedPipe(h, &srv->ov);
    DWORD err = ok ? ERROR_SUCCESS : GetLastError();
    if (old_pipe != INVALID_HANDLE_VALUE) {
        DisconnectNamedPipe(old_pipe);
        CloseHandle(old_pipe);
    }
    if (ok || err == ERROR_PIPE_CONNECTED) {
        srv->pending = false;
        SetEvent(srv->ev);
        return true;
    }
    if (err == ERROR_IO_PENDING) {
        srv->pending = true;
        return true;
    }
    CloseHandle(h);
    srv->pipe = INVALID_HANDLE_VALUE;
    return false;
}

int64_t vein_platform_win_pipe_server_open(const char *pipe_name) {
    if (!pipe_name) {
        return 0;
    }
    WinPipeServer *srv = (WinPipeServer *)calloc(1, sizeof(WinPipeServer));
    if (!srv) {
        return 0;
    }
    srv->pipe = INVALID_HANDLE_VALUE;
    if (utf8_to_wide(pipe_name, srv->name, 512) < 0) {
        free(srv);
        return 0;
    }
    srv->ev = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!srv->ev) {
        free(srv);
        return 0;
    }
    if (!pipe_rearm(srv)) {
        CloseHandle(srv->ev);
        free(srv);
        return 0;
    }
    return (int64_t)(intptr_t)srv;
}

static int is_ping_buf(const uint8_t *buf, size_t len) {
    while (len > 0 && (buf[len - 1] == '\n' || buf[len - 1] == '\r' || buf[len - 1] == ' ' || buf[len - 1] == '\t')) {
        len--;
    }
    return len == 4 && memcmp(buf, "ping", 4) == 0;
}

int32_t vein_platform_win_pipe_server_poll(int64_t handle, uint8_t *out_buf, size_t out_cap) {
    if (handle == 0 || !out_buf || out_cap == 0) {
        return -1;
    }
    WinPipeServer *srv = (WinPipeServer *)(intptr_t)handle;
    if (srv->pipe == INVALID_HANDLE_VALUE) {
        return pipe_rearm(srv) ? 0 : -1;
    }
    if (WaitForSingleObject(srv->ev, 0) != WAIT_OBJECT_0) {
        return 0;
    }
    if (srv->pending) {
        DWORD dummy = 0;
        if (!GetOverlappedResult(srv->pipe, &srv->ov, &dummy, FALSE)) {
            (void)pipe_rearm(srv);
            return 0;
        }
        srv->pending = false;
    }

    // Drain one command message and reply synchronously.
    DWORD want = out_cap > 256 ? 256 : (DWORD)out_cap;
    DWORD got = 0;
    OVERLAPPED rov;
    memset(&rov, 0, sizeof(rov));
    HANDLE rev = CreateEventW(NULL, TRUE, FALSE, NULL);
    int32_t rc = 0;
    if (rev) {
        rov.hEvent = rev;
        BOOL rok = ReadFile(srv->pipe, out_buf, want, &got, &rov);
        if (!rok && GetLastError() == ERROR_IO_PENDING) {
            if (WaitForSingleObject(rev, 500) == WAIT_OBJECT_0) {
                rok = GetOverlappedResult(srv->pipe, &rov, &got, FALSE);
            } else {
                CancelIoEx(srv->pipe, &rov);
                (void)GetOverlappedResult(srv->pipe, &rov, &got, TRUE);
                rok = FALSE;
            }
        }
        if (rok && got > 0) {
            const char *reply = is_ping_buf(out_buf, got) ? "pong\n" : "ok\n";
            DWORD rlen = (DWORD)strlen(reply);
            DWORD put = 0;
            OVERLAPPED wov;
            memset(&wov, 0, sizeof(wov));
            wov.hEvent = rev;
            ResetEvent(rev);
            BOOL wok = WriteFile(srv->pipe, reply, rlen, &put, &wov);
            if (!wok && GetLastError() == ERROR_IO_PENDING) {
                if (WaitForSingleObject(rev, 500) == WAIT_OBJECT_0) {
                    (void)GetOverlappedResult(srv->pipe, &wov, &put, FALSE);
                } else {
                    CancelIoEx(srv->pipe, &wov);
                    (void)GetOverlappedResult(srv->pipe, &wov, &put, TRUE);
                }
            }
            FlushFileBuffers(srv->pipe);
            rc = (int32_t)got;
        }
        CloseHandle(rev);
    }
    (void)pipe_rearm(srv);
    return rc;
}

void vein_platform_win_pipe_server_close(int64_t handle) {
    if (handle == 0) {
        return;
    }
    WinPipeServer *srv = (WinPipeServer *)(intptr_t)handle;
    if (srv->pipe != INVALID_HANDLE_VALUE) {
        if (srv->pending) {
            CancelIoEx(srv->pipe, &srv->ov);
        }
        DisconnectNamedPipe(srv->pipe);
        CloseHandle(srv->pipe);
    }
    if (srv->ev) {
        CloseHandle(srv->ev);
    }
    free(srv);
}

int32_t vein_platform_wake_open(uint64_t *out_tok) {
    if (out_tok) *out_tok = 0uLL;
    return -1;
}
int32_t vein_platform_wake_fd(uint64_t tok) { (void)tok; return -1; }
int32_t vein_platform_wake_signal(uint64_t tok) { (void)tok; return -1; }
int32_t vein_platform_wake_drain(uint64_t tok) { (void)tok; return -1; }
int32_t vein_platform_wake_wait_ms(uint64_t tok, int32_t timeout_ms) { (void)tok; (void)timeout_ms; return -1; }
int32_t vein_platform_wake_close(uint64_t tok) { (void)tok; return 0; }
int32_t vein_platform_suspend_idle_gpu(void) { return 0; }
int32_t vein_platform_arm_gpu_suspend_snapshot(void) { return 0; }
int32_t vein_platform_trim_idle_gpu(void) { return 0; }
int32_t vein_platform_malloc_trim_zero(void) { return 0; }
int32_t vein_platform_spawn_self_arg(const char *arg, void *out_child) {
    (void)arg;
    if (out_child) memset(out_child, 0, 16u);
    return -1;
}
int32_t vein_platform_poll_child(uint64_t pid) { (void)pid; return 1; }
int32_t vein_platform_stop_child(uint64_t pid, int32_t pidfd) { (void)pid; (void)pidfd; return 0; }

static bool win_std_handle_valid(HANDLE h) {
    return h != NULL && h != INVALID_HANDLE_VALUE;
}

void vein_platform_win_attach_parent_console(void) {
    HANDLE orig_in = GetStdHandle(STD_INPUT_HANDLE);
    HANDLE orig_out = GetStdHandle(STD_OUTPUT_HANDLE);
    HANDLE orig_err = GetStdHandle(STD_ERROR_HANDLE);
    bool has_in = win_std_handle_valid(orig_in);
    bool has_out = win_std_handle_valid(orig_out);
    bool has_err = win_std_handle_valid(orig_err);
    if (has_out && has_err) {
        return;
    }
    if (AttachConsole(ATTACH_PARENT_PROCESS)) {
        if (has_in) SetStdHandle(STD_INPUT_HANDLE, orig_in);
        if (has_out) SetStdHandle(STD_OUTPUT_HANDLE, orig_out);
        if (has_err) SetStdHandle(STD_ERROR_HANDLE, orig_err);
    }
}

#endif
