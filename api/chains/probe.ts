import { handle } from "@hono/node-server/vercel";
import { Hono } from "hono";

import { handleChainProbe } from "../../server/src/chains/probe.js";

// Node runtime is required for DNS validation and pinned HTTPS connections.
const app = new Hono();
app.all("*", (c) =>
  handleChainProbe(
    c.req.raw,
    c.req.header("x-vercel-forwarded-for")?.split(",")[0]?.trim() ?? "unknown"
  )
);
export default handle(app);
