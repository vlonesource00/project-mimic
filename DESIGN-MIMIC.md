# KESTREL STATION — THE MIMIC

Design plan for the shapeshifter layer: what the alien is, what it does aboard,
and how it plugs into the station ecosystem that already exists.

---

## 1. The premise

Kestrel Station is a working place. Twenty-two shopkeepers open their shutters at
08:00, eighteen crew rotate three watches, twelve residents sleep in Terrace Four,
visitors come off the docking link, and now sixteen **Station Security** officers
walk fixed beats through all of it.

You are not one of them. You came aboard in a cargo pod. You are a mimic: you can
wear anyone, but only if you have touched them, and only for as long as you hold
yourself together.

The whole game is the friction between *being a person on this station* — which
costs money, takes a job, needs a bed — and *not being one*.

---

## 2. Three resources

| Resource | Gained | Spent | Runs out |
|---|---|---|---|
| **Biomass** 0–100 | absorbing a body (+34), eating (+9 per meal) | holding a form (0.35/min), transforming (8), striking (6) | form collapses to true shape, in public |
| **Credits ₡** | wages for shifts worked in disguise, pickpocketing, till theft, selling to salvage | food, goods, bribes, a hab key, forged clearance | you starve; no bed; no clearance |
| **Cohesion** 0–100 | slow regeneration when unobserved, fast in a private room | sprinting in public (−), being stared at (−), a bad zone (−), taking a hit (−−) | skin ripples; NPCs notice; disguise fails |

Biomass and cohesion are the mimic's biology. Credits are the station's. The point
is that you need all three and they pull against each other: the cheapest biomass
is a body, and a body is the most expensive thing you can leave lying around.

---

## 3. Forms

- **True form** — fast (×1.25), strong, silent. Anyone who sees it goes straight to
  maximum alarm. It regenerates cohesion. It cannot buy anything.
- **Copied form** — you look like a specific person. Their name, their job title,
  their clearance, and their wallet balance if you absorbed them.

Two ways to take a form:

1. **Touch-scan** (hold **R** on an unaware, living NPC for 1.2 s) — appearance only.
   Cheap, non-lethal, but the original is still walking around: if the person you
   are wearing is within 30 m and awake, that's a **doppelgänger**, and anyone who
   sees the pair goes suspicious immediately.
2. **Absorb** (**R** on a fresh body) — full copy, +34 biomass, and *the body is
   gone*. This is the only kill that leaves nothing to find.

Forms are kept in a genome list. **Q** cycles it, **Q** held reverts to true form.

---

## 4. Zones and clearance

| Zone | Clearance | Where |
|---|---|---|
| Public | 0 | Concourse, Arcade, galleries, terrace |
| Residential | 1 | Terrace Four apartments |
| Crew | 2 | Medical, Hydroponics, Workshop, Quarters, Data Centre |
| Restricted | 3 | Command Bridge, Reactor Hall, Cargo Bay, EVA Bay |

Your worn form carries its owner's clearance — a shopkeeper is 0, a resident 1,
crew 2, a security officer 3. Standing in a zone above your clearance generates
suspicion continuously in anyone who can see you. Guards escalate faster than
civilians, and a guard who challenges you asks for the form you are wearing by
name — which is exactly how a doppelgänger gets caught.

---

## 5. Stealth: how being seen works

Every NPC carries a private suspicion meter, `sus` 0…1.

```
gain = threat × visibility × facing × proximity
```

- **threat** — 1.00 true form · 0.55 zone violation · 0.90 doppelgänger ·
  0.40 sprinting nearby · 1.00 caught mid-kill or dragging a body ·
  0.25 cohesion below 35 (your face is wrong)
- **visibility** — `0.35 + 0.65 × deck light level`. The reactor cut-off already in
  the station drops the deck to emergency red: it is the best kill window in the game.
- **facing** — full in a 70° cone ahead, a third behind (peripheral, close only)
- **proximity** — linear falloff to 22 m (30 m for guards)
- Line of sight is a real segment test against the baked station collider, so a
  bulkhead, a market stall, or a planter genuinely hides you.

Thresholds: **0.35** they turn and look · **0.70** a guard breaks off its beat and
walks over to challenge · **1.00** spotted.

Losing sight decays `sus` at 0.28/s, but a guard who reached 0.7 remembers your
last known position for 25 s and searches it.

**Station alert** is global, 0–3:

| Level | Name | Effect |
|---|---|---|
| 0 | Calm | normal beats |
| 1 | Unease | guards nearer, faster suspicion gain |
| 2 | Search | guards abandon posts and sweep the last known position, weapons up |
| 3 | Lockdown | `world.flags.alarm` — station klaxon, red deck wash, all sixteen guards hunting, shops shutter |

Alert decays one level every 90 s of nothing happening.

---

## 6. Assassinations

Five, all with a scripted camera and a scripted victim pose:

1. **Silent take-down** — from behind, disguised. Hand over the mouth, a slow
   sink to the deck. 2.0 s. Leaves a body.
2. **Mimic strike** — from behind, true form. A tendril through the chest, the
   victim lifted off their feet. 1.6 s, faster, louder — anyone in the room sees it.
