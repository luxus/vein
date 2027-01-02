#define _POSIX_C_SOURCE 200809L
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/input.h>
#include <linux/uinput.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

static void set_fd_cloexec(int fd) {
    int flags = fcntl(fd, F_GETFD);
    if (flags >= 0) {
        (void)fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
    }
}

static void set_fd_nonblock(int fd) {
    int flags = fcntl(fd, F_GETFL);
    if (flags >= 0) {
        (void)fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    }
}

static void set_sock_timeout_ms(int fd, int timeout_ms) {
    if (timeout_ms <= 0) {
        timeout_ms = 500;
    }
    struct timeval tv;
    tv.tv_sec = timeout_ms / 1000;
    tv.tv_usec = (timeout_ms % 1000) * 1000;
    (void)setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    (void)setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
}

static int fill_sockaddr_un(const char *sock_path, struct sockaddr_un *addr) {
    if (!sock_path || !addr) {
        return -1;
    }
    size_t plen = strlen(sock_path);
    if (plen == 0 || plen >= sizeof(addr->sun_path)) {
        return -1;
    }
    memset(addr, 0, sizeof(*addr));
    addr->sun_family = AF_UNIX;
    memcpy(addr->sun_path, sock_path, plen + 1);
    return 0;
}

static int write_all_sock(int fd, const uint8_t *buf, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t n = send(fd, buf + off, len - off, MSG_NOSIGNAL);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                return -2;
            }
            return -1;
        }
        if (n == 0) {
            return -1;
        }
        off += (size_t)n;
    }
    return 0;
}

static int is_ping_command(const uint8_t *buf, size_t len) {
    size_t start = 0;
    while (start < len && (buf[start] == ' ' || buf[start] == '\t')) {
        start++;
    }
    size_t end = len;
    while (end > start && (buf[end - 1] == ' ' || buf[end - 1] == '\t' || buf[end - 1] == '\r' || buf[end - 1] == '\n')) {
        end--;
    }
    return (end - start) == 4 && memcmp(buf + start, "ping", 4) == 0;
}

// Sends `req` over a Unix stream socket and reads the reply into `out_buf`.
// Returns bytes read (>= 0), -2 on timeout, or -1 on transport/argument error.
int vein_platform_unix_request(
    const char *sock_path,
    const uint8_t *req,
    size_t req_len,
    uint8_t *out_buf,
    size_t out_cap,
    int timeout_ms
) {
    if (!sock_path || (req_len > 0 && !req) || (out_cap > 0 && !out_buf) || out_cap > (size_t)INT_MAX) {
        return -1;
    }
    struct sockaddr_un addr;
    if (fill_sockaddr_un(sock_path, &addr) != 0) {
        return -1;
    }

    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) {
        return -1;
    }
    set_fd_cloexec(fd);
    set_sock_timeout_ms(fd, timeout_ms);

    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        int err = errno;
        close(fd);
        return (err == EAGAIN || err == EWOULDBLOCK || err == ETIMEDOUT) ? -2 : -1;
    }

    if (req_len > 0) {
        int wrc = write_all_sock(fd, req, req_len);
        if (wrc != 0) {
            close(fd);
            return wrc;
        }
    }

    size_t total = 0;
    while (total < out_cap) {
        ssize_t n = recv(fd, out_buf + total, out_cap - total, 0);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            if (errno == EAGAIN || errno == EWOULDBLOCK) {
                close(fd);
                return total > 0 ? (int)total : -2;
            }
            close(fd);
            return -1;
        }
        if (n == 0) {
            break;
        }
        total += (size_t)n;
    }

    close(fd);
    return (int)total;
}

// Binds a non-blocking Unix domain socket at `sock_path` with mode 0600.
// Probes any existing socket first and returns -2 if another server is live.
int vein_platform_unix_server_bind(const char *sock_path) {
    struct sockaddr_un addr;
    if (fill_sockaddr_un(sock_path, &addr) != 0) {
        return -1;
    }

    struct stat st;
    if (lstat(sock_path, &st) == 0) {
        if (!S_ISSOCK(st.st_mode)) {
            return -1;
        }
        int probe = socket(AF_UNIX, SOCK_STREAM, 0);
        if (probe < 0) {
            return -1;
        }
        set_fd_cloexec(probe);
        set_sock_timeout_ms(probe, 250);
        if (connect(probe, (struct sockaddr *)&addr, sizeof(addr)) == 0) {
            const uint8_t ping[] = "ping\n";
            (void)write_all_sock(probe, ping, sizeof(ping) - 1);
            close(probe);
            return -2;
        }
        int err = errno;
        close(probe);
        if (err == ECONNREFUSED || err == ENOENT) {
            (void)unlink(sock_path);
        } else {
            return -1;
        }
    }

    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) {
        return -1;
    }
    set_fd_cloexec(fd);
    set_fd_nonblock(fd);

    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        close(fd);
        return -1;
    }
    if (chmod(sock_path, 0600) != 0) {
        close(fd);
        (void)unlink(sock_path);
        return -1;
    }
    if (listen(fd, 16) != 0) {
        close(fd);
        (void)unlink(sock_path);
        return -1;
    }
    return fd;
}

