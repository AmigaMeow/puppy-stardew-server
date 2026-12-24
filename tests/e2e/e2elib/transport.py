"""File access to a running server: directly on disk or through ``docker exec``.

The bench talks to the server only through the HostGuard file IPC (state
file, command files, events.jsonl) plus a few read-mostly ``docker exec``
helpers (SMAPI log, ``/proc/net/udp``, a safety backup with ``tar``, the
Supervisor's local REST API from inside the container, and ``pkill`` for the
crash scenarios). It never runs ``docker restart``/``compose`` itself.

``LocalTransport`` reads and writes host paths (bind mounts). ``DockerTransport``
runs small fixed POSIX ``sh`` snippets inside the container. Every path and
value is passed as a separate argv entry (``sh -c SCRIPT sh ARG1 ARG2``) and
referenced as ``"$1"`` inside the script, so nothing a caller passes is ever
parsed by a shell. ``subprocess`` is always called with a list and
``shell=False``.
"""

from __future__ import annotations

import json
import os
import subprocess
import tarfile
from typing import Any, List, Optional, Sequence, Tuple

MISSING_EXIT = 3  # our scripts exit 3 when the requested file/dir is missing
VERIFY_EXIT = 5   # backup written but the archive does not contain <save>/<save>


class TransportError(RuntimeError):
    """The server could not be reached (container down, docker missing...)."""


class Unsupported(TransportError):
    """The operation is not available with this transport."""


class Transport:
    name = "abstract"

    def read_bytes(self, path: str) -> Optional[bytes]:
        raise NotImplementedError

    def read_text(self, path: str) -> Optional[str]:
        data = self.read_bytes(path)
        return None if data is None else data.decode("utf-8", errors="replace")

    def size(self, path: str) -> Optional[int]:
        raise NotImplementedError

    def read_from(self, path: str, offset: int) -> Optional[bytes]:
        """Bytes of ``path`` starting at ``offset`` (None if the file is missing)."""
        raise NotImplementedError

    def read_head(self, path: str, nbytes: int) -> Optional[bytes]:
        raise NotImplementedError

    def tail_lines(self, path: str, lines: int) -> Optional[str]:
        raise NotImplementedError

    def write_atomic(self, directory: str, final_name: str, data: bytes) -> str:
        """Write ``.<final_name>.tmp`` in ``directory`` then rename it to ``final_name``."""
        raise NotImplementedError

    def list_dir(self, path: str) -> Optional[List[str]]:
        raise NotImplementedError

    def dir_stats(self, path: str) -> Optional[Tuple[int, float, int]]:
        """(total bytes, newest mtime, file count) of all files below ``path``."""
        raise NotImplementedError

    def backup_save(self, saves_dir: str, save_name: str, dest_dir: str, dest_name: str) -> str:
        """tar.gz ``<saves_dir>/<save_name>`` to ``<dest_dir>/<dest_name>`` and verify it
        lists ``<save>/<save>`` (the main save file). Returns the archive path."""
        raise NotImplementedError

    def supervisor_api(self, method: str, path: str, port: int,
                       body: Optional[dict] = None) -> Tuple[int, Any]:
        raise Unsupported(f"the Supervisor API is not reachable with the {self.name} transport")

    def kill_game(self, pattern: str, signal: str = "KILL") -> None:
        raise Unsupported(f"killing the game is not possible with the {self.name} transport")


def _tmp_name(final_name: str) -> str:
    if "/" in final_name or final_name in ("", ".", ".."):
        raise ValueError(f"bad file name {final_name!r}")
    return "." + final_name + ".tmp"


def _check_save_name(save_name: str) -> None:
    if not save_name or "/" in save_name or save_name in (".", "..") or "\0" in save_name:
        raise ValueError(f"bad save name {save_name!r}")


