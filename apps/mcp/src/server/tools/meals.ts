import {
  mealRestrictionsInputSchema,
  setMealInputSchema,
  type SetMealInput,
  removeMealInputSchema,
} from "@forkable-mcp/shared/contracts/inputs.ts";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { type McpServer } from "@modelcontextprotocol/server";
import type { ForkableClient } from "@/server/net/client.ts";
import { hashWriteArgs, type WriteGate, type WritePlan } from "@/server/write-gate.ts";
import { buildSelectionsHash, resolveItemModifiers } from "@/server/order/selections.ts";
import { evaluateGuards, ownPieces } from "@/server/order/guards.ts";
import { formatMoney, formatDay } from "@/server/order/format.ts";
import { type Delivery, type MenuItem } from "@/server/order/types.ts";
import { withReauth } from "@forkable-mcp/shared/contracts/errors.ts";
import { mealRestrictionsSchema } from "@forkable-mcp/shared/contracts/meals.ts";
import { appResult, errResult } from "../results.ts";
import { mealConflicts } from "../order/diets.ts";
import { guardRead, guard, gateCtx, WRITE_NOTE, APP_TOOL_META } from "@/server/tools/shared.ts";
import {
  loadDeliveries,
  findDelivery,
  loadMenusByIds,
  loadMenuDelivery,
} from "@/server/order/data.ts";
import { resolveExactItem } from "@/server/order/menu.ts";
import { resolveOwnedSource } from "@/server/order/ownership.ts";

/** Add/replace refusal details. Requesting these fields from `removePiece` causes a server 503. */
const PIECE_WRITE_SEL = "errors errorDetails warningDetails";

/** Hard spend ceiling in cents, or undefined when the environment value is unset or invalid. */
function maxTotalCeilingCents(): number | undefined {
  const raw = process.env.FORKABLE_MAX_TOTAL;
  if (raw == null || raw.trim() === "") return undefined;
  const n = Number(raw);
  const cents = Math.round(n * 100);
  return Number.isSafeInteger(cents) && cents >= 0 ? cents : undefined;
}

function itemTotalCents(item: MenuItem, extra: number): number | undefined {
  if (typeof item.price !== "number" || !Number.isFinite(item.price)) return undefined;
  const cents = Math.round((item.price + extra) * 100);
  return Number.isSafeInteger(cents) && cents >= 0 ? cents : undefined;
}

type MealChoice = Pick<SetMealInput, "menuId" | "itemId" | "modifiers" | "instructions">;

async function configureMeal(client: ForkableClient, delivery: Delivery, choice: MealChoice) {
  const { menuId, itemId, modifiers, instructions } = choice;
  const { item, menu } = resolveExactItem(
    await loadMenusByIds(client, delivery, [menuId]),
    menuId,
    itemId,
    delivery.id,
  );
  const built = buildSelectionsHash({
    menu,
    item,
    // Hidden required modifiers still need wire defaults.
    modifiers: resolveItemModifiers(item, { includeHidden: true }),
    choices: modifiers,
  });
  const extras = built.summary.map((s) => s.options.join("/")).join(", ");
  return {
    meal: item.name.trim() + (extras ? ` (${extras})` : ""),
    totalCents: itemTotalCents(item, built.extra),
    selectionsHash: built.selectionsHash,
    violations: built.violations,
    notesDropped: Boolean(instructions && menu.disableSpecialInstructions),
  };
}

async function planMeal(
  client: ForkableClient,
  userId: number,
  targets: Delivery[],
  choice: MealChoice,
) {
  // menus(ids, clubId) has no delivery-specific arguments. replaceAllPieces sends one
  // newPiece, so the requested configuration must resolve the same way in every club.
  const clubs = new Map(targets.map((d) => [d.club?.id, d]));
  const configs = await Promise.all(
    [...clubs.values()].map((d) => configureMeal(client, d, choice)),
  );
  const { menuId, itemId, instructions = "" } = choice;
  const { meal, selectionsHash } = configs[0]!;
  const prices = new Set(configs.map((c) => c.totalCents));
  const totalCents = prices.size === 1 ? configs[0]!.totalCents : undefined;
  const guards = evaluateGuards({
    violations: configs.flatMap((c) => c.violations),
    totalCents,
    maxTotalCents: maxTotalCeilingCents(),
  });
  const piece = { deliveryId: targets[0]!.id, menuId, itemId, instructions, selectionsHash };
  const plan = { piece, meal, totalCents: totalCents ?? null, guards };
  if (guards.length) return plan;
  prices.delete(undefined);
  if (
    prices.size > 1 ||
    configs.some((c) => !isDeepStrictEqual(c.selectionsHash, selectionsHash) || c.meal !== meal)
  )
    throw new Error(
      "This meal has different options or prices across clubs. Set each delivery individually.",
    );

  for (const d of targets) {
    if (d.availableMenuIds && !d.availableMenuIds.includes(menuId))
      guards.push({
        code: "menu_not_available",
        level: "warn",
        message: `Menu ${menuId} isn't listed as available for delivery ${d.id}; Forkable may reject it.`,
      });
  }
  const conflicts = await mealConflicts(client, userId, menuId, itemId, selectionsHash);
  if (conflicts) {
    for (const conflict of conflicts)
      guards.push({
        code: "diet_conflict",
        level: "warn",
        message: `Conflicts with your dietary preferences: ${conflict}.`,
      });
  } else {
    guards.push({
      code: "diet_check_unavailable",
      level: "warn",
      message: "Couldn't check this against your dietary preferences — proceeding unchecked.",
    });
  }
  if (configs.some((c) => c.notesDropped))
    guards.push({
      code: "instructions_not_supported",
      level: "warn",
      message: "Venues that don't accept special instructions will ignore these notes.",
    });
  return plan;
}

