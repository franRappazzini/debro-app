// Local-only prototype; never use as a deployment server.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
const files = new Map([["/", ["../chart-host/index.html", "text/html; charset=utf-8"]], ["/chart.js", ["../chart-host/chart.js", "text/javascript; charset=utf-8"]], ["/chart.css", ["../chart-host/chart.css", "text/css; charset=utf-8"]]]);
const csp = "default-src 'none'; script-src 'self' https://widgets.tradingview-widget.com; style-src 'self'; img-src 'self' data: https://s3-symbol-logo.tradingview.com; connect-src 'self' https://widgets.tradingview-widget.com; frame-src https://www.tradingview.com https://www.tradingview-widget.com; frame-ancestors http://127.0.0.1:3199; base-uri 'none'; form-action 'none'; object-src 'none'";
createServer(async (req, res) => {
  const item = files.get(new URL(req.url, "http://localhost:4201").pathname);
  if (!item || req.method !== "GET" || req.headers.cookie) { res.writeHead(404); res.end(); return; }
  try { const body = await readFile(new URL(item[0], import.meta.url)); res.writeHead(200, { "Content-Type": item[1], "Content-Security-Policy": csp, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" }); res.end(body); }
  catch { res.writeHead(500); res.end(); }
}).listen(4201, "127.0.0.1", () => console.log("Local isolated chart at http://localhost:4201"));
