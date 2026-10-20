#!/usr/bin/env python3
"""Linux-only parent-death containment for the explicit SFTPGo supervisor.

No shell, credentials or protocol implementation. PR_SET_PDEATHSIG survives exec.
"""
import ctypes
import os
import signal
import sys

if sys.platform != 'linux' or len(sys.argv) < 4:
    raise SystemExit('SFTP child requires Linux and parent PID/executable/arguments')
parent = int(sys.argv[1])
libc = ctypes.CDLL(None, use_errno=True)
if libc.prctl(1, signal.SIGKILL, 0, 0, 0) != 0:  # PR_SET_PDEATHSIG
    raise SystemExit('Unable to establish SFTP parent-death containment')
# Close the race where the supervisor died before prctl completed.
if os.getppid() != parent:
    raise SystemExit('SFTP supervisor already exited')
os.execv(sys.argv[2], sys.argv[2:])
