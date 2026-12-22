import { randomBytes } from "node:crypto";
import { route, text, Fail } from "../lib/http.js";
import { query } from "../lib/db.js";
import { requireUser } from "../lib/auth.js";

const VEHICLES = ["Bike", "Mini", "Swift", "Cargo", "Max"];
// Which status may follow which. Drivers can only move their own job forward.
const NEXT = {
  office: { new: ["cancelled"], assigned: ["picked_up", "cancelled"], picked_up: ["delivered", "cancelled"] },
  driver: { assigned: ["picked_up"], picked_up: ["delivered"] },
};

export default route({
  // Anyone can create a booking.
  POST: async ({ body }) => {
    const phone = text(body.phone, "Mobile number", 15);
    if (!/^[0-9+ ]{10,15}$/.test(phone)) throw new Fail(400, "Enter a valid mobile number");
    if (!VEHICLES.includes(body.vehicle)) throw new Fail(400, "Choose a vehicle");
    const pin = String(body.pin ?? "");
    if (pin && !/^-?\d{1,3}\.\d{1,8},-?\d{1,3}\.\d{1,8}$/.test(pin)) throw new Fail(400, "Bad location");
    const when = text(body.when, "Date and time", 16);
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(when)) throw new Fail(400, "Choose a date and time");
    const values = [randomBytes(16).toString("base64url"), body.vehicle, text(body.name, "Name", 80), phone,
      text(body.from, "Pickup address", 300), text(body.to, "Drop address", 300), pin, when, text(body.material, "Material", 500)];
    const [{ count }] = await query("select count(*)::int as count from bookings where phone = $1 and created_at > now() - interval '1 hour'", [phone]);
    if (count >= 5) throw new Fail(429, "Too many requests from this number. Please call us.");
    const [row] = await query(
      `insert into bookings (token, vehicle, name, phone, pickup, drop_addr, pin, when_at, material)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id, token`, values);
    return { id: `PS-${1000 + row.id}`, token: row.token };
  },

  // Office sees everything. A driver sees only their own open jobs.
  GET: async ({ req }) => {
    const user = await requireUser(req);
    const driver = user.role === "driver";
    const rows = await query(
      `select b.*, u.name as driver_name from bookings b left join users u on u.id = b.driver_id
       ${driver ? "where b.driver_id = $1 and b.status in ('assigned','picked_up')" : ""}
       order by b.id desc limit 200`, driver ? [user.id] : []);
    return { bookings: rows.map(({ id, token, ...b }) => ({ ...b, id, ref: `PS-${1000 + id}`, token: driver ? undefined : token })) };
  },

  PATCH: async ({ req, body }) => {
    const user = await requireUser(req);
    const [b] = await query("select * from bookings where id = $1", [Number(body.id) || 0]);
    if (!b || (user.role === "driver" && b.driver_id !== user.id)) throw new Fail(404, "Booking not found");

    let changed;
    if (body.driverId !== undefined) {
      if (user.role !== "office") throw new Fail(403, "Not allowed");
      const [driver] = await query("select id, coalesce(paid_until < current_date, false) as expired from users where id = $1 and role = 'driver' and active", [Number(body.driverId) || 0]);
      if (!driver) throw new Fail(400, "Choose a driver");
      if (driver.expired && driver.id !== b.driver_id) throw new Fail(400, "This porter's plan has ended. Record the payment first.");
      const fare = Number(body.fare);
      if (!Number.isInteger(fare) || fare <= 0 || fare > 1e6) throw new Fail(400, "Enter the fare in rupees");
      changed = await query(
        `update bookings set driver_id = $1, fare = $2, status = case when status = 'new' then 'assigned' else status end, updated_at = now()
         where id = $3 and status in ('new','assigned','picked_up') returning id`, [driver.id, fare, b.id]);
    } else {
      if (!NEXT[user.role][b.status]?.includes(body.status)) throw new Fail(400, "That status change is not allowed");
      changed = await query(
        "update bookings set status = $1, updated_at = now() where id = $2 and status = $3 and driver_id is not distinct from $4 returning id",
        [body.status, b.id, b.status, b.driver_id]);
    }
    if (!changed.length) throw new Fail(409, "This booking changed. Refresh and try again.");
    return {};
  },
});
