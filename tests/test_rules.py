import unittest
from rules import Position


def perft(position, depth):
    if depth == 0:
        return 1
    total = 0
    for move in list(position.legal().values()):
        position.board.applyMove(move)
        total += perft(position, depth - 1)
        position.board.popMove()
    return total


class RulesTests(unittest.TestCase):
    def test_starting_position_perft(self):
        p = Position()
        for depth, count in [(1, 20), (2, 400), (3, 8902)]:
            with self.subTest(depth=depth):
                self.assertEqual(perft(p, depth), count)
        self.assertEqual(p.board.asFen(), p.initial_fen)

    def test_kiwipete_perft(self):
        p = Position("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1")
        self.assertEqual(perft(p, 1), 48)
        self.assertEqual(perft(p, 2), 2039)

    def test_castling_and_undo(self):
        p = Position()
        for move in ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6", "e1g1"]:
            p.push(move)
        self.assertEqual(p.pieces()["g1"], "wk")
        self.assertEqual(p.pieces()["f1"], "wr")
        self.assertEqual(p.history[-1]["san"], "O-O")
        p.undo()
        self.assertEqual(p.pieces()["e1"], "wk")
        self.assertIn("e1g1", p.legal())

    def test_castling_through_attack_is_illegal(self):
        p = Position("r3k2r/8/8/8/2b5/8/8/R3K2R w KQkq - 0 1")
        self.assertNotIn("e1g1", p.legal())

    def test_en_passant(self):
        p = Position()
        for move in ["e2e4", "a7a6", "e4e5", "d7d5", "e5d6"]:
            p.push(move)
        self.assertNotIn("d5", p.pieces())
        self.assertEqual(p.pieces()["d6"], "wp")
        p.undo()
        self.assertEqual(p.pieces()["d5"], "bp")

    def test_four_promotions(self):
        p = Position("7k/P7/8/8/8/8/8/7K w - - 0 1")
        self.assertEqual({m for m in p.legal() if m.startswith("a7a8")}, {"a7a8q", "a7a8r", "a7a8b", "a7a8n"})
        p.push("a7a8n")
        self.assertEqual(p.pieces()["a8"], "wn")

    def test_mate_and_stalemate(self):
        p = Position()
        for move in ["f2f3", "e7e5", "g2g4", "d8h4"]:
            p.push(move)
        self.assertEqual(p.outcome(), ("0-1", "Xeque-mate"))
        self.assertTrue(p.history[-1]["san"].endswith("#"))
        p = Position("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1")
        self.assertEqual(p.outcome()[1], "Empate por afogamento")

    def test_repetition_and_fifty_moves(self):
        p = Position()
        cycle = ["g1f3", "g8f6", "f3g1", "f6g8"]
        for move in cycle * 2:
            p.push(move)
        self.assertTrue(p.claimable_draw())
        self.assertIsNone(p.outcome())
        for move in cycle * 2:
            p.push(move)
        self.assertEqual(p.outcome()[1], "Cinco repetições da posição")
        p = Position("7k/8/8/8/8/8/R7/7K w - - 100 1")
        self.assertTrue(p.claimable_draw())
        self.assertIsNone(p.outcome())
        p = Position("7k/8/8/8/8/8/R7/7K w - - 150 1")
        self.assertEqual(p.outcome()[1], "Regra dos 75 lances")

    def test_material(self):
        self.assertTrue(Position("7k/8/8/8/8/8/8/B6K w - - 0 1").insufficient())
        self.assertFalse(Position("6nk/8/8/8/8/8/8/B6K w - - 0 1").insufficient())

    def test_illegal_move_preserves_position(self):
        p = Position()
        before = p.board.asFen()
        with self.assertRaises(ValueError):
            p.push("e2e5")
        self.assertEqual(p.board.asFen(), before)
        self.assertEqual(p.history, [])

    def test_pgn(self):
        p = Position()
        p.push("e2e4"); p.push("e7e5")
        text = p.pgn(['Motor "A"', 'Humano'])
        self.assertIn('[White "Motor \\"A\\""]', text)
        self.assertIn("1. e4 e5 *", text)


class FenTests(unittest.TestCase):
    def test_normalize_accepts_and_cleans(self):
        from rules import normalize_fen, START_FEN
        self.assertEqual(normalize_fen(START_FEN), START_FEN)
        self.assertEqual(normalize_fen("4k3/8/8/8/8/8/8/4K2R w KQkq - 3 40"), "4k3/8/8/8/8/8/8/4K2R w K - 3 40")
        self.assertEqual(normalize_fen("4k3/8/8/8/8/8/4P3/4K3 b - -"), "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1")
        self.assertEqual(normalize_fen("4k3/8/8/8/8/8/4P3/4K3 w - e3 0 1").split()[3], "-")

    def test_normalize_rejects_impossible(self):
        from rules import normalize_fen
        for bad in ["", "8/8/8 w - - 0 1", "8/8/8/8/8/8/8/8 w - - 0 1", "4k3/8/8/8/8/8/8/4KK2 w - - 0 1",
                    "P3k3/8/8/8/8/8/8/4K3 w - - 0 1", "4k2R/8/8/8/8/8/8/4K3 w - - 0 1",
                    "4k3/8/8/8/8/8/8/4K3 x - - 0 1", "4k3/9/8/8/8/8/8/4K3 w - - 0 1", "QQQQQQQQ/QQ2k3/8/8/8/8/8/4K3 w - - 0 1"]:
            with self.subTest(fen=bad), self.assertRaises(ValueError):
                normalize_fen(bad)

    def test_describe_and_san_line(self):
        from rules import describe_fen, san_line, START_FEN
        mate = describe_fen("k7/1Q6/1K6/8/8/8/8/8 b - - 0 1")
        self.assertEqual(mate["outcome"], ["1-0", "Xeque-mate"])
        self.assertTrue(mate["check"])
        self.assertEqual(describe_fen(START_FEN)["legalCount"], 20)
        self.assertEqual(san_line(START_FEN, ["e2e4", "e7e5", "g1f3", "e1e5", "b8c6"]), ["e4", "e5", "Nf3"])


if __name__ == "__main__":
    unittest.main()
