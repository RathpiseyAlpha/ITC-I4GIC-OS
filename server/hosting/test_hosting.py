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
                    {"tasks": 5}, {"disk_write_mb": 0}, {"disk_read_mb": "60"}, {"disk_iops": 10}, {"test_users": ["root;id"]}, {"extra": 1}):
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


class DiskSpeed(Base):
    pw = types.SimpleNamespace(pw_name="gic-one", pw_uid=1500, pw_gid=1500, pw_dir="/x")
    good = {"rbps": 60000000, "wbps": 20000000, "riops": 500, "wiops": 500}

    def io_max(self, text, mounted=True):
        """speed_in_force() with this io.max; {dev} is the student's disk."""
        cg, mount = self.base / "cg", self.base / "var/data/gic-one"
        for d in (cg, mount):
            d.mkdir(parents=True, exist_ok=True)
        dev = os.stat(mount).st_dev
        (cg / "io.max").write_text(text.replace("{dev}", "%d:%d" % (os.major(dev), os.minor(dev))))
        with mock.patch.object(hosting, "manager_cgroup", return_value=cg), \
                mock.patch.object(hosting.os.path, "ismount", return_value=mounted):
            return hosting.speed_in_force("gic-one", 1500)

    def test_the_limit_is_on_the_students_disk_only(self):
        written = []
        with mock.patch.object(hostctl, "write", lambda path, text: written.append(text)), mock.patch.object(hostctl, "run"):
            hostctl.write_limits(self.pw, self.cfg)
        disk = str(self.base / "var/data/gic-one")
        self.assertEqual([line for line in written[0].splitlines() if line.startswith("IO")],
                         ["IOReadBandwidthMax=%s 60000000" % disk, "IOWriteBandwidthMax=%s 20000000" % disk,
                          "IOReadIOPSMax=%s 500" % disk, "IOWriteIOPSMax=%s 500" % disk])

    def test_reading_the_limit_back(self):
        line = "{dev} rbps=60000000 wbps=20000000 riops=500 wiops=500\n"
        self.assertEqual(self.io_max("999:9 rbps=1 wbps=1 riops=1 wiops=1\n" + line), self.good)
        self.assertIsNone(self.io_max(line.replace("{dev}", "999:9")))  # another disk's limit is not this one's
        self.assertIsNone(self.io_max(""))
        self.assertIsNone(self.io_max(line, mounted=False))
        self.assertIsNone(self.io_max("{dev} rbps=max wbps=20000000 riops=500 wiops=500\n")["rbps"])

    def test_not_ready_without_the_limit(self):
        metrics = {"memory_max": 1, "disk_size": 1}
        info = [str(self.base / "var/data/gic-one/docker"), "name=rootless", "systemd", "true", "true", "true"]
        with mock.patch.object(hostctl, "manager_has_group", return_value=True), mock.patch.object(hostctl.os.path, "ismount", return_value=True), \
                mock.patch.object(hosting, "metrics", return_value=metrics), mock.patch.object(hostctl, "docker_info", return_value=info):
            for found in (None, dict(self.good, wbps=None), dict(self.good, wbps=40000000)):
                with mock.patch.object(hosting, "speed_in_force", return_value=found), self.assertRaisesRegex(hostctl.Refused, "speed"):
                    hostctl.verify(self.pw, self.cfg)
            with mock.patch.object(hosting, "speed_in_force", return_value=self.good):
                self.assertEqual(hostctl.verify(self.pw, self.cfg)["disk_speed"], self.good)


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


