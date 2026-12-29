import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer, CallToolResult } from "@modelcontextprotocol/server";
import { patchSession } from "@/server/auth/session.ts";
import { ForkableClient } from "@/server/net/client.ts";
import { type Delivery, type Menu } from "@/server/order/types.ts";
import { registerAllTools } from "@/server/tools/index.ts";
import { createWriteGate } from "@/server/write-gate.ts";

type ToolHandler = (args: Record<string, unknown>) => Promise<CallToolResult>;

const USER_ID = 42;
const MENU_ID = 10;
const ITEM_ID = 20;

function menu(price: number | null = 12.5): Menu {
  return {
    id: MENU_ID,
    name: "Test Kitchen",
    sections: [
      {
        items: [
          {
            id: ITEM_ID,
            menuId: MENU_ID,
            name: "Test Bowl",
            price: price ?? undefined,
            modifiers: [],
          },
        ],
      },
    ],
  };
}

function delivery(
  id: number,
  pieces: NonNullable<Delivery["orders"]>[number]["pieces"] = [],
): Delivery {
  return {
    id,
    availableMenuIds: [MENU_ID],
    orders: [{ id: id * 100, pieces }],
  };
}

function structured(result: CallToolResult): Record<string, unknown> {
  return (result.structuredContent ?? {}) as Record<string, unknown>;
}

