"""Query POSIX record locks without acquiring one. The parent passes its read-only fd."""
import ctypes
import fcntl
import os
import sys

long = ctypes.c_int64
short = ctypes.c_short
pid = ctypes.c_int
if sys.platform == "darwin":
    fields = [("start", long), ("length", long), ("pid", pid), ("kind", short), ("whence", short)]
elif sys.platform.startswith("linux") and ctypes.sizeof(ctypes.c_void_p) == 8:
    fields = [("kind", short), ("whence", short), ("start", long), ("length", long), ("pid", pid)]
else:
    sys.exit(2)

class Flock(ctypes.Structure):
    _fields_ = fields

for fd in range(3, 3 + int(sys.argv[1])):
    query = Flock(kind=fcntl.F_WRLCK, whence=os.SEEK_SET, start=0, length=0)
    answer = Flock.from_buffer_copy(fcntl.fcntl(fd, fcntl.F_GETLK, bytes(query)))
    if answer.kind != fcntl.F_UNLCK:
        sys.exit(1)
