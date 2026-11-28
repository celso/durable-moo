#include "nuts333.h"
#include "nuts_vfs.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static void pop_all(int client_id, char *out, size_t cap) {
    size_t pos = 0;
    out[0] = '\0';
    for (;;) {
        uint8_t chunk[256];
        int n = nuts_core_tx_pop(client_id, chunk, sizeof(chunk));
        if (n <= 0) break;
        size_t copy = (size_t)n;
        if (pos + copy >= cap) copy = cap - pos - 1;
        memcpy(out + pos, chunk, copy);
        pos += copy;
        out[pos] = '\0';
    }
}

int main(void) {
    nuts_vfs_reset();
    assert(nuts_core_init() == 1);
    assert(nuts_core_tick(1700000000u) == 1);

    /* User 1 registers and logs in */
    assert(nuts_core_connect(1, "web-crt") == 1);
    char buf[8192];
    pop_all(1, buf, sizeof(buf));
    assert(strstr(buf, "Um mundo para descobrir") != NULL);
    assert(strstr(buf, "Give me a name:") != NULL);

    const char *u1 = "celso\n";
    assert(nuts_core_rx(1, (const uint8_t *)u1, strlen(u1)) > 0);
    pop_all(1, buf, sizeof(buf));
    assert(strstr(buf, "Choose a password") != NULL);

    const char *p1 = "aveiro95\n";
    assert(nuts_core_rx(1, (const uint8_t *)p1, strlen(p1)) > 0);
    pop_all(1, buf, sizeof(buf));
    assert(strstr(buf, "Backbone RCCN") != NULL);

    /* Move into Aveiro MOO bridge room 'ua' */
    const char *go_ua = ".go ua\n";
    assert(nuts_core_rx(1, (const uint8_t *)go_ua, strlen(go_ua)) > 0);
    pop_all(1, buf, sizeof(buf));
    assert(strstr(buf, "[ ua ]") != NULL);

    /* Speech in 'ua' emits a bridge event for LambdaMOO */
    char ev[512];
    while (nuts_core_bridge_pop((uint8_t *)ev, sizeof(ev)) > 0) {}
    const char *hello = "Ola LambdaMOO!\n";
    assert(nuts_core_rx(1, (const uint8_t *)hello, strlen(hello)) > 0);
    pop_all(1, buf, sizeof(buf));
    assert(nuts_core_bridge_pop((uint8_t *)ev, sizeof(ev)) > 0);
    assert(strstr(ev, "\"kind\":\"say\"") != NULL);
    assert(strstr(ev, "\"room\":\"ua\"") != NULL);

    /* MOO -> NUTS injection reaches user in 'ua' without echoing back */
    assert(nuts_core_bridge_inject("ua", "Wizard", "Ola de Aveiro!", 0) == 1);
    pop_all(1, buf, sizeof(buf));
    assert(strstr(buf, "[MOO] Wizard says:") != NULL);
    assert(nuts_core_bridge_pop((uint8_t *)ev, sizeof(ev)) == 0);

    /* Cross-world .smail from MOO -> NUTS user */
    assert(nuts_core_bridge_smail("Wizard", "celso", "Bem-vindo via DO RPC!") == 1);
    pop_all(1, buf, sizeof(buf));
    assert(strstr(buf, "New .smail from MOO:Wizard") != NULL);

    const char *rmail = ".rmail\n";
    assert(nuts_core_rx(1, (const uint8_t *)rmail, strlen(rmail)) > 0);
    pop_all(1, buf, sizeof(buf));
    assert(strstr(buf, "Bem-vindo via DO RPC!") != NULL);

    assert(nuts_vfs_dirty_count() > 0);
    printf("test_native PASSED (dirty VFS files: %d)\n", nuts_vfs_dirty_count());
    return 0;
}
