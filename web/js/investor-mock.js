/**
 * Scripted stand-in for the Nova 2.5 Sonic investor.
 *
 * The live backend will implement the same contract:
 *   respond(text, ctx) -> { line, mood, tools }
 * where `tools` mirrors the model's tool calls:
 *   update_investor_interest(score, reason), make_offer(investment, equity), close_deal(accepted, reason)
 * The game applies tools through one handler, so swapping this file for a real
 * streaming adapter does not change the UI code.
 */
import { LINES, KEYWORDS, PIVOT_WORDS } from "./data.js";

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const roundTo = (n, step) => Math.round(n / step) * step;

function toolsFor(interest, reason) {
  const investment = roundTo(interest * 10_000, 5_000);
  const equity = clamp(Math.round(45 - interest * 0.35), 10, 45);
  return [
    { name: "update_investor_interest", args: { score: interest, reason } },
    { name: "make_offer", args: { investment, equity } },
  ];
}

export const mockInvestor = {
  opener() {
    return { line: pick(LINES.opener), mood: "idle", tools: toolsFor(30, "Neutral. Waiting to be impressed.") };
  },

  crisis(ctx) {
    const interest = clamp(ctx.interest - 15, 0, 100);
    return { line: pick(LINES.crisis), mood: "angry", tools: toolsFor(interest, "Market crisis. Business model in doubt.") };
  },

  respond(text, ctx) {
    const clean = text.trim().toLowerCase();
    if (!clean) {
      return { line: pick(LINES.empty), mood: "angry", tools: toolsFor(clamp(ctx.interest - 5, 0, 100), "No answer given.") };
    }
    const words = clean.split(/\s+/);
    const hits = KEYWORDS.filter((k) => clean.includes(k)).length;
    const pivotHit = ctx.crisisActive && PIVOT_WORDS.some((k) => clean.includes(k));

    let delta = (words.length >= 6 ? 6 : -8) + hits * 5 + Math.floor(Math.random() * 9) - 4;
    if (ctx.crisisActive) delta += pivotHit ? 12 : -10;

    const interest = clamp(ctx.interest + delta, 0, 100);
    const good = delta > 0;
    const pool = ctx.crisisActive ? (good ? LINES.pivotGood : LINES.pivotBad) : (good ? LINES.good : LINES.bad);
    const reason = good ? "Solid argument." : "Weak argument.";

    const tools = toolsFor(interest, reason);
    if (interest <= 5) {
      tools.push({ name: "close_deal", args: { accepted: false, reason: "Investor lost all interest." } });
      return { line: pick(LINES.walkout), mood: "angry", tools };
    }
    return { line: pick(pool), mood: good ? "happy" : "angry", tools };
  },

  decide(ctx) {
    const accepted = ctx.interest >= 55;
    return {
      line: pick(accepted ? LINES.deal : LINES.noDeal),
      mood: accepted ? "happy" : "angry",
      tools: [{ name: "close_deal", args: { accepted, reason: accepted ? "Convinced." : "Not convinced." } }],
    };
  },
};
