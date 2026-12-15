import test from "node:test";
import assert from "node:assert/strict";
import Stripe from "stripe";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { BASKET_ENABLED, PACK_FLAVOURS, PACK_SIZES, packOption, unpackBasket } from "../lib/packs.js";
import { computeTotals, isValidCart, SUB_PRICING, subscriptionWeeklyPence } from "../lib/pricing.js";

// Dummy credentials only. Every Stripe method used here is mocked below.
process.env.STRIPE_SECRET_KEY = "sk_test_pricing_tests_only";
process.env.NEXT_PUBLIC_SITE_URL = "https://example.test";
for (const group of ["PLN", "FLAV"]) {
  for (const tier of [4, 7, 14, 21]) {
    process.env[`STRIPE_PRICE_SUB_${group}_${tier}`] = `price_old_${group}_${tier}`;
  }
}
const { default: checkout } = await import("../api/stripe/create-checkout-session.js");
const { default: subscribe } = await import("../api/stripe/create-subscription-session.js");
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const sessionsPrototype = Object.getPrototypeOf(stripe.checkout.sessions);
const pricesPrototype = Object.getPrototypeOf(stripe.prices);

async function invoke(handler: typeof checkout, body: unknown) {
  let status = 200;
  let json: any;
  const response = {
    status(code: number) { status = code; return this; },
    json(value: unknown) { json = value; return this; },
  };
  await handler({ method: "POST", body } as VercelRequest, response as VercelResponse);
  return { status, json };
}

const cases = [
  // Quantity, merchandise pence, delivery pence; all plain.
  [0, 0, 0], [1, 199, 350], [2, 398, 350], [3, 597, 350], [4, 796, 350], [5, 995, 350],
  [6, 1194, 495], [7, 1393, 495], [8, 1592, 495], [9, 1791, 495], [10, 1990, 495], [13, 2587, 495],
  [14, 2786, 0], [15, 2985, 0], [21, 4179, 0], [35, 6965, 0],
];
for (const [qty, merchandise, delivery] of cases) {
  test(`${qty} plain bottles: correct price and delivery, with no bundle discount`, () => {
    const result = computeTotals({ PLN: qty });
    assert.equal(result.merchPence, merchandise);
    assert.equal(result.deliveryPence, delivery);
    assert.equal(result.total, (merchandise + delivery) / 100);
    assert.equal(result.bottles, qty);
  });
}

test("all three flavours cost 209p; mixed quantities qualify together", () => {
  for (const id of ["BFC", "STR", "MNG"]) {
    assert.equal(computeTotals({ [id]: 7 }).merchPence, 1463);
  }
  const mixed = computeTotals({ PLN: 5, BFC: 3, STR: 4, MNG: 2 });
  assert.equal(mixed.merchPence, 2876);
  assert.equal(mixed.deliveryPence, 0);
  assert.equal(mixed.qtyTotal, 14);
  assert.equal(computeTotals({ PLN: 5, BFC: 3, STR: 3, MNG: 2 }).deliveryPence, 495);
  assert.equal(computeTotals({ PLN: 2, STR: 1, BFC: 1, MNG: 1 }).totalPence, 1375);
  assert.equal(computeTotals({ STR: 5 }).totalPence, 1395);
});

test("all 20 one-off packs contain the advertised bottles and charge full price", () => {
  assert.deepEqual(PACK_SIZES, [4, 7, 14, 21]);
  assert.deepEqual([...PACK_FLAVOURS].sort(), ["BFC", "MIX", "MNG", "PLN", "STR"]);
  const expectedMix = {
    4: { BFC: 1, STR: 2, MNG: 1 }, 7: { BFC: 2, STR: 3, MNG: 2 },
    14: { BFC: 4, STR: 6, MNG: 4 }, 21: { BFC: 6, STR: 9, MNG: 6 },
  };
  for (const size of PACK_SIZES) {
    for (const flavour of PACK_FLAVOURS) {
      const pack = packOption(size, flavour);
      const { bottles } = unpackBasket({ [pack.id]: "1" });
      assert.deepEqual(bottles, flavour === "MIX" ? expectedMix[size] : { [flavour]: size });
      const totals = computeTotals(bottles);
      assert.equal(totals.bottles, size);
      assert.equal(totals.merchPence, size * (flavour === "PLN" ? 199 : 209));
      assert.equal(totals.deliveryPence, size === 4 ? 350 : size === 7 ? 495 : 0);
    }
  }
});

