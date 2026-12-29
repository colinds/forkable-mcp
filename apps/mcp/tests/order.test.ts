import { addDaysLocal, isCalendarDate } from "@forkable-mcp/shared/dates.ts";
import { expect, test, describe } from "bun:test";
import { buildSelectionsHash, resolveItemModifiers } from "@/server/order/selections.ts";
import { itemDetail } from "@/server/order/menu.ts";
import { selectedMealTotal } from "@forkable-mcp/shared/meal-options.ts";
import { mealForm } from "@/server/forms/meal.ts";
import { evaluateGuards, blockers, ownedOrders, ownPieces } from "@/server/order/guards.ts";
import { deliveryStatus, formatDeliveryStatus } from "@/server/order/status.ts";
import {
  formatMoney,
  formatDate,
  formatDay,
  formatDateTime,
  weekdayOf,
  formatInstantLike,
  formatCountdown,
  groupSuffix,
  pieceBadges,
} from "@/server/order/format.ts";
import { deliveryListEntry } from "@/server/order/delivery.ts";

import { deliveryRange } from "@/server/order/data.ts";
import {
  type Menu,
  type MenuItem,
  type MenuModifier,
  type Delivery,
} from "@/server/order/types.ts";

const fmtDelivery = (...args: Parameters<typeof deliveryListEntry>) =>
  deliveryListEntry(...args).text;
const compactDelivery = (...args: Parameters<typeof deliveryListEntry>) =>
  deliveryListEntry(...args).delivery;

test("display, draft and form option prices match ordering's option-set fallback", () => {
  const meal: MenuItem = {
    id: 1,
    menuId: 10,
    name: "Bowl",
    price: 12,
    modifiers: [
      {
        id: 2,
        name: "Extras",
        optionSetId: 3,
        max: 3,
        options: [
          { id: 4, name: "Inherited" },
          { id: 5, name: "Free", price: 0 },
          { id: 6, name: "Premium", price: 2 },
        ],
      },
    ],
  };
  const menu: Menu = { id: 10, sections: [{ items: [meal] }], optionSets: [{ id: 3, price: 1 }] };
  const detail = itemDetail(meal, menu);
  expect(detail.modifiers[0]!.options.map((option) => option.price)).toEqual([1, 0, 2]);
  for (const optionId of [4, 5, 6]) {
    const built = buildSelectionsHash({
      menu,
      item: meal,
      choices: [{ modifier: 2, options: [optionId] }],
    });
    expect(selectedMealTotal(detail, { 2: [optionId] })).toBe(12 + built.extra);
  }
  expect(JSON.stringify(mealForm(detail, []))).toContain("+$1.00");
});

// Required single-select and optional multi-select fixtures.
const protein: MenuModifier = {
  id: 16,
  name: "Choose Protein",
  required: true,
  min: 1,
  max: 1,
  options: [
    { id: 10, name: "Chicken", price: 0 },
    { id: 11, name: "Steak", price: 3 },
    { id: 12, name: "Tofu", price: 0 },
  ],
};
const extras: MenuModifier = {
  id: 17,
  name: "Add-ons",
  required: false,
  min: 0,
  max: 2,
  options: [
    { id: 20, name: "Avocado", price: 1.5 },
    { id: 21, name: "Bacon", price: 2 },
    { id: 22, name: "Egg", price: 1 },
  ],
};
// Optional single-select fixture.
const sauce: MenuModifier = {
  id: 18,
  name: "Sauce",
  required: false,
  max: 1,
  options: [
    { id: 30, name: "None" },
    { id: 31, name: "Hot" },
  ],
};

const item: MenuItem = {
  id: 500,
  menuId: 6290,
  name: "Bowl",
  modifierIds: [16, 17, 18],
  modifiers: [protein, extras, sauce],
};

describe("resolveItemModifiers", () => {
  const hidden: MenuModifier = {
    id: 99,
    name: "h",
    required: true,
    max: 1,
    hidden: true,
    options: [
      { id: 1, name: "x" },
      { id: 2, name: "y" },
    ],
  };

  test("orders by modifierIds and drops hidden by default", () => {
    const it: MenuItem = {
      ...item,
      modifierIds: [17, 16],
      modifiers: [protein, extras, sauce, hidden],
    };
    expect(resolveItemModifiers(it).map((m) => m.id)).toEqual([17, 16, 18]);
  });

  test("includeHidden keeps hidden modifiers so their defaults are sent", () => {
    const it: MenuItem = { ...item, modifierIds: [16, 99], modifiers: [protein, hidden] };
    const mods = resolveItemModifiers(it, { includeHidden: true });
    expect(mods.map((m) => m.id)).toEqual([16, 99]);
    // Hidden required modifiers still require a wire value.
    const r = buildSelectionsHash({ item: it, modifiers: mods, choices: [] });
    expect(r.selectionsHash["99"]).toEqual([1]);
  });
});

