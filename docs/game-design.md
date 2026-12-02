# Game design

## Round structure

1. A random startup idea is drawn from a list of absurd concepts.
2. The player has 60 seconds to convince the investor to fund it. The target is a $1,000,000 investment.
3. The investor speaks, challenges the player and adjusts its position through tool calls.
4. A crisis event interrupts the round, triggered by the audience button or automatically at the midpoint.
5. The player pivots. The round ends when the timer reaches zero or the investor calls `close_deal`.

## Roles

| Role | Controls |
| --- | --- |
| Player | Speaks the pitch and the pivot |
| Investor (model) | Speech, interest score, offers, final decision |
| Audience | Crisis button, new startup button |
| Application code | Timer, crisis text, startup list, UI state |

## Tools exposed to the model

### update_investor_interest

| Argument | Type | Meaning |
| --- | --- | --- |
| score | integer 0-100 | How interested the investor currently is |
| reason | string | Short justification shown in the UI |

### make_offer

| Argument | Type | Meaning |
| --- | --- | --- |
| investment | integer, USD | Amount offered |
| equity | number, percent | Equity requested |

### close_deal

| Argument | Type | Meaning |
| --- | --- | --- |
| accepted | boolean | Whether the deal closes |
| reason | string | Short justification shown in the UI |

## Example startup ideas

Uber for Ghosts, Airbnb for mosquitoes, dating apps for robots, cloud computing powered by hamsters.

## Example crisis events

- Ghosts have discovered teleportation. Your business model is now obsolete.
- A regulator has banned your core product.
- Your biggest competitor just gave the same thing away for free.

## Investor persona

Impatient, skeptical and blunt, with a fictional million-dollar budget. All money is virtual. The system prompt lives with the application code once it exists.
