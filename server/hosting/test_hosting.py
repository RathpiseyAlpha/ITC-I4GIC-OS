#!/usr/bin/env python3
"""Checks for portfolio hosting that need no root and change nothing: python3 server/hosting/test_hosting.py

The parts that change a system (disk, limits, Docker) are tried in a throwaway container: see README.md.
"""
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import hosting  # noqa: E402
import hostctl  # noqa: E402

EXAM = """
import json, pathlib
BASE = pathlib.Path(%r)
def var_dir(): return BASE
def load_config(): return {"id": "x"}
def load_state(cfg): return json.loads((BASE / "state.json").read_text())
def exam_running(state): return state.get("phase") in ("open", "ended")
"""


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.base = Path(self.dir.name)
        env = mock.patch.dict(os.environ, ITC_HOSTING_ETC=str(self.base / "etc"), ITC_HOSTING_VAR=str(self.base / "var"))
        env.start()
        self.addCleanup(env.stop)
        for d in ("etc", "var/sites", "var/img", "var/requests/tmp", "var/requests/queue", "var/requests/work", "var/requests/done"):
            (self.base / d).mkdir(parents=True)
        self.roster = self.base / "roster.json"
        self.roster.write_text(json.dumps({"e1": {"user": "gic-one", "name": "One"}}))
        self.cfg = hosting.clean_config({"roster": str(self.roster), "test_users": ["hosttest"]})
        (self.base / "etc/config.json").write_text(json.dumps(self.cfg))


class Requests(Base):
    def test_only_known_actions_and_parameters(self):
        self.assertEqual(hosting.clean_request("approve", {"user": "gic-one"}), {"user": "gic-one"})
        self.assertEqual(hosting.clean_request("remove", {"user": "a"}), {"user": "a", "delete": False})
        for action, params in (("shell", {"user": "a"}), ("approve", {"user": "a", "delete": True}), ("approve", {}),
                               ("approve", {"user": "../root"}), ("approve", {"user": "-x"}), ("approve", {"user": "a b"}),
                               ("approve", {"user": "a\n"}), ("approve", {"user": ["a"]}), ("remove", {"user": "a", "delete": "yes"}),
                               ("approve", None), (["approve"], {"user": "a"})):
            with self.assertRaises(ValueError, msg=(action, params)):
                hosting.clean_request(action, params)

    def test_config_bounds(self):
        for bad in ({"disk_gb": 0}, {"disk_gb": True}, {"memory": "768M\n[Service]"}, {"memory": "1G"}, {"cpu_percent": "100"},
                    {"tasks": 5}, {"test_users": ["root;id"]}, {"extra": 1}):
            with self.assertRaises(ValueError, msg=bad):
                hosting.clean_config(bad)

    def test_agent_runs_good_requests_and_clears_bad_files(self):
        done = []
        with mock.patch.object(hostctl, "act", lambda a, p, by: done.append((a, p, by))), \
                mock.patch.object(hostctl.shutil, "chown"):
            rid = hosting.submit_request("pause", {"user": "gic-one"}, "pisey")
            queue = hosting.req_dir("queue")
            (queue / "evil.sh").write_text("x")
            (queue / ("0" * 16 + ".json")).symlink_to("/etc/passwd")
            (queue / ("1" * 16 + ".json")).write_text(json.dumps({"id": "2" * 16, "action": "pause", "params": {"user": "gic-one"}}))
            (queue / ("3" * 16 + ".json")).write_text("x" * 9000)
            hostctl.agent_once()
        self.assertEqual(done, [("pause", {"user": "gic-one"}, "pisey")])
        self.assertEqual(os.listdir(queue), [])
        self.assertEqual(os.listdir(hosting.req_dir("work")), [])
        self.assertTrue(hosting.request_status(rid)["ok"])
        self.assertFalse(hosting.request_status("1" * 16)["ok"])
        self.assertFalse(hosting.request_status("3" * 16)["ok"])

    def test_a_refusal_is_reported_not_raised(self):
        def refuse(*_a):
            raise hostctl.Refused("not now: an exam is open")
        with mock.patch.object(hostctl, "act", refuse), mock.patch.object(hostctl.shutil, "chown"):
            rid = hosting.submit_request("approve", {"user": "gic-one"}, "pisey")
            hostctl.agent_once()
        st = hosting.request_status(rid)
        self.assertFalse(st["ok"])
        self.assertIn("an exam is open", st["output"])


class Accounts(Base):
    def account(self, user, uid=1500, groups=("students",)):
        home = self.base / "home"
        home.mkdir(exist_ok=True)
        pw = types.SimpleNamespace(pw_name=user, pw_uid=uid, pw_gid=uid, pw_dir=str(home))
        with mock.patch.object(hostctl.pwd, "getpwnam", return_value=pw), \
                mock.patch.object(hostctl, "groups_of", return_value=set(groups)), \
                mock.patch.object(hostctl.Path, "stat", return_value=types.SimpleNamespace(st_uid=uid, st_mode=0o040755)):
            return hostctl.account(user, self.cfg)

    def test_who_may_be_approved(self):
        self.assertEqual(self.account("gic-one").pw_name, "gic-one")
        self.assertEqual(self.account("hosttest").pw_name, "hosttest")
        for user, kw in (("stranger", {}), ("gic-one", {"groups": ("sudo",)}), ("gic-one", {"groups": ("docker",)}),
                         ("gic-one", {"groups": ("itc-exam",)}), ("gic-one", {"uid": 999}), ("../x", {})):
            with self.assertRaises(hostctl.Refused, msg=(user, kw)):
                self.account(user, **kw)


