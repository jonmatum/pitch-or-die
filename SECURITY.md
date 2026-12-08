# Security policy

Do not open a public issue for a vulnerability. Use GitHub's private vulnerability reporting on this repository's Security tab.

This is a hackathon project. It has not been hardened for production use. Do not expose the backend publicly without authentication and rate limiting, because each session invokes a billable Bedrock model.

## Controls

See "Security controls" in [docs/setup.md](docs/setup.md): origin lock between CloudFront and the load balancer, AWS WAF rate limits, no credentials in the browser, a WebSocket origin check, and session limits.

## Known gaps

- There is still no player login. The controls above bound cost but do not stop a determined abuser who rotates IP addresses.
- Players behind one shared address (for example conference Wi-Fi) share the per-IP limits.
- The load balancer speaks HTTP to CloudFront, not HTTPS.
- Non-browser clients send no Origin header, so the origin check does not apply to them.
