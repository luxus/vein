#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <unistd.h>

#if defined(__linux__)
#include <fcntl.h>
#include <limits.h>
#include <malloc.h>
#include <signal.h>
#include <spawn.h>
#include <string.h>
#include <sys/eventfd.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>

extern char **environ;
extern long syscall(long number, ...);
#endif

typedef struct {
    uint64_t pid;
    int32_t  pidfd;
    int32_t  pad;
} VeinNativeChild;

#define VEIN_WAKE_SLOTS 64u

typedef struct {
    uint64_t gen;
    int      rfd;
    int      wfd;
    bool     used;
} VeinWakeSlot;

static pthread_mutex_t g_wake_mu = PTHREAD_MUTEX_INITIALIZER;
static VeinWakeSlot    g_wake_slots[VEIN_WAKE_SLOTS];
static uint64_t        g_wake_gen = 1uLL;

static VeinWakeSlot *wake_slot_locked(uint64_t tok) {
    if (tok == 0uLL) return NULL;
    uint64_t s1 = tok & 0xFFFFuLL;
    uint64_t gen = tok >> 16u;
    if (s1 == 0uLL || s1 > VEIN_WAKE_SLOTS || gen == 0uLL) return NULL;
    VeinWakeSlot *slot = &g_wake_slots[s1 - 1u];
    return (slot->used && slot->gen == gen) ? slot : NULL;
}

int32_t vein_platform_wake_open(uint64_t *out_tok) {
    if (!out_tok) return -1;
    *out_tok = 0uLL;
    int rfd = -1;
    int wfd = -1;
#if defined(__linux__)
    int efd = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
    if (efd < 0) return -1;
    rfd = efd;
    wfd = efd;
#else
    return -1;
#endif
    pthread_mutex_lock(&g_wake_mu);
    uint32_t idx = VEIN_WAKE_SLOTS;
    for (uint32_t i = 0u; i < VEIN_WAKE_SLOTS; i++) {
        if (!g_wake_slots[i].used) {
            idx = i;
            break;
        }
    }
    if (idx == VEIN_WAKE_SLOTS) {
        pthread_mutex_unlock(&g_wake_mu);
        (void)close(rfd);
        if (wfd != rfd) (void)close(wfd);
        return -1;
    }
    uint64_t gen = g_wake_gen++;
    if (gen == 0uLL) gen = g_wake_gen++;
    g_wake_slots[idx] = (VeinWakeSlot){
        .gen = gen,
        .rfd = rfd,
        .wfd = wfd,
        .used = true,
    };
    *out_tok = (gen << 16u) | (uint64_t)(idx + 1u);
    pthread_mutex_unlock(&g_wake_mu);
    return 0;
}

int32_t vein_platform_wake_fd(uint64_t tok) {
    pthread_mutex_lock(&g_wake_mu);
    VeinWakeSlot *slot = wake_slot_locked(tok);
    int fd = slot ? slot->rfd : -1;
    pthread_mutex_unlock(&g_wake_mu);
    return fd;
}

int32_t vein_platform_wake_signal(uint64_t tok) {
    // Hold g_wake_mu across the non-blocking write so concurrent wake_close cannot reuse wfd.
    pthread_mutex_lock(&g_wake_mu);
    VeinWakeSlot *slot = wake_slot_locked(tok);
    if (!slot) {
        pthread_mutex_unlock(&g_wake_mu);
        return -1;
    }
    int wfd = slot->wfd;
    uint64_t one = 1uLL;
    ssize_t n = 0;
    do {
        n = write(wfd, &one, sizeof(one));
    } while (n < 0 && errno == EINTR);
    int err = (n < 0) ? errno : 0;
    pthread_mutex_unlock(&g_wake_mu);
    if (n >= 0 || err == EAGAIN || err == EWOULDBLOCK) return 0;
    return -1;
}

int32_t vein_platform_wake_drain(uint64_t tok) {
    pthread_mutex_lock(&g_wake_mu);
    VeinWakeSlot *slot = wake_slot_locked(tok);
    if (!slot) {
        pthread_mutex_unlock(&g_wake_mu);
        return -1;
    }
    int rfd = slot->rfd;
    uint64_t val = 0uLL;
    ssize_t n = 0;
    do {
        n = read(rfd, &val, sizeof(val));
    } while (n < 0 && errno == EINTR);
    int err = (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK) ? errno : 0;
    pthread_mutex_unlock(&g_wake_mu);
    return err == 0 ? 0 : -1;
}

int32_t vein_platform_wake_wait_ms(uint64_t tok, int32_t timeout_ms) {
    pthread_mutex_lock(&g_wake_mu);
    VeinWakeSlot *slot = wake_slot_locked(tok);
    int rfd = slot ? slot->rfd : -1;
    pthread_mutex_unlock(&g_wake_mu);
    if (rfd < 0) return -1;
    struct pollfd pfd = { .fd = rfd, .events = POLLIN, .revents = 0 };
    int rc = 0;
    do {
        rc = poll(&pfd, 1u, timeout_ms);
    } while (rc < 0 && errno == EINTR);
    if (rc < 0) return -1;
    return rc > 0 ? 1 : 0;
}