function instructionsSummary(instructions?: string): string {
  return instructions?.trim() ? `; instructions: ${JSON.stringify(instructions)}` : "";
}

export function registerMealRestrictionsTool(server: McpServer) {
  server.registerTool(
    "get_meal_restrictions",
    {
      title: "Check meal preferences",
      description:
        "Check a customized meal against your saved Forkable preferences. Null means unchecked.",
      _meta: APP_TOOL_META,
      annotations: { readOnlyHint: true, openWorldHint: true },
      inputSchema: mealRestrictionsInputSchema,
      outputSchema: withReauth(mealRestrictionsSchema),
    },
    async (args) =>
      guardRead(async (client) => {
        const { delivery, userId } = await loadMenuDelivery(client, args.deliveryId);
        if (!delivery?.availableMenuIds?.includes(args.menuId))
          return errResult("Meal is not on this delivery.");
        const { selectionsHash, violations } = await configureMeal(client, delivery, args);
        if (violations.length)
          return errResult("Complete the meal options before checking preferences.");
        const conflicts = await mealConflicts(
          client,
          userId,
          args.menuId,
          args.itemId,
          selectionsHash,
        );
        return appResult(
          mealRestrictionsSchema,
          conflicts?.join(", ") ||
            (conflicts ? "No conflicts reported." : "Preferences unchecked."),
          { conflicts },
        );
      }),
  );
}