class LocalTransport(Transport):
    name = "local"

    def read_bytes(self, path: str) -> Optional[bytes]:
        try:
            with open(path, "rb") as fh:
                return fh.read()
        except FileNotFoundError:
            return None
        except OSError as exc:
            raise TransportError(f"cannot read {path}: {exc}") from exc

    def size(self, path: str) -> Optional[int]:
        try:
            return os.stat(path).st_size
        except FileNotFoundError:
            return None

    def read_from(self, path: str, offset: int) -> Optional[bytes]:
        try:
            with open(path, "rb") as fh:
                fh.seek(max(0, offset))
                return fh.read()
        except FileNotFoundError:
            return None

    def read_head(self, path: str, nbytes: int) -> Optional[bytes]:
        try:
            with open(path, "rb") as fh:
                return fh.read(max(0, int(nbytes)))
        except FileNotFoundError:
            return None

    def tail_lines(self, path: str, lines: int) -> Optional[str]:
        data = self.read_bytes(path)
        if data is None:
            return None
        parts = data.decode("utf-8", errors="replace").splitlines()
        return "\n".join(parts[-lines:]) + ("\n" if parts else "")

    def write_atomic(self, directory: str, final_name: str, data: bytes) -> str:
        if not os.path.isdir(directory):
            raise TransportError(f"directory does not exist: {directory}")
        tmp = os.path.join(directory, _tmp_name(final_name))
        final = os.path.join(directory, final_name)
        with open(tmp, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, final)
        return final

    def list_dir(self, path: str) -> Optional[List[str]]:
        try:
            return sorted(os.listdir(path))
        except (FileNotFoundError, NotADirectoryError):
            return None

    def dir_stats(self, path: str) -> Optional[Tuple[int, float, int]]:
        if not os.path.isdir(path):
            return None
        total, newest, count = 0, 0.0, 0
        for root, _dirs, files in os.walk(path):
            for name in files:
                st = os.stat(os.path.join(root, name))
                total += st.st_size
                newest = max(newest, st.st_mtime)
                count += 1
        return total, newest, count

    def backup_save(self, saves_dir: str, save_name: str, dest_dir: str, dest_name: str) -> str:
        _check_save_name(save_name)
        src = os.path.join(saves_dir, save_name)
        if not os.path.isdir(src):
            raise TransportError(f"save folder not found: {src}")
        os.makedirs(dest_dir, exist_ok=True)
        final = os.path.join(dest_dir, dest_name)
        tmp = os.path.join(dest_dir, _tmp_name(dest_name))
        with tarfile.open(tmp, "w:gz") as tar:
            tar.add(src, arcname=save_name)
        with tarfile.open(tmp, "r:gz") as tar:
            names = tar.getnames()
        if f"{save_name}/{save_name}" not in names:
            os.unlink(tmp)
            raise TransportError(f"backup check failed: {save_name}/{save_name} missing in archive")
        os.replace(tmp, final)
        return final


# Node 12 compatible; reads the token inside the container and never prints it.
_SUPERVISOR_JS = r"""
var fs = require('fs'), http = require('http');
var tokenFile = process.argv[1], port = +process.argv[2], path = process.argv[3],
    method = process.argv[4], body = process.argv[5] || '';
var tok = process.env.SUPERVISOR_API_TOKEN;
if (!tok) { try { tok = fs.readFileSync(tokenFile, 'utf8').trim(); } catch (e) { process.exit(3); } }
var req = http.request({ host: '127.0.0.1', port: port, path: path, method: method,
  headers: { 'X-Supervisor-Token': tok, 'X-Actor': 'e2e', 'Content-Type': 'application/json' } },
  function (res) { var b = ''; res.setEncoding('utf8');
    res.on('data', function (c) { b += c; });
    res.on('end', function () { process.stdout.write(JSON.stringify({ status: res.statusCode, body: b })); }); });
req.on('error', function (e) { process.stderr.write('request failed: ' + e.code); process.exit(4); });
req.setTimeout(10000, function () { req.abort(); });
if (body) req.write(body);
req.end();
"""