describe("buildSelectionsHash", () => {
  test("keys by modifier id; single→[id], multi→[ids]; [-1] sentinel for unset optional single", () => {
    const r = buildSelectionsHash({
      item,
      choices: [
        { modifier: "Choose Protein", options: ["Steak"] },
        { modifier: 17, options: [20, 22] },
      ],
    });
    expect(r.selectionsHash).toEqual({ "16": [11], "17": [20, 22], "18": [-1] });
    expect(r.violations).toEqual([]);
    expect(r.extra).toBe(3 + 1.5 + 1); // dollars, not cents
  });

  test("required single-select auto-defaults (app-faithful); optional single → [-1]; optional multi → []", () => {
    const r = buildSelectionsHash({ item, choices: [] });
    expect(r.selectionsHash["16"]).toEqual([10]); // required single defaults to first option (Chicken)
    expect(r.selectionsHash["17"]).toEqual([]); // optional multi, none chosen
    expect(r.selectionsHash["18"]).toEqual([-1]); // optional single → sentinel
    expect(r.violations).toEqual([]);
  });

  test("required single-select uses the API's first option as its default", () => {
    const soyFirst = {
      ...protein,
      options: [
        { id: 12, name: "Tofu" },
        { id: 10, name: "Chicken" },
      ],
    };
    const it: MenuItem = { ...item, modifierIds: [16], modifiers: [soyFirst] };
    const r = buildSelectionsHash({ item: it, choices: [] });
    expect(r.selectionsHash["16"]).toEqual([12]);
  });

  test("names match only after trimming and case folding", () => {
    const r = buildSelectionsHash({
      item,
      choices: [{ modifier: "  choose PROTEIN ", options: [" steak "] }],
    });
    expect(r.selectionsHash["16"]).toEqual([11]);
    expect(r.violations).toEqual([]);
  });

  test("ambiguous modifier and option names are violations", () => {
    const duplicateModifier: MenuModifier = { ...extras, id: 19, display: " Choose Protein " };
    const ambiguousModifier = buildSelectionsHash({
      item: { ...item, modifiers: [protein, duplicateModifier] },
      choices: [{ modifier: "choose protein", options: [] }],
    });
    expect(ambiguousModifier.violations.some((v) => v.code === "ambiguous_modifier")).toBe(true);

    const duplicateOption: MenuModifier = {
      ...protein,
      options: [...protein.options, { id: 13, name: " chicken " }],
    };
    const ambiguousOption = buildSelectionsHash({
      item: { ...item, modifierIds: [16], modifiers: [duplicateOption] },
      choices: [{ modifier: 16, options: ["CHICKEN"] }],
    });
    expect(ambiguousOption.violations.some((v) => v.code === "ambiguous_option")).toBe(true);
  });

  test("duplicate resolved modifiers and options are violations", () => {
    const r = buildSelectionsHash({
      item,
      choices: [
        { modifier: 17, options: [20, " avocado "] },
        { modifier: "add-ons", options: [21] },
      ],
    });
    expect(r.violations.some((v) => v.code === "duplicate_option")).toBe(true);
    expect(r.violations.some((v) => v.code === "duplicate_modifier")).toBe(true);
  });

  test("explicit empty single choices do not default", () => {
    const r = buildSelectionsHash({
      item,
      choices: [
        { modifier: 16, options: [] },
        { modifier: 18, options: [] },
      ],
    });
    expect(r.selectionsHash["16"]).toEqual([-1]);
    expect(r.selectionsHash["18"]).toEqual([-1]);
    expect(r.violations.some((v) => v.modifierId === 16 && v.code === "required")).toBe(true);
  });

  test("multi-select above max → violation", () => {
    const r = buildSelectionsHash({
      item,
      choices: [
        { modifier: 16, options: [10] },
        { modifier: 17, options: [20, 21, 22] },
      ],
    });
    expect(r.violations.some((v) => v.modifierId === 17 && v.code === "above_max")).toBe(true);
  });

  test("unknown option → violation", () => {
    const r = buildSelectionsHash({ item, choices: [{ modifier: 16, options: ["Lobster"] }] });
    expect(r.violations.some((v) => v.code === "unknown_option")).toBe(true);
  });
});

describe("evaluateGuards", () => {
  test("leaves Forkable policy decisions to the server", () => {
    const g = evaluateGuards({
      totalCents: 10_000,
    });
    expect(g).toEqual([]);
  });

  test("selection violations become blocking guards", () => {
    const g = evaluateGuards({
      violations: [{ modifierId: 16, label: "Choose Protein", code: "required", selected: 0 }],
    });
    expect(blockers(g).some((x) => x.code === "selection_invalid")).toBe(true);
  });

  test("the cents ceiling blocks over and allows exactly at the limit", () => {
    const base = {
      maxTotalCents: 3_000,
    };
    expect(
      blockers(evaluateGuards({ ...base, totalCents: 3_001 })).some(
        (x) => x.code === "over_total_ceiling",
      ),
    ).toBe(true);
    expect(blockers(evaluateGuards({ ...base, totalCents: 3_000 }))).toEqual([]);
  });

  test("unknown total blocks only when a ceiling is configured", () => {
    const base = {};
    expect(blockers(evaluateGuards(base))).toEqual([]);
    expect(
      blockers(evaluateGuards({ ...base, maxTotalCents: 3_000 })).some(
        (x) => x.code === "price_unknown_for_ceiling",
      ),
    ).toBe(true);
  });
});

describe("formatMoney", () => {
  test("formats dollars (floats), not cents", () => {
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(22)).toBe("$22.00");
    expect(formatMoney(15.85)).toBe("$15.85");
    expect(formatMoney(18.5)).toBe("$18.50");
    expect(formatMoney(-5)).toBe("-$5.00");
    expect(formatMoney()).toBe("$0.00");
  });
});

// Forkable emits delivery times as floating local clocks despite the trailing `Z`.
const FOR_DELIVERY = "2026-08-11T12:01:00.000Z";
const CUTOFF = "2026-08-10T11:45:00-07:00";

describe("weekdayOf", () => {
  test("gets the weekday right for a known week", () => {
    expect(weekdayOf("2026-08-09")).toBe("Sun");
    expect(weekdayOf("2026-08-10")).toBe("Mon");
    expect(weekdayOf("2026-08-11")).toBe("Tue");
    expect(weekdayOf("2026-08-12")).toBe("Wed");
    expect(weekdayOf("2026-08-13")).toBe("Thu");
    expect(weekdayOf("2026-08-14")).toBe("Fri");
  });

  test("is not shifted by a UTC-tagged floating timestamp", () => {
    // Weekday follows the named calendar date, not a timezone conversion.
    expect(weekdayOf(FOR_DELIVERY)).toBe("Tue");
    expect(formatDay(FOR_DELIVERY)).toBe("Tue 2026-08-11");
  });

  test("returns empty for junk", () => {
    expect(weekdayOf(undefined)).toBe("");
    expect(weekdayOf("nope")).toBe("");
  });
});

describe("formatDateTime", () => {
  // Rendering uses the timestamp's named wall clock without host-zone conversion.
  test("shows the replacement cutoff in delivery-local time", () => {
    expect(formatDateTime(CUTOFF)).toBe("Mon 2026-08-10 11:45 AM");
  });

  test("shows a floating timestamp's wall clock as written", () => {
    expect(formatDateTime(FOR_DELIVERY)).toBe("Tue 2026-08-11 12:01 PM");
  });

  test("handles midnight and noon without a 0:xx or 12 AM/PM mixup", () => {
    expect(formatDateTime("2026-08-10T00:30:00-07:00")).toBe("Mon 2026-08-10 12:30 AM");
    expect(formatDateTime("2026-08-10T12:00:00-07:00")).toBe("Mon 2026-08-10 12:00 PM");
  });

  test("falls back to the date when there's no time part", () => {
    expect(formatDateTime("2026-08-10")).toBe("Mon 2026-08-10");
    expect(formatDateTime(undefined)).toBe("");
  });
});

describe("formatDate", () => {
  test("keeps the calendar date the API named", () => {
    expect(formatDate(FOR_DELIVERY)).toBe("2026-08-11");
    expect(formatDate(CUTOFF)).toBe("2026-08-10");
    expect(formatDate(undefined)).toBe("");
  });
});

// Deliveries contain one order per venue; ownership is not positional.

const myPiece = {
  id: "p1",
  itemId: 9,
  menuId: 3,
  name: "Nebula Noodles",
  price: 18.99,
};

