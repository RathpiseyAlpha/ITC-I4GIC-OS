# Portfolio hosting

Approved students host their own site on the course server with rootless Docker and a Cloudflare tunnel in their own
Cloudflare account. This folder is the server side: the root helper `hostctl` and the shared module `hosting.py`.
The website side is `app/server/portfolio.py` (the API) and `app/js/portfolio.js` (the pages).

Status: tried on the server on 2026-12-24 with the test account `hosttest`.

## What approval does

| Piece | How |
| --- | --- |
| Permission | The `portfolio` group. Only its members may run `rootlesskit`, `newuidmap` and `newgidmap` (set with `dpkg-statoverride`). The last two are the real gate: they are setuid, so a copy of them is useless. Nobody joins the `docker` group |
| Limits | `user@UID.service.d/50-portfolio.conf`: 768 MB of memory without swap, one CPU core, 512 processes. Containers share 78% of the memory, so a greedy container is stopped and Docker itself keeps running. Other accounts are not affected |
| Disk | A 5 GB image in `/srv/hosting/img/`, reserved in full, mounted at `/srv/hosting/data/USER` and used as Docker's data-root |
| Disk speed | On that disk only: 20 MB/s written, 60 MB/s read, 500 reads and 500 writes per second (`disk_write_mb`, `disk_read_mb`, `disk_iops`). One busy site cannot take the server's whole disk |
| Docker | `dockerd-rootless-setuptool.sh install` as the student, running without a login (linger) |
| Starter | `~/portfolio` with a Dockerfile, compose.yaml, `.env` and a first page. A student's own files are never replaced |

A site is "ready" only after the group, disk, limits and Docker were read back. If a step fails, the permission is taken away
again and the reason is kept.

## Commands

    sudo python3 server/hosting/hostctl.py install --roster ROSTER --api-user pisey     # needs the uidmap package
    sudo hostctl approve|pause|resume USER
    sudo hostctl remove USER [--delete-storage]     # also closes the account's open terminals
    sudo hostctl status [USER] [--json]

Add `--dry-run` before the command to see the plan. Settings: `/etc/itc-os-hosting/config.json` (limits, places, test accounts).
After changing them, approve the student again (their site restarts); the size of an existing disk does not change.
`hostctl status` shows the write limit in force. To put a new version of the helper on the server, run `hostctl.py install` from the
repository without options (it keeps the settings), then restart `itc-os-presence`. A site approved before the disk speed limit has
none until it is approved or resumed again.

The API will not run as root. It calls `hosting.submit_request()`, which drops a checked request in
`/srv/hosting/requests/queue/`; a systemd path unit then runs `hostctl agent`, which checks it again. The only actions are
approve, pause, resume and remove, for one account. `hosting.metrics()` reads the live numbers without root. The API service
needs the `itc-hosting` group.

## The pages

| Who | Where | What |
| --- | --- | --- |
| Student | Profile, "my portfolio" | asks for hosting (address, what the site needs, the rules), sees the answer, then the deploy steps and live use |
| Instructor | Admin panel, Portfolios tab | approves or refuses (with a reason), pauses, resumes, removes; memory, disk, CPU and whether the site is online |

- Requests are kept in `app/server/portfolios.json` (0600, not in git: back it up with the roster). The state of an approved site
  always comes from the helper's own record, so a change made with `hostctl` shows on the page too.
- Nothing is shown when hosting is not installed on the server, or when the server's API is older than the pages.
- The page never asks for the Cloudflare tunnel token. It stays in the student's `.env`.
- The online check opens the student's address over HTTPS every two minutes at most. The student controls that name, so the check
  only connects to public addresses, to the very address it looked up, and follows no redirect.
- "The server's hosting helper has not answered yet": see `systemctl status itc-os-hosting.path` and `journalctl -u itc-os-hosting`.

See them with made-up students, without a server: `python3 server/hosting/preview.py`, then http://localhost:8140/ (accounts and
password are at the top of that file; `--exam` shows the pages during an exam).

## Measured on the server (one static nginx page)

| | Memory |
| --- | --- |
| Docker alone | about 70 MB |
| With the site | about 120 to 150 MB |

The tunnel was not part of this; the server's own `cloudflared` holds about 43 MB. Plan for about 200 MB per simple site.

## Limits of this design

- Approval controls Docker, not publishing: any account with a shell can run a web server and `cloudflared`.
- A student can point their Docker at another folder, so the disk cap and the speed limit stop accidents, not intent.
- The speed limit is per site: ten busy sites together may still write 200 MB/s. The file system's own bookkeeping (its journal)
  is not counted.
- `pause` keeps an already open terminal's permission until it closes. `remove` closes the terminals.

## Exams

`examctl harden on` (or the board's button) runs `hostctl exam-stop` as its last step:

1. it writes down which sites are running (`/srv/hosting/exam-stop.json`);
2. it closes the permission for everybody, also for terminals that were opened before (a plain chmod, so it survives a restart);
3. it stops the approved accounts' background sessions, then any container process that is left, however it was started;
4. it checks that nothing is left. If something is, hardening stays on and the command ends with an error that says so.

A student's ordinary programs and the exam terminal are not touched. `examctl harden off` runs `hostctl exam-start`, which
brings back exactly the sites from step 1. While the server is hardened, hostctl approves, resumes, pauses and removes nobody.
`examctl harden status` shows the state. If a site does not come back: `sudo hostctl resume USER`.

## Before real students

1. Put the exam switch on the server (hostctl and examctl together) and run hardening on and off once.
2. Update the API, then restart `itc-os-presence`: it must run with the `itc-hosting` group to queue requests.
3. Try one site with a real tunnel token.

## Tests

`python3 server/hosting/test_hosting.py` (the helper) and `python3 server/hosting/test_portfolio.py` (the API, its sign-in and the
request queue; needs flask) need no root, change nothing and take two seconds. The rest was tried in a throwaway Ubuntu 26.04
container with systemd (privileged, docker-ce, uidmap): approve, build, disk and memory limits, pause, resume, restart, remove,
uninstall, and hardening on and off with the real `examctl.py`. The API was tried there with the real helper too: request,
approve, deploy, live numbers, pause, resume, exam-stop and exam-start, remove.
