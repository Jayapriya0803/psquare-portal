import { route, Fail } from "../lib/http.js";
import { query } from "../lib/db.js";
import { checkPassword, requireUser, setSession } from "../lib/auth.js";

const me = u => ({ name: u.name, role: u.role, paidUntil: u.paid_until });

export default route({
  GET: async ({ req }) => me(await requireUser(req)),
  POST: async ({ req, res, body }) => {
    const username = String(body.username ?? "").trim().toLowerCase();
    const password = String(body.password ?? "").slice(0, 100);
    // Count the attempt before checking it, so parallel guesses cannot skip the limit.
    const [user] = await query(
      `update users set
         fails = case when locked_until < now() then 1 else fails + 1 end,
         locked_until = case when (case when locked_until < now() then 1 else fails + 1 end) >= 5 then now() + interval '15 minutes' end
       where username = $1 and active and (locked_until is null or locked_until < now() or fails < 5)
       returning *, to_char(paid_until, 'YYYY-MM-DD') as paid_until`, [username]);
    if (!user || !checkPassword(password, user.pass_hash))
      throw new Fail(401, "Wrong sign-in details, or too many tries. After 5 wrong tries, wait 15 minutes.");
    await query("update users set fails = 0, locked_until = null where id = $1", [user.id]);
    setSession(req, res, user);
    return me(user);
  },
  DELETE: async ({ req, res }) => { setSession(req, res, null); return {}; },
});
