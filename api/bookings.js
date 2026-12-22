import { randomBytes } from "node:crypto";
import { route, text, Fail } from "../lib/http.js";
import { query } from "../lib/db.js";
import { requireUser } from "../lib/auth.js";

const VEHICLES = ["Bike", "Mini", "Swift", "Cargo", "Max"];
// Which status may follow which. Porters can only move their own job forward.
const NEXT = {
  office: { new: ["cancelled"], quoted: ["cancelled"], assigned: ["picked_up", "cancelled"], picked_up: ["delivered", "cancelled"] },
  driver: { assigned: ["picked_up"], picked_up: ["delivered"] },
};

const fareOf = value => {
  const fare = Number(value);
  if (!Number.isInteger(fare) || fare <= 0 || fare > 1e6) throw new Fail(400, "Enter the fare in rupees");
  return fare;
};
const ref = b => ({ ...b, ref: `PS-${1000 + b.id}` });
// Porters see who the customer is only after the customer accepts the fare.
const forPorter = ({ token, name, phone, pin, drop_pin, ...b }) =>
  ref(["assigned", "picked_up"].includes(b.status) ? { ...b, name, phone, pin, drop_pin } : b);

// New jobs go to porters with the same vehicle type whose plan is running.
const OFFERABLE = "u.role = 'driver' and u.active and u.approved and u.vehicle_type = b.vehicle and coalesce(u.paid_until >= current_date, true) and not exists (select 1 from declines d where d.booking_id = b.id and d.driver_id = u.id)";

// A porter answers an offer, or takes back a fare the customer has not answered.
async function porterAnswer(user, id, body) {
  if (body.action === "accept") {
    const fare = fareOf(body.fare);
    // One statement, so only the first porter to accept gets the job.
    const rows = await query(
      `update bookings b set driver_id = u.id, fare = $1, status = 'quoted', updated_at = now()
       from users u where b.id = $2 and b.status = 'new' and u.id = $3 and ${OFFERABLE} returning b.id`, [fare, id, user.id]);
    if (!rows.length) throw new Fail(409, "This job is no longer available.");
  } else if (body.action === "decline") {
    await query(
      "insert into declines (booking_id, driver_id) select id, $2 from bookings where id = $1 and status = 'new' on conflict do nothing", [id, user.id]);
  } else if (body.action === "withdraw") {
    const rows = await query(
      "update bookings set driver_id = null, fare = null, status = 'new', updated_at = now() where id = $1 and driver_id = $2 and status = 'quoted' returning id", [id, user.id]);
    if (!rows.length) throw new Fail(409, "The customer has already answered.");
    await query("insert into declines (booking_id, driver_id) values ($1,$2) on conflict do nothing", [id, user.id]);
  } else throw new Fail(400, "Bad request");
  return {};
}

export default route({
  // Anyone can create a booking.
  POST: async ({ body }) => {
    const phone = text(body.phone, "Mobile number", 15);
    if (!/^[0-9+ ]{10,15}$/.test(phone)) throw new Fail(400, "Enter a valid mobile number");
    if (!VEHICLES.includes(body.vehicle)) throw new Fail(400, "Choose a vehicle");
    const pin = String(body.pin ?? ""), dropPin = String(body.dropPin ?? "");
    if ([pin, dropPin].some(p => p && !/^-?\d{1,3}\.\d{1,8},-?\d{1,3}\.\d{1,8}$/.test(p))) throw new Fail(400, "Bad location");
    const when = text(body.when, "Date and time", 16);
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(when)) throw new Fail(400, "Choose a date and time");
    const values = [randomBytes(16).toString("base64url"), body.vehicle, text(body.name, "Name", 80), phone,
      text(body.from, "Pickup address", 300), text(body.to, "Drop address", 300), pin, when, text(body.material, "Material", 500), dropPin];
    const [{ count }] = await query("select count(*)::int as count from bookings where phone = $1 and created_at > now() - interval '1 hour'", [phone]);
    if (count >= 5) throw new Fail(429, "Too many requests from this number. Please call us.");
    const [row] = await query(
      `insert into bookings (token, vehicle, name, phone, pickup, drop_addr, pin, when_at, material, drop_pin)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id, token`, values);
    return { id: `PS-${1000 + row.id}`, token: row.token };
  },

  // Office sees everything. A porter sees offers for their vehicle and their own jobs.
  GET: async ({ req }) => {
    const user = await requireUser(req);
    const all = `select b.*, u.name as driver_name from bookings b left join users u on u.id = b.driver_id`;
    if (user.role === "driver") {
      const jobs = await query(`${all} where b.driver_id = $1 and b.status in ('quoted','assigned','picked_up') order by b.id desc`, [user.id]);
      const offers = await query(`select b.* from bookings b join users u on u.id = $1 where b.status = 'new' and ${OFFERABLE} order by b.id desc limit 50`, [user.id]);
      return { bookings: [...offers, ...jobs].map(forPorter) };
    }
    const rows = await query(`${all} order by b.id desc limit 200`);
    const offered = await query(
      `select b.id as booking_id, u.name, coalesce(nullif(u.whatsapp, ''), u.phone) as whatsapp from bookings b join users u on ${OFFERABLE} where b.status = 'new' order by u.name`);
    return { bookings: rows.map(b => ref({ ...b, offered: offered.filter(o => o.booking_id === b.id) })) };
  },

  PATCH: async ({ req, body }) => {
    const user = await requireUser(req);
    const id = Number(body.id) || 0;
    if (user.role === "driver" && body.action) return porterAnswer(user, id, body);
    const [b] = await query("select * from bookings where id = $1", [id]);
    if (!b || (user.role === "driver" && b.driver_id !== user.id)) throw new Fail(404, "Booking not found");

    let changed;
    if (body.driverId !== undefined) {
      if (user.role !== "office") throw new Fail(403, "Not allowed");
      const [driver] = await query("select id, coalesce(paid_until < current_date, false) as expired from users where id = $1 and role = 'driver' and active", [Number(body.driverId) || 0]);
      if (!driver) throw new Fail(400, "Choose a driver");
      if (driver.expired && driver.id !== b.driver_id) throw new Fail(400, "This porter's plan has ended. Record the payment first.");
      const fare = fareOf(body.fare);
      changed = await query(
        // A new or changed fare goes back to the customer to accept.
        `update bookings set driver_id = $1, status = case when status = 'picked_up' then status
           when status = 'assigned' and fare = $2::int then status else 'quoted' end, fare = $2::int, updated_at = now()
         where id = $3 and status in ('new','quoted','assigned','picked_up') returning id`, [driver.id, fare, b.id]);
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
