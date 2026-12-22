import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { query } from "./db.js";
import { Fail } from "./http.js";

export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 32).toString("hex")}`;
}
export function checkPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  return timingSafeEqual(scryptSync(password, salt, 32), Buffer.from(hash, "hex"));
}

const sign = data => {
  if (!process.env.SESSION_SECRET) throw new Error("SESSION_SECRET is not set");
  return createHmac("sha256", process.env.SESSION_SECRET).update(data).digest("base64url");
};

export function setSession(req, res, user) {
  // Changing the password changes pass_hash, which ends older sessions.
  const data = user ? Buffer.from(JSON.stringify({ id: user.id, v: user.pass_hash.slice(0, 8), exp: Date.now() + 12 * 3600e3 })).toString("base64url") : "";
  const secure = /localhost|127\.0\.0\.1/.test(req.headers.host || "") ? "" : "; Secure";
  res.setHeader("Set-Cookie", `session=${user ? `${data}.${sign(data)}` : ""}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${user ? 43200 : 0}${secure}`);
}

export async function requireUser(req, role) {
  const [, data, mac] = /(?:^|; )session=([\w-]+)\.([\w-]+)/.exec(req.headers.cookie || "") || [];
  const good = data && mac.length === sign(data).length && timingSafeEqual(Buffer.from(mac), Buffer.from(sign(data)));
  const session = good && JSON.parse(Buffer.from(data, "base64url"));
  if (!session || session.exp < Date.now()) throw new Fail(401, "Please sign in");
  const [user] = await query("select *, to_char(paid_until, 'YYYY-MM-DD') as paid_until from users where id = $1 and active", [session.id]);
  if (!user || user.pass_hash.slice(0, 8) !== session.v) throw new Fail(401, "Please sign in");
  if (role && user.role !== role) throw new Fail(403, "Not allowed");
  return user;
}
