#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

/* blood/vein_platform/fs_private.c */
int vein_platform_fs_mkdir_private(const char *path);
int vein_platform_fs_read_private(const char *path, uint8_t *out_buf, size_t max_len);
int vein_platform_fs_write_atomic_private(const char *dir_path, const char *file_path, const uint8_t *data, size_t data_len);
int vein_platform_fs_stat(const char *path, uint64_t *out_len, uint64_t *out_dev, uint64_t *out_ino, int64_t *out_kind);
int vein_platform_fs_read_at(const char *path, uint64_t offset, uint8_t *out_buf, size_t cap);
int vein_platform_fs_append(const char *path, const uint8_t *data, size_t data_len);

/* blood/vein_trade/fs_private.c */
int vein_trade_fs_mkdir_private(const char *path);
int vein_trade_fs_read_private(const char *path, uint8_t *out_buf, size_t max_len);
int vein_trade_fs_write_atomic_private(const char *dir_path, const char *file_path, const uint8_t *data, size_t data_len);

/* blood/vein_chrome_sync/unix_ipc.c */
int vein_fs_mkdir_private(const char *path);
int vein_fs_read_private(const char *path, uint8_t *out_buf, size_t max_len);
int vein_fs_write_atomic_private(const char *dir_path, const char *file_path, const uint8_t *data, size_t data_len);
int vein_unix_send(const char *sock_path, const uint8_t *payload, size_t payload_len);

/* blood/vein_platform/linux_runtime.c */
int32_t vein_platform_wake_open(uint64_t *out_tok);
int32_t vein_platform_wake_fd(uint64_t tok);
int32_t vein_platform_wake_signal(uint64_t tok);
int32_t vein_platform_wake_drain(uint64_t tok);
int32_t vein_platform_wake_wait_ms(uint64_t tok, int32_t timeout_ms);
int32_t vein_platform_wake_close(uint64_t tok);
int32_t vein_platform_suspend_idle_gpu(void);
int32_t vein_platform_arm_gpu_suspend_snapshot(void);
int32_t vein_platform_trim_idle_gpu(void);
int32_t vein_platform_malloc_trim_zero(void);
typedef struct {
    uint64_t pid;
    int32_t  pidfd;
    int32_t  pad;
} VeinNativeChild;
int32_t vein_platform_spawn_self_arg(const char *arg, VeinNativeChild *out_child);
int32_t vein_platform_poll_child(uint64_t pid);
int32_t vein_platform_stop_child(uint64_t pid, int32_t pidfd);

#define CHECK(cond, msg)                                                       \
    do {                                                                       \
        if (!(cond)) {                                                         \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, (msg));    \
            return 1;                                                          \
        }                                                                      \
    } while (0)

typedef struct {
    char path[256];
    int listen_fd;
    char received[256];
    size_t received_len;
    int status;
} LoopbackServer;

static void *loopback_server_main(void *arg) {
    LoopbackServer *srv = (LoopbackServer *)arg;
    int cfd = accept(srv->listen_fd, NULL, NULL);
    if (cfd < 0) {
        srv->status = -1;
        return NULL;
    }
    ssize_t n;
    do {
        n = recv(cfd, srv->received, sizeof(srv->received) - 1, 0);
    } while (n < 0 && errno == EINTR);
    if (n <= 0) {
        close(cfd);
        srv->status = -2;
        return NULL;
    }
    srv->received_len = (size_t)n;
    srv->received[n] = '\0';
    const char *reply = "{\"ok\":true}";
    size_t rlen = strlen(reply);
    ssize_t s;
    do {
        s = send(cfd, reply, rlen, 0);
    } while (s < 0 && errno == EINTR);
    close(cfd);
    srv->status = (s == (ssize_t)rlen) ? 0 : -3;
    return NULL;
}

static void join_path(char *out, size_t cap, const char *a, const char *b) {
    int n = snprintf(out, cap, "%s/%s", a, b);
    if (n <= 0 || (size_t)n >= cap) {
        fprintf(stderr, "FAIL: path overflow\n");
        exit(1);
    }
}

