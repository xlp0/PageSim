#include <stdio.h>

int main(int argc, char **argv) {
    const char *msg = argc > 1 ? argv[1] : "approved";
    printf("{\"cases\":1,\"passed\":1,\"echo\":\"%s\"}\n", msg);
    return 0;
}