describe("owned orders and pieces", () => {
  const ME = 501;
  const shared: Delivery = {
    id: 1,
    orders: [
      { id: 1, pieces: [{ ...myPiece, id: "theirs", userId: 999 }] },
      { id: 2, pieces: [{ ...myPiece, id: "mine", userId: ME }] },
      { id: 3, pieces: [{ ...myPiece, id: "unknown" }] },
      { id: 4, pieces: [{ ...myPiece, id: "also-mine", userId: ME }] },
    ],
  };

  test("collects all positively owned orders and pieces", () => {
    expect(ownedOrders(shared, ME).map(({ order }) => order.id)).toEqual([2, 4]);
    expect(ownPieces(shared, ME).map((piece) => piece.id)).toEqual(["mine", "also-mine"]);
    expect(
      ownPieces({ ...shared, orders: shared.orders!.toReversed() }, ME).map((piece) => piece.id),
    ).toEqual(["also-mine", "mine"]);
    expect(ownedOrders({ id: 1 }, ME)).toEqual([]);
    expect(fmtDelivery(shared, undefined, ME)).toContain("+2 other meals");
  });

  test("missing identity never claims another member's meal or rating", () => {
    expect(ownedOrders(shared)).toEqual([]);
    expect(ownPieces(shared)).toEqual([]);
    expect(compactDelivery(shared).meals).toEqual([]);
    expect(deliveryStatus(shared).meal).toEqual([]);
    const output = fmtDelivery(shared);
    expect(output).toContain("nothing selected");
    expect(output).toContain("+4 other meals");
    expect(output).not.toContain(myPiece.name);
  });
});

const ETA_START = "2026-08-11T11:35:00-07:00";

describe("formatInstantLike", () => {
  test("renders an honest-UTC instant in the sibling's offset", () => {
    expect(formatInstantLike("2026-08-11T18:41:44.000Z", ETA_START, "PT")).toBe(
      "Tue 2026-08-11 11:41 AM PT",
    );
    expect(formatInstantLike("2026-08-11T18:41:44.000Z", ETA_START)).toBe(
      "Tue 2026-08-11 11:41 AM",
    );
  });

  test("crosses midnight in both directions", () => {
    expect(formatInstantLike("2026-08-11T02:00:00.000Z", ETA_START)).toBe("Mon 2026-08-10 7:00 PM");
    expect(formatInstantLike("2026-08-11T20:00:00.000Z", "2026-08-11T00:00:00+05:30")).toBe(
      "Wed 2026-08-12 1:30 AM",
    );
  });

  test("accepts a compact offset", () => {
    expect(formatInstantLike("2026-08-11T18:41:44.000Z", "2026-08-11T11:35:00-0700")).toBe(
      "Tue 2026-08-11 11:41 AM",
    );
  });

  test('"" rather than a wrong clock when anything is missing', () => {
    expect(formatInstantLike(undefined, ETA_START)).toBe("");
    expect(formatInstantLike("2026-08-11T18:41:44.000Z", undefined)).toBe("");
    // A floating `Z` is not an offset source.
    expect(formatInstantLike("2026-08-11T18:41:44.000Z", "2026-08-11T12:01:00.000Z")).toBe("");
    // Offset-less values cannot identify an instant.
    expect(formatInstantLike("2026-08-11T11:41:44", ETA_START)).toBe("");
  });
});

const STATUS_USER = 501;
const DELIVERED: Delivery = {
  id: 1234199,
  state: "grace_period",
  simpleState: "delivered",
  forDeliveryAt: FOR_DELIVERY,
  deliveryWindow: ["11:45", "12:15"],
  serviceWindow: { baseTime: "12:00:00", name: "lunch" },
  reportMissingItemCutoff: "2026-08-11T20:00:00.000Z",
  address: { formatted: "350 Rhode Island St, San Francisco, CA", notes: "Gate code #1234" },
  copayAmount: 20,
  orders: [
    { id: 1, menu: { name: "Fixture Diner" } },
    {
      id: 4,
      menu: { name: "Placeholder Kitchen" },
      venue: { displayName: "Placeholder Kitchen" },
      dropoffCompletedAt: "2026-08-11T18:41:44.000Z",
      etaStatus: {
        start: ETA_START,
        end: "2026-08-11T11:50:00-07:00",
        shortTz: "PT",
        status: "delivered",
        trackingUrl: "https://onf.lt/cfa6b0a0c0",
      },
      pieces: [{ ...myPiece, userId: STATUS_USER }],
    },
  ],
};

