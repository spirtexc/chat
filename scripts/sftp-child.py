#!/usr/bin/env python3
"""Independent Linux lease guardian; deliberately not the Node event loop.

A private pipe carries absolute CLOCK_MONOTONIC deadlines, never credentials.
Both guardian and service install parent-death SIGKILL. No protocol is implemented.
"""
import ctypes
import os
import select
import signal
import subprocess
import sys
import time


def contain(parent):
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(1, signal.SIGKILL, 0, 0, 0) != 0 or os.getppid() != parent:
        os._exit(1)


if sys.platform != 'linux' or len(sys.argv) < 4:
    raise SystemExit('SFTP guardian requires Linux and parent PID/executable/arguments')
contain(int(sys.argv[1]))
guardian = os.getpid()
# Startup is also leased; receipt of buffered renewals cannot extend an old lease.
deadline = time.monotonic() + 2.5
service = subprocess.Popen(sys.argv[2:], stdin=subprocess.DEVNULL,
                           preexec_fn=lambda: contain(guardian))
buffer = b''
try:
    while service.poll() is None:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        ready, _, _ = select.select([0], [], [], min(remaining, 0.05))
        if ready:
            chunk = os.read(0, 4096)
            if not chunk:
                break
            buffer += chunk
            if len(buffer) > 16384:
                break
            while b'\n' in buffer:
                line, buffer = buffer.split(b'\n', 1)
                proposed = int(line) / 1000
                now = time.monotonic()
                if proposed <= now or proposed > now + 2.6:
                    raise ValueError('Invalid or stale lease')
                deadline = proposed
finally:
    if service.poll() is None:
        service.kill()
    service.wait()
