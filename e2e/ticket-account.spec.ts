import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { hashEmail } from "@/features/tickets/qr.server";
import { waitForAppHydration } from "./support/hydration";

const database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
const suffix = Date.now().toString(36);
const slug = `ticket-account-${suffix}`;
const buyer = `buyer-${suffix}@example.com`;
const friend = `friend-${suffix}@example.com`;
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ticketId = () =>
  `01${Array.from({ length: 14 }, () => ALPHABET[Math.floor(Math.random() * 32)]).join("")}`;
const [first, second] = [ticketId(), ticketId()];
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

test.beforeAll(async () => {
  await database.query(
    `insert into events (slug,title,status,starts_at,timezone,arrival_experience)
     values ($1,'Ticket account QA','published',now() + interval '3 days','Europe/London','icebreaker')`,
    [slug],
  );
  await database.query(
    `insert into ticket_types (event_slug,id,name,quantity) values ($1,'standard','Standard',10)`,
    [slug],
  );
  await database.query(
    `insert into tickets
       (id,event_slug,ticket_type_id,holder_name,email,email_hash,order_id,parent_ticket_id)
     values ($1,$3,'standard','Bea Buyer',$4,$5,$6,null),
            ($2,$3,'standard','Fran Friend',$4,$5,$6,$1)`,
    [first, second, slug, buyer, hashEmail(buyer), `order-${suffix}`],
  );
});

test.afterAll(() => database.end());

async function followSignInEmail(page: Page, email: string) {
  const id = `access_${sha256(email).slice(0, 16)}`;
  await database.query(
    `insert into event_person_login_challenges
       (id,email,email_hash,token_hash,code_hash,purpose,return_to,expires_at)
     values ($1,$2,$3,$4,$5,'sign-in',$6,now() + interval '15 minutes')`,
    [id, email, sha256(email), sha256(`token-${id}`), sha256("unused"), `/ticket/${second}`],
  );
  await page.goto(`/access/verify#challenge=${id}&token=token-${id}`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(new RegExp(`/ticket/${second}$`));
}

test("a ticket a friend bought goes on your account and keeps its QR code", async ({ page }) => {
  await page.goto(`/ticket/${second}`);
  await waitForAppHydration(page);
  await expect(page.getByText("keep this ticket on your account")).toBeVisible();
  const code = await page.locator("#ticket-code").getAttribute("src");

  await followSignInEmail(page, friend);
  await page.getByRole("button", { name: "this is my ticket" }).click();
  await expect(page.getByText("The QR code is the same.")).toBeVisible();
  await page.reload();
  await expect(page.getByText(/^on your account/)).toBeVisible();
  await expect(page.locator("#ticket-code")).toHaveAttribute("src", code!);

  await page.goto("/my");
  await expect(page.getByText("Ticket account QA").first()).toBeVisible();

  // The door scans it while the page is open.
  await page.goto(`/ticket/${second}`);
  await waitForAppHydration(page);
  await database.query(`update tickets set redeemed_at = now() where id = $1`, [second]);
  await expect(page.getByText(/^Scanned in/)).toBeVisible({ timeout: 15_000 });

  // Inside, the icebreaker opens from the ticket, and from the account on its own.
  await database.query(`update event_participants set checked_in_at = now() where ticket_id = $1`, [
    second,
  ]);
  for (const from of [`?ticket=${second}`, ""]) {
    await page.goto(`/events/${slug}/icebreaker${from}`);
    await expect(page.getByText("your colour", { exact: true })).toBeVisible();
  }
});

test("a ticket bought with your email is on your account with nothing to press", async ({
  page,
}) => {
  // Stands alone: a retry starts again with fresh tickets nobody has claimed.
  await database.query(
    `with guest as (insert into event_people (canonical_name) values ('Fran Friend') returning id)
     update event_participants set person_id = guest.id from guest
      where ticket_id = $1 and person_id is null`,
    [second],
  );
  await followSignInEmail(page, buyer);
  await expect(page.getByText("on someone else’s account")).toBeVisible();

  await page.goto(`/ticket/${first}`);
  await waitForAppHydration(page);
  await expect(page.getByText(/^on your account/)).toBeVisible();
  await expect(page.getByRole("button", { name: "send to someone" })).toBeVisible();
  await expect(page.getByRole("button", { name: "this is my ticket" })).toHaveCount(0);
});
