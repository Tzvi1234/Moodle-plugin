import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import handler, { isPublic } from "../../src/node";

it.each(["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:a00:1::", "x"])("does not connect to %s", (a) => expect(isPublic(a)).toBe(false));
it.each(["8.8.8.8", "147.161.1.120", "2606:4700::1111"])("connects to %s", (a) => expect(isPublic(a)).toBe(true));
it.each(["localhost", "127.0.0.1", "[::1]", "[::ffff:127.0.0.1]"])("refuses to fetch from %s", async (host) => {
  await expect(fetch(`http://${host}:8080/`)).rejects.toMatchObject({ cause: { message: "address not allowed" } });
});
it("keeps its own address whatever path is asked for", async () => {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { request } = await import("node:http");
  const status = await new Promise((done) => request({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "//example.org/.well-known/oauth-authorization-server" }, (r) => done(r.statusCode)).end());
  server.close();
  expect(status).toBe(404);
});
