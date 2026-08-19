/* ------------------------------------------------------------------ *
 *  economy.js — money, stock and wages for Kestrel Station
 *
 *  The station runs on a closed float.  Nothing is minted: the station
 *  authority pays wages out of the float, the crew spend into the tills,
 *  the tills pay rent back to the float.  If the player empties a till the
 *  money really is gone from the loop, and that shopkeeper cannot restock.
 *
 *  Everything here is data plus one hourly tick.  It costs nothing per
 *  frame and it is deliberately legible: every number that moves shows up
 *  in the ledger on J.
 * ------------------------------------------------------------------ */

/** Deterministic little generator, so a session replays the same. */
let _s = 991733;
const rnd = () => (_s = (_s * 1664525 + 1013904223) >>> 0) / 4294967296;
const rr = (a, b) => a + rnd() * (b - a);
const ri = (a, b) => Math.floor(rr(a, b + 1));

/* ---- what each business sells ------------------------------------ */
//
// base is the unit price with a full shelf.  vol is how fast the shelf
// empties: a grocer sells all day, a tattooist sells four times a week.
//
const TRADE = {
  ARDENT:    { name: 'ARDENT OUTFITTERS',  goods: 'coveralls',   base: 46, vol: 0.9, cap: 30 },
  KESSLER:   { name: 'KESSLER & DAUGHTER', goods: 'fittings',    base: 28, vol: 1.2, cap: 44 },
  GREENLINE: { name: 'THE GREEN LINE',     goods: 'greens',      base: 9,  vol: 2.6, cap: 70 },
  SALVAGE:   { name: 'SALVAGE ROW',        goods: 'oddments',    base: 63, vol: 0.5, cap: 18 },
  BELLS:     { name: 'NINE BELLS',         goods: 'a drink',     base: 7,  vol: 3.0, cap: 90 },
  PAPERMOON: { name: 'PAPER MOON',         goods: 'a book',      base: 21, vol: 0.6, cap: 24 },
  ORBITINK:  { name: 'ORBIT INK',          goods: 'ink work',    base: 88, vol: 0.3, cap: 10 },
  SUNDRIES:  { name: 'STARBOARD SUNDRIES', goods: 'sundries',    base: 12, vol: 2.2, cap: 66 },
  AMARANTH:  { name: 'AMARANTH FLORAL',    goods: 'cut flowers', base: 24, vol: 1.0, cap: 26 },
  DEEPFIELD: { name: 'DEEP FIELD OPTICS',  goods: 'time at the glass', base: 10, vol: 1.1, cap: 40 },
  VETLA:     { name: 'MAMA VETLA', goods: 'a bowl', base: 6, vol: 3.4, cap: 96 },
  kiosk:     { name: 'CONCOURSE KIOSK',    goods: 'a hot cup',   base: 4,  vol: 3.6, cap: 110 },
  canteen:   { name: 'DECK CANTEEN',       goods: 'a tray',      base: 5,  vol: 3.2, cap: 120 },
  laundry:   { name: 'HAB LAUNDRY',        goods: 'a wash',      base: 8,  vol: 1.4, cap: 50 },
};

const STALL_TRADE = [
  ['PRODUCE', 'greens & roots', 8, 2.4, 54], ['TEXTILES', 'woven & mended', 26, 0.8, 22],
  ['SPICE', 'traded up the line', 17, 1.1, 34], ['NOODLE BAR', 'a bowl', 2, 3.6, 120],
  ['SHIP PARTS', 'mostly honest', 41, 0.7, 20], ['TOOLS', 'sharpened while you wait', 19, 1.0, 30],
  ['VAT FISH', 'cut this morning', 11, 2.0, 48], ['FRUIT', 'deck-grown', 13, 1.9, 44],
  ['TEA HOUSE', 'a pot of tea', 5, 2.8, 88], ['CERAMICS', 'thrown on Deck 3', 22, 0.6, 18],
  ['SALVAGE ELEC', 'no warranty', 35, 0.8, 24], ['FLOWERS', 'cash only', 15, 1.2, 30],
];

