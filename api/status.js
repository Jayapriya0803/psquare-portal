import { route, Fail } from "../lib/http.js";
import { query } from "../lib/db.js";

// Public, but only for someone holding the booking's private link.
export default route({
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
