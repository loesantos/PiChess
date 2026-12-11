from pathlib import Path
import tempfile
import threading
import time
import unittest
import match as match_module
from match import Match
from uci import UCIEngine, discover

ENGINES = discover()
STOCKFISH = next((e["path"] for e in ENGINES if "stockfish" in e["name"]), None)
CONEXO = next((e["path"] for e in ENGINES if "Conexo" in e["name"]), None)
HUMAN = {"kind": "human"}


def wait_until(predicate, timeout=8):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        if predicate():
            return
        time.sleep(0.02)
    raise AssertionError("O estado esperado não chegou dentro do prazo.")


class MatchTests(unittest.TestCase):
    def setUp(self):
        self.match = Match()

    def tearDown(self):
        self.match.close()
        self.assertFalse(self.match.worker.is_alive())

    def test_human_game_pause_undo_and_claim(self):
        m = self.match
        m.new({"players": [HUMAN, HUMAN]})
        m.move("e2e4")
        m.pause()
        with self.assertRaises(ValueError): m.move("e7e5")
        m.pause(); m.move("e7e5")
        m.undo()
        self.assertTrue(m.paused)
        self.assertEqual(len(m.position.history), 1)

    def test_validation_does_not_replace_game(self):
        self.match.new({"players": [HUMAN, HUMAN]})
        self.match.move("d2d4")
        for bad in [{"players": [HUMAN]}, {"players": [HUMAN, {"kind": "invalid"}]},
                    {"players": [HUMAN, HUMAN], "seconds": float("nan")},
                    {"players": [HUMAN, {"kind": "engine", "path": "/missing"}]}]:
            with self.assertRaises(ValueError): self.match.new(bad)
        self.assertEqual(len(self.match.position.history), 1)

    def test_resign(self):
        self.match.new({"players": [HUMAN, HUMAN]})
        self.match.resign()
        self.assertEqual(self.match.result[0], "0-1")
        self.assertIn('[Result "0-1"]', self.match.pgn())

    def test_engine_crash_is_reported(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fake-engine"
            path.write_text('#!/usr/bin/env python3\nimport sys\nfor line in sys.stdin:\n if line.strip()=="uci": print("id name Test crash\\nuciok",flush=True)\n elif line.strip()=="isready": print("readyok",flush=True)\n elif line.startswith("go "): sys.exit(0)\n')
            path.chmod(0o755)
            self.match.new({"players": [{"kind": "engine", "path": str(path)}, HUMAN], "seconds": 0.05})
            wait_until(lambda: bool(self.match.state()["error"]))
            self.assertTrue(self.match.paused)
            self.assertEqual(len(self.match.position.history), 0)

    @unittest.skipUnless(STOCKFISH, "Stockfish não instalado")
    def test_human_engine_and_undo(self):
        self.match.new({"players": [HUMAN, {"kind": "engine", "path": STOCKFISH}], "seconds": 0.05})
        self.match.move("e2e4")
        wait_until(lambda: len(self.match.state()["history"]) == 2)
        self.assertEqual(self.match.position.turn, 0)
        self.match.undo()
        self.assertEqual(len(self.match.position.history), 0)
        self.assertTrue(self.match.paused)

    @unittest.skipUnless(STOCKFISH, "Stockfish não instalado")
    def test_engine_match_pause_and_restart(self):
        engine = {"kind": "engine", "path": STOCKFISH, "skill": 10}
        self.match.new({"players": [engine, engine], "seconds": 0.1})
        wait_until(lambda: len(self.match.state()["history"]) >= 6)
        self.match.pause()
        count = len(self.match.state()["history"])
        time.sleep(0.25)
        self.assertEqual(len(self.match.state()["history"]), count)
        self.match.pause()
        wait_until(lambda: self.match.state()["thinking"] is not None)
        self.match.new({"players": [HUMAN, HUMAN]})
        time.sleep(0.3)
        self.assertEqual(self.match.state()["history"], [])
        self.assertIsNone(self.match.state()["thinking"])
        self.match.move("d2d4")
        self.assertEqual(self.match.position.history[-1]["san"], "d4")


FAKE_ANALYST = """#!/usr/bin/env python3
import sys, threading, time
stop = threading.Event(); worker = None
def search():
    depth = 1
    while not stop.is_set():
        print(f"info depth {depth} multipv 1 score cp 25 nodes {depth * 100} nps 1000 pv e2e4 e7e5", flush=True)
        print(f"info depth {depth} multipv 2 score cp 10 nodes {depth * 100} nps 1000 pv d2d4", flush=True)
        depth += 1; time.sleep(0.02)
    print("bestmove e2e4", flush=True)
for line in sys.stdin:
    c = line.strip()
    if c == "uci": print("id name Fake analyst\\noption name MultiPV type spin default 1 min 1 max 5\\nuciok", flush=True)
    elif c == "isready": print("readyok", flush=True)
    elif c.startswith("go"):
        stop.clear(); worker = threading.Thread(target=search); worker.start()
    elif c == "stop":
        stop.set(); worker and worker.join()
    elif c == "quit": break
"""


def analysis_out(match):
    with match.condition:
        return dict(match.analysis_out, lines=dict(match.analysis_out["lines"]))


class PositionAndAnalysisTests(unittest.TestCase):
    def setUp(self):
        self.match = Match()
        self.directory = tempfile.TemporaryDirectory()
        self.engine = Path(self.directory.name) / "fake-analyst"
        self.engine.write_text(FAKE_ANALYST)
        self.engine.chmod(0o755)

    def tearDown(self):
        self.match.close()
        self.directory.cleanup()
        self.assertFalse(self.match.analyst.is_alive())

    def test_game_from_fen(self):
        m = self.match
        m.new({"players": [HUMAN, HUMAN], "fen": "4k3/8/8/8/8/8/4P3/4K3 b - - 0 40"})
        self.assertEqual(m.position.turn, 1)
        m.move("e8d7"); m.move("e2e4")
        pgn = m.pgn()
        self.assertIn('[FEN "4k3/8/8/8/8/8/4P3/4K3 b - - 0 40"]', pgn)
        self.assertIn("40... Kd7 41. e4", pgn)
        with self.assertRaises(ValueError):
            m.new({"players": [HUMAN, HUMAN], "fen": "8/8/8/8/8/8/8/8 w - - 0 1"})
        self.assertEqual(len(m.position.history), 2)

    def test_mated_start_position_has_result(self):
        self.match.new({"players": [HUMAN, HUMAN], "fen": "k7/1Q6/1K6/8/8/8/8/8 b - - 0 1"})
        self.assertEqual(self.match.state()["result"], ("1-0", "Xeque-mate"))

    def test_analysis_lines_follow_position(self):
        m = self.match
        m.new({"players": [HUMAN, HUMAN]})
        start = m.state()
        m.configure_analysis({"enabled": True, "path": str(self.engine), "multipv": 2,
                              "fen": start["fen"], "gameId": start["gameId"], "ply": 0})
        wait_until(lambda: len(m.state()["analysis"]["lines"]) == 2)
        a = m.state()["analysis"]
        self.assertEqual(a["engine"], "Fake analyst")
        self.assertTrue(a["multipvSupported"])
        self.assertEqual((a["lines"][0]["score"], a["lines"][0]["san"]), (25, ["e4", "e5"]))
        self.assertEqual(a["lines"][1]["san"], ["d4"])
        m.move("e2e4")
        now = m.state()
        m.configure_analysis({"enabled": True, "fen": now["fen"], "gameId": now["gameId"], "ply": 1})
        wait_until(lambda: m.state()["analysis"]["fen"] == now["fen"] and m.state()["analysis"]["lines"])
        line = m.state()["analysis"]["lines"][0]
        self.assertEqual(line["score"], -25)        # pretas jogam: o sinal passa para o ponto de vista das brancas
        self.assertEqual(line["san"], [])           # e2e4 é ilegal aqui: a conversão para no primeiro lance ilegal
        m.configure_analysis({"enabled": False})
        wait_until(lambda: not analysis_out(m)["running"])
        self.assertFalse(m.state()["analysis"]["enabled"])

    def test_analysis_pauses_when_page_is_gone(self):
        m = self.match
        old = match_module.ANALYSIS_IDLE_SECONDS
        match_module.ANALYSIS_IDLE_SECONDS = 0.3
        try:
            m.configure_analysis({"enabled": True, "path": str(self.engine)})
            until = time.monotonic() + 8
            while not analysis_out(m)["idle"] and time.monotonic() < until:
                time.sleep(0.05)
            self.assertTrue(analysis_out(m)["idle"])
            m.state()
            m.configure_analysis({"enabled": True, "path": str(self.engine)})
            wait_until(lambda: m.state()["analysis"]["running"])
        finally:
            match_module.ANALYSIS_IDLE_SECONDS = old

    def test_analysis_engine_failure_is_reported(self):
        with self.assertRaises(ValueError):
            self.match.configure_analysis({"enabled": True, "path": "/nao/existe"})
        self.assertFalse(self.match.state()["analysis"]["enabled"])


@unittest.skipUnless(STOCKFISH, "Stockfish não instalado")
class UCITests(unittest.TestCase):
    def test_uci_cancel_and_process_cleanup(self):
        engine = UCIEngine(STOCKFISH, 10)
        try:
            self.assertIn("Stockfish", engine.name)
            cancel = threading.Event()
            timer = threading.Timer(0.1, cancel.set)
            timer.start()
            from rules import Position
            p = Position()
            start = time.monotonic()
            move = engine.play(p.initial_fen, [], 5000, cancel, 1)
            timer.join()
            self.assertLess(time.monotonic() - start, 2)
            if move is not None: self.assertIn(move, p.legal())
        finally:
            engine.close()
        self.assertIsNotNone(engine.process.poll())


@unittest.skipUnless(CONEXO, "Conexo não compilado")
class ConexoIntegrationTests(unittest.TestCase):
    def test_conexo_discovered_and_plays_legal_move(self):
        engine = UCIEngine(CONEXO, 20)
        try:
            self.assertIn("Conexo", engine.name)
            from rules import Position
            p = Position()
            move = engine.play(p.initial_fen, [], 50, threading.Event(), 1)
            self.assertIn(move, p.legal())
        finally:
            engine.close()
        self.assertIsNotNone(engine.process.poll())


if __name__ == "__main__":
    unittest.main()
