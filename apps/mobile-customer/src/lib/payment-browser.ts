/**
 * The only binding between the pure checkout flow and `expo-web-browser`.
 * ADR-0006/ADR-0007 require the real system-browser session: no WebView and no
 * native payment SDK.
 */

import * as WebBrowser from "expo-web-browser";

import type { BrowserSession } from "./payment-flow.ts";

export const systemBrowserSession: BrowserSession = {
  openAuthSessionAsync: (url, returnUrl) =>
    WebBrowser.openAuthSessionAsync(url, returnUrl),
};
