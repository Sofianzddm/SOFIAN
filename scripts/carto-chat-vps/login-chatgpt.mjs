/**
 * Login ChatGPT via CDP (terminal only).
 *
 *   CHATGPT_EMAIL=... CHATGPT_PASSWORD=... node login-chatgpt.mjs
 */
import { chromium } from "playwright";

const CDP = process.env.CARTO_CHAT_CDP_URL?.trim() || "http://127.0.0.1:9222";
const EMAIL = (process.env.CHATGPT_EMAIL || process.env.OPENAI_EMAIL || "").trim();
const PASSWORD = (
  process.env.CHATGPT_PASSWORD ||
  process.env.OPENAI_PASSWORD ||
  ""
).trim();

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function dump(page, label) {
  const url = page.url();
  const title = await page.title().catch(() => "");
  const text = await page
    .evaluate(() =>
      String(document.body?.innerText || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 400)
    )
    .catch(() => "");
  const inputs = await page
    .evaluate(() =>
      [...document.querySelectorAll("input")]
        .slice(0, 12)
        .map((i) => ({
          type: i.type,
          name: i.name,
          id: i.id,
          autocomplete: i.autocomplete,
          visible: !!(i.offsetWidth || i.offsetHeight),
        }))
    )
    .catch(() => []);
  console.log(
    `[login] ${label}`,
    JSON.stringify({ url, title, text, inputs }, null, 2)
  );
}

async function clickFirst(page, patterns) {
  for (const name of patterns) {
    for (const role of ["button", "link"]) {
      const loc = page.getByRole(role, { name, exact: false }).first();
      try {
        if ((await loc.count()) > 0 && (await loc.isVisible())) {
          await loc.click({ timeout: 5_000 });
          return String(name);
        }
      } catch {
        /* next */
      }
    }
  }
  // fallback texte
  for (const name of patterns) {
    const loc = page.locator(`text=${name}`).first();
    try {
      if ((await loc.count()) > 0 && (await loc.isVisible())) {
        await loc.click({ timeout: 5_000 });
        return String(name);
      }
    } catch {
      /* next */
    }
  }
  return null;
}

async function isLoggedIn(page) {
  const url = page.url();
  if (/auth\.openai|\/auth\/(login|signup)/i.test(url)) return false;
  const hasPrompt =
    (await page
      .locator(
        'div.ProseMirror[contenteditable="true"], #prompt-textarea, [data-testid="prompt-textarea"]'
      )
      .first()
      .count()
      .catch(() => 0)) > 0;
  if (hasPrompt) return true;
  const body = await page.evaluate(() => document.body?.innerText || "").catch(
    () => ""
  );
  if (
    /Log in|Sign up for free|Se connecter/i.test(body) &&
    !/Nouveau chat|New chat|Ask anything|Demander/i.test(body)
  ) {
    return false;
  }
  return /Nouveau chat|New chat|How can I help|Comment puis-je|Ask anything/i.test(
    body
  );
}

async function fillEmail(page) {
  const emailInput = page
    .locator(
      'input[type="email"], input[name="email"], input[name="username"], input[autocomplete="username"], input[autocomplete="email"], input[id*="email" i], input[type="text"]'
    )
    .first();
  await emailInput.waitFor({ state: "visible", timeout: 25_000 });
  await emailInput.click({ timeout: 5_000 });
  await emailInput.fill("");
  await emailInput.fill(EMAIL);
  await sleep(500);
  const clicked = await clickFirst(page, [
    /continue/i,
    /continuer/i,
    /next/i,
    /suivant/i,
  ]);
  if (!clicked) await emailInput.press("Enter");
  await sleep(2500);
}

async function fillPassword(page) {
  const passInput = page
    .locator(
      'input[type="password"], input[name="password"], input[autocomplete="current-password"]'
    )
    .first();
  await passInput.waitFor({ state: "visible", timeout: 25_000 });
  await passInput.click({ timeout: 5_000 });
  await passInput.fill("");
  await passInput.fill(PASSWORD);
  await sleep(500);
  const clicked = await clickFirst(page, [
    /continue/i,
    /continuer/i,
    /log in/i,
    /sign in/i,
    /se connecter/i,
  ]);
  if (!clicked) await passInput.press("Enter");
  await sleep(2500);
}