static int test_platform_fs(const char *root) {
    char dir[512];
    char nested[512];
    char file[512];
    char link_path[512];
    join_path(dir, sizeof(dir), root, "platform");
    join_path(nested, sizeof(nested), dir, "sub");
    join_path(file, sizeof(file), nested, "settings.json");
    join_path(link_path, sizeof(link_path), nested, "settings.link");

    CHECK(vein_platform_fs_mkdir_private(NULL) == -1, "mkdir NULL");
    CHECK(vein_platform_fs_mkdir_private(nested) == 0, "mkdir nested");
    struct stat st;
    CHECK(lstat(nested, &st) == 0 && S_ISDIR(st.st_mode), "nested is dir");
    CHECK((st.st_mode & 0777) == 0700, "nested mode 0700");

    uint8_t buf[64];
    CHECK(vein_platform_fs_read_private(NULL, buf, sizeof(buf)) == -1, "read NULL path");
    CHECK(vein_platform_fs_read_private(file, NULL, sizeof(buf)) == -1, "read NULL buf");
    CHECK(vein_platform_fs_read_private(file, buf, 0) == -1, "read 0 len");
    CHECK(vein_platform_fs_read_private(file, buf, sizeof(buf)) == 0, "read missing returns 0");

    const char *payload = "{\"league\":\"Dawn\"}";
    size_t plen = strlen(payload);
    CHECK(vein_platform_fs_write_atomic_private(nested, file, (const uint8_t *)payload, plen) == 0,
          "write_atomic_private");
    CHECK(lstat(file, &st) == 0 && S_ISREG(st.st_mode), "file is regular");
    CHECK((st.st_mode & 0777) == 0600, "file mode 0600");

    memset(buf, 0, sizeof(buf));
    CHECK(vein_platform_fs_read_private(file, buf, sizeof(buf)) == (int)plen, "read exact len");
    CHECK(memcmp(buf, payload, plen) == 0, "read exact bytes");
    CHECK(vein_platform_fs_read_private(file, buf, plen - 1) == -2, "read overflow returns -2");

    CHECK(symlink(file, link_path) == 0, "create symlink");
    CHECK(vein_platform_fs_read_private(link_path, buf, sizeof(buf)) == -1, "read symlink refused");
    CHECK(vein_platform_fs_read_private(nested, buf, sizeof(buf)) == -1, "read dir refused");

    uint64_t len = 0, dev = 0, ino = 0;
    int64_t kind = -1;
    CHECK(vein_platform_fs_stat(nested, &len, &dev, &ino, &kind) == 0 && kind == 3, "stat dir == 3");
    CHECK(vein_platform_fs_stat(file, &len, &dev, &ino, &kind) == 0 && kind == 1 && len == plen,
          "stat reg == 1");
    CHECK(vein_platform_fs_stat(link_path, &len, &dev, &ino, &kind) == 0 && kind == 2,
          "stat symlink == 2");
    char missing[512];
    join_path(missing, sizeof(missing), nested, "nope");
    CHECK(vein_platform_fs_stat(missing, &len, &dev, &ino, &kind) == 0 && kind == 0,
          "stat missing == 0");

    memset(buf, 0, sizeof(buf));
    CHECK(vein_platform_fs_read_at(file, 2, buf, 6) == 6, "read_at 6 bytes");
    CHECK(memcmp(buf, "league", 6) == 0, "read_at matches slice");
    CHECK(vein_platform_fs_read_at(link_path, 0, buf, 4) == -1, "read_at symlink refused");

    const char *extra = "\n";
    CHECK(vein_platform_fs_append(file, (const uint8_t *)extra, 1) == 0, "append newline");
    CHECK(vein_platform_fs_append(link_path, (const uint8_t *)extra, 1) == -1,
          "append symlink refused");
    memset(buf, 0, sizeof(buf));
    CHECK(vein_platform_fs_read_private(file, buf, sizeof(buf)) == (int)(plen + 1),
          "read after append");
    CHECK(buf[plen] == '\n', "appended byte present");

    (void)unlink(link_path);
    (void)unlink(file);
    (void)rmdir(nested);
    (void)rmdir(dir);
    return 0;
}

