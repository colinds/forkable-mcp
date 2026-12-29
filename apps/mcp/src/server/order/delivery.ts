import { orderingNotice } from "@forkable-mcp/shared/ordering.ts";
import { type Delivery as PublicDelivery } from "@forkable-mcp/shared/contracts/meals.ts";
import { ownedOrders } from "@/server/order/guards.ts";
import { dollarsToCents, summarizeFulfillment, ratingDetails } from "@/server/order/status.ts";
import {
  cancellationPending,
  formatMoney,
  formatDate,
  formatDay,
  formatInstantIn,
  formatInstantLike,
  groupSuffix,
  pieceBadges,
} from "@/server/order/format.ts";
import { type Delivery } from "@/server/order/types.ts";

/** Fulfillment summary for the list line. */
function arrivalNote(
  d: Delivery,
  status: ReturnType<typeof summarizeFulfillment>,
  trackingUrl: string | null,
): string {
  if (status.delayed) return `\n    ⚠ DELAYED${trackingUrl ? ` — track: ${trackingUrl}` : ""}`;
  if (status.fulfillment === "delivered") {
    const iana = d.club?.market?.timezone;
    const completed = status.orders
      .filter((order) => order.dropoffCompletedAt)
      .toSorted((a, b) => Date.parse(b.dropoffCompletedAt!) - Date.parse(a.dropoffCompletedAt!))[0];
    const at =
      (iana
        ? formatInstantIn(
            completed?.dropoffCompletedAt ?? undefined,
            iana,
            completed?.etaShortTz ?? undefined,
          )
        : "") ||
      formatInstantLike(
        completed?.dropoffCompletedAt ?? undefined,
        completed?.etaStart ?? completed?.etaEnd ?? undefined,
        completed?.etaShortTz ?? undefined,
      );
    return `\n    ${at ? `arrived ${at}` : "delivered"}`;
  }
  return status.fulfillment ? `\n    ${status.fulfillment}` : "";
}

/** Member-facing service name. */
export function windowName(d: Delivery): string {
  const n = d.serviceWindow?.name;
  return n === "afternoon" ? "dinner" : (n ?? "");
}

/** Distinguish same-date deliveries by service and club. */
function deliveryTag(d: Delivery): string {
  const bits = [windowName(d), d.club?.name].filter(Boolean);
  return bits.length ? `  ${bits.join(" · ")}` : "";
}

export function orderingFields(d: Delivery) {
  return {
    ...(d.isReadOnly != null && { isReadOnly: d.isReadOnly }),
    ...(d.pastLateOrderDeadline != null && { pastLateOrderDeadline: d.pastLateOrderDeadline }),
    ...(d.canRequestChanges != null && { canRequestChanges: d.canRequestChanges }),
  };
}

/** Project the same owned orders into both list representations. */
export function deliveryListEntry(d: Delivery, inFlight?: Set<number>, userId?: number) {
  const orders = ownedOrders(d, userId);
  const own = orders.flatMap(({ pieces }) => pieces);
  const summary = summarizeFulfillment(d, orders);
  const trackingUrl =
    summary.orders.find((order) => order.fulfillment === "delayed" && order.trackingUrl)
      ?.trackingUrl ??
    summary.orders.find((order) => order.trackingUrl)?.trackingUrl ??
    null;
  const others =
    (d.orders ?? []).reduce((count, order) => count + (order.pieces?.length ?? 0), 0) - own.length;
  // Group and state attach to each piece.
  const picked = own.length
    ? own
        .map((p) => `${p.name || `item ${p.itemId}`}${groupSuffix(p.group)}${pieceBadges(p)}`)
        .join(", ")
    : "— nothing selected";
  // Count other members' meals without exposing their details.
  const alsoHere = others > 0 ? `  (+${others} other ${others === 1 ? "meal" : "meals"})` : "";
  // Ordering and fulfillment states are independent.
  const base = d.userConfirmed ? "confirmed" : d.state || "?";
  let status = d.simpleState && d.simpleState !== base ? `${base} · ${d.simpleState}` : base;
  if (inFlight?.has(d.id) && !d.simpleState) status = `${status} · in flight`;
  const due = d.userReceipt?.due;
  const reportedDue = typeof due === "number" ? `  reported due ${formatMoney(due)}` : "";
  const deadline = orderingNotice(d);
  const text =
    `#${d.id}  ${formatDay(d.forDeliveryAt)}${deliveryTag(d)}  [${status}]${reportedDue}\n` +
    `    ${picked}${alsoHere}${arrivalNote(d, summary, trackingUrl)}${deadline ? "\n    " + deadline : ""}\n`;
  const delivery: PublicDelivery = {
    deliveryId: d.id,
    ...orderingFields(d),
    date: formatDate(d.forDeliveryAt),
    service: windowName(d) || null,
    club: d.club?.name ?? null,
    status: d.userConfirmed ? "confirmed" : (d.state ?? null),
    fulfillment: summary.fulfillment ?? (inFlight?.has(d.id) ? "in flight" : null),
    needsOrder: own.length === 0,
    delayed: summary.delayed,
    trackingUrl,
    deliveryWindow: d.deliveryWindow ?? null,
    reportedDueCents: dollarsToCents(due),
    meals: own.map((p) => {
      const meal: PublicDelivery["meals"][number] = {
        pieceId: p.id,
        itemId: p.itemId,
        menuId: p.menuId,
        name: p.name,
        group: p.group ?? null,
        isConfirmed: p.isConfirmed ?? null,
        cancellationPending: cancellationPending(p),
        rating: ratingDetails(p.userRating),
      };
      if (p.selections != null) meal.selections = p.selections;
      if (p.isLateOrder != null) meal.isLateOrder = p.isLateOrder;
      if (p.instructions != null) meal.instructions = p.instructions;
      if (p.isLateSwappable === true) meal.canSwapAtCapacity = true;
      return meal;
    }),
  };
  return { text, delivery };
}
