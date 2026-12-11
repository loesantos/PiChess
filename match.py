"""A single local match, with engine work isolated from HTTP/UI threads."""
import os
import threading
import time
from rules import Position, normalize_fen, san_line
from uci import UCIEngine, executable

ANALYSIS_IDLE_SECONDS = 20   # sem nenhuma consulta da página por este tempo, a análise é pausada


class Match:
    def __init__(self):
        self.condition = threading.Condition(threading.RLock())
        self.position = Position()
        self.players = [{"kind": "human", "name": "Você", "path": "", "skill": 20},
                        {"kind": "engine", "name": "Stockfish", "path": "/usr/games/stockfish", "skill": 10}]
        self.milliseconds = 1000
        self.paused = True
        self.started = False
        self.result = None
        self.error = ""
        self.generation = 0
        self.game_id = 0
        self.closed = False
        self.cancel = threading.Event()
        self.thinking = None
        self.info = {}
        self.version = 0
        self.sessions = {}
        # Análise: um motor à parte avalia continuamente a posição pedida pela interface.
        self.analysis = {"enabled": False, "path": "", "multipv": 3, "fen": "", "gameId": 0, "ply": 0}
        self.analysis_generation = 0
        self.analysis_cancel = threading.Event()
        self.analysis_out = self._analysis_output()
        self.san_cache = {}
        self.last_seen = time.monotonic()
        self.worker = threading.Thread(target=self._work, daemon=True, name="pichess-engines")
        self.worker.start()
        self.analyst = threading.Thread(target=self._analyze, daemon=True, name="pichess-analysis")
        self.analyst.start()

    def _changed(self):
        self.version += 1
        self.condition.notify_all()

    def _invalidate(self):
        self.cancel.set()
        self.cancel = threading.Event()
        self.generation += 1
        self.thinking = None
        self.info = {}

    def new(self, config):
        players = config.get("players")
        if not isinstance(players, list) or len(players) != 2:
            raise ValueError("Configure os dois jogadores.")
        normalized = []
        for player in players:
            if not isinstance(player, dict) or player.get("kind") not in ("human", "engine"):
                raise ValueError("Tipo de jogador inválido.")
            try:
                skill = int(player.get("skill", 20))
            except (ValueError, TypeError):
                raise ValueError("O nível deve ser um inteiro entre 0 e 20.")
            if not 0 <= skill <= 20:
                raise ValueError("O nível deve estar entre 0 e 20.")
            path = executable(player.get("path", "")) if player["kind"] == "engine" else ""
            normalized.append({"kind": player["kind"], "path": path, "skill": skill,
                               "name": os.path.basename(path) if path else "Humano"})
        try:
            seconds = float(config.get("seconds", 1))
        except (ValueError, TypeError):
            raise ValueError("Tempo de cálculo inválido.")
        if not 0.05 <= seconds <= 60:
            raise ValueError("Use de 0,05 a 60 segundos por lance.")
        fen = config.get("fen")
        position = Position(normalize_fen(fen)) if fen else Position()
        with self.condition:
            self._invalidate()
            self.position = position
            self.players = normalized
            self.milliseconds = round(seconds * 1000)
            self.started = True
            self.paused = False
            self.result = position.outcome()
            self.error = ""
            self.game_id += 1
            self._changed()

    def move(self, uci):
        with self.condition:
            if not self.started or self.paused or self.result:
                raise ValueError("A partida não está em andamento.")
            if self.players[self.position.turn]["kind"] != "human":
                raise ValueError("Aguarde o motor jogar.")
            self.position.push(uci)
            self.result = self.position.outcome()
            self.info = {}
            self._changed()

    def pause(self):
        with self.condition:
            if not self.started or self.result:
                return
            self._invalidate()
            self.paused = not self.paused
            self.error = ""
            self._changed()

    def undo(self):
        with self.condition:
            if not self.position.history:
                return
            self._invalidate()
            # Return to the human's previous turn in a human-engine match.
            humans = [i for i, p in enumerate(self.players) if p["kind"] == "human"]
            count = 1
            if len(humans) == 1 and self.position.turn == humans[0]:
                count = 2
            self.position.undo(count)
            self.result = None
            self.paused = True
            self.error = ""
            self._changed()

    def resign(self):
        with self.condition:
            if not self.started or self.result or self.players[self.position.turn]["kind"] != "human":
                raise ValueError("A desistência está disponível na sua vez.")
            self._invalidate()
            self.result = ("0-1" if self.position.turn == 0 else "1-0", "Desistência")
            self._changed()

    def claim_draw(self):
        with self.condition:
            if not self.started or self.result or not self.position.claimable_draw():
                raise ValueError("Não há empate por repetição ou 50 lances a reivindicar nesta posição.")
            self._invalidate()
            self.result = ("1/2-1/2", "Empate reivindicado")
            self._changed()

    def state(self):
        with self.condition:
            self.last_seen = time.monotonic()
            p = self.position
            return {"version": self.version, "gameId": self.game_id, "pieces": p.pieces(),
                    "fen": p.board.asFen(), "fens": list(p.fens), "turn": p.turn,
                    "history": list(p.history), "legal": list(p.legal()),
                    "check": p.board.isChecked(), "players": [dict(x) for x in self.players],
                    "seconds": self.milliseconds / 1000, "started": self.started, "paused": self.paused,
                    "thinking": self.thinking, "result": self.result, "error": self.error,
                    "info": dict(self.info), "canClaimDraw": p.claimable_draw(),
                    "initialFen": p.initial_fen, "analysis": self._analysis_state()}

    def pgn(self):
        with self.condition:
            return self.position.pgn([p["name"] for p in self.players], self.result[0] if self.result else "*")

    def _work(self):
        try:
            while True:
                with self.condition:
                    self.condition.wait_for(lambda: self.closed or (
                        self.started and not self.paused and not self.result and
                        self.players[self.position.turn]["kind"] == "engine"))
                    if self.closed:
                        return
                    color = self.position.turn
                    player = dict(self.players[color])
                    generation, cancel, game_id = self.generation, self.cancel, self.game_id
                    moves = [m["uci"] for m in self.position.history]
                    initial = self.position.initial_fen
                    milliseconds = self.milliseconds
                    self.thinking = color
                    self._changed()
                try:
                    key = (player["path"], player["skill"])
                    cached = self.sessions.get(color)
                    if cached is None or cached[0] != key:
                        if cached:
                            cached[1].close()
                            del self.sessions[color]
                        engine = UCIEngine(*key)
                        self.sessions[color] = (key, engine)
                    else:
                        engine = cached[1]
                    with self.condition:
                        if generation == self.generation:
                            self.players[color]["name"] = engine.name
                            self._changed()
                    def on_info(line):
                        parts = line.split()
                        info = {}
                        try:
                            for name in ("depth", "nodes", "nps"):
                                if name in parts:
                                    info[name] = int(parts[parts.index(name) + 1])
                            if "score" in parts:
                                i = parts.index("score")
                                info["scoreType"] = parts[i + 1]
                                info["score"] = int(parts[i + 2]) * (1 if color == 0 else -1)
                        except (ValueError, IndexError):
                            return
                        if info:
                            with self.condition:
                                if generation == self.generation:
                                    self.info.update(info)
                                    self._changed()
                    move = engine.play(initial, moves, milliseconds, cancel, game_id, on_info)
                    with self.condition:
                        if generation != self.generation or cancel.is_set() or self.closed:
                            continue
                        if move is None or move in ("(none)", "0000"):
                            raise RuntimeError("O motor não retornou uma jogada válida.")
                        self.position.push(move)
                        self.thinking = None
                        self.result = self.position.outcome()
                        self._changed()
                except Exception as exc:
                    cached = self.sessions.pop(color, None)
                    if cached:
                        cached[1].close()
                    with self.condition:
                        if generation == self.generation and not self.closed:
                            self.error = f"{player['name']}: {exc}"
                            self.paused = True
                            self.thinking = None
                            self._changed()
        finally:
            for _, engine in self.sessions.values():
                engine.close()

    # -----------------------------------------------------------------------------------------
    # Análise contínua da posição mostrada na interface
    # -----------------------------------------------------------------------------------------
    def _analysis_output(self, fen="", note=""):
        return {"fen": fen, "engine": "", "running": False, "lines": {}, "depth": None,
                "nodes": None, "nps": None, "note": note, "error": "", "idle": False, "multipvSupported": True}

    def _restart_analysis(self, note=""):
        self.analysis_cancel.set()
        self.analysis_cancel = threading.Event()
        self.analysis_generation += 1
        self.analysis_out = self._analysis_output(self.analysis["fen"], note)

    def configure_analysis(self, config):
        """Liga, desliga ou redireciona a análise. config: enabled, path, multipv, fen, gameId, ply."""
        enabled = bool(config.get("enabled"))
        with self.condition:
            current = dict(self.analysis)
        request = dict(current, enabled=enabled)
        if enabled:
            request["path"] = executable(config.get("path") or current["path"])
            try:
                multipv = int(config.get("multipv", current["multipv"]))
            except (ValueError, TypeError):
                raise ValueError("Número de variantes inválido.")
            request["multipv"] = max(1, min(multipv, 5))
            fen = config.get("fen")
            request["fen"] = normalize_fen(fen) if fen else ""
            try:
                request["gameId"] = int(config.get("gameId", 0))
                request["ply"] = int(config.get("ply", 0))
            except (ValueError, TypeError):
                raise ValueError("Posição de análise inválida.")
        with self.condition:
            if enabled and not request["fen"]:
                request["fen"] = self.position.fens[-1]
                request["gameId"], request["ply"] = self.game_id, len(self.position.history)
            if request != self.analysis:
                self.analysis = request
                self._restart_analysis()
            elif enabled and self.analysis_out["idle"]:
                self._restart_analysis()   # reativa uma análise pausada por inatividade
            self._changed()

    def _analysis_state(self):
        a, out = self.analysis, self.analysis_out
        lines = []
        for k in sorted(out["lines"]):
            line = dict(out["lines"][k])
            key = (out["fen"], tuple(line["pv"]))
            if key not in self.san_cache:
                if len(self.san_cache) > 256:
                    self.san_cache.clear()
                self.san_cache[key] = san_line(out["fen"], line["pv"]) if out["fen"] else []
            line["san"] = self.san_cache[key]
            lines.append(line)
        return {"enabled": a["enabled"], "path": a["path"], "multipv": a["multipv"], "gameId": a["gameId"],
                "ply": a["ply"], "fen": out["fen"], "engine": out["engine"], "running": out["running"],
                "depth": out["depth"], "nodes": out["nodes"], "nps": out["nps"], "lines": lines,
                "note": out["note"], "error": out["error"], "idle": out["idle"],
                "multipvSupported": out["multipvSupported"]}

    def _analyze(self):
        engine, engine_path, handled = None, None, -1
        try:
            while True:
                with self.condition:
                    self.condition.wait_for(lambda: self.closed or (
                        self.analysis["enabled"] and self.analysis_generation != handled))
                    if self.closed:
                        return
                    request = dict(self.analysis)
                    generation = handled = self.analysis_generation
                    cancel = self.analysis_cancel
                    p = self.position
                    ply = request["ply"]
                    # Se a posição pertence à partida, envia o histórico (o motor vê repetições).
                    if request["gameId"] == self.game_id and 0 <= ply < len(p.fens) and p.fens[ply] == request["fen"]:
                        initial, moves = p.initial_fen, [m["uci"] for m in p.history[:ply]]
                    else:
                        initial, moves = request["fen"], []
                fen = request["fen"]
                position = Position(fen)
                sign = 1 if position.turn == 0 else -1
                outcome = position.outcome() if not position.legal() else None

                def current():
                    return generation == self.analysis_generation and not self.closed

                if outcome:
                    with self.condition:
                        if current():
                            self.analysis_out["note"] = f"{outcome[1]} · {outcome[0]}"
                            self._changed()
                    continue
                try:
                    if engine is None or engine_path != request["path"]:
                        if engine:
                            engine.close()
                        engine, engine_path = None, None
                        engine = UCIEngine(request["path"], 20)
                        engine_path = request["path"]
                    with self.condition:
                        if not current():
                            continue
                        self.analysis_out.update(engine=engine.name, running=True, multipvSupported="MultiPV" in engine.options)
                        self._changed()

                    def on_info(line):
                        parts = line.split()
                        if "pv" not in parts or "score" not in parts or "lowerbound" in parts or "upperbound" in parts:
                            return
                        try:
                            i = parts.index("score")
                            item = {"scoreType": parts[i + 1], "score": int(parts[i + 2]) * sign,
                                    "multipv": int(parts[parts.index("multipv") + 1]) if "multipv" in parts else 1,
                                    "depth": int(parts[parts.index("depth") + 1]) if "depth" in parts else None,
                                    "pv": parts[parts.index("pv") + 1:][:12]}
                            stats = {name: int(parts[parts.index(name) + 1]) for name in ("nodes", "nps") if name in parts}
                        except (ValueError, IndexError):
                            return
                        if item["scoreType"] not in ("cp", "mate") or not item["pv"]:
                            return
                        with self.condition:
                            if not current():
                                return
                            out = self.analysis_out
                            out["lines"][item["multipv"]] = item
                            for k in [k for k in out["lines"] if k > request["multipv"]]:
                                del out["lines"][k]
                            if item["multipv"] == 1:
                                out["depth"] = item["depth"]
                            out.update(stats)
                            self._changed()

                    def should_stop():
                        return cancel.is_set() or self.closed or time.monotonic() - self.last_seen > ANALYSIS_IDLE_SECONDS

                    engine.analyze(initial, moves, request["multipv"], should_stop, on_info)
                    with self.condition:
                        if current():
                            self.analysis_out["running"] = False
                            if time.monotonic() - self.last_seen > ANALYSIS_IDLE_SECONDS:
                                self.analysis_out.update(idle=True, note="Análise pausada: a página ficou sem atualizar.")
                            self._changed()
                except Exception as exc:
                    if engine:
                        engine.close()
                    engine, engine_path = None, None
                    with self.condition:
                        if current():
                            self.analysis["enabled"] = False
                            self.analysis_out.update(running=False, error=f"Análise: {exc}")
                            self._changed()
        finally:
            if engine:
                engine.close()

    def close(self):
        with self.condition:
            self.closed = True
            self.cancel.set()
            self.analysis_cancel.set()
            self.condition.notify_all()
        self.worker.join(timeout=15)
        self.analyst.join(timeout=15)