describe("deliveryStatus", () => {
  test("returns the owned order's raw fulfillment and courier fields", () => {
    const s = deliveryStatus(DELIVERED, STATUS_USER);
    expect(s.fulfillment).toBe("delivered");
    expect(s.orders).toEqual([
      {
        orderId: 4,
        venue: "Placeholder Kitchen",
        fulfillment: "delivered",
        dropoffCompletedAt: "2026-08-11T18:41:44.000Z",
        etaStart: ETA_START,
        etaEnd: "2026-08-11T11:50:00-07:00",
        etaShortTz: "PT",
        trackingUrl: "https://onf.lt/cfa6b0a0c0",
      },
    ]);
    expect(s.deliveryWindow).toEqual(["11:45", "12:15"]);
    expect(s.service).toBe("lunch, base 12:00");
    expect(s.meal[0]?.venue).toBe("Placeholder Kitchen");
  });

  test("a pre-dispatch day degrades to nulls, not throws", () => {
    const s = deliveryStatus(
      {
        id: 7,
        forDeliveryAt: FOR_DELIVERY,
        deliveryWindow: ["11:45", "12:15"],
        orders: [],
      },
      STATUS_USER,
    );
    expect(s.fulfillment).toBeNull();
    expect(s.orders).toEqual([]);
    expect(s.deliveryWindow).toEqual(["11:45", "12:15"]);
    expect(s.meal).toEqual([]);
  });

  test("the club's IANA zone drives the arrival clock", () => {
    const d: Delivery = {
      id: 8,
      forDeliveryAt: FOR_DELIVERY,
      club: { id: 1, market: { timezone: "America/Los_Angeles" } },
      orders: [
        {
          id: 1,
          dropoffCompletedAt: "2026-08-11T18:41:44.000Z",
          pieces: [{ ...myPiece, userId: STATUS_USER }],
        },
      ],
    };
    // No short timezone label is available.
    expect(formatDeliveryStatus(deliveryStatus(d, STATUS_USER))).toContain(
      "Arrived    : Tue 2026-08-11 11:41 AM",
    );
  });

  test("with no zone and no etaStatus it renders nothing rather than guessing", () => {
    const d: Delivery = {
      id: 8,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        {
          id: 1,
          dropoffCompletedAt: "2026-08-11T18:41:44.000Z",
          pieces: [{ ...myPiece, userId: STATUS_USER }],
        },
      ],
    };
    const status = deliveryStatus(d, STATUS_USER);
    expect(status.orders[0]?.dropoffCompletedAt).toBe("2026-08-11T18:41:44.000Z");
    expect(formatDeliveryStatus(status)).not.toContain("Arrived");
  });

  test("keeps every owned order and tracker", () => {
    const d: Delivery = {
      id: 9,
      forDeliveryAt: FOR_DELIVERY,
      deliveryWindow: ["11:45", "12:15"],
      orders: [
        {
          id: 10,
          state: "ready",
          venue: { displayName: "First Cafe" },
          etaStatus: {
            status: "ontime",
            start: ETA_START,
            end: "2026-08-11T11:50:00-07:00",
            shortTz: "PT",
            trackingUrl: "https://track.test/first",
          },
          dropoffCompletedAt: "2026-08-11T18:00:00Z",
          pieces: [{ ...myPiece, id: "first", userId: STATUS_USER }],
        },
        {
          id: 20,
          state: "ready",
          venue: { displayName: "Second Cafe" },
          etaStatus: {
            status: "delayed",
            start: ETA_START,
            end: "2026-08-11T12:05:00-07:00",
            shortTz: "PT",
            trackingUrl: "https://track.test/second",
          },
          pieces: [{ ...myPiece, id: "second", userId: STATUS_USER }],
        },
      ],
    };

    const status = deliveryStatus(d, STATUS_USER);
    expect(status.deliveryWindow).toEqual(["11:45", "12:15"]);
    expect(status.fulfillment).toBe("partially delivered");
    expect(status.delayed).toBe(true);
    expect(
      status.orders.map(({ orderId, trackingUrl }) => ({
        orderId,
        trackingUrl,
      })),
    ).toEqual([
      { orderId: 10, trackingUrl: "https://track.test/first" },
      { orderId: 20, trackingUrl: "https://track.test/second" },
    ]);
    expect(status.meal.map(({ pieceId, orderId }) => ({ pieceId, orderId }))).toEqual([
      { pieceId: "first", orderId: 10 },
      { pieceId: "second", orderId: 20 },
    ]);
    const rendered = formatDeliveryStatus(status);
    expect(rendered).toContain("https://track.test/first");
    expect(rendered).toContain("https://track.test/second");

    const compact = compactDelivery(d, undefined, STATUS_USER);
    expect(compact.fulfillment).toBe("partially delivered");
    expect(compact.delayed).toBe(true);
    expect(compact.trackingUrl).toBe("https://track.test/second");
    expect(fmtDelivery(d, undefined, STATUS_USER)).toContain(
      "⚠ DELAYED — track: https://track.test/second",
    );

    const allDelivered: Delivery = {
      ...d,
      orders: d.orders?.map((order, index) =>
        Object.assign({}, order, {
          dropoffCompletedAt: index === 0 ? "2026-08-11T18:00:00Z" : "2026-08-11T19:00:00Z",
        }),
      ),
    };
    const completed = compactDelivery(allDelivered, undefined, STATUS_USER);
    expect(completed.fulfillment).toBe("delivered");
    expect(completed.delayed).toBe(false);
    expect(fmtDelivery(allDelivered, undefined, STATUS_USER)).toContain(
      "arrived Tue 2026-08-11 12:00 PM PT",
    );
  });

  test.each([
    [
      "all delivered",
      [{ dropoffCompletedAt: "2026-08-11T18:00:00Z" }, { eta: "delivered" }],
      "delivered",
    ],
    [
      "partial",
      [{ dropoffCompletedAt: "2026-08-11T18:00:00Z" }, { eta: "ontime" }],
      "partially delivered",
    ],
    ["delayed", [{ eta: "delayed" }, {}], "delayed"],
    ["one shared non-null status", [{ eta: "ontime" }, {}], "ontime"],
    ["mixed", [{ eta: "ontime" }, { state: "preparing" }], "mixed"],
    ["delivery fallback", [{}, {}], "scheduled"],
  ] as const)("uses the conservative %s aggregate", (_label, inputs, expected) => {
    const d: Delivery = {
      id: 10,
      simpleState: "scheduled",
      orders: inputs.map((input, index) => ({
        id: index + 1,
        state: "state" in input ? input.state : undefined,
        dropoffCompletedAt: "dropoffCompletedAt" in input ? input.dropoffCompletedAt : undefined,
        etaStatus: "eta" in input ? { status: input.eta } : undefined,
        pieces: [{ ...myPiece, id: index + 1, userId: STATUS_USER }],
      })),
    };
    expect(deliveryStatus(d, STATUS_USER).fulfillment).toBe(expected);
  });
});

describe("formatDeliveryStatus", () => {
  test("renders the delivered shape", () => {
    const out = formatDeliveryStatus(deliveryStatus(DELIVERED, STATUS_USER));
    expect(out).toContain("Delivery 1234199 — Tue 2026-08-11 — delivered");
    expect(out).toContain("Nebula Noodles $18.99 — Placeholder Kitchen");
    expect(out).toContain("Arrived    : Tue 2026-08-11 11:41 AM PT");
    expect(out).toContain("Tracking   : https://onf.lt/cfa6b0a0c0");
    expect(out).toContain("Gate code #1234");
  });

  test("the missing-item deadline renders as a clock in the delivery's zone", () => {
    const s = deliveryStatus(DELIVERED, STATUS_USER);
    // 20:00Z is 1 PM Pacific on this date.
    expect(s.reportMissingItemCutoff).toBe("Tue 2026-08-11 1:00 PM PT");
    expect(formatDeliveryStatus(s)).toContain("Report by  : Tue 2026-08-11 1:00 PM PT");
    expect(formatDeliveryStatus(s)).not.toContain("20:00");
  });

  test("optional lines are omitted, not blanked", () => {
    const out = formatDeliveryStatus(
      deliveryStatus({ id: 7, forDeliveryAt: FOR_DELIVERY, orders: [] }, STATUS_USER),
    );
    expect(out).not.toContain("Tracking");
    expect(out).not.toContain("Arrived");
    expect(out).not.toContain("Access");
    expect(out).toContain("— nothing selected");
  });
});

