// Creates the tables, then an office sign-in. Run: npm run setup
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { SCHEMA } from "../lib/schema.js";
import { query } from "../lib/db.js";
import { hashPassword } from "../lib/auth.js";

for (const sql of SCHEMA) await query(sql);
console.log("Tables are ready.");
if (process.argv.includes("--tables-only")) process.exit(0);

let hidden = false;
const output = new Writable({ write(chunk, enc, done) { if (!hidden) process.stdout.write(chunk, enc); done(); } });
const rl = createInterface({ input: process.stdin, output, terminal: true });
const ask = (q, secret) => new Promise(resolve => {
  rl.question(q, a => { if (secret) process.stdout.write("\n"); hidden = false; resolve(a.trim()); });
  hidden = Boolean(secret);
});

const username = (await ask("Office username: ")).toLowerCase();
const password = await ask("Office password (10 characters or more, hidden): ", true);
const again = await ask("Type the password again: ", true);
rl.close();
if (!username || password.length < 10 || password !== again) {
  console.error("Not saved: the username is empty, the password is too short, or the two passwords differ.");
  process.exit(1);
}
await query(
  `insert into users (name, username, role, pass_hash) values ($1,$1,'office',$2)
   on conflict (username) do update set pass_hash = $2, active = true, fails = 0, locked_until = null where users.role = 'office'`,
  [username, hashPassword(password)]);
console.log("Office sign-in saved.");