// Accepts at most 1 pending client, reads up to min(out_cap, 256) bytes, replies pong\n / ok\n, and closes it.
// Returns bytes read (> 0), 0 when no client or empty read, or -1 on error.
int vein_platform_unix_server_poll(int server_fd, uint8_t *out_buf, size_t out_cap) {
    if (server_fd < 0 || !out_buf || out_cap == 0) {
        return -1;
    }
    int client = accept(server_fd, NULL, NULL);
    if (client < 0) {
        if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
            return 0;
        }
        return -1;
    }
    set_fd_cloexec(client);
    set_sock_timeout_ms(client, 500);

    size_t limit = out_cap < 256 ? out_cap : 256;
    size_t total = 0;
    while (total < limit) {
        ssize_t n = recv(client, out_buf + total, limit - total, 0);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            break;
        }
        if (n == 0) {
            break;
        }
        size_t got = (size_t)n;
        int saw_nl = 0;
        for (size_t i = 0; i < got; i++) {
            if (out_buf[total + i] == '\n') {
                saw_nl = 1;
                break;
            }
        }
        total += got;
        if (saw_nl) {
            break;
        }
    }

    if (total > 0) {
        if (is_ping_command(out_buf, total)) {
            const uint8_t pong[] = "pong\n";
            (void)write_all_sock(client, pong, sizeof(pong) - 1);
        } else {
            const uint8_t ok[] = "ok\n";
            (void)write_all_sock(client, ok, sizeof(ok) - 1);
        }
    }
    close(client);
    return (int)total;
}

void vein_platform_unix_close(int fd, const char *unlink_path) {
    if (fd >= 0) {
        close(fd);
    }
    if (unlink_path && unlink_path[0] != '\0') {
        (void)unlink(unlink_path);
    }
}

// Returns 0 if /dev/uinput is writable, -1 on EACCES/EPERM, -2 on other open errors.
int vein_platform_uinput_writable(void) {
    int fd = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd >= 0) {
        close(fd);
        return 0;
    }
    if (errno == EACCES || errno == EPERM) {
        return -1;
    }
    return -2;
}

// Opens and registers the vein virtual keyboard device on /dev/uinput.
// Returns fd (>= 0), -1 on EACCES/EPERM, or -2 on other errors.
int vein_platform_uinput_open(void) {
    int fd = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) {
        return (errno == EACCES || errno == EPERM) ? -1 : -2;
    }

    if (ioctl(fd, UI_SET_EVBIT, EV_KEY) < 0) {
        close(fd);
        return -2;
    }

    static const int keycodes[] = {
        KEY_LEFTCTRL,
        KEY_RIGHTCTRL,
        KEY_LEFTSHIFT,
        KEY_RIGHTSHIFT,
        KEY_LEFTALT,
        KEY_RIGHTALT,
        KEY_LEFTMETA,
        KEY_RIGHTMETA,
        KEY_A,
        KEY_C,
        KEY_F,
        KEY_V,
        KEY_ENTER,
        KEY_LEFT,
        KEY_RIGHT,
    };
    for (size_t i = 0; i < sizeof(keycodes) / sizeof(keycodes[0]); i++) {
        if (ioctl(fd, UI_SET_KEYBIT, keycodes[i]) < 0) {
            close(fd);
            return -2;
        }
    }

    struct uinput_setup usetup;
    memset(&usetup, 0, sizeof(usetup));
    usetup.id.bustype = BUS_USB;
    usetup.id.vendor = 0x1234;
    usetup.id.product = 0x5678;
    usetup.id.version = 1;
    snprintf(usetup.name, UINPUT_MAX_NAME_SIZE, "vein virtual keyboard");

    if (ioctl(fd, UI_DEV_SETUP, &usetup) < 0) {
        close(fd);
        return -2;
    }
    if (ioctl(fd, UI_DEV_CREATE) < 0) {
        close(fd);
        return -2;
    }
    return fd;
}