class ExamSwitch(Base):
    def setUp(self):
        super().setUp()
        self.pw = {n: types.SimpleNamespace(pw_name=n, pw_uid=u, pw_gid=u, pw_dir="/x") for n, u in (("gic-one", 1500), ("gic-two", 1501))}
        self.ran = []
        for name, value in (("need_root", lambda: None), ("run", self.fake_run), ("container_processes", lambda a: []),
                            ("hosting_accounts", lambda: list(self.pw.values())), ("in_group", lambda u: True),
                            ("exam_reason", lambda: self.reason), ("as_user", lambda *a, **k: types.SimpleNamespace(stdout="active"))):
            p = mock.patch.object(hostctl, name, value)
            p.start()
            self.addCleanup(p.stop)
        for target, value in ((hostctl.pwd, lambda u: self.pw[u]), ):
            p = mock.patch.object(target, "getpwnam", value)
            p.start()
            self.addCleanup(p.stop)
        gated, real_stat = {path for path, _mode, _normal in hostctl.GATED}, os.stat

        def closed(path, *args, **kw):  # only these files: newer Python also uses os.stat to see whether a folder exists
            return types.SimpleNamespace(st_mode=0o100700) if str(path) in gated else real_stat(path, *args, **kw)
        self.closed_gate = mock.patch.object(hostctl.os, "stat", closed)
        self.reason = None
        for user, state in (("gic-one", "ready"), ("gic-two", "paused")):
            hosting.write_json_atomic(self.base / "var/sites" / (user + ".json"), {"user": user, "state": state})

    def fake_run(self, cmd, **kw):
        self.ran.append(" ".join(cmd))
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")

    def stop(self):
        with self.closed_gate:
            hostctl.cmd_exam_stop(None)

    def test_stop_closes_the_gate_first_and_only_running_sites_return(self):
        self.stop()
        self.assertEqual(self.ran, ["chmod 700 /usr/bin/rootlesskit", "chmod 4700 /usr/bin/newuidmap",
                                    "chmod 4700 /usr/bin/newgidmap", "systemctl stop user@1500.service user@1501.service"])
        self.ran.clear()
        hostctl.cmd_exam_start(None)
        self.assertEqual(self.ran, ["chmod 750 /usr/bin/rootlesskit", "chmod 4750 /usr/bin/newuidmap",
                                    "chmod 4750 /usr/bin/newgidmap", "systemctl restart user@1500.service"])
        self.assertFalse(hostctl.exam_stop_file().exists())

    def test_hardening_twice_keeps_the_list(self):
        self.stop()
        hostctl.exam_stop_file().write_text(json.dumps({"users": ["gic-one", "gic-two"], "at": 5}))
        self.stop()
        self.assertEqual(json.loads(hostctl.exam_stop_file().read_text()), {"users": ["gic-one", "gic-two"], "at": 5})

    def test_start_refuses_while_hardened_or_unsure(self):
        self.stop()
        self.ran.clear()
        for self.reason in ("the server is hardened for an exam", "the exam state cannot be read (x)"):
            with self.assertRaises(hostctl.Refused):
                hostctl.cmd_exam_start(None)
        self.assertEqual(self.ran, [])

    def test_a_container_that_will_not_die_is_reported(self):
        with mock.patch.object(hostctl, "container_processes", lambda a: [(999999999, "gic-one")]), \
                mock.patch.object(hostctl.os, "kill"), mock.patch.object(hostctl.time, "sleep"):
            with self.assertRaisesRegex(hostctl.Refused, "STILL RUNNING for: gic-one"):
                self.stop()

    def test_nothing_changes_between_the_exam_and_the_restart(self):
        self.stop()
        self.ran.clear()
        with self.assertRaisesRegex(hostctl.Refused, "exam-start"):
            hostctl.not_during_exam()

    def test_a_broken_config_does_not_stop_the_switch(self):
        (self.base / "etc/config.json").write_text("{broken")
        self.stop()
        self.assertIn("systemctl stop user@1500.service user@1501.service", self.ran)

    def test_the_website_cannot_ask_for_it(self):
        for action in ("exam-stop", "exam-start"):
            with self.assertRaises(ValueError):
                hosting.clean_request(action, {"user": "gic-one"})


if __name__ == "__main__":
    unittest.main()
