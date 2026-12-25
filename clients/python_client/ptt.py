"""PTT messages over TCP, shared by the observer and admin clients."""

FRAME_SIZE = 168  # PTT + 12 action + 150 data + END


def create_message(action, data=""):
    """Build a PTT message, padded with spaces to its fixed size in bytes."""
    action = action.encode("utf-8")[:12].ljust(12)
    data = data.encode("utf-8")[:150].ljust(150)
    return b"PTT" + action + data + b"END"


class FrameReader:
    """TCP can join or split messages: this returns them one at a time."""

    def __init__(self, sock):
        self.sock = sock
        self.pending = b""

    def read(self):
        """Next (action, data), or (None, None) when the server hangs up."""
        while True:
            start = self.pending.find(b"PTT")
            if start > 0:
                self.pending = self.pending[start:]
            if start >= 0 and len(self.pending) >= FRAME_SIZE:
                frame = self.pending[:FRAME_SIZE]
                if not frame.endswith(b"END"):
                    self.pending = self.pending[3:]
                    continue
                self.pending = self.pending[FRAME_SIZE:]
                text = frame[3:-3].decode("utf-8", errors="ignore")
                return text[:12].strip(), text[12:].strip()
            chunk = self.sock.recv(1024)
            if not chunk:
                return None, None
            self.pending += chunk
