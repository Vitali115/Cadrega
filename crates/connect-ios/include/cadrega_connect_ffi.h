#ifndef CADREGA_CONNECT_FFI_H
#define CADREGA_CONNECT_FFI_H
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif
/* Every result is owned UTF-8 JSON {"ok": value} or {"error": message}.
 * Release exactly once with cadrega_connect_free_string. Strings passed in
 * must be valid NUL-terminated UTF-8 and seed must point to len bytes.
 * Initialize once at startup. All functions are thread safe. */
char *cadrega_connect_generate_seed(void);
char *cadrega_connect_init(const uint8_t *seed, size_t len);
char *cadrega_connect_pair_start(const char *code, const char *relay_url, const char *device_name);
char *cadrega_connect_pair_status(uint64_t handle);
char *cadrega_connect_pair_confirm(uint64_t handle, bool approved);
/* After saving state, acknowledge durable storage of its computer object. */
char *cadrega_connect_pair_saved(uint64_t handle, bool kept);
char *cadrega_connect_pair_cancel(uint64_t handle);
char *cadrega_connect_pair_release(uint64_t handle);
char *cadrega_connect_bridge_add_computer(const char *config_json);
char *cadrega_connect_bridge_status_json(void);
char *cadrega_connect_bridge_remove_computer(const char *id);
char *cadrega_connect_bridge_open_screen_tunnel(const char *id);
char *cadrega_connect_bridge_close_screen_tunnel(const char *id);
void cadrega_connect_free_string(char *result);
#ifdef __cplusplus
}
#endif
#endif
