"""Exercise the private worker IPC against a temporary CLI, including active cancellation."""
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import time
import uuid


def main(binary):
    with tempfile.TemporaryDirectory(prefix="promptdag-worker-") as directory:
        root = Path(directory)
        session = str(uuid.uuid4())
        doc = str(uuid.uuid4())
        reply = dict(type="result", subtype="success", session_id=session, result="ack")
        cli = root / "claude"
        cli.write_text(
            "#!/bin/sh\necho run >>calls\n"
            "if test -f block; then sleep 120 & echo $! >grandchild; echo $$ >childpid; wait; exit; fi\n"
            "if test -f background; then sleep 120 & echo $! >grandchild; fi\n"
            "if test -f oversize; then dd if=/dev/zero bs=1048576 count=65 2>/dev/null; exec sleep 120; fi\n"
            "if test -f truncated; then echo '{'; exit 0; fi\n"
            "if test -f expired; then echo 'No conversation found with session ID' >&2; exit 1; fi\n"
            f"echo '{json.dumps(reply)}'\n"
        )
        cli.chmod(0o700)
        env = dict(os.environ, PATH=directory + os.pathsep + os.environ["PATH"])
        with subprocess.Popen(
            [binary, "--agent-worker"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            cwd=directory, env=env, bufsize=0, start_new_session=True,
        ) as worker:
            def receive():
                if not select.select([worker.stdout], [], [], 5)[0]:
                    raise TimeoutError("The worker did not reply")
                return json.loads(worker.stdout.readline())

            def send(message):
                worker.stdin.write((json.dumps(message) + "\n").encode())

            def offer(cursor, request_id, session_id):
                send({"Changes": {"cursor": cursor, "request_id": request_id}})
                assert receive() == {"Claim": {"request_id": request_id}}
                send({"Run": {
                    "request_id": request_id, "document_id": doc, "agent": "claude",
                    "directory": directory, "session_id": session_id,
                    "prompt": "line one\nline two", "endpoint": "http://127.0.0.1:1/mcp",
                }})

                started = receive()["Started"]
                assert started["request_id"] == request_id and started["pid"] > 1
                return started["pid"]

            def assert_stopped(pid):
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    try:
                        os.kill(pid, 0)
                    except ProcessLookupError:
                        return
                    # A container's init may delay reaping dead orphans.
                    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True)
                    if not state.stdout.strip() or state.stdout.strip().startswith("Z"):
                        return
                    time.sleep(0.025)
                raise AssertionError(f"CLI process {pid} survived cleanup")

            try:
                assert receive() == {"Poll": {"after": 0}}
                send({"Changes": {"cursor": 1, "request_id": None}})
                assert receive() == {"Poll": {"after": 1}}
                assert not (root / "calls").exists()

                (root / "background").touch()
                offer(2, "first", None)
                assert receive() == {"Completed": {
                    "request_id": "first", "session_id": session, "text": "ack",
                }}
                assert receive() == {"Poll": {"after": 2}}
                assert (root / "calls").read_text() == "run\n"
                assert_stopped(int((root / "grandchild").read_text()))
                (root / "background").unlink()

                for cursor, marker, certainty in [(3, "truncated", "Uncertain"), (4, "expired", "Failed"), (5, "oversize", "Uncertain")]:
                    (root / marker).touch()
                    offer(cursor, marker, session)
                    message = receive()["Failed"]
                    assert message["request_id"] == marker and certainty in message["error"], message
                    if marker == "oversize":
                        assert "출력 한도" in message["error"][certainty]
                    assert receive() == {"Poll": {"after": cursor}}
                    (root / marker).unlink()

                (root / "block").touch()
                cli_pid = offer(6, "cancel", session)
                deadline = time.monotonic() + 5
                while not (root / "childpid").exists() and time.monotonic() < deadline:
                    time.sleep(0.025)
                pids = [int((root / filename).read_text()) for filename in ("childpid", "grandchild")]
                assert worker.pid != cli_pid and cli_pid == pids[0]
                assert all(os.getpgid(pid) == cli_pid for pid in pids)
                start = time.monotonic()
                worker.stdin.close()
                cancelled = receive()["Failed"]
                assert cancelled["request_id"] == "cancel" and "중단" in cancelled["error"]["Uncertain"]
                assert worker.wait(timeout=5) == 0
                for pid in pids:
                    assert_stopped(pid)
                print(f"Worker IPC passed, active CLI stopped in {(time.monotonic()-start)*1000:.1f} ms")
            finally:
                worker.stdin.close()
                try:
                    worker.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    worker.kill()


if __name__ == "__main__":
    main(str(Path(sys.argv[1]).resolve()))
