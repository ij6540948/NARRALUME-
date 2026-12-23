"""调度服务的通行令牌：主控签发，Temporal 用自带的 JWT 鉴权核对，公钥从主控的地址取。"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from jwt.algorithms import ECAlgorithm

KEY_ID = "narralume"


class TemporalTokens:
    def __init__(self, file: Path) -> None:
        self.file = file

    def _key(self) -> ec.EllipticCurvePrivateKey:
        if not self.file.is_file():
            key = ec.generate_private_key(ec.SECP256R1())
            self.file.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        return serialization.load_pem_private_key(self.file.read_bytes(), password=None)

    def jwks(self) -> dict[str, Any]:
        return {"keys": [{**ECAlgorithm.to_jwk(self._key().public_key(), as_dict=True), "kid": KEY_ID, "alg": "ES256", "use": "sig"}]}

    def issue(self, subject: str, permissions: list[str], valid: timedelta | None = None) -> str:
        claims: dict[str, Any] = {"sub": subject, "permissions": permissions}
        if valid:
            claims["exp"] = datetime.now(timezone.utc) + valid
        return jwt.encode(claims, self._key(), algorithm="ES256", headers={"kid": KEY_ID})
