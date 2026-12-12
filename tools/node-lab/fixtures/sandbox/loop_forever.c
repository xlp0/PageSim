#include <stdio.h>
#include <unistd.h>

int main(void) {
    pid_t pid = fork();
    if (pid == 0) {
        for (;;) {
            sleep(60);
        }
    }
    if (pid > 0) {
        printf("READY:%ld\n", (long)pid);
        fflush(stdout);
    }
    for (;;) {
        sleep(60);
    }
    return 0;
}
