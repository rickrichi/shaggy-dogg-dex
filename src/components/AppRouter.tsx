import { BrowserRouter } from "react-router-dom";

import type { PropsWithChildren } from "react";

// Live wallet/market stores publish synchronous updates. Keep navigation synchronous
// so a streaming view cannot leave the address bar ahead of the rendered route.
export function AppRouter({ children }: PropsWithChildren) {
  return <BrowserRouter useTransitions={false}>{children}</BrowserRouter>;
}
