"""Plays Discord and Google for try.mjs, on this machine only.

The code a browser comes back with is the account itself, as base64: the token is that code
again, and asking who the token belongs to gives the account.
"""

import json
import ssl
from base64 import urlsafe_b64decode
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

NAMES = ["discord.com", "accounts.google.com", "oauth2.googleapis.com", "www.googleapis.com"]
KEPT = Path("/stand-in")


def certificate() -> None:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "stand-in")])
    now = datetime.now(timezone.utc)
    made = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=30))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(n) for n in NAMES]), False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), True)
        .sign(key, hashes.SHA256())
    )
    pem = serialization.Encoding.PEM
    (KEPT / "key.pem").write_bytes(
        key.private_bytes(
            pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
    )
    (KEPT / "cert.pem").write_bytes(made.public_bytes(pem))
    (KEPT / "cert.pem").chmod(0o644)


class StandIn(BaseHTTPRequestHandler):
    def answer(self, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self) -> None:
        sent = parse_qs(self.rfile.read(int(self.headers["Content-Length"])).decode())
        self.answer({"access_token": sent["code"][0], "token_type": "Bearer", "expires_in": 3600})

    def do_GET(self) -> None:
        if self.path == "/.well-known/openid-configuration":
            return self.answer(
                {
                    "issuer": "https://accounts.google.com",
                    "authorization_endpoint": "https://accounts.google.com/o/oauth2/v2/auth",
                    "token_endpoint": "https://oauth2.googleapis.com/token",
                    "userinfo_endpoint": "https://openidconnect.googleapis.com/v1/userinfo",
                    "jwks_uri": "https://www.googleapis.com/oauth2/v3/certs",
                    "code_challenge_methods_supported": ["plain", "S256"],
                }
            )
        if self.path == "/oauth2/v3/certs":
            return self.answer({"keys": []})
        token = self.headers["Authorization"].split(" ")[1]
        self.answer(json.loads(urlsafe_b64decode(token + "==")))


certificate()
server = ThreadingHTTPServer(("", 443), StandIn)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(KEPT / "cert.pem", KEPT / "key.pem")
server.socket = context.wrap_socket(server.socket, server_side=True)
server.serve_forever()
