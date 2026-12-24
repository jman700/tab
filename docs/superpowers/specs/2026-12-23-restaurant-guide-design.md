# Restaurant guide, PINs and partners: design

**Status:** approved by Antonio 2026-12-23 ("build Option B with the where you two disagree list added"), after two mockup rounds. Mockup: https://claude.ai/artifact/86DCQBcMdBSkGBysrvU7p6 (page "Option B, richer").

## Why
Couples and friends who use Tab also want to remember where they ate, what they ordered and what each of them thought, and send recommendations to friends. Two people often disagree, so every rating belongs to a person.

## Goals
- A guide per city: places been to, places to try, each person's rating and notes for the restaurant and for each dish, prices, receipts, photos.
- A visit can start from a finished bill, and a bill can start from a visit.
- Share a list as a link, JPG or PDF through the phone's share sheet.
- Real sign-in: phone + PIN (4 to 6 digits). Partners have their own accounts and link by request and accept.
- Fix every problem from the December audit (listed in the plan).
- Start with a large Orlando list: every Michelin Guide place plus medium to high end. No fast food.

## Not doing
No email, no SMS, no new paid AI (the receipt scan stays optional), no second database, no tracking, no third-party requests from pages.

## Decisions
- **PIN:** 4 to 6 digits, hashed with scrypt. Forgotten: answer 2 security questions, then admin reset (one-time code from the Admin page, valid 24 hours). Five wrong tries lock for 15 minutes, then 1 hour, then 24 hours. A new PIN signs out every device.
- **Existing accounts with no PIN yet:** a device Tab already recognises for exactly that one phone number may choose a PIN straight away. Any other device needs a one-time code from the admin. An admin may use the admin key as that code. (My call: without texts or email there is no other proof of who is asking.)
- **Bill links stay PIN-free.** Someone with a bill link can pick their name or add one and claim items. That session works for that one bill only, never has owner powers and cannot open the person's account. The bill's owner must sign in.
- **Partners:** one accepted partner at a time. While linked, each sees the other's visits, ratings, notes, wants and added places. Either may enter a rating for the other; it is labelled as entered by them until the person saves their own, and never overwrites one the person entered. After unlinking, visits both attended stay with both; solo visits stay with their owner.
- **Scores** are whole numbers 1 to 10. A person's score for a place or dish is their most recent rated one. "Where you two disagree" lists places and dishes whose scores differ by 3 or more, biggest gap first.
- **Private notes** are visible to the partner but never included in anything shared.
- **Shared links** show names and ratings, never phone numbers, receipts or totals. They can be turned off. Notes are off by default.
- **Places people add** are visible to them and their partner only (and in lists they share).

## Look
Option B: photography-led, warm beige and gold, Cormorant Garamond display with DM Sans, large numerals in each person's colour (`--me`, `--partner`), pill buttons, bottom bar with Log a visit in the centre, gold initial when there is no photo. Light, dark and auto. Lucide icons only.

## Approaches considered
Option A (plain lists, tap 1 to 10) and Option B (photo-led, slider). Antonio chose B plus A's disagreement list.
