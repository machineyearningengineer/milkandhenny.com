import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { waitForAppHydration } from "./support/hydration";

test("somebody on the team sets up a passkey at the admin door, then uses it", async ({
  page,
  context,
}) => {
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const suffix = Date.now().toString(36);
  const email = `team-${suffix}@example.com`;
  const token = `team-token-${suffix}`;
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  // A passkey belongs to a name, not to an IP address.
  const origin = new URL(test.info().project.use.baseURL!);
  origin.hostname = "localhost";
  const at = (path: string) => new URL(path, origin).href;
  try {
    await pool.query(
      `insert into event_person_login_challenges
         (id,email,email_hash,token_hash,code_hash,purpose,return_to,expires_at)
       values ($1,$2,$3,$4,$5,'sign-in','/',now() + interval '15 minutes')`,
      [`team_${suffix}`, email, hash(email), hash(token), hash("unused")],
    );
    await page.goto(at(`/access/verify#challenge=team_${suffix}&token=${token}`));
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);
    await pool.query(
      `insert into global_admin_grants (id,person_id,role_preset,status,issued_by_type,activated_at)
       select $1,person_id,'admin','active','root-owner',now()
         from event_person_identifiers where value_hash = $2`,
      [randomUUID(), hash(email)],
    );
    const devtools = await context.newCDPSession(page);
    await devtools.send("WebAuthn.enable");
    await devtools.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });

    // Straight back to the page they asked for, both times.
    const people = at("/admin?view=operations&operationsTab=people");
    await page.goto(people);
    await waitForAppHydration(page);
    await page.getByRole("button", { name: "set up a passkey" }).click();
    await page.getByRole("button", { name: "use a passkey" }).click();
    await expect(page.getByRole("heading", { name: "People" })).toBeVisible({ timeout: 15_000 });

    await context.clearCookies();
    await page.goto(people);
    await waitForAppHydration(page);
    await page.getByRole("button", { name: "use a passkey" }).click();
    await expect(page.getByRole("heading", { name: "People" })).toBeVisible({ timeout: 15_000 });

    // Taken off the team, the same passkey says so and the password is still there.
    await pool.query(
      "update global_admin_grants set status = 'revoked' where person_id in (select person_id from event_person_identifiers where value_hash = $1)",
      [hash(email)],
    );
    await context.clearCookies();
    await page.goto(people);
    await waitForAppHydration(page);
    await page.getByRole("button", { name: "use a passkey" }).click();
    await expect(page.getByText("That passkey isn't on the admin team.")).toBeVisible();
    await expect(page.getByLabel("admin password", { exact: true })).toBeVisible();
  } finally {
    await pool.end();
  }
});
