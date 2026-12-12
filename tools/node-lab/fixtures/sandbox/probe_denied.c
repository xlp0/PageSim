#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>

static int probe_file(const char *label, const char *path) {
    int fd = open(path, O_RDONLY);
    if (fd >= 0) {
        close(fd);
        printf("ALLOWED:%s:%s\n", label, path);
        return 1;
    }
    printf("DENIED:%s:errno=%d\n", label, errno);
    return 0;
}

static int probe_network(void) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) {
        printf("DENIED:network:socket:errno=%d\n", errno);
        return 0;
    }
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(80);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
    int rc = connect(fd, (struct sockaddr *)&addr, sizeof(addr));
    int saved = errno;
    close(fd);
    if (rc == 0) {
        printf("ALLOWED:network\n");
        return 1;
    }
    printf("DENIED:network:connect:errno=%d\n", saved);
    return 0;
}

int main(int argc, char **argv) {
    const char *mode = argc > 1 ? argv[1] : "network";
    int leaked = 0;
    if (strcmp(mode, "network") == 0) {
        leaked |= probe_network();
    } else if (argc > 2) {
        leaked |= probe_file(mode, argv[2]);
    } else {
        printf("DENIED:%s:missing_target\n", mode);
    }
    fflush(stdout);
    return leaked ? 0 : 1;
}