describe("meal groups", () => {
  const ME = 501;

  /** One owned piece in group A1. */
  const grouped: Delivery = {
    id: 1234200,
    forDeliveryAt: FOR_DELIVERY,
    orders: [
      {
        id: 1,
        venue: { displayName: "Stub Street Cafe" },
        pieces: [{ ...myPiece, userId: ME, name: "Comet Curry", group: "A1" }],
      },
    ],
  };

  test("the piece's group comes through — the label, and only the label", () => {
    const s = deliveryStatus(grouped, ME);
    expect(s.meal[0]?.group).toBe("A1");
    expect(formatDeliveryStatus(s)).toContain("Comet Curry $18.99 — Stub Street Cafe — group A1");
  });

  test("each of several meals carries its OWN group, across venues", () => {
    const d: Delivery = {
      id: 3,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        {
          ...grouped.orders![0]!,
          pieces: [
            { ...myPiece, id: "a", userId: ME, name: "Comet Curry", group: "A1" },
            // Group remains per piece within one venue.
            { ...myPiece, id: "b", userId: ME, name: "Meteor Melt", group: "A3" },
          ],
        },
        {
          id: 2,
          venue: { displayName: "Mock Market Kitchen" },
          pieces: [{ ...myPiece, id: "c", userId: ME, name: "Quasar Bowl", group: "A5" }],
        },
      ],
    };
    const s = deliveryStatus(d, ME);
    expect(s.meal.map((m) => [m.name, m.group])).toEqual([
      ["Comet Curry", "A1"],
      ["Meteor Melt", "A3"],
      ["Quasar Bowl", "A5"],
    ]);
    const out = formatDeliveryStatus(s);
    expect(out).toContain("Meteor Melt $18.99 — Stub Street Cafe — group A3");
    expect(out).toContain("Quasar Bowl $18.99 — Mock Market Kitchen — group A5");
  });

  test("an ungrouped future delivery shows no group at all", () => {
    const d: Delivery = {
      id: 4,
      forDeliveryAt: FOR_DELIVERY,
      // The piece exists before grouping.
      orders: [{ id: 1, pieces: [{ ...myPiece, userId: ME, group: null }] }],
    };
    const s = deliveryStatus(d, ME);
    expect(s.meal[0]?.group).toBeNull();
    expect(formatDeliveryStatus(s)).not.toContain("group");
  });

  test("an absent group field is as good as null", () => {
    const d: Delivery = {
      id: 5,
      forDeliveryAt: FOR_DELIVERY,
      orders: [{ id: 1, pieces: [{ ...myPiece, userId: ME }] }],
    };
    expect(deliveryStatus(d, ME).meal[0]?.group).toBeNull();
    expect(formatDeliveryStatus(deliveryStatus(d, ME))).not.toContain("group");
  });

  test("a colleague's group is never reported as mine", () => {
    const d: Delivery = {
      id: 6,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        {
          id: 1,
          pieces: [
            { ...myPiece, id: "theirs", userId: ME + 1, name: "Their Burrito", group: "A7" },
            { ...myPiece, id: "mine", userId: ME, name: "Comet Curry", group: "A1" },
          ],
        },
      ],
    };
    const s = deliveryStatus(d, ME);
    expect(s.meal.map((m) => m.group)).toEqual(["A1"]);
    expect(formatDeliveryStatus(s)).not.toContain("A7");
  });

  test("one shared suffix, so the list and the status view can't drift", () => {
    expect(groupSuffix("A1")).toBe(" — group A1");
    expect(groupSuffix(null)).toBe("");
    expect(groupSuffix(undefined)).toBe("");
    // Both renderers use the shared suffix helper.
    const suffix = groupSuffix("A1");
    expect(fmtDelivery(grouped, undefined, ME)).toContain(`Comet Curry${suffix}`);
    expect(formatDeliveryStatus(deliveryStatus(grouped, ME))).toContain(
      `Stub Street Cafe${suffix}`,
    );
  });

  test("the list carries the group too — it's where to collect lunch", () => {
    expect(fmtDelivery(grouped, undefined, ME)).toContain("Comet Curry — group A1");
    expect(compactDelivery(grouped, undefined, ME).meals[0]?.group).toBe("A1");
  });

  test("the list omits an ungrouped meal's group rather than blanking it", () => {
    const d: Delivery = {
      id: 9,
      forDeliveryAt: FOR_DELIVERY,
      orders: [{ id: 1, pieces: [{ ...myPiece, userId: ME, name: "Comet Curry" }] }],
    };
    expect(fmtDelivery(d, undefined, ME)).toContain("Comet Curry\n");
    expect(fmtDelivery(d, undefined, ME)).not.toContain("group");
    expect(compactDelivery(d, undefined, ME).meals[0]?.group).toBeNull();
  });

  test("two meals in different groups are each labelled in the list", () => {
    const d: Delivery = {
      id: 10,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        {
          id: 1,
          pieces: [
            { ...myPiece, id: "a", userId: ME, name: "Comet Curry", group: "A1" },
            { ...myPiece, id: "b", userId: ME, name: "Meteor Melt", group: "A3" },
          ],
        },
      ],
    };
    expect(fmtDelivery(d, undefined, ME)).toContain(
      "Comet Curry — group A1, Meteor Melt — group A3",
    );
  });

  test("the list never labels a colleague's meal with its group", () => {
    const d: Delivery = {
      id: 11,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        {
          id: 1,
          pieces: [
            { ...myPiece, id: "theirs", userId: ME + 1, name: "Their Burrito", group: "A7" },
            { ...myPiece, id: "mine", userId: ME, name: "Comet Curry", group: "A1" },
          ],
        },
      ],
    };
    const line = fmtDelivery(d, undefined, ME);
    expect(line).toContain("Comet Curry — group A1");
    expect(line).not.toContain("A7");
    expect(line).toContain("+1 other meal");
  });
});

