# Security policy

Do not open a public issue for a vulnerability. Use GitHub's private vulnerability reporting on this repository's Security tab.

This is a hackathon project. It has not been hardened for production use. Do not expose the backend publicly without authentication and rate limiting, because each session invokes a billable Bedrock model.

## Known gaps

- The Socket.IO endpoint has no authentication. The server caps concurrent sessions and session length, but a determined client can still generate Bedrock cost.
- The load balancer accepts direct traffic on port 80, not only traffic from CloudFront.
- Socket.IO CORS allows any origin.