3. **Absorb** — 3.1 s. The victim is pulled in and *ceases to exist*. No body, no
   evidence, full form copy, +34 biomass. Costs the most time: the risky one.
4. **Neck snap** — the front-on option when they have already turned to face you.
   1.4 s and the fastest way out of a bad situation.
5. **Rail toss** — only offered when the deck falls away more than 2.5 m behind the
   victim. They go over the edge. Reads as an accident: witnesses raise alert by
   only 1, never straight to lockdown.

Bodies are the problem. A corpse in the open is found by the next NPC to walk
within 9 m, which raises alert to 2 and pins a search on that spot. So:

- **E** on a body picks it up; you carry it at 60 % speed, and *carrying a body is
  itself maximum threat*.
- Drop it in a **disposal chute**, a **cargo container**, the **EVA airlock**, or any
  apartment with the door shut, and it is gone for good.

---

## 7. The economy, and why the mimic must use it

The station's money already moves without you. Each business has a **till**, **stock**,
and a **keeper**. NPCs walk to shops, pay, and take goods away; stock falls, price
rises (`price = base × (1 + 0.55 × scarcity)`); the keeper restocks hourly from
station supply and pays rent back into the station float. Crew and guards draw a
wage every shipboard hour they are on shift. That is running whether you watch or not.

You are inside the same ledger:

- **Buy** food at the Vetla galley, the noodle bar, the kiosk — biomass and a legal
  reason to be standing there.
- **Buy goods** at the eleven shopfronts. A **stunner** (₡180), a **maintenance pass**
  (₡260, clearance 2), a **security codekey** (₡520, clearance 3), a **hab key**
  (₡450, your own room — the only place cohesion regenerates fast and a body can be
  stashed forever).
- **Work a shift** in the form of someone whose job it is. Standing at their post
  for a shipboard hour pays their wage *and* drops every nearby suspicion meter:
  the safest place on the station is inside the routine.
- **Pickpocket** (**R**, unaware, from behind, no kill) — takes 20–60 % of their
  wallet, small suspicion spike if anyone is watching.
- **Rob a till** — the whole day's takings, but the keeper notices within the hour
  and reports it: alert +1 and that shop shutters for the rest of the day.
- **Sell** to the salvage dealer: anything you lift off a body.

Money is therefore the honest path and the crime path both, and the game is which
one costs less suspicion today.

---

## 8. What the alien actually does — the objective ladder

1. **Come aboard clean.** Wake in Cargo Bay 1 in true form. Get out of the restricted
   zone without being seen by the two guards on the cargo beat. Take any form.
2. **Get funded.** Reach ₡300 — a shift's wages, a few pockets, or one till.
3. **Get a home.** Buy a hab key (₡450). Terrace Four apartment: revert safely,
   regenerate, store a body.
4. **Get clearance.** A maintenance pass or a crew form gets you into the deck-two
   ring. A security codekey or a *guard's* form gets you into deck three.
5. **Reach the Bridge.** Command deck, clearance 3, three guards on it at all hours.
   Get to the command terminal wearing a face that belongs there.

Each rung is announced as an objective, tracked in the HUD, and toasted on completion.

---

## 9. Ecosystem interactions worth having

- **The reactor cut-off** (already implemented, in the Reactor Hall) drops deck light
  station-wide. Visibility craters and guards leave their posts to check on it. It is
  the single best-designed window in the game and it was already there.
- **Day/night**: at night there are half as many witnesses, but the residents you
  killed are *missed at morning roll call*, which raises alert at 07:00.
- **Shop hours**: shutters at 20:00. A shopkeeper form standing at a closed stall
  at 23:00 is itself suspicious.
- **Crowds**: the Concourse at midday is the safest place to stand and the worst
  place to strike. A gallery at 03:00 is the reverse.
- **Doors**: apartment doors open for their owner. Wearing a resident's face gets
  you into their home — and their home is where their money is.
- **Greetings**: NPCs already walk over to greet each other. Wearing a familiar face
  means people approach you, which is charming until one of them is the person whose
  face you are wearing.
- **Guards talk to each other.** Two guards who meet on a beat stop and exchange a
  word. If one of them is suspicious, both leave suspicious.

---

## 10. Controls

| Key | Action |
|---|---|
| **R** | absorb body · touch-scan a living NPC · pickpocket (context) |
| **LMB** | assassinate (contextual variant) — or throw, if carrying an object |
| **Q** | cycle stored forms · hold to revert to true form |
| **C** | crouch — slower, much harder to see |
| **E** | interact · pick up / drop a body · buy at a counter |
| **J** | objectives and ledger |

---

## 11. Module layout

| File | Role |
|---|---|
| `src/economy.js` | wallets, tills, stock, prices, wages, transactions, the shop screen |
| `src/alien.js` | forms, disguise, perception, suspicion, alert, kills, bodies, objectives |
| `src/npc.js` | the `guard` role, armour/helmet/rifle instancing, patrols and posts, corpses, wallets |
| `src/collider.js` | `segmentBlocked()` — the line-of-sight primitive stealth needs |
| `src/ui.js`, `index.html` | mimic HUD, ledger screen, shop screen, keybinds |
