"""Parse ``/proc/net/udp`` and ``/proc/net/udp6``.

Line format (both files)::

    sl  local_address rem_address   st tx_queue:rx_queue tr tm->when retrnsmt   uid ...
     0: 00000000:6042 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000 ...

- The port is the hex part after the last ``:`` of ``local_address``
  (24642 = ``6042``).
- ``tx_queue`` and ``rx_queue`` are hex **byte** counts, not packet counts.
- A socket bound to ``::`` (dual stack) only shows up in ``udp6``, so a
  listener check must read both files.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, List, Optional

GAME_PORT = 24642


@dataclass(frozen=True)
class UdpSocket:
    family: str          # "udp" | "udp6"
    local_address: str   # hex address as written by the kernel
    local_port: int
    tx_queue_bytes: int
    rx_queue_bytes: int
    state: str


def parse_proc_net_udp(text: str, family: str = "udp") -> List[UdpSocket]:
    out: List[UdpSocket] = []
    for line in (text or "").splitlines():
        parts = line.split()
        if len(parts) < 5 or not parts[0].endswith(":") or not parts[0][:-1].isdigit():
            continue  # header or garbage
        local = parts[1]
        addr, _, port_hex = local.rpartition(":")
        queues = parts[4]
        tx_hex, _, rx_hex = queues.partition(":")
        try:
            out.append(UdpSocket(family, addr, int(port_hex, 16), int(tx_hex, 16), int(rx_hex, 16), parts[3]))
        except ValueError:
            continue
    return out


def find_port(sockets: Iterable[UdpSocket], port: int = GAME_PORT) -> List[UdpSocket]:
    return [s for s in sockets if s.local_port == port]


def read_udp_sockets(transport, proc_dir: str = "/proc/net") -> Optional[List[UdpSocket]]:
    """Read both tables through the transport. None when neither file is readable."""
    found = False
    out: List[UdpSocket] = []
    for family in ("udp", "udp6"):
        text = transport.read_text(f"{proc_dir.rstrip('/')}/{family}")
        if text is None:
            continue
        found = True
        out.extend(parse_proc_net_udp(text, family))
    return out if found else None