static int write_all_fd(int fd, const uint8_t *buf, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t n = write(fd, buf + off, len - off);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        if (n == 0) {
            return -1;
        }
        off += (size_t)n;
    }
    return 0;
}

int vein_platform_uinput_emit(int fd, int keycode, int pressed) {
    if (fd < 0 || keycode < 0 || keycode > KEY_MAX) {
        return -1;
    }
    struct input_event events[2];
    memset(events, 0, sizeof(events));
    events[0].type = EV_KEY;
    events[0].code = (uint16_t)keycode;
    events[0].value = pressed ? 1 : 0;
    events[1].type = EV_SYN;
    events[1].code = SYN_REPORT;
    events[1].value = 0;
    return write_all_fd(fd, (const uint8_t *)events, sizeof(events));
}

void vein_platform_uinput_close(int fd) {
    if (fd >= 0) {
        (void)ioctl(fd, UI_DEV_DESTROY);
        close(fd);
    }
}

// --- Hidden-window Wayland / X11 clipboard helpers (libxcb direct + wl-copy / wl-paste / xclip) ---

extern int32_t vein_platform_x11_clip_write(const char *display, const uint8_t *data, size_t len);
extern int32_t vein_platform_x11_clip_read(const char *display, uint8_t *out_buf, size_t out_cap);

static long elapsed_ms_since(const struct timespec *start) {
    struct timespec now;
    (void)clock_gettime(CLOCK_MONOTONIC, &now);
    return (now.tv_sec - start->tv_sec) * 1000L + (now.tv_nsec - start->tv_nsec) / 1000000L;
}