describe("write tool planning", () => {
  let home: string;
  let deliveries: Delivery[];
  let menus: Menu[];
  let menuReads: number;
  let clubMenus: Map<number, Menu[]>;
  let dietChecks: number;
  let dietResponse: string[] | null | Error;
  let handlers: Map<string, ToolHandler>;
  let mutations: {
    name: string;
    selection: string;
    input: Record<string, unknown>;
  }[];
  let originalGql: typeof ForkableClient.prototype.gql;
  let originalMutate: typeof ForkableClient.prototype.mutate;
  let originalQuery: typeof ForkableClient.prototype.query;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), "forkable-tools-write-"));
    process.env.FORKABLE_MCP_HOME = home;
    delete process.env.FORKABLE_MAX_TOTAL;
    await patchSession({ cookie: "_easyorder_session=test", csrf: "test-csrf" });

    deliveries = [delivery(1)];
    menus = [menu()];
    menuReads = 0;
    clubMenus = new Map();
    dietChecks = 0;
    dietResponse = [];
    mutations = [];

    originalGql = ForkableClient.prototype.gql;
    originalMutate = ForkableClient.prototype.mutate;
    originalQuery = ForkableClient.prototype.query;
    ForkableClient.prototype.gql = (async () => ({
      myDeliveries: deliveries,
      me: { id: USER_ID },
    })) as typeof ForkableClient.prototype.gql;
    ForkableClient.prototype.query = (async (root: string, args?: { clubId?: number }) => {
      if (root === "me") return { id: USER_ID };
      if (root === "menus") {
        menuReads++;
        return args?.clubId == null ? menus : (clubMenus.get(args.clubId) ?? menus);
      }
      if (root === "mealRestrictions") {
        dietChecks++;
        if (dietResponse instanceof Error) throw dietResponse;
        return { conflicts: dietResponse };
      }
      throw new Error(`unexpected query: ${root}`);
    }) as typeof ForkableClient.prototype.query;
    ForkableClient.prototype.mutate = (async (
      name: string,
      selection: string,
      input: Record<string, unknown>,
    ) => {
      mutations.push({ name, selection, input });
      return { ok: true };
    }) as typeof ForkableClient.prototype.mutate;

    handlers = new Map();
    const server = {
      server: { registerCapabilities() {} },
      registerResource() {},
      registerTool(name: string, _definition: unknown, handler: ToolHandler) {
        handlers.set(name, handler);
      },
    } as unknown as McpServer;
    let token = 0;
    registerAllTools(
      server,
      createWriteGate({ randomToken: () => `test-token-${++token}`, now: () => 1_000 }),
    );
  });

  afterEach(() => {
    ForkableClient.prototype.gql = originalGql;
    ForkableClient.prototype.mutate = originalMutate;
    ForkableClient.prototype.query = originalQuery;
    delete process.env.FORKABLE_MCP_HOME;
    delete process.env.FORKABLE_MAX_TOTAL;
    rmSync(home, { recursive: true, force: true });
  });

  test("requires an exact menu and item pair", async () => {
    menus.push({
      id: MENU_ID + 1,
      sections: [
        {
          items: [{ id: ITEM_ID, menuId: MENU_ID + 1, name: "Other Bowl", modifiers: [] }],
        },
      ],
    });
    const exact = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
    });
    expect(structured(exact).mode).toBe("preview");
    expect(structured(exact)).not.toHaveProperty("variables");
    await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
      mode: "set",
      modifiers: [],
      instructions: "",
      autoConfirm: false,
      confirmToken: structured(exact).confirmToken,
    });
    expect(mutations[0]?.input.menuId).toBe(MENU_ID);

    const result = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID + 2,
      itemId: ITEM_ID,
    });
    expect(result.isError).toBe(true);
    expect(structured(result).confirmToken).toBeUndefined();
    expect(result.content[0]?.type === "text" ? result.content[0].text : "").toContain(
      `Item ${ITEM_ID} was not found on menu ${MENU_ID + 2}`,
    );
  });

  test("does not turn a missing actor identity into an empty meal", async () => {
    ForkableClient.prototype.gql = (async () => ({
      myDeliveries: [delivery(1)],
    })) as typeof ForkableClient.prototype.gql;
    const result = await handlers.get("list_deliveries")!({});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.type === "text" ? result.content[0].text : "").toContain(
      "Forkable did not report your user id",
    );
  });

  test("uses a positively owned source piece without sending sourcePieceId", async () => {
    deliveries = [
      delivery(1, [{ id: "mine", itemId: 1, menuId: MENU_ID, userId: USER_ID, name: "Old Bowl" }]),
    ];
    const result = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
      sourcePieceId: "mine",
      instructions: "no onions",
    });
    expect(structured(result).mode).toBe("preview");
    expect(structured(result).summary).toContain("Replace Old Bowl with Test Bowl");
    expect(structured(result).summary).toContain('instructions: "no onions"');
    await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
      sourcePieceId: "mine",
      modifiers: [],
      instructions: "no onions",
      autoConfirm: false,
      confirmToken: structured(result).confirmToken,
    });
    expect(mutations[0]?.input.oldPieceId).toBe("mine");
    expect(mutations[0]?.input).not.toHaveProperty("sourcePieceId");

    deliveries = [delivery(1, [{ id: "theirs", itemId: 1, menuId: MENU_ID, userId: USER_ID + 1 }])];
    const foreign = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
      sourcePieceId: "theirs",
    });
    expect(foreign.isError).toBe(true);
    expect(structured(foreign).confirmToken).toBeUndefined();

    deliveries = [
      delivery(1, [
        { id: "first", itemId: 1, menuId: MENU_ID, userId: USER_ID },
        { id: "second", itemId: 2, menuId: MENU_ID, userId: USER_ID },
      ]),
    ];
    const ambiguous = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
    });
    expect(ambiguous.isError).toBe(true);
    expect(structured(ambiguous).confirmToken).toBeUndefined();
  });

  test("adds without replacing when explicitly requested", async () => {
    menus[0]!.sections[0]!.items[0]!.name = "Test Bowl ";
    const verifyAdd = async (target: Delivery, additional = true) => {
      deliveries = [target];
      const preview = await handlers.get("set_meal")!({
        deliveryId: 1,
        menuId: MENU_ID,
        itemId: ITEM_ID,
        mode: "add",
        autoConfirm: true,
      });
      expect(structured(preview).mode).toBe("preview");
      expect(structured(preview).warnings).toEqual(
        additional ? [expect.objectContaining({ code: "additional_meal" })] : [],
      );
      expect(structured(preview).summary).toContain(
        "Add Test Bowl without replacing any existing meal",
      );

      const confirmed = await handlers.get("set_meal")!({
        deliveryId: 1,
        menuId: MENU_ID,
        itemId: ITEM_ID,
        mode: "add",
        modifiers: [],
        instructions: "",
        autoConfirm: true,
        confirmToken: structured(preview).confirmToken,
      });
      expect(structured(confirmed).mode).toBe("executed");
    };

    await verifyAdd(delivery(1), false);
    await verifyAdd(
      delivery(1, [{ id: "other", itemId: 1, menuId: MENU_ID, userId: USER_ID + 1 }]),
      false,
    );
    await verifyAdd(
      delivery(1, [{ id: "only", itemId: 1, menuId: MENU_ID, userId: USER_ID, name: "Only Bowl" }]),
    );
    await verifyAdd({
      id: 1,
      availableMenuIds: [MENU_ID],
      orders: [
        {
          id: 100,
          pieces: [{ id: "first", itemId: 1, menuId: MENU_ID, userId: USER_ID }],
        },
        {
          id: 101,
          pieces: [{ id: "second", itemId: 2, menuId: MENU_ID, userId: USER_ID }],
        },
      ],
    });

    expect(mutations).toHaveLength(4);
    for (const mutation of mutations) {
      expect(mutation).toEqual({
        name: "addPiece",
        selection: "errors errorDetails warningDetails",
        input: {
          deliveryId: 1,
          menuId: MENU_ID,
          itemId: ITEM_ID,
          instructions: "",
          selectionsHash: {},
          myMeals: true,
          replacedPieceId: null,
          userId: USER_ID,
          confirm: true,
        },
      });
      expect(mutation.input).not.toHaveProperty("oldPieceId");
      expect(mutation.input).not.toHaveProperty("sourcePieceId");
    }
    expect(dietChecks).toBe(4);
  });

  test("binds additional-meal intent to confirmation", async () => {
    const preview = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
    });
    const changed = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
      mode: "add",
      modifiers: [],
      instructions: "",
      autoConfirm: false,
      confirmToken: structured(preview).confirmToken,
    });

    expect(changed.isError).toBe(true);
    expect(structured(changed).mode).toBe("preview");
    expect(structured(changed).confirmationError).toEqual(
      expect.objectContaining({ reason: "args_changed" }),
    );
    expect(mutations).toEqual([]);
  });

  test("does not accept a replacement source in add mode", async () => {
    deliveries = [delivery(1, [{ id: "mine", itemId: 1, menuId: MENU_ID, userId: USER_ID }])];
    const result = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
      mode: "add",
      sourcePieceId: "mine",
    });

    expect(result.isError).toBe(true);
    expect(structured(result).confirmToken).toBeUndefined();
    expect(result.content[0]?.type === "text" ? result.content[0].text : "").toContain(
      "sourcePieceId cannot be used when mode is add",
    );
    expect(dietChecks).toBe(0);
    expect(mutations).toEqual([]);
  });

  test("live advisory and preview check the same customized meal including hidden defaults", async () => {
    menus[0]!.sections[0]!.items[0]!.modifiers = [
      {
        id: 1,
        required: true,
        max: 1,
        options: [
          { id: 2, name: "Tofu" },
          { id: 3, name: "Rice" },
        ],
      },
      { id: 4, hidden: true, required: true, options: [{ id: 5, name: "Side" }] },
    ];
    const seen: unknown[] = [];
    const query = ForkableClient.prototype.query;
    ForkableClient.prototype.query = async function (this: ForkableClient, root, args, selection) {
      if (root === "mealRestrictions") seen.push(args);
      return query.call(this, root, args, selection);
    } as typeof ForkableClient.prototype.query;
    const args = {
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
      modifiers: [{ modifier: 1, options: [2] }],
    };
    dietResponse = ["soy"];
    const read = handlers.get("get_meal_restrictions")!;
    expect(structured(await read(args))).toEqual({ conflicts: ["soy"] });
    expect(seen).toEqual([
      {
        userId: USER_ID,
        menuId: MENU_ID,
        itemId: ITEM_ID,
        customization: JSON.stringify({ "1": [2], "4": [5] }),
      },
    ]);
    const preview = await handlers.get("set_meal")!(args);
    expect(seen).toEqual([seen[0], seen[0]]);
    expect(structured(preview).warnings).toMatchObject([{ code: "diet_conflict" }]);
    dietResponse = null;
    expect(structured(await read(args))).toEqual({ conflicts: [] });
    dietResponse = new Error("offline");
    expect(structured(await read(args))).toEqual({ conflicts: null });
    const invalid = await read({ ...args, modifiers: [{ modifier: 1, options: [] }] });
    expect(invalid.isError).toBe(true);
    expect(seen).toHaveLength(4);
    expect(mutations).toEqual([]);
  });

  test("includes hidden defaults in the authoritative preview price", async () => {
    menus[0]!.sections[0]!.items[0]!.modifiers = [
      { id: 1, hidden: true, required: true, max: 1, options: [{ id: 2, name: "Side", price: 2 }] },
    ];
    const result = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
    });
    expect(structured(result).totalCents).toBe(1450);
    expect(mutations).toEqual([]);
  });

  test("refuses to combine different club prices into one batch", async () => {
    deliveries = [
      { ...delivery(1), club: { id: 1 } },
      { ...delivery(2), club: { id: 2 } },
    ];
    clubMenus.set(1, [menu(10)]);
    clubMenus.set(2, [menu(15)]);
    const result = await handlers.get("set_meal_all")!({
      deliveryIds: [1, 2],
      menuId: MENU_ID,
      itemId: ITEM_ID,
    });
    expect(result.isError).toBe(true);
    expect(menuReads).toBe(2);
    expect(structured(result).confirmToken).toBeUndefined();
  });

  test("mixed notes support warns and a missing club price only blocks with a ceiling", async () => {
    deliveries = [1, 2].map((id) => Object.assign(delivery(id), { club: { id } }));
    const setAll = handlers.get("set_meal_all")!;
    const batch = () =>
      setAll({
        deliveryIds: [1, 2],
        menuId: MENU_ID,
        itemId: ITEM_ID,
        instructions: "no sauce",
      });
    clubMenus.set(2, [{ ...menu(), disableSpecialInstructions: true }]);
    expect(structured(await batch())).toMatchObject({
      mode: "preview",
      totalCents: 1250,
      warnings: [{ code: "instructions_not_supported" }],
    });
    clubMenus.set(2, [menu(null)]);
    expect(structured(await batch())).toMatchObject({ mode: "preview", totalCents: null });
    process.env.FORKABLE_MAX_TOTAL = "20";
    expect(structured(await batch())).toMatchObject({
      mode: "blocked",
      blockers: [{ code: "price_unknown_for_ceiling" }],
    });
  });

  test("checks hidden defaults by club even at the same total", async () => {
    deliveries = [
      { ...delivery(1), club: { id: 1 } },
      { ...delivery(2), club: { id: 2 } },
    ];
    const target = { deliveryIds: [1, 2], menuId: MENU_ID, itemId: ITEM_ID };
    const first = await handlers.get("set_meal_all")!(target);
    expect(structured(first)).toMatchObject({ mode: "preview", totalCents: 1250 });
    expect(menuReads).toBe(2);
    expect(dietChecks).toBe(1);

    const secondMenu = menu();
    secondMenu.sections[0]!.items[0]!.modifiers = [
      { id: 1, hidden: true, required: true, options: [{ id: 2, name: "Side" }] },
    ];
    clubMenus.set(2, [secondMenu]);
    const second = await handlers.get("set_meal_all")!(target);
    expect(second.isError).toBe(true);
    expect(structured(second).confirmToken).toBeUndefined();
    expect(dietChecks).toBe(1);
  });

  test("deduplicates a batch and runs Forkable's diet check once", async () => {
    deliveries = [delivery(1), delivery(2)];
    const result = await handlers.get("set_meal_all")!({
      deliveryIds: [1, 1, 2],
      menuId: MENU_ID,
      itemId: ITEM_ID,
      instructions: "sauce on the side",
    });
    expect(structured(result).mode).toBe("preview");
    expect(structured(result).summary).toContain('instructions: "sauce on the side"');
    expect(dietChecks).toBe(1);
    expect(menuReads).toBe(1);
    const confirmed = await handlers.get("set_meal_all")!({
      deliveryIds: [1, 2],
      menuId: MENU_ID,
      itemId: ITEM_ID,
      modifiers: [],
      instructions: "sauce on the side",
      confirmToken: structured(result).confirmToken,
    });
    expect(structured(confirmed).mode).toBe("executed");
    expect(mutations).toEqual([
      expect.objectContaining({
        name: "replaceAllPieces",
        selection: "errors",
        input: expect.objectContaining({
          deliveryIds: [1, 2],
          newPiece: expect.objectContaining({
            deliveryId: 1,
            menuId: MENU_ID,
            itemId: ITEM_ID,
          }),
        }),
      }),
    ]);
    expect(dietChecks).toBe(1);

    deliveries = [
      delivery(1, [
        { id: "first", itemId: 1, menuId: MENU_ID, userId: USER_ID },
        { id: "second", itemId: 2, menuId: MENU_ID, userId: USER_ID },
      ]),
    ];
    const ambiguous = await handlers.get("set_meal_all")!({
      deliveryIds: [1],
      menuId: MENU_ID,
      itemId: ITEM_ID,
    });
    expect(ambiguous.isError).toBe(true);
    expect(structured(ambiguous).confirmToken).toBeUndefined();
    expect(dietChecks).toBe(1);
  });

  test("surfaces dietary conflicts and an unavailable check without blocking", async () => {
    dietResponse = ["shellfish"];
    const conflict = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
    });
    expect(structured(conflict).mode).toBe("preview");
    expect(structured(conflict).warnings).toEqual([
      expect.objectContaining({ code: "diet_conflict" }),
    ]);
    expect(dietChecks).toBe(1);
    const confirmed = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
      modifiers: [],
      instructions: "",
      autoConfirm: false,
      confirmToken: structured(conflict).confirmToken,
    });
    expect(structured(confirmed).mode).toBe("executed");
    expect(dietChecks).toBe(1);

    dietResponse = new Error("diet service unavailable");
    const unavailable = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
    });
    expect(structured(unavailable).mode).toBe("preview");
    expect(structured(unavailable).warnings).toEqual([
      expect.objectContaining({ code: "diet_check_unavailable" }),
    ]);
    expect(dietChecks).toBe(2);
  });

  test("remove requires positive ownership", async () => {
    deliveries = [delivery(1, [{ id: "theirs", itemId: 1, menuId: MENU_ID, userId: USER_ID + 1 }])];
    const result = await handlers.get("remove_meal")!({ deliveryId: 1, pieceId: "theirs" });
    expect(result.isError).toBe(true);
    expect(structured(result).confirmToken).toBeUndefined();
  });

  test("remove refuses duplicate piece IDs across orders", async () => {
    const piece = { id: 7, itemId: 1, menuId: MENU_ID, userId: USER_ID };
    deliveries = [
      {
        id: 1,
        orders: [
          { id: 100, pieces: [piece] },
          { id: 101, pieces: [{ ...piece, id: "7" }] },
        ],
      },
    ];
    const result = await handlers.get("remove_meal")!({ deliveryId: 1, pieceId: "7" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.type === "text" ? result.content[0].text : "").toBe(
      "Error: Piece 7 was not found uniquely on delivery 1.",
    );
    expect(structured(result).confirmToken).toBeUndefined();
    expect(mutations).toEqual([]);
  });

  test("blocks unknown prices only when a preview ceiling is configured", async () => {
    menus = [menu(null)];
    const withoutCeiling = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
    });
    expect(structured(withoutCeiling).totalCents).toBeNull();
    expect(structured(withoutCeiling).mode).toBe("preview");
    expect(structured(withoutCeiling)).not.toHaveProperty("details");
    expect(
      withoutCeiling.content[0]?.type === "text" ? withoutCeiling.content[0].text : "",
    ).toContain("price unavailable");

    process.env.FORKABLE_MAX_TOTAL = "20";
    const withCeiling = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
      mode: "add",
    });
    expect(structured(withCeiling).mode).toBe("blocked");
    expect(structured(withCeiling).blockers).toEqual([
      expect.objectContaining({ code: "price_unknown_for_ceiling" }),
    ]);
  });

  test("honors an explicit zero-dollar preview ceiling", async () => {
    process.env.FORKABLE_MAX_TOTAL = "0";
    const result = await handlers.get("set_meal")!({
      deliveryId: 1,
      menuId: MENU_ID,
      itemId: ITEM_ID,
    });
    expect(structured(result).mode).toBe("blocked");
    expect(structured(result).blockers).toEqual([
      expect.objectContaining({ code: "over_total_ceiling" }),
    ]);
  });

  test("does not render an unknown menu price as zero", async () => {
    menus = [menu(null)];
    const result = await handlers.get("get_menus")!({ deliveryId: 1 });
    const output = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(output).toContain("price unavailable");
    expect(output).not.toContain("$0.00");
  });
});
