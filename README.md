# Pitch or Die: The Impossible Startup

One ridiculous idea. One ruthless investor. Sixty seconds to become a millionaire.

A real-time voice game built for the AWS re:Invent 2026 Builder Hackathon. The player pitches a randomly generated, absurd startup to an AI investor. Midway through the negotiation, the audience (or a judge) triggers a market crisis, and the player must pivot on the spot or lose the funding.

**Live demo:** https://dpf6c76babhxc.cloudfront.net

---

## Screenshots

### Title screen

![Title screen — INSERT COIN overlay with game rules](docs/screenshots/01-title-screen.png)

### Active negotiation

![Active game — $560,000 offer on the table, investor says "Now we are talking. Tell me about the money." Tool calls visible in the terminal panel.](docs/screenshots/02-game-active.png)

The tool-call panel on the right shows the model's live reasoning: `update_investor_interest(56, "Solid argument.")` followed by `make_offer(560000, 25)`. That is the model acting as the game engine, not just a voice layer.

### Market crisis

![Crisis moment — BREAKING NEWS banner fires, offer drops, investor goes angry, tool log shows the interest score drop](docs/screenshots/03-crisis-moment.png)

The audience (or a judge) presses **TRIGGER CRISIS**. The screen flashes red, a breaking-news banner fires, the investor's offer drops, and the player has seconds to pivot.

---

## Example round

```
STARTUP:   Uber for Ghosts - transportation for the afterlife
TIME:      00:24
OFFER:     $350,000
INVESTOR:  "Interesting, but how exactly do you charge someone who is already dead?"

BREAKING NEWS - MARKET CRISIS
Ghosts have discovered teleportation. Your business model is now obsolete.
Your move, founder.
```

## Game mechanics

- Impossible startups: randomly generated ideas such as Airbnb for mosquitoes, dating apps for robots, or cloud computing powered by hamsters.
- Dynamic negotiation: the investor changes its valuation and offers based on the player's arguments.
- Audience sabotage: someone presses a button to inject an unexpected market crisis.
- Live pivot: the player adapts the business model and convinces the investor not to withdraw funding.

## Why Amazon Nova 2.5 Sonic

The model is the game engine, not only a voice layer.

| Model capability | Use in the game |
| --- | --- |
| Native speech-to-speech | Natural investor negotiation |
| Bidirectional streaming | Real-time conversation |
| Barge-in handling | Player can interrupt and challenge the investor |
| Tool calling | Update valuation, offers and game state |
| Context retention | Negotiation adapts to earlier arguments |

## Architecture

Deliberately minimal: no database, no RAG, no multi-agent setup. No backend server. Zero cost at idle.

```mermaid
flowchart TD
    subgraph Browser["Browser (static SPA)"]
        UI["Game UI\ntimer · offer · interest meter\ncrisis button · captions"]
        Audio["Microphone capture\n& audio playback"]
        Tools["Tool handler\nupdate_investor_interest\nmake_offer · close_deal"]
    end

    subgraph AWS["AWS (serverless)"]
        CF["CloudFront\nHTTPS · OAC · TLS 1.2+\nsecurity headers"]
        S3["S3\nprivate · versioned\naccess logging"]
        Cognito["Cognito Identity Pool\ntemporary STS credentials\nscoped IAM role"]
        Bedrock["Amazon Bedrock\nNova 2.5 Sonic"]
    end

    User["Player"] -->|speaks| Audio
    Audience["Audience"] -->|presses crisis button| UI

    CF -->|serves static files| Browser
    S3 -->|origin| CF

    Browser -->|GetCredentialsForIdentity| Cognito
    Cognito -->|15-min STS token\nbedrock:InvokeModelWithBidirectionalStream only| Browser

    Audio -->|SigV4-signed WebSocket\nbidirectional audio stream| Bedrock
    Bedrock -->|speech response + tool calls| Audio
    Bedrock -->|tool calls| Tools
    Tools -->|game state updates| UI

    style Browser fill:#1b2740,stroke:#ff9900,color:#f5f1e6
    style AWS fill:#0b1020,stroke:#35c8ff,color:#f5f1e6
    style Bedrock fill:#232f3e,stroke:#39ff88,color:#f5f1e6
    style Cognito fill:#232f3e,stroke:#ffd400,color:#f5f1e6
```

Application code owns the timer and crisis events for predictable behavior. The model calls three tools:

```
update_investor_interest(score, reason)
make_offer(investment, equity)
close_deal(accepted, reason)
```

## Generating screenshots

Screenshots are generated automatically with Playwright against the live site:

```bash
python3 scripts/screenshot.py
# or against a local server:
python3 scripts/screenshot.py --url http://localhost:8765 --out docs/screenshots
```

Requires `playwright` (`pip install playwright && playwright install chromium`).

## Documentation

- [Game design](docs/game-design.md): rules, roles, tool schemas
- [Architecture](docs/architecture.md): data flow and components
- [Setup](docs/setup.md): AWS prerequisites, configuration, IAM, live deployment URL
- [OIDC setup](docs/oidc-setup.md): GitHub Actions deploy role creation
- [Submission checklist](docs/submission.md): Builder Center requirements and demo script
- [Design system](DESIGN.md): retro arcade look, colors, components, sound
- [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md)

## References

- [AWS speech-to-speech code examples](https://docs.aws.amazon.com/nova/latest/nova2-userguide/sonic-code-examples.html)
- [Nova 2.5 Sonic model documentation](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-5-sonic.html)

## Hackathon metadata

| Field | Value |
| --- | --- |
| Event | AWS re:Invent 2026 Builder Hackathon |
| Location | Caesars Forum, Content Hub, Forum 118-125, Builder Loft (Las Vegas) |
| Platform | Amazon Bedrock |
| Model | Amazon Nova 2.5 Sonic |
| Live URL | https://dpf6c76babhxc.cloudfront.net |
| Submission | Project page on Builder Center with public repo link |

## License

MIT. See [LICENSE](LICENSE).