export function registerSetMealTool(server: McpServer, writeGate: WriteGate): void {
  server.registerTool(
    "set_meal",
    {
      _meta: APP_TOOL_META,
      title: "Set the meal for a delivery",
      description:
        "Preview or submit an exact meal the user has already chosen; this does not open a choice form. " +
        "If food selection or customizations are missing, " +
        "use prepare_meal. Call this directly when the desired options or defaults are already known. " +
        "By default this adds if empty or replaces an " +
        "owned meal. Pass mode=add to add without replacing. If you own several meals and are " +
        "replacing one, pass sourcePieceId to choose it. " +
        WRITE_NOTE,
      inputSchema: setMealInputSchema,
      annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (a) =>
      guard(async (client, session) => {
        const plan = async (): Promise<WritePlan> => {
          const mode = a.mode ?? "set";
          if (mode === "add" && a.sourcePieceId !== undefined) {
            throw new Error("sourcePieceId cannot be used when mode is add.");
          }
          const { deliveries, userId } = await loadDeliveries(client);
          const d = findDelivery(deliveries, a.deliveryId);
          if (!d)
            throw new Error(`Delivery ${a.deliveryId} not found in your upcoming deliveries.`);
          const existing =
            mode === "set" ? resolveOwnedSource(d, userId, a.sourcePieceId)?.piece : undefined;
          const { piece, meal, totalCents, guards } = await planMeal(client, userId, [d], a);
          if (mode === "add" && ownPieces(d, userId).length > 0)
            guards.push({
              code: "additional_meal",
              level: "warn",
              message: "You already have a meal on this delivery. This adds another meal.",
            });
          const input = {
            ...piece,
            myMeals: true,
            ...(existing ? { oldPieceId: existing.id } : { replacedPieceId: null, userId }),
            ...(a.autoConfirm ? { confirm: true } : {}),
          };
          let action = `Add ${meal}`;
          if (existing) {
            action = `Replace ${existing.name ?? `meal ${existing.id}`} with ${meal}`;
          } else if (mode === "add") {
            action = `Add ${meal} without replacing any existing meal`;
          }
          const summary =
            `${action} on delivery ${a.deliveryId}` +
            `${a.autoConfirm ? " and confirm" : ""} — ${totalCents == null ? "price unavailable" : formatMoney(totalCents / 100)}` +
            instructionsSummary(a.instructions);
          return {
            op: existing ? "replacePiece" : "addPiece",
            totalCents,
            selection: PIECE_WRITE_SEL,
            input,
            summary,
            deliveryIds: [a.deliveryId],
            guards,
          };
        };
        return writeGate(gateCtx(client, session), {
          tool: "set_meal",
          argsHash: hashWriteArgs(
            { ...a },
            { mode: "set", modifiers: [], instructions: "", autoConfirm: false },
          ),
          confirmToken: a.confirmToken,
          plan,
        });
      }),
  );
}

export function registerSetAllMealsTool(server: McpServer, writeGate: WriteGate): void {
  server.registerTool(
    "set_meal_all",
    {
      _meta: { ui: { visibility: ["model"] } },
      title: "Set the same meal across multiple deliveries",
      description:
        "Apply the same exact menu item and customizations to several delivery days. For different meals " +
        "on different days, use set_meal for each delivery. Duplicate " +
        "delivery ids are ignored. A day with multiple owned meals must be handled individually. " +
        WRITE_NOTE,
      inputSchema: setMealInputSchema
        .pick({
          itemId: true,
          menuId: true,
          modifiers: true,
          instructions: true,
          confirmToken: true,
        })
        .extend({
          deliveryIds: z
            .array(z.number().int())
            .min(1)
            .describe("Delivery ids to set (from list_deliveries)"),
        }),
      annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (a) =>
      guard(async (client, session) => {
        const deliveryIds = [...new Set(a.deliveryIds)];
        const plan = async (): Promise<WritePlan> => {
          const { deliveries: all, userId } = await loadDeliveries(client);
          const targets = deliveryIds.map((id) => {
            const d = findDelivery(all, id);
            if (!d) throw new Error(`Delivery ${id} not found in your upcoming deliveries.`);
            const owned = ownPieces(d, userId);
            if (owned.length > 1) {
              throw new Error(
                `You have ${owned.length} meals on delivery ${d.id}; set them individually with set_meal and sourcePieceId.`,
              );
            }
            return d;
          });
          const {
            piece: newPiece,
            meal,
            totalCents,
            guards,
          } = await planMeal(client, userId, targets, a);
          return {
            totalCents,
            op: "replaceAllPieces",
            selection: "errors",
            input: { deliveryIds, newPiece, myMeals: true },
            summary:
              `Set ${meal} on ${deliveryIds.length} deliveries (${deliveryIds.join(", ")})` +
              instructionsSummary(a.instructions),
            deliveryIds,
            guards,
          };
        };
        return writeGate(gateCtx(client, session), {
          tool: "set_meal_all",
          argsHash: hashWriteArgs({ ...a, deliveryIds }, { modifiers: [], instructions: "" }),
          confirmToken: a.confirmToken,
          plan,
        });
      }),
  );
}

export function registerRemoveMealTool(server: McpServer, writeGate: WriteGate): void {
  server.registerTool(
    "remove_meal",
    {
      _meta: APP_TOOL_META,
      title: "Remove the meal from a delivery",
      description: "Remove one of your meals using its pieceId. " + WRITE_NOTE,
      inputSchema: removeMealInputSchema,
      annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (a) =>
      guard(async (client, session) => {
        const plan = async (): Promise<WritePlan> => {
          const { deliveries, userId } = await loadDeliveries(client);
          const d = findDelivery(deliveries, a.deliveryId);
          if (!d) throw new Error(`Delivery ${a.deliveryId} not found.`);
          const { order, piece } = resolveOwnedSource(d, userId, a.pieceId)!;
          return {
            op: "removePiece",
            selection: "errors",
            input: { orderId: order.id, pieceId: piece.id, myMeals: true },
            summary: `Remove ${piece.name || `piece ${piece.id}`} from delivery ${a.deliveryId}`,
            deliveryIds: [a.deliveryId],
            guards: [],
          };
        };
        return writeGate(gateCtx(client, session), {
          tool: "remove_meal",
          argsHash: hashWriteArgs({ ...a }),
          confirmToken: a.confirmToken,
          plan,
        });
      }),
  );
}

export function registerConfirmDeliveryTool(server: McpServer, writeGate: WriteGate): void {
  server.registerTool(
    "confirm_delivery",
    {
      _meta: { ui: { visibility: ["model"] } },
      title: "Confirm (or unconfirm) a delivery",
      description: "Set a delivery's confirmation state. confirm=false unconfirms. " + WRITE_NOTE,
      inputSchema: z.object({
        deliveryId: z.number().int(),
        confirm: z.boolean().optional().describe("true to confirm (default), false to unconfirm"),
        confirmToken: z.string().optional(),
      }),
      annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (a) =>
      guard(async (client, session) => {
        const confirm = a.confirm ?? true;
        const plan = async (): Promise<WritePlan> => {
          const { deliveries } = await loadDeliveries(client);
          const d = findDelivery(deliveries, a.deliveryId);
          if (!d) throw new Error(`Delivery ${a.deliveryId} not found.`);
          return {
            op: "confirmDelivery",
            selection: "errors",
            input: { deliveryId: a.deliveryId, confirm, changeFrom: "dashboard" },
            summary: `${confirm ? "Confirm" : "Unconfirm"} delivery ${a.deliveryId} (${formatDay(d.forDeliveryAt)})`,
            deliveryIds: [a.deliveryId],
            guards: [],
          };
        };
        return writeGate(gateCtx(client, session), {
          tool: "confirm_delivery",
          argsHash: hashWriteArgs({ ...a }, { confirm: true }),
          confirmToken: a.confirmToken,
          plan,
        });
      }),
  );
}
