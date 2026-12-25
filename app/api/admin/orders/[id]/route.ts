import { NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { getOrderById, updateOrder } from "@/lib/orders";
import { adminErrorResponse } from "@/lib/api-error";
import { getOrderCancellationReason } from "@/lib/constants";
import type { Order, OrderStatus } from "@/lib/types";

interface AdminOrderUpdateBody {
  status?: OrderStatus;
  payment_status?: Order["payment_status"];
  courier_name?: string;
  tracking_number?: string;
  tracking_url?: string;
  cancellation_reason?: string;
  cancellation_note?: string;
}

const MAX_FIELD_LENGTH = 200;
/** The cancellation note is a sentence or two to the customer, not a reference number, so it gets more room than the tracking fields. */
const MAX_NOTE_LENGTH = 600;

function cleanOptionalString(value: unknown, maxLength = MAX_FIELD_LENGTH): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLength);
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdminAuthenticated())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const body: AdminOrderUpdateBody = await request.json();

  try {
    const existing = await getOrderById(id);
    if (!existing) {
      return NextResponse.json({ error: "Order not found." }, { status: 404 });
    }

    const updates: Partial<Order> = {};
    if (body.status) updates.status = body.status;
    if (body.payment_status) updates.payment_status = body.payment_status;
    if (body.courier_name !== undefined) updates.courier_name = cleanOptionalString(body.courier_name);
    if (body.tracking_number !== undefined) updates.tracking_number = cleanOptionalString(body.tracking_number);
    if (body.tracking_url !== undefined) updates.tracking_url = cleanOptionalString(body.tracking_url);

    if (body.cancellation_reason !== undefined) {
      const reasonValue = cleanOptionalString(body.cancellation_reason);
      // Only a known reason code is stored: the cancellation email looks the
      // customer-facing sentence up by this value, so an arbitrary string
      // would silently produce an email with no explanation in it.
      if (reasonValue && !getOrderCancellationReason(reasonValue)) {
        return NextResponse.json({ error: "Unknown cancellation reason." }, { status: 400 });
      }
      updates.cancellation_reason = reasonValue;
    }
    if (body.cancellation_note !== undefined) {
      updates.cancellation_note = cleanOptionalString(body.cancellation_note, MAX_NOTE_LENGTH);
    }

    // "Other" exists precisely because the preset sentences don't cover
    // everything, so it carries no customer-facing wording of its own. Without
    // a note the customer would get a cancellation email explaining nothing.
    const effectiveReason = updates.cancellation_reason ?? existing.cancellation_reason;
    const effectiveNote =
      updates.cancellation_note !== undefined ? updates.cancellation_note : existing.cancellation_note;
    if (getOrderCancellationReason(effectiveReason)?.requiresNote && !effectiveNote) {
      return NextResponse.json(
        { error: "Add a note explaining the cancellation, it's the only explanation the customer will get." },
        { status: 400 }
      );
    }

    // Field updates only, this never sends a customer email as a side
    // effect. Notifications are a separate, explicit admin action, see
    // POST /api/admin/orders/[id]/notify and the "Order management" section
    // of CLAUDE.md for why.
    const updated = await updateOrder(id, updates);
    if (!updated) {
      return NextResponse.json({ error: "Order not found." }, { status: 404 });
    }

    return NextResponse.json({ order: updated });
  } catch (error) {
    return adminErrorResponse(error, "Could not update order.");
  }
}