test("an existing bottle basket and multiple new packs keep their quantities on reload", () => {
  const basket = {
    PLN: "2", [packOption(4, "MIX").id]: "2", [packOption(7, "STR").id]: "1",
  };
  const { lines, bottles } = unpackBasket(basket);
  assert.equal(lines.length, 3);
  assert.deepEqual(bottles, { PLN: 2, BFC: 2, STR: 11, MNG: 2 });
  assert.equal(computeTotals(bottles).totalPence, 3533);
});

test("a gift bottle counts for fulfilment but does not unlock free delivery", () => {
  const result = computeTotals({ PLN: 13 }, 1);
  assert.equal(result.qtyTotal, 14);
  assert.equal(result.bottles, 13);
  assert.equal(result.merchPence, 2587);
  assert.equal(result.deliveryPence, 495);
});

test("subscription totals retain percentage savings, without free bottles", () => {
  const expected = [
    // Tier, plain merchandise pence, flavoured merchandise pence, delivery pence.
    [4, 756, 794, 350], [7, 1254, 1317, 495],
    [14, 2368, 2487, 0], [21, 3343, 3511, 0],
  ];
  for (const [tier, plain, flavoured, delivery] of expected) {
    assert.equal(SUB_PRICING[tier].plnNow, plain / 100);
    assert.equal(SUB_PRICING[tier].flavNow, flavoured / 100);
    assert.equal(subscriptionWeeklyPence("PLN", String(tier)), plain + delivery);
    for (const flavour of ["BFC", "STR", "MNG", "MIX"]) {
      assert.equal(subscriptionWeeklyPence(flavour, String(tier)), flavoured + delivery);
    }
  }
  assert.throws(() => subscriptionWeeklyPence("PLN", "10"));
  assert.throws(() => subscriptionWeeklyPence("UNKNOWN", "7"));
});

test("basket mode charges shared prices and derives email/profit metadata from quantities", { skip: !BASKET_ENABLED }, async (t) => {
  const sent: Stripe.Checkout.SessionCreateParams[] = [];
  t.mock.method(sessionsPrototype, "create", async (params: Stripe.Checkout.SessionCreateParams) => {
    sent.push(params);
    return { id: "cs_test", url: "https://example.test/checkout" };
  });
  for (const [qty, merchandise, delivery] of cases.filter(([qty]) => qty > 0)) {
    const result = await invoke(checkout, {
      cart: { PLN: qty },
      // Deliberately wrong/stale totals and lines must never control the charge.
      totals: { merchTotal: 0.01, deliveryFee: 0, qtyTotal: 1, total: 0.01 },
      lines: ["Incorrect free bottles"],
      customer: { name: "Test buyer" },
    });
    assert.equal(result.status, 200);
    const params = sent.at(-1)!;
    assert.equal(params.line_items?.[0].price_data?.unit_amount, merchandise);
    assert.equal(params.line_items?.[1].price_data?.unit_amount, delivery);
    assert.equal(params.metadata?.bottles, String(qty));
    assert.equal(params.metadata?.total_paid, String((merchandise + delivery) / 100));
    assert.equal(params.metadata?.merchandise_total, String(merchandise / 100));
    assert.equal(params.metadata?.order_lines, JSON.stringify([`PLN × ${qty}`]));
    assert.equal(params.allow_promotion_codes, true);
    assert.equal(params.line_items?.[0].price_data?.product, "prod_Uo4XG1pLRRdGwC");
  }
  // Two 7-packs pay one full-price merchandise charge and jointly qualify for free delivery.
  const { bottles } = unpackBasket({ [packOption(7, "PLN").id]: "1", [packOption(7, "MIX").id]: "1" });
  assert.equal((await invoke(checkout, { cart: bottles })).status, 200);
  const packs = sent.at(-1)!;
  assert.equal(packs.mode, "payment");
  assert.equal(packs.line_items?.[0].price_data?.unit_amount, 2856);
  assert.equal(packs.metadata?.delivery_fee, "0");
  assert.equal(packs.metadata?.bottles, "14");
  assert.deepEqual(JSON.parse(String(packs.metadata?.order_lines)), ["PLN × 7", "BFC × 2", "STR × 3", "MNG × 2"]);

  await invoke(checkout, { cart: { PLN: 13 }, gift_code: "YOY25" });
  const gift = sent.at(-1)!;
  assert.equal(gift.metadata?.bottles, "14");
  assert.equal(gift.metadata?.gift_str_qty, "1");
  assert.equal(gift.metadata?.delivery_fee, "4.95");
  assert.match(String(gift.metadata?.order_lines), /STR × 1/);
  await invoke(checkout, { cart: { PLN: 5 }, gift_code: "YOY25" });
  const smallGift = sent.at(-1)!;
  assert.equal(smallGift.metadata?.bottles, "6");
  assert.equal(smallGift.metadata?.delivery_fee, "3.5");
  assert.equal(smallGift.metadata?.total_paid, "13.45");
  assert.equal(smallGift.line_items?.[1].price_data?.unit_amount, 350);
});

