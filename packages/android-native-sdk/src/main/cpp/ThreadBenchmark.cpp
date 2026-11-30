#include <fbjni/fbjni.h>
#include <linux/perf_event.h>
#include <sys/ioctl.h>
#include <sys/syscall.h>
#include <unistd.h>

#include <cerrno>
#include <cstdint>
#include <ctime>
#include <optional>
#include <system_error>

namespace {
namespace jni = facebook::jni;

int64_t clockNs(clockid_t clock) {
  timespec value{};
  if (clock_gettime(clock, &value) != 0) {
    throw std::system_error(errno, std::generic_category(), "clock_gettime");
  }
  return value.tv_sec * INT64_C(1000000000) + value.tv_nsec;
}

class Counter {
 public:
  Counter(uint64_t config, int group) {
    perf_event_attr attr{};
    attr.size = sizeof(attr);
    attr.type = PERF_TYPE_HARDWARE;
    attr.config = config;
    attr.disabled = group == -1;
    attr.exclude_kernel = 1;
    attr.exclude_hv = 1;
    attr.read_format = PERF_FORMAT_GROUP | PERF_FORMAT_TOTAL_TIME_ENABLED |
                       PERF_FORMAT_TOTAL_TIME_RUNNING;
    fd = syscall(__NR_perf_event_open, &attr, 0, -1, group, PERF_FLAG_FD_CLOEXEC);
    if (fd < 0) error = errno;
  }
  Counter(const Counter&) = delete;
  Counter& operator=(const Counter&) = delete;
  ~Counter() {
    if (fd >= 0) close(fd);
  }
  int fd;
  int error = 0;
};

struct GroupReading {
  uint64_t count, enabledNs, runningNs, cycles, instructions;
};

struct Reading : jni::JavaClass<Reading> {
  static constexpr auto kJavaDescriptor = "Lcom/callstack/performanceanalytics/ThreadBenchmark$Reading;";
  static jni::local_ref<Reading> create(jlong elapsedNs, jlong cpuNs, jint error, const GroupReading& group) {
    return newInstance(elapsedNs, cpuNs, error, static_cast<jlong>(group.enabledNs),
                       static_cast<jlong>(group.runningNs), static_cast<jlong>(group.cycles),
                       static_cast<jlong>(group.instructions));
  }
};

class ThreadBenchmark : public jni::HybridClass<ThreadBenchmark> {
 public:
  static constexpr auto kJavaDescriptor = "Lcom/callstack/performanceanalytics/ThreadBenchmark;";
  static void registerNatives() {
    registerHybrid({makeNativeMethod("initHybrid", initHybrid),
                    makeNativeMethod("finishNative", ThreadBenchmark::finish)});
  }

 private:
  friend HybridBase;
  Counter cycles{PERF_COUNT_HW_CPU_CYCLES, -1};
  std::optional<Counter> instructions;
  int error = cycles.error;
  int64_t startElapsedNs;
  int64_t startCpuNs;

  ThreadBenchmark() {
    if (error == 0) {
      instructions.emplace(PERF_COUNT_HW_INSTRUCTIONS, cycles.fd);
      error = instructions->error;
    }
    startElapsedNs = clockNs(CLOCK_MONOTONIC);
    startCpuNs = clockNs(CLOCK_THREAD_CPUTIME_ID);
    if (error == 0 && ioctl(cycles.fd, PERF_EVENT_IOC_ENABLE, PERF_IOC_FLAG_GROUP) < 0) {
      error = errno;
    }
  }

  static jni::local_ref<jhybriddata> initHybrid(jni::alias_ref<jhybridobject>) {
    return makeCxxInstance();
  }

  jni::local_ref<Reading> finish() {
    if (error == 0 && ioctl(cycles.fd, PERF_EVENT_IOC_DISABLE, PERF_IOC_FLAG_GROUP) < 0) {
      error = errno;
    }
    const auto cpuNs = clockNs(CLOCK_THREAD_CPUTIME_ID) - startCpuNs;
    const auto elapsedNs = clockNs(CLOCK_MONOTONIC) - startElapsedNs;
    GroupReading group{};
    if (error == 0) {
      const auto bytes = TEMP_FAILURE_RETRY(read(cycles.fd, &group, sizeof(group)));
      if (bytes < 0) {
        error = errno;
      } else if (bytes != sizeof(group) || group.count != 2 || group.runningNs > group.enabledNs) {
        error = EIO;
      }
    }
    return Reading::create(elapsedNs, cpuNs, error, group);
  }
};
} // namespace

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return facebook::jni::initialize(vm, ThreadBenchmark::registerNatives);
}
