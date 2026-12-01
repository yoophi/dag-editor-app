"""Exercise the private worker IPC against a temporary CLI, including active cancellation."""
import json
import os
from pathlib import Path
import select
import signal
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

            try:
                assert receive() == {"Poll": {"after": 0}}
                send({"Changes": {"cursor": 1, "request_id": None}})
                assert receive() == {"Poll": {"after": 1}}
                assert not (root / "calls").exists()

                offer(2, "first", None)
                assert receive() == {"Completed": {
                    "request_id": "first", "session_id": session, "text": "ack",
                }}
                assert receive() == {"Poll": {"after": 2}}
                assert (root / "calls").read_text() == "run\n"

                for cursor, marker, certainty in [(3, "truncated", "Uncertain"), (4, "expired", "Failed")]:
                    (root / marker).touch()
                    offer(cursor, marker, session)
                    message = receive()["Failed"]
                    assert message["request_id"] == marker and certainty in message["error"], message
                    assert receive() == {"Poll": {"after": cursor}}
                    (root / marker).unlink()

                (root / "block").touch()
                offer(5, "cancel", session)
                deadline = time.monotonic() + 5
                while not (root / "childpid").exists() and time.monotonic() < deadline:
                    time.sleep(0.025)
                pids = [int((root / filename).read_text()) for filename in ("childpid", "grandchild")]
                assert all(os.getpgid(pid) == worker.pid for pid in pids)
                start = time.monotonic()
                worker.stdin.close()
                assert worker.wait(timeout=5) in (0, -signal.SIGKILL)
                for pid in pids:
                    # OS orphan reaping can finish a little after the worker's wait().
                    while time.monotonic() - start < 5:
                        try:
                            os.kill(pid, 0)
                        except ProcessLookupError:
                            break
                        time.sleep(0.025)
                    else:
                        raise AssertionError("The coding CLI or its descendant survived cancellation")
                print(f"Worker IPC passed, active CLI stopped in {(time.monotonic()-start)*1000:.1f} ms")
            finally:
                worker.stdin.close()
                try:
                    worker.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    worker.kill()


if __name__ == "__main__":
    main(str(Path(sys.argv[1]).resolve()))
