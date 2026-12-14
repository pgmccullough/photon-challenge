export {};
// Verifies the Photon Neutron backend credential: gets a machine token and asks `me`.
// Run: bun run check
const AUTH_URL = "https://auth.neutron.health/oauth/token";
const GRAPHQL_URL = "https://network.neutron.health/graphql";

const required = [
  "VITE_PHOTON_APP_CLIENT_ID",
  "PHOTON_BACKEND_CLIENT_ID",
  "PHOTON_BACKEND_CLIENT_SECRET",
  "ANTHROPIC_API_KEY",
];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) console.warn(`Missing in .env: ${missing.join(", ")}`);

const tokenRes = await fetch(AUTH_URL, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    client_id: process.env.PHOTON_BACKEND_CLIENT_ID,
    client_secret: process.env.PHOTON_BACKEND_CLIENT_SECRET,
    audience: "https://api.neutron.health",
    grant_type: "client_credentials",
  }),
});
const token = await tokenRes.json();
if (!tokenRes.ok || !token.access_token) {
  console.error("Token request failed:", tokenRes.status, token.error ?? "", token.error_description ?? "");
  process.exit(1);
}
console.log("Machine token OK. Scope:", token.scope);

const meRes = await fetch(GRAPHQL_URL, {
  method: "POST",
  headers: { Authorization: `Bearer ${token.access_token}`, "Content-Type": "application/json" },
  body: JSON.stringify({
    query:
      "{ me { __typename ... on Machine { organization { ... on Organization { id } } permissions } ... on OperationError { type code message } } }",
  }),
});
console.log("me:", JSON.stringify(await meRes.json(), null, 2));
