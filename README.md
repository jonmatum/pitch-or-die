# Pitch or Die: The Impossible Startup

One ridiculous idea. One ruthless investor. Sixty seconds to become a millionaire.

A real-time voice game built for the AWS re:Invent 2026 Builder Hackathon. The player pitches a randomly generated, absurd startup to an AI investor. Midway through the negotiation, the audience (or a judge) triggers a market crisis, and the player must pivot on the spot or lose the funding.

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

Deliberately minimal: no database, no RAG, no multi-agent setup.

- Browser client: microphone capture, audio playback, game UI (timer, offer, interest meter, crisis button).
- Backend: bridges the browser to Amazon Bedrock bidirectional streaming with Nova 2.5 Sonic, adapted from the AWS speech-to-speech code examples.
- Application code owns the timer and crisis events for predictable behavior.
- The model calls three tools:

```
update_investor_interest(score, reason)
make_offer(investment, equity)
close_deal(accepted, reason)
```

## Documentation

- [Game design](docs/game-design.md): rules, roles, tool schemas
- [Architecture](docs/architecture.md): data flow and components
- [Setup](docs/setup.md): AWS prerequisites, configuration, IAM
- [Submission checklist](docs/submission.md): Builder Center requirements and demo script
- [Design system](DESIGN.md): retro arcade look, colors, components, sound
- [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md)

## Status

Design and documentation are in place. Application code is under development during the 60-minute hackathon. The first risk to verify is reliable bidirectional audio streaming. Usage instructions will be added here once the code is committed.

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
| Submission | Project page on Builder Center with public repo link |

## License

MIT. See [LICENSE](LICENSE).