class ExamSafety(Base):
    def reason(self, phase="closed", harden=None):
        common = self.base / "common.py"
        common.write_text(EXAM % str(self.base))
        (self.base / "state.json").write_text(phase if phase == "{" else json.dumps({"phase": phase}))
        h = self.base / "harden.json"
        if harden is not None:
            h.write_text(harden)
        with mock.patch.object(hostctl, "EXAM_COMMON", common):
            return hostctl.exam_reason()

    def test_exam_states(self):
        self.assertIsNone(self.reason("closed"))
        self.assertIsNone(self.reason("sealed", '{"on": false}'))
        self.assertIn("exam is open", self.reason("open"))
        self.assertIn("exam is open", self.reason("ended"))
        self.assertIn("hardened", self.reason("closed", '{"on": true}'))

    def test_unreadable_state_means_no(self):
        self.assertIn("cannot be read", self.reason("{"))
        self.assertIn("cannot be read", self.reason("closed", "{broken"))

    def test_every_action_asks_first(self):
        pw = types.SimpleNamespace(pw_name="gic-one", pw_uid=1500, pw_gid=1500, pw_dir="/x")
        with mock.patch.object(hostctl, "exam_reason", return_value="an exam is open"), \
                mock.patch.object(hostctl, "account", return_value=pw), \
                mock.patch.object(hostctl, "record", return_value={"user": "gic-one"}), \
                mock.patch.object(hostctl, "run", side_effect=AssertionError("changed the system")):
            for action in hosting.ACTIONS:
                with self.assertRaises(hostctl.Refused, msg=action):
                    hostctl.act(action, {"user": "gic-one"}, "pisey")


class Failure(Base):
    def test_a_failed_approve_takes_the_permission_back(self):
        pw = types.SimpleNamespace(pw_name="gic-one", pw_uid=1500, pw_gid=1500, pw_dir="/x")
        off = []
        with mock.patch.object(hostctl, "exam_reason", return_value=None), mock.patch.object(hostctl, "account", return_value=pw), \
                mock.patch.object(hostctl.shutil, "chown"), \
                mock.patch.object(hostctl, "bring_up", side_effect=hostctl.Refused("the memory limit is not in force")), \
                mock.patch.object(hostctl, "switch_off", off.append):
            with self.assertRaises(hostctl.Refused):
                hostctl.act("approve", {"user": "gic-one"}, "pisey")
        self.assertEqual(off, [pw])
        self.assertEqual(hostctl.record("gic-one")["state"], "failed")

    def test_places_are_limited(self):
        cfg = dict(self.cfg, max_sites=1)
        (self.base / "etc/config.json").write_text(json.dumps(cfg))
        (self.base / "var/sites/other.json").write_text(json.dumps({"user": "other", "state": "ready"}))
        pw = types.SimpleNamespace(pw_name="gic-one", pw_uid=1500, pw_gid=1500, pw_dir="/x")
        with mock.patch.object(hostctl, "exam_reason", return_value=None), mock.patch.object(hostctl, "account", return_value=pw):
            with self.assertRaisesRegex(hostctl.Refused, "places"):
                hostctl.act("approve", {"user": "gic-one"}, "pisey")


class Gate(Base):
    def test_the_id_mapping_tools_are_gated_too(self):
        ran = []
        with mock.patch.object(hostctl, "statoverride", return_value=""), mock.patch.object(hostctl, "run", ran.append):
            hostctl.close_gate()
        self.assertEqual({c[-1]: c[-2] for c in ran},
                         {"/usr/bin/rootlesskit": "750", "/usr/bin/newuidmap": "4750", "/usr/bin/newgidmap": "4750"})
        self.assertTrue(all(c[-3] == "portfolio" for c in ran))

    def test_uninstall_restores_the_package_modes(self):
        ran = []
        with mock.patch.object(hostctl, "statoverride", return_value="rule"), mock.patch.object(hostctl, "run", ran.append):
            hostctl.open_gate()
        self.assertEqual([c[1:] for c in ran if c[0] == "chmod"], [["755", "/usr/bin/rootlesskit"],
                         ["4755", "/usr/bin/newuidmap"], ["4755", "/usr/bin/newgidmap"]])
        for path in ("/usr/bin/newuidmap", "/usr/bin/newgidmap"):  # chown clears the setuid bit, so chmod comes after it
            self.assertLess(ran.index(["chown", "root:root", path]), ran.index(["chmod", "4755", path]))


if __name__ == "__main__":
    unittest.main()
