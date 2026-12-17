"""One of four synchronized, loopback-only synthetic attendance clients."""
import http.client
import json
import selectors
import socket
import sys
import time
from urllib.parse import urlsplit


def prepare(origin, scans):
    url = urlsplit(origin)
    if url.hostname != "127.0.0.1" or url.scheme != "http" or not url.port:
        raise ValueError("Expected local disposable service")
    requests = []
    for scan in scans:
        if "classCheckin" in scan:
            path = "/api/class-qr/check-in"
            payload = json.dumps(scan["classCheckin"], separators=(",", ":")).encode()
        else:
            path = "/api/staff-attendance/lunch/redeem"
            payload = json.dumps(dict(challengeId=scan["challengeId"], token=scan["challengeToken"],
                                      location=dict(latitude=scan["latitude"], longitude=scan["longitude"],
                                                    accuracyMeters=10, capturedAt=time.time_ns() // 1000000)),
                                 separators=(",", ":")).encode()
        token = scan["token"]
        if not token.isascii() or not token.replace("-", "").replace("_", "").isalnum():
            raise ValueError("Invalid fixture identity")
        headers = (f"POST {path} HTTP/1.1\r\n"
                   f"Host: 127.0.0.1:{url.port}\r\nConnection: close\r\n"
                   f"Authorization: Bearer {token}\r\nContent-Type: application/json\r\n"
                   f"Content-Length: {len(payload)}\r\n\r\n")
        requests.append(headers.encode("ascii") + payload)
    return ("127.0.0.1", url.port), requests


def burst(address, requests, start_at):
    results = [None] * len(requests)
    with selectors.DefaultSelector() as selector:
        time.sleep(max(0, start_at / 1000 - time.time()))
        epoch = time.time_ns() / 1e6
        base = time.perf_counter_ns()
        # Launch the full burst before reading any replies. Start each clock
        # before creating its socket. No reuse, retries or partial successes.
        for index, request in enumerate(requests):
            start = time.perf_counter_ns()
            sock = socket.socket()
            sock.setblocking(False)
            try:
                sock.connect(address)
            except BlockingIOError:
                pass
            selector.register(sock, selectors.EVENT_WRITE, (index, start, request))
        while selector.get_map():
            remaining = 30 - (time.perf_counter_ns() - base) / 1e9
            if remaining <= 0:
                raise TimeoutError("Burst timed out")
            for key, events in selector.select(remaining):
                sock = key.fileobj
                index, start, value = key.data
                if events & selectors.EVENT_WRITE:
                    sent = sock.send(value)
                    if sent < len(value):
                        selector.modify(sock, selectors.EVENT_WRITE, (index, start, value[sent:]))
                    else:
                        dispatch = (time.perf_counter_ns() - start) / 1e6
                        selector.modify(sock, selectors.EVENT_READ, (index, start, dispatch))
                    continue
                response_start = (time.perf_counter_ns() - start) / 1e6
                selector.unregister(sock)
                with sock:
                    sock.settimeout(remaining)
                    with http.client.HTTPResponse(sock) as response:
                        response.begin()
                        body = json.loads(response.read())
                        elapsed = (time.perf_counter_ns() - start) / 1e6
                        results[index] = dict(status=response.status, body=body, ms=elapsed,
                                              startedAt=epoch + (start - base) / 1e6,
                                              dispatchMs=value, responseStartMs=response_start)
    return results


if __name__ == "__main__":
    fixture = json.loads(sys.stdin.readline())
    target, payloads = prepare(fixture["origin"], fixture["scans"])
    print("ready", flush=True)
    print(json.dumps(burst(target, payloads, int(sys.stdin.readline()))))
