// Local server: serves public/ and runs api/ like Vercel does.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  const api = /^\/api\/(login|bookings|status|drivers|register)$/.exec(path);
  if (api) return (await import(`./api/${api[1]}.js`)).default(req, res);
  let file = join(root, "public", normalize(path));
  if (path.endsWith("/")) file = join(file, "index.html");
  else if (!/\.\w+$/.test(path)) file = join(file, "index.html");
  try {
    const body = await readFile(file);
    res.setHeader("Content-Type", file.endsWith(".svg") ? "image/svg+xml" : "text/html; charset=utf-8");
    res.end(body);
  } catch {
    res.statusCode = 404;
    res.end("Not found");
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url))
  server.listen(8000, "127.0.0.1", () => console.log("http://localhost:8000"));
