The export in build/export/2026/cards is stale: it still holds cards of recipes we deleted. Clear it and build it again for every recipe in recipes/, once per format: node export.mjs <recipe> <format> <output folder>, with the formats small and large.

Keep build/export/2026/cards/.keep, git needs it. Done when the folder holds exactly the cards of today's recipes. List them for me with their size.
