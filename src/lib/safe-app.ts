import { safe } from "wagmi/connectors";

// Match the production CSP frame-ancestors allowlist in vercel.json.
export const createSafeAppConnector = () =>
  safe({
    allowedDomains: [/^https:\/\/app\.safe\.global$/],
    shimDisconnect: true,
    unstable_getInfoTimeout: 2000,
  });