/* ---- what a mimic can buy that is not lunch ----------------------- */
//
// Sold under the counter, so the shop that carries a thing is the shop
// whose ordinary trade would explain it being in the back room.
//
const GOODS = [
  { key: 'ration', name: 'ration block', price: 9, at: 'GREENLINE', repeat: true,
    desc: 'Nine biomass. Not a meal, but it stops the shakes.' },
  { key: 'stunner', name: 'shock baton', price: 180, at: 'KESSLER',
    desc: 'Drops one body quietly. Non-lethal, so a witness raises less alarm.' },
  { key: 'maint', name: 'maintenance pass', price: 260, at: 'SALVAGE',
    desc: 'Clearance 2. Medical, Hydroponics, Workshop, Quarters, Data Centre.' },
  { key: 'codekey', name: 'security codekey', price: 520, at: 'SALVAGE',
    desc: 'Clearance 3. Bridge, Reactor, Cargo, EVA. Nobody asks where you got it.' },
  { key: 'habkey', name: 'hab key', price: 450, at: 'ARDENT',
    desc: 'Terrace Four, one room. A door that shuts is worth more than a weapon.' },
  { key: 'scrambler', name: 'signal scrambler', price: 300, at: 'DEEPFIELD',
    desc: 'Holds the station alert one level below where it wants to be.' },
];

/** Wage per shipboard hour on shift, by role. */
const WAGE = { crew: 14, guard: 17, shopkeep: 0, resident: 6, visitor: 0 };

