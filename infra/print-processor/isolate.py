"""Restrict the document tool and its children before opening customer bytes."""
import ctypes
import errno
import os
import resource
import socket
import sys


class Argument(ctypes.Structure):
    _fields_ = [
        ("index", ctypes.c_uint),
        ("operation", ctypes.c_int),
        ("value_a", ctypes.c_uint64),
        ("value_b", ctypes.c_uint64),
    ]


def deny_network():
    seccomp = ctypes.CDLL("libseccomp.so.2")
    seccomp.seccomp_init.argtypes = [ctypes.c_uint32]
    seccomp.seccomp_init.restype = ctypes.c_void_p
    seccomp.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    seccomp.seccomp_rule_add_array.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint, ctypes.POINTER(Argument),
    ]
    seccomp.seccomp_load.argtypes = [ctypes.c_void_p]
    seccomp.seccomp_release.argtypes = [ctypes.c_void_p]
    context = seccomp.seccomp_init(0x7FFF0000)  # Default action: allow.
    if not context:
        raise RuntimeError("Could not create the parser isolation filter")
    error_action = 0x00050000 | errno.EPERM
    try:
        # LibreOffice uses local Unix sockets for its isolated profile.
        deny_non_unix = Argument(0, 1, socket.AF_UNIX, 0)  # SCMP_CMP_NE
        for name in (b"socket", b"socketpair"):
            syscall = seccomp.seccomp_syscall_resolve_name(name)
            if syscall < 0 or seccomp.seccomp_rule_add_array(context, error_action, syscall, 1, ctypes.byref(deny_non_unix)):
                raise RuntimeError("Could not isolate parser networking")
        for name in (b"io_uring_setup", b"io_uring_enter", b"io_uring_register", b"ptrace", b"process_vm_readv", b"process_vm_writev"):
            syscall = seccomp.seccomp_syscall_resolve_name(name)
            if syscall >= 0 and seccomp.seccomp_rule_add_array(context, error_action, syscall, 0, None):
                raise RuntimeError("Could not isolate parser system calls")
        if seccomp.seccomp_load(context):
            raise RuntimeError("Could not activate parser isolation")
    finally:
        seccomp.seccomp_release(context)


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (130_000_000, 130_000_000))
    resource.setrlimit(resource.RLIMIT_CPU, (85, 90))
    deny_network()
    os.execv(sys.argv[1], sys.argv[1:])
