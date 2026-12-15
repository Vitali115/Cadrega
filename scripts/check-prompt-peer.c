#include <node_api.h>
#include <sys/socket.h>
#include <sys/sysctl.h>
#include <sys/un.h>
#include <unistd.h>

static pid_t owned_group(int fd) {
    uid_t uid;
    gid_t gid;
    pid_t pid = 0;
    socklen_t pid_size = sizeof(pid);
    if (getpeereid(fd, &uid, &gid) != 0 || uid != geteuid() ||
        getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &pid_size) != 0 ||
        pid_size != sizeof(pid) || pid <= 1) {
        return 0;
    }

    pid_t group = getpgid(pid);
    if (group <= 1 || group == pid || getsid(pid) != group) {
        return 0;
    }
    // A session leader with a reused PID must still be this launcher's child.
    int query[] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, group};
    struct kinfo_proc leader;
    size_t size = sizeof(leader);
    if (sysctl(query, 4, &leader, &size, NULL, 0) != 0 || size != sizeof(leader) ||
        leader.kp_eproc.e_ppid != getpid()) {
        return 0;
    }
    return group;
}

static napi_value peer_group(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value args[1], value;
    int32_t fd;
    pid_t group = 0;
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) == napi_ok && count == 1 &&
        napi_get_value_int32(env, args[0], &fd) == napi_ok && fd >= 0) {
        group = owned_group(fd);
    }
    return napi_create_int32(env, group, &value) == napi_ok ? value : NULL;
}

NAPI_MODULE_INIT() {
    napi_value function;
    if (napi_create_function(env, "peerGroup", NAPI_AUTO_LENGTH, peer_group, NULL, &function) != napi_ok) {
        return NULL;
    }
    return function;
}
