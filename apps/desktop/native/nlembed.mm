// Apple's contextual embeddings for search by meaning (macOS 14+): one vector
// per text, the mean of its tokens. Loaded by the search process alone, which
// runs at background priority (packages/semantic/src/engines.ts).
#import <Foundation/Foundation.h>
#import <NaturalLanguage/NaturalLanguage.h>
#include <node_api.h>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

API_AVAILABLE(macos(14.0)) static NLContextualEmbedding *model() {
  static NLContextualEmbedding *embedding = [NLContextualEmbedding contextualEmbeddingWithLanguage:NLLanguageItalian];
  return embedding;
}
static napi_value throwError(napi_env env, const char *message) {
  napi_throw_error(env, nullptr, message);
  return nullptr;
}
static napi_value Available(napi_env env, napi_callback_info) {
  bool result = false;
  if (@available(macOS 14.0, *)) result = model() != nil;
  napi_value value;
  napi_get_boolean(env, result, &value);
  return value;
}
struct AssetRequest {
  std::mutex mutex;
  std::condition_variable changed;
  bool done = false;
  std::string failure;
};

static std::chrono::milliseconds assetTimeout() {
  const char *value = std::getenv("CADREGA_NLEMBED_ASSET_TIMEOUT_MS");
  if (value) {
    char *end = nullptr;
    const long ms = std::strtol(value, &end, 10);
    if (*end == '\0' && ms > 0 && ms <= 120000) return std::chrono::milliseconds(ms);
  }
  return std::chrono::seconds(20);
}

static napi_value Prepare(napi_env env, napi_callback_info) {
  if (@available(macOS 14.0, *)) {
    NLContextualEmbedding *embedding = model();
    if (!embedding) return throwError(env, "No Apple embedding for Italian on this Mac");
    if (!embedding.hasAvailableAssets) {
      // The block owns a copy. Apple may finish after the worker has timed out;
      // only the waiting thread ever touches the JS environment.
      auto request = std::make_shared<AssetRequest>();
      [embedding requestEmbeddingAssetsWithCompletionHandler:^(NLContextualEmbeddingAssetsResult result, NSError *error) {
        std::string failure;
        if (result != NLContextualEmbeddingAssetsResultAvailable) {
          failure = error.localizedDescription.UTF8String ?: "";
          if (failure.empty()) failure = "Apple's embedding assets are not available";
        }
        {
          std::lock_guard<std::mutex> lock(request->mutex);
          request->failure = std::move(failure);
          request->done = true;
        }
        request->changed.notify_one();
      }];
      std::unique_lock<std::mutex> lock(request->mutex);
      if (!request->changed.wait_for(lock, assetTimeout(), [&] { return request->done; }))
        return throwError(env, "Timed out waiting for Apple's embedding assets");
      if (!request->failure.empty()) return throwError(env, request->failure.c_str());
    }
    NSError *error = nil;
    if (![embedding loadWithError:&error]) return throwError(env, error ? error.localizedDescription.UTF8String : "Could not load Apple's embedding");
    return nullptr;
  }
  return throwError(env, "Apple's embeddings need macOS 14 or later");
}
static napi_value Embed(napi_env env, napi_callback_info info) {
  if (@available(macOS 14.0, *)) {
    size_t count = 1;
    napi_value argument;
    napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr);
    size_t length = 0;
    napi_get_value_string_utf8(env, argument, nullptr, 0, &length);
    std::string utf8(length + 1, '\0');
    napi_get_value_string_utf8(env, argument, utf8.data(), length + 1, &length);
    NLContextualEmbedding *embedding = model();
    const size_t dimension = embedding.dimension;
    std::vector<double> sum(dimension, 0.0);
    __block double tokens = 0;
    double *totals = sum.data();
    @autoreleasepool {
      NSString *text = [NSString stringWithUTF8String:utf8.c_str()] ?: @"";
      NSError *error = nil;
      NLContextualEmbeddingResult *result = [embedding embeddingResultForString:text language:NLLanguageItalian error:&error];
      if (result)
        [result enumerateTokenVectorsInRange:NSMakeRange(0, text.length)
                                  usingBlock:^(NSArray<NSNumber *> *vector, NSRange, BOOL *) {
                                    for (NSUInteger i = 0; i < vector.count && i < dimension; i++) totals[i] += vector[i].doubleValue;
                                    tokens += 1;
                                  }];
    }
    void *data;
    napi_value buffer, array;
    napi_create_arraybuffer(env, dimension * sizeof(float), &data, &buffer);
    float *out = static_cast<float *>(data);
    for (size_t i = 0; i < dimension; i++) out[i] = tokens > 0 ? static_cast<float>(sum[i] / tokens) : 0;
    napi_create_typedarray(env, napi_float32_array, dimension, buffer, 0, &array);
    return array;
  }
  return throwError(env, "Apple's embeddings need macOS 14 or later");
}
NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
    {"available", nullptr, Available, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"prepare", nullptr, Prepare, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"embed", nullptr, Embed, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 3, properties);
  return exports;
}
