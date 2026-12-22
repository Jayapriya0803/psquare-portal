import { route, Fail } from "../lib/http.js";
import { query } from "../lib/db.js";

// Public, but only for someone holding the booking's private link.
export default route({
  // The customer accepts or rejects a fare, or cancels before it is confirmed.
  POST: async ({ body }) => {
    const token = String(body.t), fare = Number(body.fare) || 0;
    let rows;
    if (body.action === "accept") {
      rows = await query("update bookings set status = 'assigned', updated_at = now() where token = $1 and status = 'quoted' and fare = $2 returning id", [token, fare]);
    } else if (body.action === "reject") {
      // That porter is not offered this job again.
      rows = await query(
        `with old as (select id, driver_id from bookings where token = $1 and status = 'quoted' and fare = $2 for update),
         skip as (insert into declines (booking_id, driver_id) select id, driver_id from old on conflict do nothing)
         update bookings b set status = 'new', driver_id = null, fare = null, updated_at = now() from old where b.id = old.id returning b.id`, [token, fare]);
    } else if (body.action === "cancel") {
      rows = await query("update bookings set status = 'cancelled', updated_at = now() where token = $1 and status in ('new','quoted') returning id", [token]);
    } else throw new Fail(400, "Bad request");
    if (!rows.length) throw new Fail(409, "This booking has changed. Please check it again.");
    return {};
  },
  GET: async ({ params }) => {
    const [b] = await query(
      `select b.*, u.name as driver_name, u.phone as driver_phone, u.vehicle_no from bookings b
       left join users u on u.id = b.driver_id where b.token = $1`, [String(params.get("t"))]);
    if (!b) throw new Fail(404, "Booking not found. Check your link.");
    const open = ["assigned", "picked_up"].includes(b.status);
    return {
      ref: `PS-${1000 + b.id}`, status: b.status, vehicle: b.vehicle, pickup: b.pickup, drop: b.drop_addr, when: b.when_at, fare: b.fare,
      driver: b.driver_name && b.status !== "cancelled" ? { name: b.driver_name, phone: open ? b.driver_phone : "", vehicleNo: b.vehicle_no } : null,
    };
  },
});
