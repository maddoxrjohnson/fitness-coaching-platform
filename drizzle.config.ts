import { defineConfig } from "drizzle-kit";
import { postgresUrl } from "./src/db/url";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  // A copied Neon URL works as it is, and the server's certificate is verified (see postgresUrl).
  dbCredentials: { url: postgresUrl(process.env.DATABASE_URL ?? "") },
});