test("direct checkout only buys the selected pack, even with a saved basket", { skip: BASKET_ENABLED }, async (t) => {
  const sent: Stripe.Checkout.SessionCreateParams[] = [];
  t.mock.method(sessionsPrototype, "create", async (params: Stripe.Checkout.SessionCreateParams) => {
    sent.push(params);
    return { id: "cs_test", url: "https://example.test/checkout" };
  });
  const oldBasket = { PLN: 14, STR: 7 };
  for (const id of [null, "PLN", "pack:28:MIX", "pack:4:UNKNOWN"]) {
    assert.equal((await invoke(checkout, { packId: id, cart: oldBasket })).status, 400);
  }
  assert.equal(sent.length, 0);
  for (const size of PACK_SIZES) {
    for (const flavour of PACK_FLAVOURS) {
      const pack = packOption(size, flavour);
      assert.equal((await invoke(checkout, { packId: pack.id, cart: oldBasket })).status, 200);
      const session = sent.at(-1)!;
      assert.equal(session.metadata?.bottles, String(size));
      assert.equal(session.line_items?.[0].price_data?.unit_amount, size * (flavour === "PLN" ? 199 : 209));
      assert.equal(session.line_items?.[1].price_data?.unit_amount, size === 4 ? 350 : size === 7 ? 495 : 0);
      assert.equal(session.allow_promotion_codes, true);
      assert.deepEqual(JSON.parse(String(session.metadata?.order_lines)).sort(),
        Object.entries(pack.contents).map(([id, qty]) => `${id} × ${qty}`).sort());
    }
  }
});

test("invalid quantities and empty or gift-only orders never reach Stripe", async (t) => {
  const create = t.mock.method(sessionsPrototype, "create", () => { throw new Error("Must not reach Stripe"); });
  for (const cart of [null, [], { PLN: -3 }, { PLN: 3.5 }, { PLN: "3" }, { UNKNOWN: 14 }]) {
    assert.equal(isValidCart(cart), false);
    assert.equal((await invoke(checkout, { cart })).status, 400);
  }
  for (const cart of [{}, { PLN: 0 }, { PLN: Number.MAX_SAFE_INTEGER }]) {
    assert.equal((await invoke(checkout, { cart, gift_code: "YOY25" })).status, 400);
  }
  assert.equal(create.mock.callCount(), 0);
});

test("new Stripe subscriptions use the displayed weekly price and keep fulfilment metadata", async (t) => {
  const sent: Stripe.Checkout.SessionCreateParams[] = [];
  t.mock.method(pricesPrototype, "retrieve", async (id: string) => {
    // An old, expensive Price is used only to locate its existing Product.
    return { id, product: "prod_subscription", unit_amount: 9999 };
  });
  t.mock.method(sessionsPrototype, "create", async (params: Stripe.Checkout.SessionCreateParams) => {
    sent.push(params);
    return { id: "cs_test_subscription", url: "https://example.test/subscribe" };
  });
  const update = t.mock.method(Object.getPrototypeOf(stripe.subscriptions), "update", () => {
    throw new Error("Existing subscriptions must not be changed");
  });
  for (const tier of ["4", "7", "14", "21"]) {
    for (const planKey of ["PLN", "BFC", "STR", "MNG", "MIX"]) {
      const result = await invoke(subscribe, { planKey, tier });
      assert.equal(result.status, 200);
      const params = sent.at(-1)!;
      assert.equal(params.line_items?.length, 1);
      const price = params.line_items?.[0].price_data!;
      assert.equal(price.unit_amount, subscriptionWeeklyPence(planKey, tier));
      assert.equal(price.product, "prod_subscription");
      assert.deepEqual(price.recurring, { interval: "week", interval_count: 1 });
      assert.equal(params.subscription_data?.metadata?.tier, tier);
      assert.equal(params.subscription_data?.metadata?.planKey, planKey);
      assert.ok(Number(params.subscription_data?.trial_end) > Date.now() / 1000);
    }
  }
  assert.equal(update.mock.callCount(), 0);
  assert.equal((await invoke(subscribe, { planKey: "PLN", tier: "10" })).status, 400);
  assert.equal((await invoke(subscribe, { planKey: "UNKNOWN", tier: "7" })).status, 400);
});