describe("per-piece state badges", () => {
  const ME = 501;
  const deliveryWith = (piece: object): Delivery => ({
    id: 1234200,
    forDeliveryAt: FOR_DELIVERY,
    orders: [
      {
        id: 1,
        venue: { displayName: "Stub Street Cafe" },
        pieces: [{ ...myPiece, userId: ME, name: "Comet Curry", ...piece }],
      },
    ],
  });

  test("an unconfirmed meal says so — it isn't going to be ordered", () => {
    const d = deliveryWith({ isConfirmed: false });
    expect(pieceBadges({ isConfirmed: false })).toBe(" [not confirmed]");
    expect(fmtDelivery(d, undefined, ME)).toContain("Comet Curry [not confirmed]");
    expect(formatDeliveryStatus(deliveryStatus(d, ME))).toContain("not confirmed");
  });

  test("a confirmed meal is not badged — the normal case stays quiet", () => {
    const d = deliveryWith({ isConfirmed: true });
    expect(pieceBadges({ isConfirmed: true })).toBe("");
    expect(fmtDelivery(d, undefined, ME)).toContain("Comet Curry\n");
    expect(fmtDelivery(d, undefined, ME)).not.toContain("confirmed");
  });

  test("null is 'not reported', NOT false — it must never read as unconfirmed", () => {
    expect(pieceBadges({ isConfirmed: null })).toBe("");
    expect(pieceBadges({})).toBe("");
    const d = deliveryWith({});
    expect(fmtDelivery(d, undefined, ME)).not.toContain("not confirmed");
    expect(deliveryStatus(d, ME).meal[0]?.isConfirmed).toBeNull();
  });

  test("a pending cancellation needs BOTH fields to agree", () => {
    expect(pieceBadges({ isRemoval: true, requestStatus: "pending" })).toBe(
      " [cancellation requested]",
    );
    // Both wire fields are required.
    expect(pieceBadges({ isRemoval: true, requestStatus: "confirmed" })).toBe("");
    expect(pieceBadges({ isRemoval: null, requestStatus: "pending" })).toBe("");
    const d = deliveryWith({ isRemoval: true, requestStatus: "pending" });
    expect(fmtDelivery(d, undefined, ME)).toContain("cancellation requested");
    expect(deliveryStatus(d, ME).meal[0]?.cancellationPending).toBe(true);
  });

  test("the view model's folded flag renders the same as the raw pair", () => {
    expect(pieceBadges({ cancellationPending: true })).toBe(" [cancellation requested]");
  });

  test("a swappable meal and a late order are both flagged", () => {
    expect(pieceBadges({ isLateSwappable: true })).toBe(" [still swappable]");
    expect(pieceBadges({ isLateOrder: true })).toBe(" [late order]");
  });

  test("several states stack inside ONE bracket, worst news first", () => {
    // State badges remain distinct from dish segments.
    expect(
      pieceBadges({
        isConfirmed: false,
        isRemoval: true,
        requestStatus: "pending",
        isLateSwappable: true,
        isLateOrder: true,
      }),
    ).toBe(" [not confirmed · cancellation requested · still swappable · late order]");
  });

  test("the bracket survives the list's comma-joined dishes", () => {
    const d: Delivery = {
      id: 12,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        {
          id: 1,
          pieces: [
            {
              ...myPiece,
              id: "a",
              userId: ME,
              name: "Comet Curry",
              group: "A5",
              isRemoval: true,
              requestStatus: "pending",
            },
            {
              ...myPiece,
              id: "b",
              userId: ME,
              name: "Meteor Melt",
              group: "A6",
              isLateOrder: true,
            },
          ],
        },
      ],
    };
    expect(fmtDelivery(d, undefined, ME)).toContain(
      "Comet Curry — group A5 [cancellation requested], Meteor Melt — group A6 [late order]",
    );
  });

  test("the unconfirmed consequence is a footnote, not more badge words", () => {
    const out = formatDeliveryStatus(deliveryStatus(deliveryWith({ isConfirmed: false }), ME));
    expect(out).toContain("[not confirmed]");
    expect(out).toContain("(an unconfirmed meal is not ordered — confirm_delivery to lock it in)");
    // The badge itself stays terse.
    expect(out).not.toContain("[not confirmed — won't be ordered]");
  });

  test("no footnote when every meal is confirmed or unreported", () => {
    for (const piece of [{ isConfirmed: true }, {}]) {
      const out = formatDeliveryStatus(deliveryStatus(deliveryWith(piece), ME));
      expect(out).not.toContain("unconfirmed meal");
    }
  });

  test("group and state coexist on one dish", () => {
    const d = deliveryWith({ group: "A1", isLateSwappable: true });
    expect(fmtDelivery(d, undefined, ME)).toContain("Comet Curry — group A1 [still swappable]");
  });

  test("a colleague's state is never badged onto my line", () => {
    const d: Delivery = {
      id: 5,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        {
          id: 1,
          pieces: [
            { ...myPiece, id: "theirs", userId: ME + 1, name: "Their Burrito", isConfirmed: false },
            { ...myPiece, id: "mine", userId: ME, name: "Comet Curry", isConfirmed: true },
          ],
        },
      ],
    };
    expect(fmtDelivery(d, undefined, ME)).not.toContain("not confirmed");
  });

  test("compactDelivery carries the confirmation state", () => {
    const p = compactDelivery(
      deliveryWith({ isConfirmed: false, isRemoval: true, requestStatus: "pending" }),
      undefined,
      ME,
    ).meals[0];
    expect(p?.isConfirmed).toBe(false);
    expect(p?.cancellationPending).toBe(true);
    expect(p).not.toHaveProperty("isLateSwappable");
  });

  test("compactDelivery exposes an explicit capacity exception for an owned late-swappable meal", () => {
    expect(
      compactDelivery(deliveryWith({ isLateSwappable: true }), undefined, ME).meals[0]
        ?.canSwapAtCapacity,
    ).toBe(true);
    expect(
      compactDelivery(deliveryWith({ isLateSwappable: false }), undefined, ME).meals[0],
    ).not.toHaveProperty("canSwapAtCapacity");
  });
});

describe("a delayed courier is loud", () => {
  const ME = 501;
  const withEta = (status: string, trackingUrl?: string): Delivery => ({
    id: 1234200,
    forDeliveryAt: FOR_DELIVERY,
    orders: [
      {
        id: 1,
        etaStatus: { status, start: ETA_START, end: "2026-08-11T11:50:00-07:00", trackingUrl },
        pieces: [{ ...myPiece, userId: ME }],
      },
    ],
  });

  test("delayed shouts and hands over the tracking link", () => {
    const d = withEta("delayed", "https://onf.lt/abc");
    expect(fmtDelivery(d, undefined, ME)).toContain("⚠ DELAYED — track: https://onf.lt/abc");
    const s = deliveryStatus(d, ME);
    expect(s.delayed).toBe(true);
    expect(formatDeliveryStatus(s)).toContain("⚠ DELAYED");
    expect(compactDelivery(d, undefined, ME).delayed).toBe(true);
  });

  test("delayed without a tracking link still shouts", () => {
    expect(fmtDelivery(withEta("delayed"), undefined, ME)).toContain("⚠ DELAYED");
    expect(fmtDelivery(withEta("delayed"), undefined, ME)).not.toContain("track:");
  });

  test("the other two enum values are left alone", () => {
    for (const status of ["ontime", "delivered"]) {
      const d = withEta(status);
      expect(fmtDelivery(d, undefined, ME)).toContain(status);
      expect(fmtDelivery(d, undefined, ME)).not.toContain("DELAYED");
      expect(deliveryStatus(d, ME).delayed).toBe(false);
      expect(formatDeliveryStatus(deliveryStatus(d, ME))).toContain(status);
    }
  });

  test("food on the table is not still late — both renderers agree", () => {
    const d: Delivery = {
      id: 10,
      forDeliveryAt: FOR_DELIVERY,
      club: { id: 1, market: { timezone: "America/Los_Angeles" } },
      orders: [
        {
          id: 1,
          // Arrival takes precedence over a stale delayed status.
          etaStatus: { status: "delayed", start: ETA_START, shortTz: "PT" },
          dropoffCompletedAt: "2026-08-11T18:41:44.000Z",
          pieces: [{ ...myPiece, userId: ME }],
        },
      ],
    };
    const s = deliveryStatus(d, ME);
    expect(s.delayed).toBe(false);
    expect(formatDeliveryStatus(s)).not.toContain("DELAYED");
    expect(formatDeliveryStatus(s)).toContain("Arrived");
    expect(fmtDelivery(d, undefined, ME)).not.toContain("DELAYED");
    expect(compactDelivery(d, undefined, ME).delayed).toBe(false);
  });

  test("no courier yet is not a delay", () => {
    const d: Delivery = { id: 6, forDeliveryAt: FOR_DELIVERY, orders: [] };
    expect(deliveryStatus(d).delayed).toBe(false);
    expect(formatDeliveryStatus(deliveryStatus(d))).toContain("status unavailable");
  });
});

