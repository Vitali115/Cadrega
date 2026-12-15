#pragma once
#include <node_api.h>
#include <vector>
#include <cstring>

inline bool checked(napi_env env, napi_status status) {
  if (status == napi_ok) return true;
  if (status != napi_pending_exception) napi_throw_error(env, nullptr, "Native API operation failed");
  return false;
}
#define NAPI_CHECK(call) do { if (!checked(env, (call))) return nullptr; } while (0)

// Read the required length first: UTF-8 bytes need not equal JS characters.
inline NSString *utf8(napi_env env, napi_value value) {
  size_t length = 0;
  if (!checked(env, napi_get_value_string_utf8(env, value, nullptr, 0, &length))) return nil;
  if (length > 65536) { napi_throw_range_error(env, nullptr, "Native string is too long"); return nil; }
  std::vector<char> bytes(length + 1);
  size_t copied = 0;
  if (!checked(env, napi_get_value_string_utf8(env, value, bytes.data(), bytes.size(), &copied))) return nil;
  if (copied != length || std::memchr(bytes.data(), 0, length)) {
    napi_throw_type_error(env, nullptr, "Invalid native string"); return nil;
  }
  NSString *out = [[NSString alloc] initWithBytes:bytes.data() length:length encoding:NSUTF8StringEncoding];
  if (!out) napi_throw_type_error(env, nullptr, "Invalid UTF-8 string");
  return out;
}
