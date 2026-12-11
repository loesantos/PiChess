"""Standard chess rules, using the unmodified PyChess core in vendor/."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))
from pychess.Utils.const import FEN_START, CASTLE_KK, WHITE, BLACK
from pychess.Utils.lutils.LBoard import LBoard
from pychess.Utils.lutils.lmovegen import genAllMoves
from pychess.Utils.lutils.lmove import toAN, toSAN
from pychess.Utils.lutils.bitboard import iterBits

START_FEN = FEN_START
_LIMITS = {"p": 8, "n": 10, "b": 10, "r": 10, "q": 9}


def normalize_fen(text):
    """Valida uma FEN e devolve a versão normalizada; levanta ValueError com a explicação em português.

    Direitos de roque e casa de en passant incoerentes com o tabuleiro são descartados em silêncio
    (é o que um editor de posição espera); problemas de verdade — reis, peões na última fileira,
    lado sem a vez em xeque — são recusados."""
    if not isinstance(text, str) or not text.strip() or len(text) > 120:
        raise ValueError("Informe uma posição em notação FEN.")
    parts = text.split()
    if len(parts) == 4:
        parts += ["0", "1"]
    if len(parts) != 6:
        raise ValueError("A FEN tem 6 campos: peças, vez, roques, en passant, meio-lances e número do lance.")
    placement, side, castling, ep, half, full = parts
    ranks = placement.split("/")
    if len(ranks) != 8:
        raise ValueError("A FEN precisa descrever as 8 fileiras do tabuleiro, separadas por /.")
    board = {}
    for row, rank in enumerate(ranks):
        file = 0
        for ch in rank:
            if ch in "12345678":
                file += int(ch)
            elif ch in "pnbrqkPNBRQK":
                if file < 8:
                    board[chr(97 + file) + str(8 - row)] = ch
                file += 1
            else:
                raise ValueError(f"Caractere inválido na FEN: “{ch}”.")
        if file != 8:
            raise ValueError(f"A fileira {8 - row} da FEN não tem exatamente 8 casas.")
    count = {}
    for ch in board.values():
        count[ch] = count.get(ch, 0) + 1
    if count.get("K", 0) != 1 or count.get("k", 0) != 1:
        raise ValueError("Cada lado precisa ter exatamente um rei.")
    if any(ch in "pP" and sq[1] in "18" for sq, ch in board.items()):
        raise ValueError("Não pode haver peões na primeira nem na última fileira.")
    for color, name in ((str.upper, "brancas"), (str.lower, "pretas")):
        pawns = count.get(color("p"), 0)
        extra = sum(max(0, count.get(color(t), 0) - base) for t, base in (("n", 2), ("b", 2), ("r", 2), ("q", 1)))
        if pawns > 8 or sum(count.get(color(t), 0) for t in "pnbrqk") > 16 or extra > 8 - pawns:
            raise ValueError(f"Há peças demais para as {name}.")
    if side not in ("w", "b"):
        raise ValueError("A vez de jogar deve ser w (brancas) ou b (pretas).")
    if castling != "-" and (set(castling) - set("KQkq") or len(set(castling)) != len(castling)):
        raise ValueError("Roques devem ser escritos com KQkq ou -.")
    rights = {"K": ("e1", "K", "h1", "R"), "Q": ("e1", "K", "a1", "R"),
              "k": ("e8", "k", "h8", "r"), "q": ("e8", "k", "a8", "r")}
    castling = "".join(c for c in "KQkq" if c in castling and board.get(rights[c][0]) == rights[c][1]
                       and board.get(rights[c][2]) == rights[c][3]) or "-"
    if ep != "-":
        ok = len(ep) == 2 and ep[0] in "abcdefgh" and ep[1] == ("6" if side == "w" else "3")
        if ok:
            pawn = ep[0] + ("5" if side == "w" else "4")
            origin = ep[0] + ("7" if side == "w" else "2")
            ok = board.get(pawn) == ("p" if side == "w" else "P") and ep not in board and origin not in board
        ep = ep if ok else "-"
    try:
        half, full = int(half), int(full)
    except ValueError:
        raise ValueError("Os dois últimos campos da FEN devem ser números inteiros.")
    half, full = max(0, min(half, 150)), max(1, min(full, 9999))
    rows = []
    for rank in range(8, 0, -1):
        row, empty = "", 0
        for f in "abcdefgh":
            ch = board.get(f + str(rank))
            if ch:
                row += (str(empty) if empty else "") + ch
                empty = 0
            else:
                empty += 1
        rows.append(row + (str(empty) if empty else ""))
    fen = f"{'/'.join(rows)} {side} {castling} {ep} {half} {full}"
    try:
        lboard = LBoard()
        lboard.applyFen(fen)
    except Exception:
        raise ValueError("A posição descrita pela FEN não pôde ser montada.")
    if lboard.opIsChecked():
        raise ValueError("O rei do lado que não tem a vez está em xeque: a posição é impossível.")
    return fen


def describe_fen(text):
    """Resumo de uma posição para o editor: FEN normalizada, vez, xeque, lances e resultado imediato."""
    fen = normalize_fen(text)
    position = Position(fen)
    outcome = position.outcome()
    return {"fen": fen, "turn": position.turn, "check": position.board.isChecked(),
            "legalCount": len(position.legal()), "outcome": list(outcome) if outcome else None}


def san_line(fen, moves, limit=12):
    """Converte uma variante em UCI para SAN, parando no primeiro lance ilegal."""
    position = Position(fen)
    result = []
    for uci in moves[:limit]:
        try:
            position.push(uci)
        except ValueError:
            break
        result.append(position.history[-1]["san"])
    return result


class Position:
    def __init__(self, fen=FEN_START):
        self.board = LBoard()
        self.board.applyFen(fen)
        self.initial_fen = fen
        self.history = []
        self.fens = [self.board.asFen()]

    def legal(self):
        moves = {}
        for move in genAllMoves(self.board):
            self.board.applyMove(move)
            legal = not self.board.opIsChecked()
            self.board.popMove()
            if legal:
                moves[toAN(self.board, move, short=True, castleNotation=CASTLE_KK)] = move
        return moves

    def push(self, uci):
        legal = self.legal()
        if uci not in legal:
            raise ValueError("Movimento ilegal. Selecione uma das casas destacadas.")
        move = legal[uci]
        san = toSAN(self.board, move)
        self.board.applyMove(move)
        self.history.append({"uci": uci, "san": san})
        self.fens.append(self.board.asFen())

    def undo(self, count=1):
        for _ in range(min(count, len(self.history))):
            self.board.popMove()
            self.history.pop()
            self.fens.pop()

    @property
    def turn(self):
        return self.board.color

    def pieces(self):
        symbols = " pnbrqk"
        result = {}
        for color in (WHITE, BLACK):
            for piece in range(1, 7):
                for sq in iterBits(self.board.boards[color][piece]):
                    key = chr(97 + sq % 8) + str(1 + sq // 8)
                    result[key] = ("w" if color == WHITE else "b") + symbols[piece]
        return result

    def insufficient(self):
        pieces = self.pieces()
        nonkings = [(sq, p) for sq, p in pieces.items() if p[1] != "k"]
        if not nonkings:
            return True
        if len(nonkings) == 1 and nonkings[0][1][1] in "bn":
            return True
        if all(p[1] == "b" for _, p in nonkings):
            colors = {(ord(sq[0]) - 97 + int(sq[1]) - 1) % 2 for sq, _ in nonkings}
            return len(colors) == 1
        return False

    def outcome(self):
        if not self.legal():
            if self.board.isChecked():
                return ("0-1" if self.turn == WHITE else "1-0", "Xeque-mate")
            return "1/2-1/2", "Empate por afogamento"
        if self.insufficient():
            return "1/2-1/2", "Material insuficiente"
        if self.board.repetitionCount(draw_threshold=5) >= 5:
            return "1/2-1/2", "Cinco repetições da posição"
        if self.board.fifty >= 150:
            return "1/2-1/2", "Regra dos 75 lances"
        return None

    def claimable_draw(self):
        return self.board.fifty >= 100 or self.board.repetitionCount() >= 3

    def pgn(self, names, result="*"):
        from datetime import date
        def escape(value):
            return str(value).replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ").replace("\r", " ")
        tags = {"Event": "PiChess — partida local", "Site": "Local", "Date": date.today().strftime("%Y.%m.%d"),
                "Round": "-", "White": names[0], "Black": names[1], "Result": result}
        if self.initial_fen != FEN_START:
            tags.update({"SetUp": "1", "FEN": self.initial_fen})
        header = "\n".join(f'[{k} "{escape(v)}"]' for k, v in tags.items())
        start = self.initial_fen.split()
        number, color = int(start[5]), start[1]
        tokens = []
        for i, item in enumerate(self.history):
            if color == "w":
                tokens.append(f"{number}.")
            elif i == 0:
                tokens.append(f"{number}...")
            tokens.append(item["san"])
            if color == "b":
                number += 1
            color = "b" if color == "w" else "w"
        import textwrap
        return header + "\n\n" + textwrap.fill(" ".join(tokens + [result]), 80) + "\n"
