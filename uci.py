"""Small UCI subprocess adapter. No shell and no third-party dependencies."""
import os
import queue
import shutil
import subprocess
import threading
import time
from pathlib import Path

START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"


def executable(path):
    if not isinstance(path, str) or not path.strip() or "\n" in path or "\r" in path:
        raise ValueError("Informe o caminho de um motor UCI.")
    expanded = os.path.expanduser(path.strip())
    found = shutil.which(expanded)
    if not found or not os.path.isfile(found):
        raise ValueError(f"Motor não encontrado ou sem permissão de execução: {path}")
    return os.path.abspath(found)


def discover():
    engines = []
    for path in ["stockfish", "/usr/games/stockfish", "lc0", "/usr/games/lc0", "fairy-stockfish"]:
        try:
            resolved = executable(path)
        except ValueError:
            continue
        if all(item["path"] != resolved for item in engines):
            engines.append({"path": resolved, "name": os.path.basename(resolved)})
    nexo = Path(__file__).resolve().parent.parent / "nexo" / "iniciar_nexo.sh"
    if nexo.is_file() and os.access(nexo, os.X_OK):
        engines.append({"path": str(nexo), "name": "PiChess NEXO (experimental)"})
    # Rizoma: executável compilado na pasta vizinha ../Rizoma (com `make`).
    rizoma = Path(__file__).resolve().parent.parent / "Rizoma" / "rizoma"
    if rizoma.is_file() and os.access(rizoma, os.X_OK):
        engines.append({"path": str(rizoma), "name": "Rizoma"})
    # Conexo: lançador da versão 5.0 (CNX5 H1=768 + LBM-BounceBack) ou executável compilado em ../Conexo.
    conexo_dir = Path(__file__).resolve().parent.parent / "Conexo"
    conexo_sh = conexo_dir / "iniciar_conexo.sh"
    conexo_bin = conexo_dir / "conexo"
    if conexo_sh.is_file() and os.access(conexo_sh, os.X_OK):
        engines.append({"path": str(conexo_sh), "name": "Conexo 5.0"})
    elif conexo_bin.is_file() and os.access(conexo_bin, os.X_OK):
        engines.append({"path": str(conexo_bin), "name": "Conexo"})
    return engines


class UCIEngine:
    def __init__(self, path, skill=20):
        self.path = executable(path)
        self.skill = skill
        self.name = os.path.basename(self.path)
        self.options = set()
        self.game_id = None
        self.lines = queue.Queue()
        self.process = subprocess.Popen([self.path], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, text=True, bufsize=1,
                                        cwd=os.path.dirname(self.path), start_new_session=True)
        threading.Thread(target=self._read, daemon=True).start()
        try:
            self.send("uci")
            for line in self.wait_for("uciok", timeout=10):
                if line.startswith("id name "):
                    self.name = line[8:]
                if line.startswith("option name "):
                    self.options.add(line[12:].split(" type ")[0])
            for name, value in [("Threads", 1), ("Hash", 64), ("Skill Level", skill)]:
                if name in self.options:
                    self.send(f"setoption name {name} value {value}")
            self.send("isready")
            list(self.wait_for("readyok", timeout=10))
        except Exception:
            self.close()
            raise

    def _read(self):
        try:
            for line in self.process.stdout:
                self.lines.put(line.strip())
        finally:
            self.lines.put(None)

    def send(self, text):
        try:
            self.process.stdin.write(text + "\n")
            self.process.stdin.flush()
        except (BrokenPipeError, OSError, ValueError) as exc:
            raise RuntimeError("O motor foi encerrado inesperadamente.") from exc

    def wait_for(self, prefix, timeout):
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("O motor não respondeu dentro do prazo.")
            try:
                line = self.lines.get(timeout=remaining)
            except queue.Empty as exc:
                raise TimeoutError("O motor não respondeu dentro do prazo.") from exc
            if line is None:
                raise RuntimeError("O motor encerrou a conexão UCI.")
            yield line
            if line.startswith(prefix):
                return

    def play(self, initial_fen, moves, milliseconds, cancel, game_id, callback=None):
        if self.game_id != game_id:
            self.send("ucinewgame")
            self.send("isready")
            list(self.wait_for("readyok", 10))
            self.game_id = game_id
        if cancel.is_set():
            return None
        position = "startpos" if initial_fen.startswith(START_FEN) else "fen " + initial_fen
        self.send("position " + position + (" moves " + " ".join(moves) if moves else ""))
        self.send(f"go movetime {milliseconds}")
        deadline = time.monotonic() + milliseconds / 1000 + 10
        stopped = False
        while time.monotonic() < deadline:
            if cancel.is_set() and not stopped:
                self.send("stop")
                stopped = True
                deadline = min(deadline, time.monotonic() + 3)
            try:
                line = self.lines.get(timeout=0.05)
            except queue.Empty:
                continue
            if line is None:
                raise RuntimeError("O motor foi encerrado durante o cálculo.")
            if line.startswith("bestmove "):
                return line.split()[1]
            if line.startswith("info ") and callback:
                callback(line)
        self.close()
        raise TimeoutError("O motor não enviou uma jogada. Verifique se o executável é UCI.")

    def analyze(self, initial_fen, moves, multipv, should_stop, callback=None):
        """Análise contínua (go infinite) até should_stop() ficar verdadeiro; as linhas `info` vão
        para callback. Motores sem a opção MultiPV mostram só a melhor variante."""
        if "MultiPV" in self.options:
            self.send(f"setoption name MultiPV value {multipv}")
        position = "startpos" if initial_fen.startswith(START_FEN) else "fen " + initial_fen
        self.send("position " + position + (" moves " + " ".join(moves) if moves else ""))
        self.send("go infinite")
        deadline = None
        while True:
            if deadline is None and should_stop():
                self.send("stop")
                deadline = time.monotonic() + 3
            if deadline is not None and time.monotonic() > deadline:
                self.close()
                raise TimeoutError("O motor não interrompeu a análise quando pedido.")
            try:
                line = self.lines.get(timeout=0.05)
            except queue.Empty:
                continue
            if line is None:
                raise RuntimeError("O motor foi encerrado durante a análise.")
            if line.startswith("bestmove"):
                return
            if line.startswith("info ") and callback and deadline is None:
                callback(line)

    def close(self):
        if self.process.poll() is None:
            try:
                self.send("quit")
                self.process.wait(timeout=0.6)
            except (RuntimeError, subprocess.TimeoutExpired):
                self.process.kill()
                self.process.wait(timeout=2)
        for stream in (self.process.stdin, self.process.stdout):
            try:
                stream.close()
            except (OSError, ValueError):
                pass