class DockerTransport(Transport):
    name = "docker"

    def __init__(self, container: str, docker: str = "docker", user: Optional[str] = "steam",
                 timeout: float = 30.0, run_dir: Optional[str] = None):
        self.container = container
        self.docker = docker
        self.user = user
        self.timeout = timeout
        self.run_dir = run_dir

    def _exec_argv(self, argv: Sequence[str], interactive: bool = False, user: Optional[str] = None) -> List[str]:
        cmd = [self.docker, "exec"]
        if interactive:
            cmd.append("-i")
        u = user or self.user
        if u:
            cmd += ["-u", u]
        cmd.append(self.container)
        cmd += list(argv)
        return cmd

    def _run(self, argv: Sequence[str], stdin: Optional[bytes] = None, user: Optional[str] = None,
             timeout: Optional[float] = None) -> subprocess.CompletedProcess:
        cmd = self._exec_argv(argv, interactive=stdin is not None, user=user)
        try:
            return subprocess.run(cmd, input=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  timeout=timeout or self.timeout, shell=False)
        except FileNotFoundError as exc:
            raise TransportError(f"docker CLI not found ({self.docker})") from exc
        except subprocess.TimeoutExpired as exc:
            raise TransportError(f"docker exec timed out after {timeout or self.timeout}s") from exc

    def _sh(self, script: str, *args: str, stdin: Optional[bytes] = None, allow_missing: bool = True,
            timeout: Optional[float] = None) -> Optional[bytes]:
        proc = self._run(["sh", "-c", script, "sh"] + [str(a) for a in args], stdin=stdin, timeout=timeout)
        if proc.returncode == MISSING_EXIT and allow_missing:
            return None
        if proc.returncode != 0:
            err = proc.stderr.decode("utf-8", errors="replace").strip()[:300]
            raise TransportError(f"docker exec failed (exit {proc.returncode}): {err}")
        return proc.stdout

    def read_bytes(self, path: str) -> Optional[bytes]:
        return self._sh('[ -f "$1" ] || exit 3; cat -- "$1"', path)

    def size(self, path: str) -> Optional[int]:
        out = self._sh('[ -f "$1" ] || exit 3; wc -c < "$1"', path)
        return None if out is None else int(out.decode().strip() or 0)

    def read_from(self, path: str, offset: int) -> Optional[bytes]:
        return self._sh('[ -f "$1" ] || exit 3; tail -c "+$2" -- "$1"', path, str(max(0, int(offset)) + 1))

    def read_head(self, path: str, nbytes: int) -> Optional[bytes]:
        return self._sh('[ -f "$1" ] || exit 3; head -c "$2" -- "$1"', path, str(max(0, int(nbytes))))

    def tail_lines(self, path: str, lines: int) -> Optional[str]:
        out = self._sh('[ -f "$1" ] || exit 3; tail -n "$2" -- "$1"', path, str(int(lines)))
        return None if out is None else out.decode("utf-8", errors="replace")

    def write_atomic(self, directory: str, final_name: str, data: bytes) -> str:
        tmp = directory.rstrip("/") + "/" + _tmp_name(final_name)
        final = directory.rstrip("/") + "/" + final_name
        out = self._sh('[ -d "$1" ] || exit 3; cat > "$2" && mv -f -- "$2" "$3"',
                       directory, tmp, final, stdin=data)
        if out is None:
            raise TransportError(f"directory does not exist in container: {directory}")
        return final

    def list_dir(self, path: str) -> Optional[List[str]]:
        out = self._sh('[ -d "$1" ] || exit 3; ls -1A -- "$1"', path)
        if out is None:
            return None
        return sorted(x for x in out.decode("utf-8", errors="replace").splitlines() if x)

    def dir_stats(self, path: str) -> Optional[Tuple[int, float, int]]:
        out = self._sh('[ -d "$1" ] || exit 3; find "$1" -type f -printf "%s %T@\\n"', path)
        if out is None:
            return None
        total, newest, count = 0, 0.0, 0
        for line in out.decode().splitlines():
            parts = line.split()
            if len(parts) == 2:
                total += int(parts[0])
                newest = max(newest, float(parts[1]))
                count += 1
        return total, newest, count

    def backup_save(self, saves_dir: str, save_name: str, dest_dir: str, dest_name: str) -> str:
        _check_save_name(save_name)
        _tmp_name(dest_name)
        final = dest_dir.rstrip("/") + "/" + dest_name
        tmp = dest_dir.rstrip("/") + "/" + _tmp_name(dest_name)
        script = ('[ -d "$1/$2" ] || exit 3; mkdir -p -- "$3" || exit 1; '
                  'tar -czf "$4" -C "$1" -- "$2" || { rm -f -- "$4"; exit 1; }; '
                  'tar -tzf "$4" | grep -Fxq -- "$2/$2" || { rm -f -- "$4"; exit 5; }; '
                  'mv -f -- "$4" "$5"')
        proc = self._run(["sh", "-c", script, "sh", saves_dir.rstrip("/"), save_name, dest_dir, tmp, final],
                         timeout=max(self.timeout, 300))
        if proc.returncode == MISSING_EXIT:
            raise TransportError(f"save folder not found in container: {saves_dir}/{save_name}")
        if proc.returncode == VERIFY_EXIT:
            raise TransportError(f"backup check failed: {save_name}/{save_name} missing in archive")
        if proc.returncode != 0:
            err = proc.stderr.decode("utf-8", errors="replace").strip()[:300]
            raise TransportError(f"backup failed (exit {proc.returncode}): {err}")
        return final

    def supervisor_api(self, method: str, path: str, port: int,
                       body: Optional[dict] = None) -> Tuple[int, Any]:
        if method not in ("GET", "POST") or not path.startswith("/api/"):
            raise ValueError("only GET/POST on /api/... are allowed")
        token_file = (self.run_dir or "/home/steam/.local/share/puppy-stardew/run").rstrip("/") + "/supervisor-token"
        payload = json.dumps(body) if body is not None else ""
        proc = self._run(["node", "-e", _SUPERVISOR_JS, token_file, str(int(port)), path, method, payload])
        if proc.returncode == MISSING_EXIT:
            raise TransportError("Supervisor token not found (is the Supervisor running?)")
        if proc.returncode != 0:
            err = proc.stderr.decode("utf-8", errors="replace").strip()[:200]
            raise TransportError(f"Supervisor API call failed: {err}")
        try:
            outer = json.loads(proc.stdout.decode("utf-8"))
        except ValueError as exc:
            raise TransportError("Supervisor API returned unreadable output") from exc
        try:
            parsed = json.loads(outer.get("body") or "null")
        except ValueError:
            parsed = outer.get("body")
        return int(outer.get("status") or 0), parsed

    def kill_game(self, pattern: str, signal: str = "KILL") -> None:
        if signal not in ("KILL", "TERM", "INT", "QUIT"):
            raise ValueError(f"unsupported signal {signal}")
        proc = self._run(["pkill", f"-{signal}", "-f", pattern], user="root")
        if proc.returncode == 1:
            raise TransportError(f"no process matched {pattern!r}")
        if proc.returncode != 0:
            raise TransportError(f"pkill failed (exit {proc.returncode})")


def make_transport(cfg) -> Transport:
    if cfg.transport == "local":
        return LocalTransport()
    return DockerTransport(cfg.container, cfg.docker, cfg.docker_user, cfg.exec_timeout, cfg.path("run_dir"))
