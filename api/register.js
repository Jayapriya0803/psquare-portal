import { route, text, Fail } from "../lib/http.js";
import { query } from "../lib/db.js";
import { hashPassword } from "../lib/auth.js";

const VEHICLES = ["Bike", "Mini", "Swift", "Cargo", "Max"];

// Porters register themselves. They cannot sign in until the office approves.
export default route({
  POST: async ({ body }) => {
    const phone = String(body.phone ?? "").replace(/\D/g, "");
    if (phone.length !== 10) throw new Fail(400, "Enter your 10-digit mobile number");
    if (!VEHICLES.includes(body.vehicle)) throw new Fail(400, "Choose your vehicle");
    const age = Number(body.age);
    if (!Number.isInteger(age) || age < 18 || age > 80) throw new Fail(400, "Age must be between 18 and 80");
    // Blank means WhatsApp is on the same number.
    const whatsapp = String(body.whatsapp ?? "").replace(/\D/g, "") || phone;
    if (whatsapp.length !== 10) throw new Fail(400, "Enter a 10-digit WhatsApp number");
    const description = text(body.description, "Vehicle description", 300);
    const pin = String(body.pin ?? "");
    if (!/^\d{6,12}$/.test(pin)) throw new Fail(400, "PIN must be 6 to 12 digits");
    const name = text(body.name, "Name", 80), vehicleNo = text(body.vehicleNo, "Vehicle number", 20);
    const [{ count }] = await query("select count(*)::int as count from users where not approved");
    if (count >= 50) throw new Fail(429, "Registration is busy. Please call the office.");
    const rows = await query(
      `insert into users (name, username, role, phone, vehicle_type, vehicle_no, pass_hash, active, approved, age, whatsapp, vehicle_desc)
       values ($1,$2,'driver',$2,$3,$4,$5,false,false,$6,$7,$8) on conflict (username) do nothing returning id`,
      [name, phone, body.vehicle, vehicleNo, hashPassword(pin), age, whatsapp, description]);
    if (!rows.length) throw new Fail(409, "This mobile number is already registered. Please call the office.");
    return {};
  },
});
