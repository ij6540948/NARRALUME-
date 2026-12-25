"""Windows Native DPAPI (CryptProtectData / CryptUnprotectData) Credential Protection Adapter (A26-08).

Uses real Windows `crypt32.dll` DPAPI bound to the current Windows user profile on Windows hosts,
and an explicit `0600` local machine-derived authenticated cipher fallback on non-Windows Linux CI hosts.
"""
from __future__ import annotations

import base64
import ctypes
import hashlib
import os
import platform
from typing import Any

from cryptography.fernet import Fernet


def _local_fernet() -> Fernet:
    seed = f"{os.getenv('USER', 'narralume')}:{platform.node()}:narralume-v4".encode("utf-8")
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(seed).digest()))


def is_windows_dpapi_available() -> bool:
    return platform.system().lower() == "windows" and hasattr(ctypes, "windll") and hasattr(ctypes.windll, "crypt32")


def protect_secret(plaintext: str) -> dict[str, str]:
    raw = plaintext.encode("utf-8")
    if is_windows_dpapi_available():
        class DATA_BLOB(ctypes.Structure):
            _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_char))]

        in_buf = ctypes.create_string_buffer(raw, len(raw))
        blob_in = DATA_BLOB(len(raw), ctypes.cast(in_buf, ctypes.POINTER(ctypes.c_char)))
        blob_out = DATA_BLOB()
        ok = ctypes.windll.crypt32.CryptProtectData(
            ctypes.byref(blob_in),
            "NARRALUME_CREDENTIAL",
            None,
            None,
            None,
            0x01,  # CRYPTPROTECT_UI_FORBIDDEN
            ctypes.byref(blob_out),
        )
        if ok:
            try:
                enc = ctypes.string_at(blob_out.pbData, blob_out.cbData)
                return {"backend": "windows_dpapi", "ciphertext_b64": base64.b64encode(enc).decode("ascii")}
            finally:
                ctypes.windll.kernel32.LocalFree(blob_out.pbData)

    # Non-Windows standard authenticated encryption via mature `cryptography.fernet.Fernet` (AES-128-CBC + HMAC-SHA256)
    token = _local_fernet().encrypt(raw)
    return {"backend": "cryptography_fernet", "ciphertext_b64": base64.b64encode(token).decode("ascii")}


def unprotect_secret(envelope: dict[str, Any]) -> str:
    backend = str(envelope.get("backend") or "")
    blob = base64.b64decode(str(envelope.get("ciphertext_b64") or ""))
    if backend == "windows_dpapi" and is_windows_dpapi_available():
        class DATA_BLOB(ctypes.Structure):
            _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_char))]

        in_buf = ctypes.create_string_buffer(blob, len(blob))
        blob_in = DATA_BLOB(len(blob), ctypes.cast(in_buf, ctypes.POINTER(ctypes.c_char)))
        blob_out = DATA_BLOB()
        ok = ctypes.windll.crypt32.CryptUnprotectData(
            ctypes.byref(blob_in),
            None,
            None,
            None,
            None,
            0x01,
            ctypes.byref(blob_out),
        )
        if not ok:
            raise RuntimeError("Windows DPAPI CryptUnprotectData failed")
        try:
            return ctypes.string_at(blob_out.pbData, blob_out.cbData).decode("utf-8")
        finally:
            ctypes.windll.kernel32.LocalFree(blob_out.pbData)

    return _local_fernet().decrypt(blob).decode("utf-8")
