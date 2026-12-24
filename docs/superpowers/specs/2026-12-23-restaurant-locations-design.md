# Restaurants with several locations

**Why:** some restaurants have more than one address; the guide only knew one, and typing a second one was ignored.

**Decisions**
- One restaurant entry, several locations. Score, dishes and photos stay together (the newest rating is the headline);
  each location also shows its own newest scores. Rejected: a separate entry per address (splits dishes and ratings).
- The first location stays on `tab.restaurants`; further ones are rows in `tab.restaurant_locations`.
- A visit says where it was: `at_first`, or `location_id`, or neither (nobody said, as on every older visit). Never guessed.
- API ids: `'first'` or the row's id. `visit_save` takes `location`; ops `location_save`, `location_remove`.
- Anyone can add a missing location, also to a place on the shared list. Only they and their partner see it (or whoever can
  see a place that same person added). Someone who was on a visit there keeps seeing it.
- Removing a location keeps its visits, without a location. A closed one shows only to people who went.
- Adding a place that is already there with an unknown address asks "Is X another location of it?". Nothing is added silently.
- Same city only. The same restaurant in another city is its own entry in that city's guide.
- Seed: `data/orlando-locations.json` -> `scripts/build-seed.mjs` -> `20261225b_orlando_locations.sql`.

**Release order:** migrations `20261225a`, `20261225b`, then the code. The old code ignores the new columns.
