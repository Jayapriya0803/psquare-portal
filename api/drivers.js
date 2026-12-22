import { route, text, Fail } from "../lib/http.js";
import { query } from "../lib/db.js";
import { hashPassword, requireUser } from "../lib/auth.js";

const pinHash = pin => {
  if (!/^\d{6,12}$/.test(String(pin))) throw new Fail(400, "PIN must be 6 to 12 digits");
  return hashPassword(String(pin));
};

const vehicleType = v => {
  if (!["Bike", "Mini", "Swift", "Cargo", "Max"].includes(v)) throw new Fail(400, "Choose the vehicle type");
  return v;
};

// Office only.
export default route({
  GET: async ({ req }) => {
    await requireUser(req, "office");
    return { drivers: await query("select id, name, phone, vehicle_type, vehicle_no, age, whatsapp, vehicle_desc, active, approved, to_char(paid_until, 'YYYY-MM-DD') as paid_until, coalesce(paid_until < current_date, false) as expired from users where role = 'driver' order by approved, name") };
  },
  POST: async ({ req, body }) => {
    await requireUser(req, "office");
    const phone = String(body.phone ?? "").replace(/\D/g, "");
    if (phone.length !== 10) throw new Fail(400, "Enter the driver's 10-digit mobile number");
    const rows = await query(
      `insert into users (name, username, role, phone, vehicle_no, pass_hash, vehicle_type, paid_until) values ($1,$2,'driver',$2,$3,$4,$5,current_date + interval '1 month')
       on conflict (username) do nothing returning id`,
      [text(body.name, "Name", 80), phone, text(body.vehicleNo, "Vehicle number", 20), pinHash(body.pin), vehicleType(body.vehicle)]);
    if (!rows.length) throw new Fail(409, "That mobile number is already added");
    return {};
  },
  PATCH: async ({ req, body }) => {
    await requireUser(req, "office");
    const id = Number(body.id) || 0;
    if (body.paid) {
      // Paying early adds a year after the current end date.
      const rows = await query(
        "update users set paid_until = greatest(paid_until, current_date) + interval '1 year' where id = $1 and role = 'driver' and approved returning id", [id]);
      if (!rows.length) throw new Fail(400, "Approve the porter first");
    } else if (body.pin !== undefined)
      await query("update users set pass_hash = $1, fails = 0, locked_until = null where id = $2 and role = 'driver'", [pinHash(body.pin), id]);
    else
      await query("update users set active = $1, approved = approved or $1, paid_until = case when $1 then coalesce(paid_until, current_date + interval '1 month') else paid_until end where id = $2 and role = 'driver'", [Boolean(body.active), id]);
    return {};
  },
});