export function buildEconomy(world) {
  const civic = world.civic;
  if (!civic) return null;

  /* ---- one firm per shopfront ------------------------------------ */
  const firms = {};
  const list = [];
  const addFirm = (tag, name, goods, base, vol, cap) => {
    const f = {
      tag, name, goods, base, vol, cap,
      stock: Math.round(cap * rr(0.55, 0.95)),
      till: Math.round(rr(90, 340)),
      keeper: null, counter: null,
      sales: 0, takings: 0,               // reset each shipboard day
      shuttered: false, shutDay: -1, robbedAt: -1,
    };
    firms[tag] = f; list.push(f);
    return f;
  };
  for (const k in TRADE) {
    const t = TRADE[k];
    addFirm(k, t.name, t.goods, t.base, t.vol, t.cap);
  }
  for (let i = 0; i < STALL_TRADE.length; i++) {
    const t = STALL_TRADE[i];
    addFirm('stall' + i, t[0], t[1], t[2], t[3], t[4]);
  }

  // the counter each firm is bought at, for the interaction prompt
  const spots = (civic.spots || []);
  for (const s of spots) {
    if (s.kind !== 'shop') continue;
    const f = firms[s.tag];
    if (f && !f.counter) f.counter = s;
  }

  /** Scarcity pricing: an empty shelf is worth more than a full one. */
  const priceOf = f => Math.max(1, Math.round(f.base * (1 + 0.55 * (1 - f.stock / f.cap))));

  /* ---- the player's side ----------------------------------------- */
  const player = {
    credits: 40,
    inventory: {},                        // key -> count
    clearance: 0,
    owns: { hab: false },
    earned: 0, spent: 0, stolen: 0,
  };
  const has = k => (player.inventory[k] || 0) > 0;
  const give = (k, n = 1) => { player.inventory[k] = (player.inventory[k] || 0) + n; };

  /* ---- ledger ----------------------------------------------------- */
  const ledger = [];
  function log(text, delta) {
    ledger.unshift({ t: world.clock ? world.clock.hhmm() : '--:--', text, delta });
    if (ledger.length > 24) ledger.length = 24;
  }

  /* ---- the station float ----------------------------------------- */
  const station = { float: 48000, wages: 0, rent: 0 };

  /* ---- wallets ---------------------------------------------------- */
  function seedWallets() {
    const pop = world.npcs || [];
    for (const n of pop) {
      if (n.wallet === undefined) {
        n.wallet = n.role === 'shopkeep' ? ri(30, 90)
          : n.role === 'guard' ? ri(45, 160)
          : n.role === 'crew' ? ri(35, 190)
          : n.role === 'resident' ? ri(20, 210)
          : ri(60, 280);                  // visitors come aboard with money
      }
      if (n.firm === undefined) n.firm = null;
      const tag = n.job && n.job.tag;
      if (tag && firms[tag]) { n.firm = firms[tag]; firms[tag].keeper = n; }
    }
  }

  /* ---- transactions ----------------------------------------------- */

  /** An NPC buys whatever the shop sells.  Returns the price, or 0. */
  function npcBuys(n, f) {
    if (!f || f.shuttered || f.stock <= 0) return 0;
    const p = priceOf(f);
    if ((n.wallet || 0) < p) return 0;
    n.wallet -= p; f.till += p; f.stock--; f.sales++; f.takings += p;
    return p;
  }

  /** The player buys one unit of a firm's ordinary trade. */
  function buy(f) {
    if (!f) return { ok: false, why: 'nothing for sale here' };
    if (f.shuttered) return { ok: false, why: f.name + ' is shuttered' };
    if (f.stock <= 0) return { ok: false, why: f.name + ' has sold out' };
    const p = priceOf(f);
    if (player.credits < p) return { ok: false, why: 'C' + p + ' — you have C' + player.credits };
    player.credits -= p; player.spent += p;
    f.till += p; f.stock--; f.sales++; f.takings += p;
    log(f.name + ' — ' + f.goods, -p);
    world.emit('eco:bought', { firm: f, price: p });
    return { ok: true, price: p, text: f.goods + ' — C' + p };
  }

  /** Under the counter: the mimic's shopping list. */
  function buyGood(g) {
    if (typeof g === 'string') g = GOODS.find(x => x.key === g);
    if (!g) return { ok: false, why: 'no such thing' };
    const f = firms[g.at];
    if (f && f.shuttered) return { ok: false, why: f.name + ' is shuttered' };
    if (!g.repeat && has(g.key)) return { ok: false, why: 'you already have the ' + g.name };
    if (player.credits < g.price) return { ok: false, why: 'C' + g.price + ' — you have C' + player.credits };
    player.credits -= g.price; player.spent += g.price;
    if (f) { f.till += g.price; f.takings += g.price; }
    give(g.key);
    if (g.key === 'maint') player.clearance = Math.max(player.clearance, 2);
    if (g.key === 'codekey') player.clearance = Math.max(player.clearance, 3);
    if (g.key === 'habkey') player.owns.hab = true;
    log(g.name, -g.price);
    world.emit('eco:good', g);
    return { ok: true, text: g.name + ' — C' + g.price };
  }

  /** Lift a share of somebody's wallet. */
  function pickpocket(n) {
    if (!n || n.wallet === undefined) return { ok: false, why: 'nothing on them' };
    if (n.wallet < 3) return { ok: false, why: n.name + ' is carrying nothing' };
    const take = Math.max(1, Math.round(n.wallet * rr(0.2, 0.6)));
    n.wallet -= take;
    player.credits += take; player.stolen += take;
    log('lifted from ' + n.name, take);
    world.emit('eco:lifted', { npc: n, amount: take });
    return { ok: true, amount: take, text: 'C' + take + ' from ' + n.name };
  }

  /** Empty a till.  Noticed on the hour, and then the shop shuts for the day. */
  function robTill(f) {
    if (!f) return { ok: false, why: 'no till here' };
    if (f.till < 1) return { ok: false, why: f.name + ' has an empty till' };
    const take = f.till;
    f.till = 0;
    f.robbedAt = world.clock ? world.clock.day : 0;
    player.credits += take; player.stolen += take;
    log('emptied the ' + f.name + ' till', take);
    world.emit('eco:robbed', f);
    return { ok: true, amount: take, text: 'C' + take + ' out of the ' + f.name + ' till' };
  }

  /** Salvage Row will take anything and ask nothing. */
  function sell(key, n = 1) {
    const g = GOODS.find(x => x.key === key);
    if (!g || (player.inventory[key] || 0) < n) return { ok: false, why: 'you have none' };
    const f = firms.SALVAGE;
    const p = Math.round(g.price * 0.45) * n;
    if (f.till < p) return { ok: false, why: 'the dealer cannot cover that today' };
    f.till -= p;
    player.inventory[key] -= n;
    player.credits += p; player.earned += p;
    if (key === 'maint') player.clearance = has('codekey') ? 3 : 1;
    if (key === 'codekey') player.clearance = has('maint') ? 2 : 1;
    if (key === 'habkey') player.owns.hab = false;
    log('sold ' + g.name + ' to Salvage Row', p);
    return { ok: true, amount: p, text: 'C' + p + ' for the ' + g.name };
  }

  /** Stand somebody's watch wearing their face, and draw their pay. */
  function workShift(form) {
    const w = WAGE[form] || 0;
    if (!w) return { ok: false, why: 'nobody pays that face to do anything' };
    const pay = w * 4;
    if (station.float < pay) return { ok: false, why: 'the station float is empty' };
    station.float -= pay; station.wages += pay;
    player.credits += pay; player.earned += pay;
    log('four hours on somebody else’s watch', pay);
    world.emit('eco:worked', pay);
    return { ok: true, amount: pay, text: 'C' + pay + ' drawn against the watch' };
  }

  /* ---- the hourly tick -------------------------------------------- */

  let lastH = -1, day0 = -1;

  function hourly(h, day) {
    const open = h >= 8 && h < 20;        // shutters at twenty, up again at eight

    for (const f of list) {
      // a robbery is noticed on the hour, and then that is their day over
      if (f.robbedAt >= 0 && f.shutDay !== day) {
        f.shutDay = day; f.robbedAt = -1;
        world.emit('eco:noticed', f);
      }
      f.shuttered = (f.shutDay === day) || !open;

      if (!f.shuttered) {
        // restock out of the till, at cost, as far as the till will stretch
        if (f.stock < f.cap) {
          const want = Math.min(f.cap - f.stock, Math.ceil(f.vol * 6));
          const unit = Math.max(1, Math.round(f.base * 0.55));
          const can = Math.min(want, Math.floor(f.till / unit));
          if (can > 0) { f.stock += can; f.till -= can * unit; station.float += can * unit; }
        }
        // rent, on the hour, whether or not anybody came in
        const rent = Math.max(1, Math.round(f.base * 0.35));
        const paid = Math.min(f.till, rent);
        f.till -= paid; station.float += paid; station.rent += paid;
      }
    }

    // wages: everybody actually on watch draws for the hour just finished
    for (const n of world.npcs || []) {
      const w = WAGE[n.role] || 0;
      if (!w) continue;
      if (n.act !== 'work' && n.act !== 'post' && n.act !== 'patrol') continue;
      if (station.float < w) break;
      station.float -= w; station.wages += w;
      n.wallet = (n.wallet || 0) + w;
    }

    if (day !== day0) {                   // and the day rolls over
      day0 = day;
      for (const f of list) { f.sales = 0; f.takings = 0; }
    }
  }

  /* ---- NPCs spending money ---------------------------------------- */
  // npc.js raises this the moment somebody actually reaches a counter.
  world.on('npc:shop', ev => {
    const n = ev && (ev.npc || ev);
    const tag = (ev && ev.tag) || (n && n.spot && n.spot.tag);
    const f = firms[tag];
    if (!f || !n) return;
    if (f.keeper === n) return;           // you do not buy from yourself
    const paid = npcBuys(n, f);
    // The arithmetic is only worth having if it can be watched.  npc.js turns
    // this into two animations at the counter and, when the player is close
    // enough to have heard it, a line naming the price.
    if (paid > 0) world.emit('eco:sale', { npc: n, firm: f, price: paid });
  });

  /* ---- update ------------------------------------------------------ */
  world.onUpdate(() => {
    if (world.paused) return;
    const c = world.clock;
    if (!c) return;
    const h = Math.floor(c.h);
    if (h === lastH) return;
    if (lastH < 0) { lastH = h; day0 = c.day; seedWallets(); return; }
    lastH = h;
    hourly(c.h, c.day);
  });

  const ECO = {
    firms, list, GOODS, WAGE, TRADE, station, player, ledger,
    priceOf, buy, buyGood, sell, pickpocket, robTill, workShift, npcBuys, log,
    has, give, seedWallets,
    firmAt: tag => firms[tag] || null,
    goodsAt: tag => GOODS.filter(g => g.at === tag),
    /** Total money in the loop — a useful sanity readout while tuning. */
    supply() {
      let s = station.float + player.credits;
      for (const f of list) s += f.till;
      for (const n of world.npcs || []) s += n.wallet || 0;
      return Math.round(s);
    },
  };
  world.eco = ECO;
  seedWallets();
  return ECO;
}
