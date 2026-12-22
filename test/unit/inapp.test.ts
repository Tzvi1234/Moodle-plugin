import { expect, it } from "vitest";
import { isInApp, regularBrowser } from "../../src/oauth";

const android = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const webview = "Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36 WhatsApp/2.25";
const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const iosWebview = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const desktop = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

it("recognises browsers inside apps", () => {
  expect([android, webview, safari, iosWebview, desktop].map(isInApp)).toEqual([false, true, false, true, false]);
});

it("leaves the app for the regular browser", () => {
  const url = "https://m.example.edu/launch.php?a=1&b=2";
  expect(regularBrowser(url, webview)).toMatch(/^intent:\/\/m\.example\.edu\/launch\.php\?a=1&b=2#Intent;scheme=https;.*;end$/);
  expect(regularBrowser(url, iosWebview)).toBe("x-safari-" + url);
  expect(regularBrowser(url, desktop)).toBeNull();
});
