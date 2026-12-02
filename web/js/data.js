/** Game content: startup ideas, crises and investor lines. */

export const ROUND_SECONDS = 60;
export const CRISIS_AT_SECONDS = 30;
export const GOAL = 1_000_000;

export const STARTUPS = [
  { name: "Uber for Ghosts", tagline: "Transportation for the afterlife.",
    crisis: "Ghosts have discovered teleportation. Your entire business model is now obsolete." },
  { name: "Airbnb for Mosquitoes", tagline: "Short-term stays for the world's smallest guests.",
    crisis: "A national chain of giant flyswatters just opened in every city." },
  { name: "Tinder for Robots", tagline: "Swipe right on a compatible firmware.",
    crisis: "A software update made every robot permanently single and proud of it." },
  { name: "Hamster Cloud", tagline: "Cloud computing powered by hamsters.",
    crisis: "The hamsters have unionized and now demand weekends off." },
  { name: "Netflix for Cats", tagline: "Endless streaming, one red dot at a time.",
    crisis: "Cats announced they will only watch boxes from now on." },
  { name: "Slack for Sloths", tagline: "Team chat at a relaxed pace.",
    crisis: "Your first message is still sending. It has been three days." },
  { name: "WeWork for Vampires", tagline: "Coworking spaces with no windows.",
    crisis: "A new law requires every office to have a skylight." },
  { name: "Spotify for Plants", tagline: "Playlists that help your ferns grow.",
    crisis: "Scientists proved plants only like heavy metal. Your catalog is all lullabies." },
  { name: "LinkedIn for Dragons", tagline: "Network with other mythical professionals.",
    crisis: "Knights have joined and are endorsing everyone for slaying." },
  { name: "Duolingo for Dolphins", tagline: "Learn to speak human in five clicks a day.",
    crisis: "Dolphins learned human and the first thing they said was a lawsuit." },
];

export const LINES = {
  opener: [
    "Sixty seconds. I have a million dollars and no patience. Impress me.",
    "Another founder. Another dream. Make it quick, my coffee is getting cold.",
    "I have seen ten thousand pitches today. Do not be number ten thousand and one.",
  ],
  good: [
    "Hm. That is not terrible. Keep going.",
    "Now we are talking. Tell me about the money.",
    "Okay, you have my attention. Do not waste it.",
    "Interesting. My accountant just stopped yawning.",
  ],
  bad: [
    "That was a lot of words with no numbers in them.",
    "I asked for a business, not a poem.",
    "My dog has a better revenue model, and he is a dog.",
    "Is that all? I have seen lemonade stands with more ambition.",
  ],
  empty: [
    "Silence is not a strategy. Speak.",
    "Hello? Is this thing on? Pitch me.",
  ],
  crisis: [
    "Well, well. Looks like the market just changed its mind. What is your plan?",
    "That is not great news for you. Talk fast.",
    "Breaking news and breaking dreams. How do you adapt?",
  ],
  pivotGood: [
    "Hah! A pivot. Bold. I like a founder who does not panic.",
    "Smart. That fixes the problem. Mostly.",
  ],
  pivotBad: [
    "That does not fix anything. You are sinking.",
    "A pivot needs a direction. That was a shrug.",
  ],
  deal: [
    "You know what? Deal. Do not make me regret this.",
    "I am in. Somebody get this founder a very small desk.",
  ],
  noDeal: [
    "No deal. Come back when your idea has a pulse.",
    "I am out. Go home and think about what you have done.",
  ],
  walkout: [
    "I have heard enough. I am walking out. Goodbye.",
  ],
};

export const KEYWORDS = [
  "revenue", "subscription", "users", "customers", "market", "profit", "scale",
  "data", "growth", "margin", "price", "fee", "premium", "partner", "contract",
  "brand", "sales", "demand", "ads", "licens", "insurance", "marketplace",
];

export const PIVOT_WORDS = [
  "pivot", "adapt", "instead", "new model", "switch", "now we", "turn", "opportunity",
  "because of", "this means", "change", "rebrand", "offer", "partner",
];