async function main() {
  if (!EMAIL || !PASSWORD) {
    console.error("CHATGPT_EMAIL + CHATGPT_PASSWORD requis");
    process.exit(1);
  }
  if (
    /TON_EMAIL|your@|example\.com/i.test(EMAIL) ||
    /TON_MOT|password123|changeme/i.test(PASSWORD)
  ) {
    console.error(
      "Remplace TON_EMAIL / TON_MOT_DE_PASSE par tes vrais identifiants ChatGPT"
    );
    process.exit(1);
  }

  console.log(`[login] attach CDP ${CDP} as ${EMAIL}`);
  const browser = await chromium.connectOverCDP(CDP);
  const context = browser.contexts()[0] || (await browser.newContext());
  let page =
    context.pages().find((p) => /chatgpt\.com|openai\.com/i.test(p.url())) ||
    context.pages()[0] ||
    (await context.newPage());

  await page.goto("https://chatgpt.com/", {
    waitUntil: "domcontentloaded",
    timeout: 90_000,
  });
  await sleep(2000);
  await dump(page, "home");

  if (await isLoggedIn(page)) {
    console.log(JSON.stringify({ ok: true, loggedIn: true, url: page.url() }));
    return;
  }

  await clickFirst(page, [/accept all/i, /tout accepter/i, /accept/i, /okay/i, /ok/i]);

  // Log in
  const loginClicked = await clickFirst(page, [
    /^log in$/i,
    /log in/i,
    /se connecter/i,
    /sign in/i,
  ]);
  console.log(`[login] login click → ${loginClicked || "none"}`);
  await sleep(2000);
  await dump(page, "after-login-click");

  // Si Google-only
  const body = await page.evaluate(() => document.body?.innerText || "");
  if (
    /continue with google|continuer avec google/i.test(body) &&
    !/continue with email|email/i.test(body) &&
    !(await page.locator('input[type="email"], input[type="password"]').count())
  ) {
    console.error(
      "[login] auth Google only détectée — password email impossible en terminal"
    );
    console.log(JSON.stringify({ ok: false, reason: "google-oauth-only" }));
    process.exit(3);
  }

  // Continue with email si présent
  await clickFirst(page, [
    /continue with email/i,
    /continuer avec (an )?e-?mail/i,
    /use email/i,
  ]);
  await sleep(1500);

  try {
    await fillEmail(page);
  } catch (e) {
    await dump(page, "email-failed");
    throw e;
  }
  await dump(page, "after-email");

  // OTP / magic link ?
  const afterEmailText = await page.evaluate(() => document.body?.innerText || "");
  if (/check your (in)?box|code|OTP|magic link|lien magique|vérifie/i.test(afterEmailText) &&
      !(await page.locator('input[type="password"]').count())) {
    console.error("[login] OpenAI demande un code / magic link — pas faisable en pure terminal");
    console.log(JSON.stringify({ ok: false, reason: "otp-or-magic-link" }));
    process.exit(4);
  }

  try {
    await fillPassword(page);
  } catch (e) {
    await dump(page, "password-failed");
    throw e;
  }
  await dump(page, "after-password");

  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await isLoggedIn(page)) {
      console.log(JSON.stringify({ ok: true, loggedIn: true, url: page.url() }));
      return;
    }
    const t = await page
      .evaluate(() =>
        String(document.body?.innerText || "")
          .replace(/\s+/g, " ")
          .slice(0, 200)
      )
      .catch(() => "");
    if (/just a moment|cf-|captcha|verify you are human/i.test(t)) {
      console.log(JSON.stringify({ ok: false, reason: "captcha", preview: t }));
      process.exit(2);
    }
    console.log(`[login] waiting… ${page.url()}`);
    await sleep(2500);
  }

  await dump(page, "timeout");
  console.log(JSON.stringify({ ok: false, loggedIn: false, url: page.url() }));
  process.exit(1);
}

main().catch((e) => {
  console.error("[login] fatal:", e instanceof Error ? e.message : e);
  process.exit(1);
});
