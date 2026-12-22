// Runs the whole booking flow against a throwaway in-memory database.
import assert from "node:assert";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { useRunner, query } from "../lib/db.js";
import { SCHEMA } from "../lib/schema.js";
import { hashPassword } from "../lib/auth.js";
import { server } from "../dev.js";

process.env.SESSION_SECRET = randomBytes(32).toString("hex");
const db = new PGlite();
useRunner(async (t, p) => (await db.query(t, p)).rows);
for (const sql of SCHEMA) await query(sql);
const officePw = randomBytes(12).toString("hex"), pin = "246810";
await query("insert into users (name, username, role, pass_hash) values ('office','office','office',$1)", [hashPassword(officePw)]);

await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (path, method = "GET", body, cookie = "") => {
  const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json", cookie }, body: body && JSON.stringify(body) });
  return { code: res.status, body: await res.json(), cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
};
const login = async (username, password) => (await call("/api/login", "POST", { username, password })).cookie;

const booking = { vehicle: "Mini", name: "Test", phone: "9000000001", from: "A", to: "B", pin: "", when: "2030-01-01T10:00", material: "box" };
const made = await call("/api/bookings", "POST", booking);
assert.equal(made.body.id, "PS-1001");
assert.equal((await call("/api/bookings", "POST", { ...booking, vehicle: "Jet" })).code, 400);
assert.equal((await call("/api/bookings")).code, 401);
assert.equal((await call("/api/drivers")).code, 401);

const office = await login("office", officePw);
for (const [name, phone] of [["One", "9000000002"], ["Two", "9000000003"]])
  assert.equal((await call("/api/drivers", "POST", { name, phone, vehicleNo: "TN49", vehicle: "Mini", pin }, office)).code, 200);
const one = await login("9000000002", pin), two = await login("9000000003", pin);
const [{ id: driverId }] = await query("select id from users where username = '9000000002'");

const patch = (body, who) => call("/api/bookings", "PATCH", body, who);
const jobs = async who => (await call("/api/bookings", "GET", null, who)).body.bookings;
const view = async () => (await call(`/api/status?t=${made.body.token}`)).body;
const reply = (action, fare) => call("/api/status", "POST", { t: made.body.token, action, fare });

assert.equal((await patch({ id: 1, status: "delivered" }, office)).code, 400);
// Both Mini porters get the offer, without the customer's details.
for (const who of [one, two]) assert.deepEqual([(await jobs(who)).length, (await jobs(who))[0].phone], [1, undefined]);
assert.equal((await patch({ id: 1, action: "accept", fare: 0 }, one)).code, 400);
// First to accept wins.
assert.equal((await patch({ id: 1, action: "accept", fare: 500 }, one)).code, 200);
assert.equal((await patch({ id: 1, action: "accept", fare: 400 }, two)).code, 409);
assert.equal((await jobs(two)).length, 0);
assert.deepEqual([(await view()).status, (await view()).fare, (await view()).driver.phone], ["quoted", 500, ""]);
assert.equal((await patch({ id: 1, status: "picked_up" }, one)).code, 400);
// Customer rejects: the other porter is offered it, the first is not.
assert.equal((await reply("reject", 999)).code, 409);
assert.equal((await reply("reject", 500)).code, 200);
assert.deepEqual([(await jobs(one)).length, (await jobs(two)).length], [0, 1]);
assert.equal((await patch({ id: 1, action: "accept", fare: 300 }, two)).code, 200);
assert.equal((await reply("accept", 300)).code, 200);
assert.equal((await reply("cancel")).code, 409);
assert.equal((await jobs(two))[0].phone, booking.phone);
assert.equal((await patch({ id: 1, status: "picked_up" }, one)).code, 404);
assert.equal((await call("/api/drivers", "GET", null, one)).code, 403);
let status = await view();
assert.deepEqual([status.status, status.driver.name, status.driver.phone, status.fare], ["assigned", "Two", "9000000003", 300]);
assert.equal((await call("/api/status?t=wrong")).code, 404);
assert.equal((await patch({ id: 1, status: "picked_up" }, two)).code, 200);
assert.equal((await patch({ id: 1, status: "delivered" }, two)).code, 200);
status = await view();
assert.deepEqual([status.status, status.driver.phone], ["delivered", ""]);

for (let i = 0; i < 5; i++) await login("9000000003", "000000");
assert.equal((await call("/api/login", "POST", { username: "9000000003", password: pin })).code, 401);
assert.equal((await call("/api/bookings", "GET", null, "session=abc.def")).code, 401);
await call("/api/drivers", "PATCH", { id: driverId, active: false }, office);
assert.equal((await call("/api/bookings", "GET", null, one)).code, 401);

const reg = { name: "New", phone: "9000000009", vehicle: "Bike", vehicleNo: "TN49", pin, age: 30, whatsapp: "", description: "Blue mini" };
assert.equal((await call("/api/register", "POST", { ...reg, age: 16 })).code, 400);
assert.equal((await call("/api/register", "POST", { ...reg, pin: "12" })).code, 400);
assert.equal((await call("/api/register", "POST", reg)).code, 200);
assert.equal((await call("/api/register", "POST", reg)).code, 409);
assert.equal((await call("/api/login", "POST", { username: reg.phone, password: pin })).code, 401);
const waiting = (await call("/api/drivers", "GET", null, office)).body.drivers.find(d => d.phone === reg.phone);
assert.deepEqual([waiting.approved, waiting.age, waiting.whatsapp, waiting.vehicle_desc], [false, 30, reg.phone, "Blue mini"]);
await call("/api/drivers", "PATCH", { id: waiting.id, active: true }, office);
assert.equal((await call("/api/login", "POST", { username: reg.phone, password: pin })).code, 200);

const plan = async () => (await call("/api/drivers", "GET", null, office)).body.drivers.find(d => d.id === waiting.id);
const month = (await plan()).paid_until;
assert.ok(month > new Date().toISOString().slice(0, 10));
await query("update users set paid_until = current_date - 1 where id = $1", [waiting.id]);
const second = await call("/api/bookings", "POST", { ...booking, phone: "9000000005" });
const id = Number(second.body.id.slice(3)) - 1000;
assert.equal((await call("/api/bookings", "PATCH", { id, driverId: waiting.id, fare: 100 }, office)).code, 400);
assert.equal((await call("/api/drivers", "PATCH", { id: waiting.id, paid: true }, office)).code, 200);
assert.ok((await plan()).paid_until.slice(0, 4) > String(new Date().getFullYear()));
assert.equal((await call("/api/bookings", "PATCH", { id, driverId: waiting.id, fare: 100 }, office)).code, 200);

console.log("All booking flow checks passed.");
server.close();
await db.close();
