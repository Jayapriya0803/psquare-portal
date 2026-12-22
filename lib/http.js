export function send(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 20000) throw new Error("too large");
  }
  return raw ? JSON.parse(raw) : {};
}

export class Fail extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Wraps a route: { GET: fn, POST: fn }. Each fn returns the JSON to send.
export const route = handlers => async (req, res) => {
  const fn = handlers[req.method];
  if (!fn) return send(res, 405, { error: "Method not allowed" });
  try {
    let body = {};
    if (req.method !== "GET") {
      // Requiring JSON stops other sites from posting plain forms here.
      if (!String(req.headers["content-type"]).startsWith("application/json")) throw new Fail(415, "Send JSON");
      try { body = (await readBody(req)) || {}; } catch { throw new Fail(400, "Bad request"); }
    }
    const url = new URL(req.url, "http://x");
    send(res, 200, await fn({ req, res, body, params: url.searchParams }));
  } catch (e) {
    if (e instanceof Fail) return send(res, e.code, { error: e.message });
    console.error(e);
    send(res, 500, { error: "Something went wrong. Please try again." });
  }
};

export const text = (value, label, max = 200) => {
  const v = String(value ?? "").trim();
  if (!v) throw new Fail(400, `${label} is required`);
  if (v.length > max) throw new Fail(400, `${label} is too long`);
  return v;
};