static int test_trade_fs(const char *root) {
    char dir[512];
    char file[512];
    char link_path[512];
    join_path(dir, sizeof(dir), root, "trade");
    join_path(file, sizeof(file), dir, "creds.json");
    join_path(link_path, sizeof(link_path), dir, "creds.link");

    CHECK(vein_trade_fs_mkdir_private(dir) == 0, "trade mkdir_private");
    struct stat st;
    CHECK(lstat(dir, &st) == 0 && (st.st_mode & 0777) == 0700, "trade dir 0700");

    uint8_t buf[64];
    CHECK(vein_trade_fs_read_private(file, buf, sizeof(buf)) == 0, "trade read missing == 0");

    const char *p1 = "cookie=abc";
    const char *p2 = "cookie=defgh";
    CHECK(vein_trade_fs_write_atomic_private(dir, file, (const uint8_t *)p1, strlen(p1)) == 0,
          "trade write p1");
    CHECK(lstat(file, &st) == 0 && (st.st_mode & 0777) == 0600, "trade file 0600");
    CHECK(vein_trade_fs_write_atomic_private(dir, file, (const uint8_t *)p2, strlen(p2)) == 0,
          "trade overwrite p2");

    memset(buf, 0, sizeof(buf));
    CHECK(vein_trade_fs_read_private(file, buf, sizeof(buf)) == (int)strlen(p2), "trade read p2");
    CHECK(memcmp(buf, p2, strlen(p2)) == 0, "trade bytes p2");
    CHECK(vein_trade_fs_read_private(file, buf, 4) == -2, "trade overflow == -2");

    CHECK(symlink(file, link_path) == 0, "trade symlink");
    CHECK(vein_trade_fs_read_private(link_path, buf, sizeof(buf)) == -1, "trade symlink refused");

    (void)unlink(link_path);
    (void)unlink(file);
    (void)rmdir(dir);
    return 0;
}

static int test_chrome_sync_ipc(const char *root) {
    char dir[512];
    char file[512];
    char link_path[512];
    join_path(dir, sizeof(dir), root, "sync");
    join_path(file, sizeof(file), dir, "cred.json");
    join_path(link_path, sizeof(link_path), dir, "cred.link");

    CHECK(vein_fs_mkdir_private(dir) == 0, "sync mkdir_private");
    const char *payload = "{\"sid\":\"ok\"}";
    size_t plen = strlen(payload);
    CHECK(vein_fs_write_atomic_private(dir, file, (const uint8_t *)payload, plen) == 0,
          "sync write_atomic_private");
    struct stat st;
    CHECK(lstat(file, &st) == 0 && (st.st_mode & 0777) == 0600, "sync file 0600");

    uint8_t buf[64];
    memset(buf, 0, sizeof(buf));
    CHECK(vein_fs_read_private(file, buf, sizeof(buf)) == (int)plen, "sync read len");
    CHECK(memcmp(buf, payload, plen) == 0, "sync read bytes");
    CHECK(vein_fs_read_private(file, buf, 4) == -2, "sync overflow == -2");
    CHECK(symlink(file, link_path) == 0, "sync symlink");
    CHECK(vein_fs_read_private(link_path, buf, sizeof(buf)) == -1, "sync symlink refused");

    CHECK(vein_unix_send(NULL, (const uint8_t *)"x", 1) == -1, "unix_send NULL path");
    CHECK(vein_unix_send("/tmp/nonexistent-vein-sock", NULL, 1) == -1, "unix_send NULL payload");
    CHECK(vein_unix_send("/tmp/nonexistent-vein-sock", (const uint8_t *)"x", 0) == -1,
          "unix_send 0 len");

    LoopbackServer srv;
    memset(&srv, 0, sizeof(srv));
    int n = snprintf(srv.path, sizeof(srv.path), "%s/loop.sock", dir);
    CHECK(n > 0 && (size_t)n < sizeof(srv.path), "sock path fits");
    CHECK(vein_unix_send(srv.path, (const uint8_t *)"ping", 4) == -1,
          "unix_send missing socket == -1");

    srv.listen_fd = socket(AF_UNIX, SOCK_STREAM, 0);
    CHECK(srv.listen_fd >= 0, "create AF_UNIX socket");
    struct sockaddr_un addr;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    CHECK(strlen(srv.path) < sizeof(addr.sun_path), "sock path fits sun_path");
    memcpy(addr.sun_path, srv.path, strlen(srv.path) + 1);
    CHECK(bind(srv.listen_fd, (struct sockaddr *)&addr, sizeof(addr)) == 0, "bind AF_UNIX");
    CHECK(listen(srv.listen_fd, 1) == 0, "listen AF_UNIX");

    pthread_t th;
    CHECK(pthread_create(&th, NULL, loopback_server_main, &srv) == 0, "spawn server thread");
    const char *msg = "{\"cmd\":\"ping\"}";
    int rc = vein_unix_send(srv.path, (const uint8_t *)msg, strlen(msg));
    (void)pthread_join(th, NULL);
    close(srv.listen_fd);
    (void)unlink(srv.path);

    CHECK(rc == 0, "unix_send loopback succeeded");
    CHECK(srv.status == 0, "server thread status == 0");
    CHECK(srv.received_len == strlen(msg) && memcmp(srv.received, msg, srv.received_len) == 0,
          "server received exact payload");

    (void)unlink(link_path);
    (void)unlink(file);
    (void)rmdir(dir);
    return 0;
}

