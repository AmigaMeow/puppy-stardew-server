from e2elib.netproc import find_port, parse_proc_net_udp, read_udp_sockets
from e2elib.transport import LocalTransport
from e2e_fakes import FIXTURES


def test_port_only_in_udp6_is_found():
    t = LocalTransport()
    assert read_udp_sockets(t, str(FIXTURES / "proc")) is None  # neither proc/udp nor proc/udp6 there
    v4 = parse_proc_net_udp((FIXTURES / "proc/net-udp.txt").read_text(), "udp")
    v6 = parse_proc_net_udp((FIXTURES / "proc/net-udp6.txt").read_text(), "udp6")
    assert find_port(v4) == []
    hits = find_port(v4 + v6)
    assert len(hits) == 1 and hits[0].family == "udp6" and hits[0].local_port == 24642


def test_rx_queue_is_bytes():
    v6 = parse_proc_net_udp((FIXTURES / "proc/net-udp6.txt").read_text(), "udp6")
    assert v6[0].rx_queue_bytes == 0x240 == 576
    assert v6[0].tx_queue_bytes == 0


def test_read_udp_sockets_through_transport(tmp_path):
    (tmp_path / "udp").write_text((FIXTURES / "proc/net-udp.txt").read_text())
    (tmp_path / "udp6").write_text((FIXTURES / "proc/net-udp6.txt").read_text())
    socks = read_udp_sockets(LocalTransport(), str(tmp_path))
    assert [s.family for s in find_port(socks)] == ["udp6"]


def test_garbage_lines_ignored():
    assert parse_proc_net_udp("garbage\n  sl local\n 1: zz:zz 0:0 07 x:y") == []
