import http.client
import io
import json
import secrets
from types import SimpleNamespace
import unittest
from match import Match
from pichess import Handler


class MemorySocket:
    """Exercise the real HTTP parser/handler without requiring an open port."""
    def __init__(self, incoming=b""):
        self.incoming = incoming
        self.sent = bytearray()

    def makefile(self, *_):
        return io.BytesIO(self.incoming)

    def sendall(self, data):
        self.sent.extend(data)


class HTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = SimpleNamespace(match=Match(), token=secrets.token_urlsafe(32), server_port=8765)

    @classmethod
    def tearDownClass(cls):
        cls.server.match.close()

    def request(self, path, body=None, headers=None):
        payload = json.dumps(body).encode() if body is not None else b""
        fields = {"Host": "127.0.0.1:8765", "Content-Length": str(len(payload)), **(headers or {})}
        head = ("POST" if body is not None else "GET") + f" {path} HTTP/1.0\r\n"
        head += "".join(f"{k}: {v}\r\n" for k, v in fields.items()) + "\r\n"
        request = MemorySocket(head.encode() + payload)
        Handler(request, ("127.0.0.1", 12345), self.server)
        response = http.client.HTTPResponse(MemorySocket(bytes(request.sent)))
        response.begin()
        return response.status, response.read(), dict(response.getheaders())

    def test_static_and_pieces(self):
        for path in ["/", "/app.js", "/style.css", "/pieces/wk.svg", "/pieces/bn.svg"]:
            status, data, headers = self.request(path)
            self.assertEqual(status, 200)
            self.assertGreater(len(data), 100)
            self.assertIn("Content-Security-Policy", headers)

    def test_mutation_requires_token(self):
        self.assertEqual(self.request("/api/pause", {})[0], 403)
        self.assertEqual(self.request("/api/pause", {}, {"X-PiChess-Token": "wrong"})[0], 403)

    def test_invalid_host_and_traversal(self):
        self.assertEqual(self.request("/api/setup", headers={"Host": "evil.example"})[0], 403)
        for path in ["/../rules.py", "/pieces/../../rules.py", "/vendor/pychess/__init__.py"]:
            self.assertEqual(self.request(path)[0], 404)

    def test_cross_origin_rejected(self):
        self.assertEqual(self.request("/api/pause", {}, {"X-PiChess-Token": self.server.token,
                         "Origin": "http://evil.example"})[0], 403)

    def test_game_and_pgn(self):
        token = json.loads(self.request("/api/setup")[1])["token"]
        headers = {"X-PiChess-Token": token}
        status, data, _ = self.request("/api/new", {"players": [{"kind": "human"}, {"kind": "human"}]}, headers)
        self.assertEqual(status, 200)
        status, data, _ = self.request("/api/move", {"move": "e2e4"}, headers)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data)["history"][0]["san"], "e4")
        self.assertEqual(self.request("/api/move", {"move": "a7a4"}, headers)[0], 400)
        pgn = self.request("/api/pgn")[1].decode()
        self.assertIn("1. e4 *", pgn)


    def test_fen_and_analysis_endpoints(self):
        token = json.loads(self.request("/api/setup")[1])["token"]
        headers = {"X-PiChess-Token": token}
        self.assertEqual(self.request("/api/fen", {"fen": "8/8/8/8/8/8/8/8 w - - 0 1"})[0], 403)
        status, data, _ = self.request("/api/fen", {"fen": "4k3/8/8/8/8/8/4P3/4K3 b - -"}, headers)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data)["fen"], "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1")
        status, data, _ = self.request("/api/fen", {"fen": "8/8/8/8/8/8/8/8 w - - 0 1"}, headers)
        self.assertEqual(status, 400)
        self.assertIn("rei", json.loads(data)["error"])
        status, data, _ = self.request("/api/new", {"players": [{"kind": "human"}, {"kind": "human"}],
                                                    "fen": "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1"}, headers)
        self.assertEqual((status, json.loads(data)["turn"]), (200, 1))
        self.assertIn("analysis", json.loads(data))
        self.assertEqual(self.request("/api/analysis", {"enabled": True, "path": "/nao/existe"}, headers)[0], 400)
        status, data, _ = self.request("/api/analysis", {"enabled": False}, headers)
        self.assertEqual(status, 200)


if __name__ == "__main__":
    unittest.main()
