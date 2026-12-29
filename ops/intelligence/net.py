"""Only anonymous, bounded HTTPS reads from the configured public sources."""

import json
import time
from urllib.error import HTTPError
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

ORIGIN = "sanctionslistservice.ofac.treas.gov"
BUCKET = "wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com"
SITES = {
    ORIGIN,
    "sanctionslist.fcdo.gov.uk",
    "api.github.com",
    "raw.githubusercontent.com",
    "aave-dao.github.io",
    "trustsniffer.github.io",
}
NODES = {
    "ethereum-rpc.publicnode.com",
    "eth.drpc.org",
    "rpc.flashbots.net",
    "ethereum.public.blockpi.network",
}
READS = {
    "eth_chainId",
    "eth_getBlockByNumber",
    "eth_getLogs",
    "eth_call",
    "eth_getTransactionReceipt",
}


class TemporaryHTTPError(OSError):
    """An upstream timeout or gateway failure without a retry deadline."""


class UpstreamHTTPError(OSError):
    """Other HTTP failures are left for the next scheduled check."""


class ReceiptFetchError(OSError):
    """An incomplete fetch can still carry independent replies for verification."""

    def __init__(self, message, partial=None):
        super().__init__(message)
        self.partial = partial or {}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def _read(url, hosts, method, limit, body=None, redirects=False):
    origin = urlsplit(url)
    if origin.scheme != "https" or origin.netloc not in hosts or origin.fragment:
        raise ValueError("untrusted origin")
    headers = {"User-Agent": "FidesOrigin-offchain/1.0", "Accept-Encoding": "identity"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    request = Request(url, headers=headers, method=method, data=body)
    try:
        with build_opener(NoRedirect).open(
            request, timeout=35 if not body else 15
        ) as response:
            meta = {k.lower(): v for k, v in response.headers.items()}
            size = int(meta.get("content-length", "-1"))
            if (
                response.status != 200
                or meta.get("content-encoding", "identity") != "identity"
            ):
                raise ValueError("incomplete or encoded response")
            if method == "HEAD":
                return b"", meta
            if size > limit:
                raise ValueError("response too large")
            data = response.read(limit + 1)
            if len(data) > limit or (size >= 0 and size != len(data)):
                raise ValueError("bad response length")
            return data, meta
    except HTTPError as exc:
        if (
            redirects
            and origin.netloc == ORIGIN
            and exc.code in (301, 302, 307, 308)
            and method in ("GET", "HEAD")
        ):
            location = urljoin(url, exc.headers.get("location", ""))
            path = urlsplit(location).path
            if path.startswith("/Published/") and path.endswith(
                "/" + origin.path.split("/")[-1]
            ):
                return _read(location, {BUCKET}, method, limit)
        message = f"HTTP {exc.code} from {origin.netloc}"
        if exc.code in (408, 500, 502, 503, 504) and not exc.headers.get("Retry-After"):
            raise TemporaryHTTPError(message) from None
        raise UpstreamHTTPError(message) from None


def get(url, *, method="GET", max_bytes=16777216, redirects=False):
    if method not in ("HEAD", "GET"):
        raise ValueError("read only")
    try:
        return _read(url, SITES, method, max_bytes, redirects=redirects)
    except TemporaryHTTPError:
        time.sleep(2)
        return _read(url, SITES, method, max_bytes, redirects=redirects)


class MissingRPCResult(LookupError):
    """A well-formed RPC response explicitly returned null."""


class PrunedHistory(ValueError):
    """An archive peer could not serve the range. Preserve the previous cursor."""


def rpc(url, method, params):
    for attempt in range(3):
        try:
            return _rpc(url, method, params)
        except (OSError, LookupError) as exc:
            if attempt == 2 or isinstance(exc, UpstreamHTTPError):
                raise
            time.sleep(1 + attempt)


def _rpc(url, method, params):
    if method not in READS:
        raise ValueError("read only")
    body = json.dumps(
        {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
    ).encode()
    data, _ = _read(url, NODES, "POST", 12 * 1024 * 1024, body)
    obj = json.loads(data)
    if (
        not isinstance(obj, dict)
        or type(obj.get("id")) is not int
        or obj.get("id") != 1
        or obj.get("jsonrpc") != "2.0"
    ):
        raise ValueError("invalid RPC envelope for " + method)
    if (
        method in ("eth_getLogs", "eth_getTransactionReceipt")
        and "result" not in obj
        and isinstance(obj.get("error"), dict)
        and obj["error"].get("code") == 4444
    ):
        raise PrunedHistory("old blocks pruned")
    if "error" not in obj and "result" in obj and obj["result"] is None:
        raise MissingRPCResult("RPC temporarily unavailable")
    if "error" in obj or obj.get("result") is None:
        raise ValueError("missing or invalid RPC result for " + method)
    return obj["result"]


def receipts(url, txs):
    if not 1 <= len(txs) <= 10:
        raise ValueError("bounded batch required")
    batch = [
        {
            "jsonrpc": "2.0",
            "id": i,
            "method": "eth_getTransactionReceipt",
            "params": [tx],
        }
        for i, tx in enumerate(txs)
    ]
    data, _ = _read(url, NODES, "POST", 8 * 1024 * 1024, json.dumps(batch).encode())
    decoded = json.loads(data)
    if not isinstance(decoded, list) or len(decoded) != len(txs):
        raise ValueError("incomplete receipt batch")
    result = {}
    seen = set()
    failed = False
    for item in decoded:
        index = item["id"]
        if (
            type(index) is not int
            or not 0 <= index < len(txs)
            or index in seen
            or item["jsonrpc"] != "2.0"
        ):
            raise ValueError("invalid receipt reply")
        seen.add(index)
        if "error" in item:
            error = item["error"]
            if ("result" in item or not isinstance(error, dict)
                    or type(error.get("code")) is not int or error["code"] in (401, 403)
                    or not isinstance(error.get("message"), str)):
                raise ValueError("invalid receipt error")
            failed = True
            continue
        if item["result"]:
            if item["result"]["transactionHash"] != txs[index]:
                raise ValueError("wrong receipt returned")
            result[txs[index]] = item["result"]
    if failed:
        raise ReceiptFetchError("receipt RPC unavailable", result)
    return result