describe("formatCountdown / the replacement clock", () => {
  const NOW = new Date("2026-08-12T18:00:00Z");
  const ME = 501;

  test("renders hours and minutes, then minutes alone", () => {
    expect(formatCountdown("2026-08-12T20:14:00Z", NOW)).toBe("2h 14m");
    expect(formatCountdown("2026-08-12T18:14:00Z", NOW)).toBe("14m");
    // The explicit offset names the instant 20:30Z.
    expect(formatCountdown("2026-08-12T13:30:00-07:00", NOW)).toBe("2h 30m");
  });

  test("an elapsed or missing cutoff renders nothing rather than a negative", () => {
    expect(formatCountdown("2026-08-12T17:59:00Z", NOW)).toBe("");
    expect(formatCountdown("2026-08-12T18:00:00Z", NOW)).toBe("");
    expect(formatCountdown(undefined, NOW)).toBe("");
    expect(formatCountdown("not a date", NOW)).toBe("");
  });

  test("a replacement in flight tells the member how long they have", () => {
    const d: Delivery = {
      id: 7,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        {
          id: 1,
          replacementCutoffTs: "2026-08-12T20:14:00Z",
          pieces: [{ ...myPiece, userId: ME }],
        },
      ],
    };
    const s = deliveryStatus(d, ME, NOW);
    expect(s.replacementCountdown).toBe("2h 14m");
    expect(formatDeliveryStatus(s)).toContain(
      "Re-pick by : 2h 14m left — the restaurant cancelled",
    );
  });

  test("an offset-less cutoff is refused rather than read as host-local", () => {
    // Offset-less values are rejected to avoid host-dependent countdowns.
    expect(formatCountdown("2026-08-12T20:14:00", NOW)).toBe("");
    expect(formatCountdown("2026-08-12", NOW)).toBe("");
  });

  test("a sub-minute window still reads 1m instead of vanishing", () => {
    expect(formatCountdown("2026-08-12T18:00:30Z", NOW)).toBe("1m");
  });

  test("the countdown scans every venue the member holds, not just the primary order", () => {
    // The cancellation belongs to the second owned venue.
    const d: Delivery = {
      id: 11,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        { id: 1, pieces: [{ ...myPiece, id: "a", userId: ME }] },
        {
          id: 2,
          replacementCutoffTs: "2026-08-12T19:30:00Z",
          pieces: [{ ...myPiece, id: "b", userId: ME }],
        },
      ],
    };
    const s = deliveryStatus(d, ME, NOW);
    expect(s.meal).toHaveLength(2);
    expect(s.replacementCountdown).toBe("1h 30m");
    expect(formatDeliveryStatus(s)).toContain("Re-pick by");
  });

  test("the soonest OPEN window wins, by instant and not by string order", () => {
    const d: Delivery = {
      id: 12,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        // Equivalent offsets must sort by instant rather than source text.
        {
          id: 1,
          replacementCutoffTs: "2026-08-12T13:30:00-07:00",
          pieces: [{ ...myPiece, id: "a", userId: ME }],
        },
        {
          id: 2,
          replacementCutoffTs: "2026-08-12T19:30:00Z",
          pieces: [{ ...myPiece, id: "b", userId: ME }],
        },
      ],
    };
    expect(deliveryStatus(d, ME, NOW).replacementCountdown).toBe("1h 30m");
  });

  test("an elapsed window drops the countdown but still reports the cutoff", () => {
    const d: Delivery = {
      id: 13,
      forDeliveryAt: FOR_DELIVERY,
      orders: [
        {
          id: 1,
          replacementCutoffTs: "2026-08-12T17:00:00Z",
          pieces: [{ ...myPiece, userId: ME }],
        },
      ],
    };
    const s = deliveryStatus(d, ME, NOW);
    expect(s.replacementCountdown).toBeNull();
    expect(formatDeliveryStatus(s)).not.toContain("Re-pick");
  });

  test("no replacement means no countdown or line", () => {
    const s = deliveryStatus(
      { id: 8, forDeliveryAt: FOR_DELIVERY, orders: [{ id: 1, pieces: [{ ...myPiece }] }] },
      undefined,
      NOW,
    );
    expect(s.replacementCountdown).toBeNull();
    expect(formatDeliveryStatus(s)).not.toContain("Re-pick");
  });
});

describe("money reaches the rendered line", () => {
  const ME = 501;
  const withReceipt = (receipt: Delivery["userReceipt"]): Delivery => ({
    id: 1234200,
    forDeliveryAt: FOR_DELIVERY,
    allowanceType: "daily",
    copayAmount: 20,
    userReceipt: receipt,
    orders: [{ id: 1, pieces: [{ ...myPiece, userId: ME }] }],
  });

  test("the list line shows the direct reported due", () => {
    const line = fmtDelivery(withReceipt({ clubCopay: 20, due: 4.5 }), undefined, ME);
    expect(line).toContain("reported due $4.50");
    expect(line).not.toContain("company covers");
    expect(line).not.toContain("you pay");
  });

  test("a reported zero due is preserved", () => {
    const line = fmtDelivery(withReceipt({ clubCopay: 20, due: 0 }), undefined, ME);
    expect(line).toContain("reported due $0.00");
    expect(line).not.toContain("company covers");
    expect(line).not.toContain("you pay");
  });

  test("the status view exposes direct billing values as cents", () => {
    const s = deliveryStatus(withReceipt({ clubCopay: 20, due: 4.5 }), ME);
    expect(s.billing).toEqual({
      reportedDueCents: 450,
      allowanceType: "daily",
      copayAmountCents: 2000,
      weeklyAllowanceCents: null,
      weeklyAllowanceAvailableCents: null,
      memberClubCopayCents: 2000,
    });
    expect(formatDeliveryStatus(s)).toContain("Reported due: $4.50");
    expect(s).not.toHaveProperty("companyLimit");
    expect(s).not.toHaveProperty("writeWindow");
    expect(s).not.toHaveProperty("youPay");
  });

  test("an unknown limit renders no coverage claim rather than $0.00", () => {
    const d: Delivery = { id: 3, forDeliveryAt: FOR_DELIVERY, orders: [] };
    expect(fmtDelivery(d)).not.toContain("company covers");
    expect(compactDelivery(d)).not.toHaveProperty("companyLimit");
  });

  test("ordering notices distinguish a late window, a closed deadline and missing signals", () => {
    const wire = { id: 4, isReadOnly: true, pastLateOrderDeadline: false, canRequestChanges: true };
    expect(fmtDelivery(wire)).toContain("Late orders may still be available");
    const closed = { ...wire, pastLateOrderDeadline: true, canRequestChanges: false };
    expect(fmtDelivery(closed)).toContain("Change requests are closed");
    expect(fmtDelivery(closed)).not.toContain("may still be available");
    expect(compactDelivery({ id: 4 })).not.toHaveProperty("canRequestChanges");
    expect(fmtDelivery({ id: 4 })).not.toContain("closed");
  });
});

