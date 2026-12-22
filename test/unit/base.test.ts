import { expect, it } from "vitest";
import { placeOf, resourceMetadata } from "../../src/base";
import app from "../../src/index";
import type { Env } from "../../src/env";

const env = { KAMPUS_KEY: btoa("k".repeat(32)), PUBLIC_URL: "https://studio.example/apps/kampus" } as Env;
const at = (url: string, e = env) => placeOf(new URL(url), e);
const get = (url: string, init?: RequestInit) => app.fetch(new Request(url, init) as never, env);

it("answers under a path of another site, whatever host the request shows", () => {
  for (const host of ["https://studio.example", "https://kampus.example"]) {
    expect(at(host + "/apps/kampus/mcp")).toEqual({ base: env.PUBLIC_URL, path: "/mcp" });
    expect(at(host + "/apps/kampus")).toEqual({ base: env.PUBLIC_URL, path: "/" });
    expect(at(host + "/.well-known/oauth-authorization-server/apps/kampus")).toEqual({ base: env.PUBLIC_URL, path: "/.well-known/oauth-authorization-server" });
    expect(at(host + "/.well-known/oauth-protected-resource/apps/kampus/mcp")).toEqual({ base: env.PUBLIC_URL, path: "/.well-known/oauth-protected-resource/mcp" });
  }
});

it("keeps its own address elsewhere", () => {
  for (const path of ["/mcp", "/apps/kampus2/mcp", "/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource/other/mcp"]) {
    expect(at("https://kampus.example" + path)).toEqual({ base: "https://kampus.example", path });
  }
  expect(at("https://kampus.example/apps/kampus/mcp", { KAMPUS_KEY: "" })).toEqual({ base: "https://kampus.example", path: "/apps/kampus/mcp" });
});

it("may have a whole host as its public address, without sending visitors in circles", async () => {
  const own = { ...env, PUBLIC_URL: "https://studio.example/" } as Env;
  expect(at("https://kampus.example/mcp", own)).toEqual({ base: "https://studio.example", path: "/mcp" });
  expect((await app.fetch(new Request("https://kampus.example/") as never, own)).status).toBe(200);
});

it("describes itself consistently, from the refusal to the sign-in address", async () => {
  const refused = await get("https://kampus.example/apps/kampus/mcp", { method: "POST" });
  expect(refused.status).toBe(401);
  const where = /resource_metadata="([^"]+)"/.exec(refused.headers.get("www-authenticate")!)![1]!;
  expect(where).toBe("https://studio.example/.well-known/oauth-protected-resource/apps/kampus/mcp");
  expect(where).toBe(resourceMetadata(env.PUBLIC_URL!));
  const resource = await (await get(where)).json() as any;
  expect(resource).toMatchObject({ resource: env.PUBLIC_URL + "/mcp", authorization_servers: [env.PUBLIC_URL] });
  const server = await (await get("https://studio.example/.well-known/oauth-authorization-server/apps/kampus")).json() as any;
  expect(server).toMatchObject({ issuer: env.PUBLIC_URL, token_endpoint: env.PUBLIC_URL + "/token" });
});

it("sends visitors of the old address to the public page", async () => {
  expect((await get("https://kampus.example/")).headers.get("location")).toBe(env.PUBLIC_URL);
});

it("allows only the configured design host", async () => {
  const csp = async (e: object) => (await app.fetch(new Request("https://kampus.example/none") as never, { ...env, ...e })).headers.get("content-security-policy")!;
  expect(await csp({})).not.toContain("https:");
  expect(await csp({ DESIGN_URL: "https://studio.example/apps/kampus/assets/" })).toMatch(/font-src https:\/\/studio\.example; img-src https:\/\/studio\.example;/);
});

it("does not send an unknown address an error unseen, but tells a known agent", async () => {
  for (const [to, status] of [["https://evil.example/x", 400], ["https://claude.ai/api/mcp/auth_callback", 303]] as const) {
    const { client_id } = await (await get("https://kampus.example/register", { method: "POST", body: JSON.stringify({ client_name: "Claude", redirect_uris: [to] }) })).json() as any;
    const r = await get("https://kampus.example/authorize?" + new URLSearchParams({ client_id, redirect_uri: to, response_type: "nothing" }));
    expect(r.status).toBe(status);
    expect(r.headers.get("location")?.startsWith(to) ?? false).toBe(status === 303);
  }
});

it("treats any malformed key as an expired one", async () => {
  for (const key of ["abcde", "x", "a".repeat(41)]) {
    expect((await get("https://kampus.example/mcp", { method: "POST", headers: { authorization: "Bearer " + key } })).status).toBe(401);
    expect((await get("https://kampus.example/f/" + key)).status).toBe(410);
  }
});
