#!/usr/bin/python3
"""Loopback-only TCP forwarder for LabOps to reach Proxmox from Docker Desktop."""

import argparse
import selectors
import socket
import socketserver
from typing import cast


class ForwardHandler(socketserver.BaseRequestHandler):
    def handle(self):
        server = cast("ForwardServer", self.server)
        upstream = socket.create_connection(server.target, timeout=10)
        try:
            self.request.setblocking(False)
            upstream.setblocking(False)
            selector = selectors.DefaultSelector()
            selector.register(self.request, selectors.EVENT_READ, upstream)
            selector.register(upstream, selectors.EVENT_READ, self.request)
            while selector.get_map():
                for key, _ in selector.select(timeout=60):
                    source = cast(socket.socket, key.fileobj)
                    destination = cast(socket.socket, key.data)
                    try:
                        chunk = source.recv(65536)
                    except (ConnectionResetError, OSError):
                        chunk = b""
                    if not chunk:
                        selector.unregister(source)
                        try:
                            destination.shutdown(socket.SHUT_WR)
                        except OSError:
                            pass
                        continue
                    destination.sendall(chunk)
        finally:
            upstream.close()


class ForwardServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, address, handler, target):
        self.target = target
        super().__init__(address, handler)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--listen-host", default="127.0.0.1")
    parser.add_argument("--listen-port", type=int, default=8006)
    parser.add_argument("--target-host", required=True)
    parser.add_argument("--target-port", type=int, default=8006)
    args = parser.parse_args()
    if args.listen_host not in {"127.0.0.1", "::1"}:
        raise SystemExit("refusing non-loopback listener")
    with ForwardServer(
        (args.listen_host, args.listen_port),
        ForwardHandler,
        (args.target_host, args.target_port),
    ) as server:
        server.serve_forever()