static int test_linux_runtime_wake(void) {
    CHECK(vein_platform_wake_open(NULL) == -1, "wake_open NULL");
    CHECK(vein_platform_wake_fd(0) == -1, "wake_fd 0");
    CHECK(vein_platform_wake_close(0) == 0, "wake_close 0 idempotent");
    uint64_t tok = 0;
    CHECK(vein_platform_wake_open(&tok) == 0 && tok != 0, "wake_open ok");
    int fd = vein_platform_wake_fd(tok);
    CHECK(fd >= 0, "wake_fd >= 0");
    CHECK(vein_platform_wake_wait_ms(tok, 0) == 0, "wake initially idle");
    CHECK(vein_platform_wake_signal(tok) == 0, "wake_signal ok");
    CHECK(vein_platform_wake_wait_ms(tok, 50) == 1, "wake readable after signal");
    CHECK(vein_platform_wake_drain(tok) == 0, "wake_drain ok");
    CHECK(vein_platform_wake_wait_ms(tok, 0) == 0, "wake idle after drain");
    CHECK(vein_platform_wake_close(tok) == 0, "wake_close ok");
    CHECK(vein_platform_wake_fd(tok) == -1, "stale wake_fd == -1");
    CHECK(vein_platform_wake_signal(tok) == -1, "stale wake_signal fails");
    CHECK(vein_platform_wake_drain(tok) == -1, "stale wake_drain fails");
    CHECK(vein_platform_wake_wait_ms(tok, 0) == -1, "stale wake_wait fails");
    CHECK(vein_platform_suspend_idle_gpu() == 0, "weak suspend_idle_gpu returns 0");
    CHECK(vein_platform_arm_gpu_suspend_snapshot() == 0, "weak arm_snapshot returns 0");
    CHECK(vein_platform_trim_idle_gpu() == 0, "weak trim_idle_gpu returns 0");
    (void)vein_platform_malloc_trim_zero();
    VeinNativeChild ch;
    memset(&ch, 0x55, sizeof(ch));
    CHECK(vein_platform_spawn_self_arg(NULL, &ch) == -1 && ch.pid == 0 && ch.pidfd == -1, "spawn NULL arg");
    CHECK(vein_platform_spawn_self_arg("", &ch) == -1 && ch.pid == 0 && ch.pidfd == -1, "spawn empty arg");
    CHECK(vein_platform_spawn_self_arg("--0123456789012345678901234567890123456789012345678901234567890123456789", &ch) == -1, "spawn oversized arg");
    CHECK(vein_platform_spawn_self_arg("--splash", NULL) == -1, "spawn NULL out");
    CHECK(vein_platform_poll_child(0) == 1, "poll_child 0 == 1");
    CHECK(vein_platform_stop_child(0, -1) == 0, "stop_child 0 == 0");
    return 0;
}

int main(void) {
    char tmpl[] = "/tmp/vein_c_test_XXXXXX";
    char *root = mkdtemp(tmpl);
    if (!root) {
        perror("mkdtemp");
        return 1;
    }
    int fail = 0;
    fail |= test_platform_fs(root);
    fail |= test_trade_fs(root);
    fail |= test_chrome_sync_ipc(root);
    fail |= test_linux_runtime_wake();
    (void)rmdir(root);
    if (fail) {
        return 1;
    }
    puts("ok: test_c_shims");
    return 0;
}
