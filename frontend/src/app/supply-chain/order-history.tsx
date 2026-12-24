export type OrderHistoryFields = {
  accepted_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  disputed_at: string | null;
  dispute_reason: string | null;
  resolution_note: string | null;
  verified_at: string | null;
  verification_status: "pending" | "disputed" | "verified" | null;
  delivery_on_time: boolean | null;
  quality_accepted: boolean | null;
  quantity_accepted: boolean | null;
};

export function OrderHistory({ order }: { order: OrderHistoryFields }) {
  const disputed = order.verification_status === "disputed";
  const time = (value: string) => <time dateTime={value}>{new Date(value).toLocaleString()}</time>;
  return (
    <>
      {order.accepted_at && <><dt>Accepted</dt><dd>{time(order.accepted_at)}</dd></>}
      {order.delivered_at && <><dt>Supplier marked delivered</dt><dd>{time(order.delivered_at)}</dd></>}
      {order.cancelled_at && <><dt>Cancelled</dt><dd>{time(order.cancelled_at)}</dd></>}
      {(disputed || order.dispute_reason || order.resolution_note) && (
        <>
          <dt>Dispute</dt><dd>{disputed ? "Open · excluded from scoring" : "Resolved by buyer"}</dd>
          <dt>Buyer’s reason</dt><dd>{order.dispute_reason ?? "No reason recorded"}</dd>
          {order.disputed_at && <><dt>Opened</dt><dd>{time(order.disputed_at)}</dd></>}
          {order.resolution_note && <><dt>Buyer’s resolution</dt><dd>{order.resolution_note}</dd></>}
        </>
      )}
      {order.verification_status === "verified" && (
        <>
          <dt>Buyer verified</dt><dd>{order.verified_at ? time(order.verified_at) : "Time unavailable"}</dd>
          <dt>On time</dt><dd>{order.delivery_on_time ? "Yes" : "No"}</dd>
          <dt>Quality accepted</dt><dd>{order.quality_accepted ? "Yes" : "No"}</dd>
          <dt>Full quantity received</dt><dd>{order.quantity_accepted ? "Yes" : "No"}</dd>
        </>
      )}
    </>
  );
}
