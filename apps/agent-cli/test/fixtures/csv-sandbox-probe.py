"""由真实 Docker smoke 启动，检查容器内可观察的隔离行为。"""
import errno
import os
import socket
import time
from pathlib import Path

assert os.getuid() == 65534 and os.getgid() == 65534
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
    try:
        # UDP connect 只查询到文档保留地址的路由，不发数据包。
        sock.connect(("192.0.2.1", 9))
    except OSError as error:
        assert error.errno == errno.ENETUNREACH
    else:
        raise AssertionError("container has an external route")
try:
    Path("/tmp/orbit-probe").write_text("read-only check")
except OSError as error:
    assert error.errno == errno.EROFS
else:
    raise AssertionError("root filesystem accepted a write")

Path("/dev/shm/orbit-ready").touch()
time.sleep(30)