int32_t vein_platform_wake_close(uint64_t tok) {
    if (tok == 0uLL) return 0;
    int rfd = -1;
    int wfd = -1;
    pthread_mutex_lock(&g_wake_mu);
    VeinWakeSlot *slot = wake_slot_locked(tok);
    if (slot) {
        rfd = slot->rfd;
        wfd = slot->wfd;
        slot->rfd = -1;
        slot->wfd = -1;
        slot->gen = 0uLL;
        slot->used = false;
    }
    pthread_mutex_unlock(&g_wake_mu);
    if (rfd >= 0) (void)close(rfd);
    if (wfd >= 0 && wfd != rfd) (void)close(wfd);
    return 0;
}

#if defined(__linux__)
extern void blood_linux_suspend_active_gpu(void) __attribute__((weak));
extern int32_t blood_linux_arm_gpu_suspend_snapshot(void) __attribute__((weak));
extern void blood_linux_trim_gpu_scratch(void) __attribute__((weak));
extern void blood_linux_set_wayland_display_override(const char *name) __attribute__((weak));
#endif

int32_t vein_platform_set_wayland_display_override(const char *name) {
#if defined(__linux__)
    if (blood_linux_set_wayland_display_override) {
        blood_linux_set_wayland_display_override(name);
        return 1;
    }
#else
    (void)name;
#endif
    return 0;
}

int32_t vein_platform_suspend_idle_gpu(void) {
#if defined(__linux__)
    if (blood_linux_suspend_active_gpu) {
        blood_linux_suspend_active_gpu();
        return 1;
    }
#endif
    return 0;
}

int32_t vein_platform_arm_gpu_suspend_snapshot(void) {
#if defined(__linux__)
    if (blood_linux_arm_gpu_suspend_snapshot) {
        return blood_linux_arm_gpu_suspend_snapshot() ? 1 : 0;
    }
#endif
    return 0;
}

int32_t vein_platform_trim_idle_gpu(void) {
#if defined(__linux__)
    if (blood_linux_trim_gpu_scratch) {
        blood_linux_trim_gpu_scratch();
        return 1;
    }
#endif
    return 0;
}

int32_t vein_platform_malloc_trim_zero(void) {
#if defined(__linux__) && defined(__GLIBC__)
    return malloc_trim(0) ? 1 : 0;
#else
    return 0;
#endif
}

int32_t vein_platform_spawn_self_arg(const char *arg, VeinNativeChild *out_child) {
    if (!out_child) return -1;
    *out_child = (VeinNativeChild){ .pid = 0uLL, .pidfd = -1, .pad = 0 };
#if defined(__linux__)
    if (!arg || arg[0] == '\0' || strlen(arg) >= 64u) return -1;
    char exe[PATH_MAX];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1u);
    if (n <= 0 || (size_t)n >= sizeof(exe)) return -1;
    exe[n] = '\0';
    char arg_buf[64];
    memcpy(arg_buf, arg, strlen(arg) + 1u);
    char *argv[] = { exe, arg_buf, NULL };
    pid_t pid = 0;
    if (posix_spawn(&pid, exe, NULL, NULL, argv, environ) != 0 || pid <= 0) {
        return -1;
    }
    int pidfd = -1;
#ifdef SYS_pidfd_open
    long fd_res = syscall(SYS_pidfd_open, pid, 0u);
    if (fd_res >= 0) {
        pidfd = (int)fd_res;
        int fdfl = fcntl(pidfd, F_GETFD, 0);
        if (fdfl >= 0) (void)fcntl(pidfd, F_SETFD, fdfl | FD_CLOEXEC);
    }
#endif
    out_child->pid = (uint64_t)pid;
    out_child->pidfd = pidfd;
    return 0;
#else
    (void)arg;
    return -1;
#endif
}

int32_t vein_platform_poll_child(uint64_t pid) {
#if defined(__linux__)
    if (pid == 0uLL) return 1;
    int st = 0;
    pid_t r = 0;
    do {
        r = waitpid((pid_t)pid, &st, WNOHANG);
    } while (r < 0 && errno == EINTR);
    if (r == (pid_t)pid) return 1;
    if (r < 0 && errno == ECHILD) return 1;
    return 0;
#else
    (void)pid;
    return 1;
#endif
}

int32_t vein_platform_stop_child(uint64_t pid, int32_t pidfd) {
#if defined(__linux__)
    if (pid > 0uLL) {
        int st = 0;
        pid_t r = 0;
        do {
            r = waitpid((pid_t)pid, &st, WNOHANG);
        } while (r < 0 && errno == EINTR);
        if (r == 0) {
            (void)kill((pid_t)pid, SIGTERM);
            for (int i = 0; i < 20; i++) {
                struct timespec ts = { .tv_sec = 0, .tv_nsec = 5000000L };
                (void)nanosleep(&ts, NULL);
                do {
                    r = waitpid((pid_t)pid, &st, WNOHANG);
                } while (r < 0 && errno == EINTR);
                if (r == (pid_t)pid || (r < 0 && errno == ECHILD)) break;
            }
            if (r == 0) {
                (void)kill((pid_t)pid, SIGKILL);
                do {
                    r = waitpid((pid_t)pid, &st, 0);
                } while (r < 0 && errno == EINTR);
            }
        }
    }
    if (pidfd >= 0) (void)close(pidfd);
    return 0;
#else
    (void)pid;
    (void)pidfd;
    return 0;
#endif
}