describe("a delivery carrying another member's order", () => {
  const ME = 501;
  const THEM = 999;
  /** Another member's tracked order precedes the owned order. */
  const shared: Delivery = {
    id: 9,
    forDeliveryAt: "2026-08-11T12:01:00.000Z",
    copayAmount: 20,
    allowanceType: "daily",
    orders: [
      {
        id: 1,
        menu: { name: "Their Venue" },
        pieces: [{ id: "theirs", itemId: 1, menuId: 1, userId: THEM, name: "Their Burrito" }],
        dropoffCompletedAt: "2026-08-11T18:41:44.000Z",
        etaStatus: { start: "2026-08-11T11:35:00-07:00", status: "delivered", shortTz: "PT" },
      },
      {
        id: 2,
        menu: { name: "My Venue" },
        pieces: [{ id: "mine", itemId: 2, menuId: 2, userId: ME, name: "My Noodles" }],
      },
    ],
  };

  test("get_delivery_status reports MY meal, not the first one ordered", () => {
    const s = deliveryStatus(shared, ME);
    expect(s.meal.map((m) => m.name)).toEqual(["My Noodles"]);
    expect(s.orders.map((order) => order.orderId)).toEqual([2]);
  });

  test("their courier tracking is not reported as mine", () => {
    const s = deliveryStatus(shared, ME);
    expect(s.orders[0]?.dropoffCompletedAt).toBeNull();
    expect(s.orders[0]?.trackingUrl).toBeNull();
    expect(s.fulfillment).toBeNull();
    // Attribution requires positive ownership.
    expect(deliveryStatus(shared).orders).toEqual([]);
  });

  test("an unattributable delivery does not expose another member's meal", () => {
    const out = formatDeliveryStatus(deliveryStatus(shared));
    expect(out).toContain("Your meal  : — nothing selected");
    expect(out).not.toContain("Their Burrito");
  });

  test("the list shows only my pick, and counts the rest", () => {
    const line = fmtDelivery(shared, undefined, ME);
    expect(line).toContain("My Noodles");
    expect(line).not.toContain("Their Burrito");
    expect(line).toContain("+1 other meal");
  });

  test("someone else ordering does not make the day look ordered for me", () => {
    const theirsOnly: Delivery = { id: 9, orders: [shared.orders![0]!] };
    expect(compactDelivery(theirsOnly, undefined, ME).needsOrder).toBe(true);
    expect(compactDelivery(theirsOnly, undefined, ME).meals).toEqual([]);
  });
});

describe("two deliveries on one date", () => {
  const base: Delivery = { id: 1, forDeliveryAt: "2026-08-11T12:01:00.000Z", orders: [] };
  const lunch: Delivery = {
    ...base,
    id: 100,
    serviceWindow: { name: "lunch" },
    club: { id: 1, name: "HQ" },
  };
  const dinner: Delivery = {
    ...base,
    id: 101,
    serviceWindow: { name: "afternoon" },
    club: { id: 1, name: "HQ" },
  };

  test("the service window distinguishes them, with 'afternoon' shown as dinner", () => {
    expect(fmtDelivery(lunch)).toContain("lunch");
    expect(fmtDelivery(dinner)).toContain("dinner");
    expect(fmtDelivery(dinner)).not.toContain("afternoon");
  });

  test("the club name is rendered, so two clubs on one day are tellable apart", () => {
    expect(fmtDelivery(lunch)).toContain("HQ");
    expect(compactDelivery(dinner).service).toBe("dinner");
    expect(compactDelivery(lunch).club).toBe("HQ");
  });
});

/** Forkable week-buckets myDeliveries when `to` is omitted. */
describe("delivery lookups always query a range", () => {
  test("both bounds are always present — the omission that caused the bug", () => {
    for (const r of [deliveryRange(), deliveryRange("2026-08-14")]) {
      expect(r.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  test("the default window reaches past the end of the current week, whatever day it is", () => {
    const r = deliveryRange();
    // The default horizon crosses a week boundary from every weekday.
    expect(r.to).toBe(addDaysLocal(r.from, 21));
    expect(r.to > r.from).toBe(true);
  });

  test("addDaysLocal is pure calendar arithmetic, across a month boundary", () => {
    expect(addDaysLocal("2026-08-14", 21)).toBe("2026-09-04");
    expect(addDaysLocal("2026-08-14", -14)).toBe("2026-07-31");
    expect(addDaysLocal("2026-08-14", 0)).toBe("2026-08-14");
  });

  test("a leap day and a year boundary survive the round trip", () => {
    expect(addDaysLocal("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDaysLocal("2026-12-31", 1)).toBe("2027-01-01");
  });

  test("a `from` beyond the horizon still yields a forwards range, not a backwards one", () => {
    // A far-future start must not produce a backwards range.
    const r = deliveryRange("2099-12-01");
    expect(r.to > r.from).toBe(true);
    expect(r.to).toBe("2099-12-22");
  });

  test("a backdated `from` keeps the horizon at today+21 rather than 21 days after `from`", () => {
    // Backdated lookups retain the forward horizon.
    const r = deliveryRange(addDaysLocal(deliveryRange().from, -14));
    expect(r.to).toBe(deliveryRange().to);
  });

  test("an explicit `to` wins outright, so a window can END in the past", () => {
    // An explicit end bounds historical queries.
    expect(deliveryRange("2026-08-03", "2026-08-07")).toEqual({
      from: "2026-08-03",
      to: "2026-08-07",
    });
  });

  test("an explicit `to` is never widened to the horizon, even when it is close in", () => {
    const r = deliveryRange(undefined, "2026-08-14");
    expect(r.to).toBe("2026-08-14");
    expect(r.from).toBe(deliveryRange().from);
  });

  test("a past `to` with no `from` resolves to a backwards window, which the tool refuses", () => {
    // Defaults are applied before checking range direction.
    const r = deliveryRange(undefined, "2020-01-01");
    expect(r.to < r.from).toBe(true);
  });

  test("isCalendarDate rejects what Date would silently roll over or reinterpret", () => {
    for (const good of ["2026-08-03", "2028-02-29", "2026-12-31"])
      expect(isCalendarDate(good)).toBe(true);
    // Date would otherwise normalize 2026-02-30 into March.
    for (const bad of ["2026-02-30", "2026-13-45", "2026-8-3", "20260803", " 2026-08-03", "", "x"])
      expect(isCalendarDate(bad)).toBe(false);
  });
});