static int write_all_clip(int fd, const uint8_t *buf, size_t len) {
    size_t off = 0;
    struct timespec start;
    (void)clock_gettime(CLOCK_MONOTONIC, &start);
    while (off < len) {
        long elapsed_ms = elapsed_ms_since(&start);
        if (elapsed_ms >= 400L) return -1;
        struct pollfd pfd;
        pfd.fd = fd;
        pfd.events = POLLOUT;
        int pr = poll(&pfd, 1, (int)(400L - elapsed_ms));
        if (pr < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (pr == 0 || (pfd.revents & (POLLERR | POLLHUP | POLLNVAL))) {
            return -1;
        }
        ssize_t n = write(fd, buf + off, len - off);
        if (n < 0) {
            if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
            return -1;
        }
        if (n == 0) return -1;
        off += (size_t)n;
    }
    return 0;
}

static int waitpid_bounded_ms(pid_t pid, int *status, long timeout_ms) {
    struct timespec start;
    (void)clock_gettime(CLOCK_MONOTONIC, &start);
    for (;;) {
        pid_t rc = waitpid(pid, status, WNOHANG);
        if (rc == pid) return 0;
        if (rc < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (elapsed_ms_since(&start) >= timeout_ms) {
            (void)kill(pid, SIGKILL);
            while (waitpid(pid, status, 0) < 0 && errno == EINTR) {
            }
            return -1;
        }
        struct timespec req = { .tv_sec = 0, .tv_nsec = 5L * 1000000L };
        (void)nanosleep(&req, NULL);
    }
}

int32_t vein_platform_linux_clip_write(const uint8_t *data, size_t len, const char *x11_display) {
    if (!data && len > 0) return -1;
    if (x11_display && x11_display[0] != '\0') {
        int32_t xrc = vein_platform_x11_clip_write(x11_display, data, len);
        if (xrc >= 0) return xrc;
    }
    int in_pipe[2];
    if (pipe(in_pipe) != 0) return -1;
    set_fd_cloexec(in_pipe[0]);
    set_fd_cloexec(in_pipe[1]);
    set_fd_nonblock(in_pipe[1]);

    pid_t pid = fork();
    if (pid < 0) {
        close(in_pipe[0]);
        close(in_pipe[1]);
        return -1;
    }
    if (pid == 0) {
        close(in_pipe[1]);
        (void)dup2(in_pipe[0], STDIN_FILENO);
        close(in_pipe[0]);
        int devnull = open("/dev/null", O_WRONLY);
        if (devnull >= 0) {
            (void)dup2(devnull, STDOUT_FILENO);
            (void)dup2(devnull, STDERR_FILENO);
            if (devnull > STDERR_FILENO) close(devnull);
        }
        if (x11_display && x11_display[0] != '\0') {
            (void)setenv("DISPLAY", x11_display, 1);
            char *const argv[] = { (char *)"xclip", (char *)"-selection", (char *)"clipboard", (char *)"-in", NULL };
            execvp("xclip", argv);
        } else {
            char *const argv[] = { (char *)"wl-copy", (char *)"--type", (char *)"text/plain;charset=utf-8", NULL };
            execvp("wl-copy", argv);
        }
        _exit(127);
    }

    close(in_pipe[0]);
    int wr_rc = (len == 0) ? 0 : write_all_clip(in_pipe[1], data, len);
    close(in_pipe[1]);

    int status = 0;
    int wait_rc = waitpid_bounded_ms(pid, &status, 500L);
    if (wr_rc != 0 || wait_rc != 0 || !WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        return -1;
    }
    return 0;
}

int32_t vein_platform_linux_clip_read(uint8_t *out_buf, size_t out_cap, const char *x11_display) {
    if (!out_buf || out_cap == 0 || out_cap > (size_t)INT_MAX) return -1;
    if (x11_display && x11_display[0] != '\0') {
        int32_t xrc = vein_platform_x11_clip_read(x11_display, out_buf, out_cap);
        if (xrc >= 0) return xrc;
    }
    int out_pipe[2];
    if (pipe(out_pipe) != 0) return -1;
    set_fd_cloexec(out_pipe[0]);
    set_fd_cloexec(out_pipe[1]);
    set_fd_nonblock(out_pipe[0]);

    pid_t pid = fork();
    if (pid < 0) {
        close(out_pipe[0]);
        close(out_pipe[1]);
        return -1;
    }
    if (pid == 0) {
        close(out_pipe[0]);
        int devnull = open("/dev/null", O_RDWR);
        if (devnull >= 0) {
            (void)dup2(devnull, STDIN_FILENO);
            (void)dup2(devnull, STDERR_FILENO);
            if (devnull > STDERR_FILENO) close(devnull);
        }
        (void)dup2(out_pipe[1], STDOUT_FILENO);
        close(out_pipe[1]);
        if (x11_display && x11_display[0] != '\0') {
            (void)setenv("DISPLAY", x11_display, 1);
            char *const argv[] = { (char *)"xclip", (char *)"-selection", (char *)"clipboard", (char *)"-out", NULL };
            execvp("xclip", argv);
        } else {
            char *const argv[] = { (char *)"wl-paste", (char *)"--no-newline", NULL };
            execvp("wl-paste", argv);
        }
        _exit(127);
    }

    close(out_pipe[1]);
    size_t total = 0;
    struct timespec start, now;
    (void)clock_gettime(CLOCK_MONOTONIC, &start);
    int timed_out = 0;

    for (;;) {
        if (total >= out_cap) break;
        (void)clock_gettime(CLOCK_MONOTONIC, &now);
        long elapsed_ms = (now.tv_sec - start.tv_sec) * 1000L + (now.tv_nsec - start.tv_nsec) / 1000000L;
        if (elapsed_ms >= 400L) {
            timed_out = 1;
            break;
        }
        int rem_ms = (int)(400L - elapsed_ms);
        struct pollfd pfd;
        pfd.fd = out_pipe[0];
        pfd.events = POLLIN;
        int pr = poll(&pfd, 1, rem_ms);
        if (pr < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (pr == 0) {
            timed_out = 1;
            break;
        }
        ssize_t n = read(out_pipe[0], out_buf + total, out_cap - total);
        if (n > 0) {
            total += (size_t)n;
        } else if (n == 0) {
            break;
        } else if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
            continue;
        } else {
            break;
        }
    }
    close(out_pipe[0]);
    if (timed_out) {
        (void)kill(pid, SIGKILL);
    }
    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) break;
    }
    if (timed_out) return -1;
    // Empty/non-text clipboard causes wl-paste to exit non-zero with 0 bytes.
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        return 0;
    }
    return (int32_t)total;
}

int32_t vein_platform_win_clip_write(const uint8_t *data, size_t len) {
    (void)data; (void)len; return -1;
}
int32_t vein_platform_win_clip_read(uint8_t *out_buf, size_t out_cap) {
    (void)out_buf; (void)out_cap; return -1;
}

int32_t vein_platform_linux_prefers_reduced_motion(void) {
    const char *prm = getenv("PREFERS_REDUCED_MOTION");
    if (prm && (strcmp(prm, "1") == 0 || strcmp(prm, "true") == 0)) {
        return 1;
    }
    const char *gtk = getenv("GTK_ENABLE_ANIMATIONS");
    if (gtk && (strcmp(gtk, "0") == 0 || strcmp(gtk, "false") == 0)) {
        return 1;
    }
    return 0;
}

