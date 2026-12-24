"""Tests of check_tests.py with made-up banks: a good one passes, and every kind of mistake is found.

    python3 server/practice/test_check_tests.py"""
import copy
import sys
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_tests  # noqa: E402


def bank(change=lambda i, q: None):
    def paper(i):
        q = {"title": "Add", "prompt": "What is %d + 1?" % i, "code": "x = %d\n[1]" % i, "marks": 2, "explain": "Count one more.",
             "fields": [{"label": "The sum", "answer": str(i + 1)}, {"label": "Gap 1", "options": ["wait(s)", "signal(s)"], "answer": "wait(s)"}]}
        change(i, q)
        return [copy.deepcopy(q)]
    return types.SimpleNamespace(TITLE="A test", MINUTES=10, FORMS=12, paper=paper)


class TestChecker(unittest.TestCase):
    def found(self, change, words):
        got = check_tests.problems(bank(change))
        self.assertTrue(any(words in x for x in got), (words, got))

    def test_good(self):
        self.assertEqual(check_tests.problems(bank()), [])

    def test_mistakes(self):
        set_answer = lambda n, a: lambda i, q: q["fields"][n].update(answer=a)
        self.found(set_answer(0, "13 seats"), "whole number or one word")
        self.found(set_answer(0, "1.5"), "whole number or one word")
        self.found(set_answer(0, ""), "clean text")
        self.found(set_answer(0, " 5"), "clean text")
        self.found(lambda i, q: q["fields"].__setitem__(0, {"label": "Explain", "written": True}), "marked by hand")
        self.found(set_answer(1, "Wait(s)"), "not one of them")
        self.found(lambda i, q: q["fields"][1].update(options=["wait(s)", "WAIT(s)"]), "not all different")
        self.found(lambda i, q: q["fields"][1].update(label="Gap 2"), "gaps to fill")
        self.found(lambda i, q: q["fields"][1].update(label="The sum"), "same label")
        self.found(lambda i, q: q.update(prompt="Always the same", code="[1]"), "fewer than 3")
        self.found(lambda i, q: q.update(marks=2 + i % 2), "differ between the variants")
        self.found(lambda i, q: q.update(code=q["code"] + "\n" + "x" * 90), "longer than")
        self.found(lambda i, q: q.update(explain=""), "is missing")
        self.found(lambda i, q: (q.pop("code"), q["fields"].pop()), "no code part")

    def test_graded_data(self):
        self.found(lambda i, q: q.update(prompt="Graph: R0 -> P0   P0 -> R1   R1 -> P1   P1 -> R2   R2 -> P2   P2 -> R0"), "Class Activity 7, Task 1")
        self.found(lambda i, q: q.update(code="[1]\nP0  0 1 0  7 5 3\nP1  2 0 0  3 2 2\nP2  3 0 2  9 0 2"), "Class Activity 7, Task 3")
        self.found(lambda i, q: q.update(prompt="The string is %d 0 1 2 0 3 0 4 2 3 0 3" % i), "Class Activity 8")


if __name__ == "__main__":
    unittest.main()
