"""Send intercepted lab traffic to the IPv4-only Miniflare listener."""
from urllib.parse import urlsplit


def fetch_local(route):
    request = route.request
    url = urlsplit(request.url)
    if url.scheme != "https" or url.hostname != "localhost" or not url.port:
        raise ValueError("Expected local TLS test server")
    # Keep the original Host, Origin and cookie scope for WebAuthn.
    return route.fetch(
        url=url._replace(netloc=f"127.0.0.1:{url.port}").geturl(),
        headers={**request.all_headers(), "host": url.netloc},
        max_redirects=0, max_retries=0,
    )
