// Serves the Vercel build locally, for the integration tests.
import { createServer } from "node:http";
import handler from "../../.vercel/output/functions/kampus.func/index.mjs";

createServer(handler).listen(Number(process.argv[2]), "localhost");