int32_t vein_platform_linux_apply_update_and_restart(const char *staged_path, const char *target_path) {
    if (!staged_path || !target_path || staged_path[0] == '\0' || target_path[0] == '\0') {
        return -1;
    }
    // Defense-in-depth: never overwrite package-manager-owned locations.
    if (strncmp(target_path, "/nix/store/", 11) == 0 || strncmp(target_path, "/usr/", 5) == 0) {
        return -1;
    }
    char tmp_path[4096];
    int n = snprintf(tmp_path, sizeof(tmp_path), "%s.update.%ld", target_path, (long)getpid());
    if (n <= 0 || (size_t)n >= sizeof(tmp_path)) {
        return -1;
    }
    int src_fd = open(staged_path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (src_fd < 0) {
        return -1;
    }
    struct stat src_st;
    if (fstat(src_fd, &src_st) != 0 || !S_ISREG(src_st.st_mode)) {
        close(src_fd);
        return -1;
    }
    int dst_fd = open(tmp_path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0755);
    if (dst_fd < 0) {
        close(src_fd);
        return -1;
    }
    uint8_t buf[16384];
    ssize_t rd = 0;
    int copy_ok = 1;
    while ((rd = read(src_fd, buf, sizeof(buf))) != 0) {
        if (rd < 0) {
            if (errno == EINTR) continue;
            copy_ok = 0;
            break;
        }
        ssize_t off = 0;
        while (off < rd) {
            ssize_t wr = write(dst_fd, buf + off, (size_t)(rd - off));
            if (wr < 0) {
                if (errno == EINTR) continue;
                copy_ok = 0;
                break;
            }
            if (wr == 0) {
                copy_ok = 0;
                break;
            }
            off += wr;
        }
        if (!copy_ok) break;
    }
    close(src_fd);
    if (copy_ok) {
        while (fsync(dst_fd) != 0) {
            if (errno != EINTR) {
                copy_ok = 0;
                break;
            }
        }
    }
    if (close(dst_fd) != 0) {
        copy_ok = 0;
    }
    if (!copy_ok) {
        (void)unlink(tmp_path);
        return -1;
    }
    if (rename(tmp_path, target_path) != 0) {
        (void)unlink(tmp_path);
        return -1;
    }
    {
        char parent_buf[4096];
        size_t tlen = strlen(target_path);
        if (tlen > 0 && tlen < sizeof(parent_buf)) {
            memcpy(parent_buf, target_path, tlen + 1);
            char *slash = strrchr(parent_buf, '/');
            if (!slash) {
                parent_buf[0] = '.';
                parent_buf[1] = '\0';
            } else if (slash == parent_buf) {
                parent_buf[1] = '\0';
            } else {
                *slash = '\0';
            }
            int dir_fd = open(parent_buf, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
            if (dir_fd >= 0) {
                while (fsync(dir_fd) != 0 && errno == EINTR) {
                }
                close(dir_fd);
            }
        }
    }
    (void)unlink(staged_path);
    pid_t pid = fork();
    if (pid < 0) {
        return -1;
    }
    if (pid == 0) {
        (void)setsid();
        execl(target_path, target_path, (char *)NULL);
        _exit(127);
    }
    return 0;
}

int32_t vein_platform_linux_open_url(const char *url) {
    if (!url || url[0] == '\0') {
        return -1;
    }
    pid_t pid = fork();
    if (pid < 0) {
        return -1;
    }
    if (pid == 0) {
        (void)setsid();
        pid_t grand = fork();
        if (grand < 0) {
            _exit(127);
        }
        if (grand > 0) {
            _exit(0);
        }
        int devnull = open("/dev/null", O_RDWR | O_CLOEXEC);
        if (devnull >= 0) {
            (void)dup2(devnull, STDIN_FILENO);
            (void)dup2(devnull, STDOUT_FILENO);
            (void)dup2(devnull, STDERR_FILENO);
            if (devnull > STDERR_FILENO) {
                close(devnull);
            }
        }
        execlp("xdg-open", "xdg-open", url, (char *)NULL);
        _exit(127);
    }
    int status = 0;
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {
    }
    return (WIFEXITED(status) && WEXITSTATUS(status) == 0) ? 0 : -1;
}

int32_t vein_platform_win_prefers_reduced_motion(void) { return 0; }
int32_t vein_platform_win_apply_update_and_restart(const char *staged_path, const char *target_exe, int32_t is_installer) {
    (void)staged_path; (void)target_exe; (void)is_installer; return -1;
}
int32_t vein_platform_win_cleanup_old_exe(const char *target_exe) {
    (void)target_exe; return 0;
}
void vein_platform_win_attach_parent_console(void) {}
