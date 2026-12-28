// Stand-in for Resend during end-to-end tests (E2E_EMAIL_SERVICE, E2E builds
// only). GET /received lists the emails, oldest first; DELETE /received empties it.
import { createServer } from "node:http";

let received = [];

createServer((req, res) => {
  if (req.url === "/health") return res.writeHead(200).end("ok");
  if (req.url === "/received" && req.method === "DELETE") {
    received = [];
    return res.writeHead(204).end();
  }
  if (req.url === "/received") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(received));
  }
  if (req.method !== "POST" || req.url !== "/emails") return res.writeHead(404).end();
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    received.push({ headers: req.headers, email: JSON.parse(body) });
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"id":"e2e"}');
  });
}).listen(3297, "127.0.0.1");
