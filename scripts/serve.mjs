// Local static server with CORS on public agent files + /api/llm proxy stub.
// Usage: node scripts/serve.mjs public 8080   (peer: peer-policy/public 8081)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
const root = process.argv[2] || "public";
const port = Number(process.argv[3] || 8080);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".txt": "text/plain", ".hocon": "text/plain" };
createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/llm/chat/completions") {
    if (!process.env.OPENROUTER_API_KEY) {
      res.writeHead(503, { "Content-Type": "text/plain" });
      return res.end("Free default model not configured locally. Add your own OpenRouter key in AI model settings.");
    }
    const chunks = []; for await (const c of req) chunks.push(c);
    const up = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
      body: Buffer.concat(chunks),
    });
    res.writeHead(up.status, { "Content-Type": up.headers.get("content-type") || "text/event-stream" });
    return res.end(Buffer.from(await up.arrayBuffer()));
  }
  let path = normalize(join(root, url.pathname === "/" ? "index.html" : url.pathname));
  try {
    const data = await readFile(path);
    const cors = /agent-manifest\.json$|\.network\.json$|links\.json$/.test(path)
      ? { "Access-Control-Allow-Origin": "*" } : {};
    res.writeHead(200, { "Content-Type": types[extname(path)] || "application/octet-stream", ...cors });
    res.end(data);
  } catch { res.writeHead(404); res.end("not found"); }
}).listen(port, () => console.log(`http://localhost:${port}/ serving ${root}`));
