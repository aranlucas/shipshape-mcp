import { test } from "@e2e-dev/web";
import { expect } from "e2e";

// Uses the existing dashboard fixture API; it never connects to production GitHub.
test("create, reload, edit and delete a practice with a commented YAML ID", async ({
  app,
  browser,
  screen,
}) => {
  const yaml = `version: 1
id: audit-example # valid YAML comment
title: Audit example
summary: Verify the practice lifecycle
kind: files
checks:
  - type: file-exists
    path: README.md
`;

  await app.open("/app/practices/new");
  await screen.getByRole("textbox", "practice.yml").fill(yaml);
  await screen.getByRole("button", "Add practice").click();
  await expect(browser).toHaveURL(/\/app\/practices\/audit-example$/);
  await expect(screen.getByRole("heading", "Audit example", { exact: true })).toBeVisible();

  await app.open("/app/practices/audit-example");
  await expect(screen.getByRole("textbox", "practice.yml")).toHaveValue(yaml);
  await screen.getByRole("tab", "instructions.md").click();
  await screen.getByRole("textbox", "instructions.md").fill("Keep the README current.");
  await screen.getByRole("button", "Save practice").click();
  await expect(browser.locator(".notice-ok")).toContainText("Saved to");
  await app.open("/app/practices/audit-example");
  await screen.getByRole("tab", "instructions.md").click();
  await expect(screen.getByRole("textbox", "instructions.md")).toHaveValue(
    "Keep the README current.",
  );

  await screen.getByRole("button", "Delete practice", { exact: true }).click();
  await screen.getByRole("button", "Delete practice", { exact: true }).click();
  await expect(browser).toHaveURL(/\/app\/practices$/);
  await expect(screen.getByRole("link", "Audit example", { exact: true })).not.toBeVisible();
  await app.open("/app/practices/audit-example");
  await expect(screen.getByRole("heading", "Practice not found")).toBeVisible();
});

test("accept a failure with a reason, then edit and remove the exception", async ({
  app,
  browser,
  screen,
}) => {
  const title = "Prevent wasted GitHub Actions runs";
  const first = browser.locator("#fix-next li:first-child");

  await app.open("/app/repos/aranlucas/vienna-travel");
  await expect(first).toContainText("10 repositories");
  await screen.getByRole("button", `Accept ${title} failing`).click();
  await screen
    .getByRole("textbox", "Why is this failure acceptable here?")
    .fill("Trip planner used twice a year.");
  await screen.getByRole("button", "Accept failure").click();
  await expect(browser.locator(".entry-accepted")).toContainText("Trip planner used twice a year.");
  await expect(first).toContainText("9 repositories");

  await screen.getByRole("button", `Edit the exception for ${title}`).click();
  await screen
    .getByRole("textbox", "Why is this failure acceptable here?")
    .fill("Archiving this after the trip.");
  await screen.getByRole("button", "Accept failure").click();
  await expect(browser.locator(".entry-accepted")).toContainText("Archiving this after the trip.");

  await app.open("/app/practices/pr-workflow-efficiency");
  await expect(browser.locator(".attention")).toContainText("Archiving this after the trip.");

  await app.open("/app/repos/aranlucas/vienna-travel");
  await screen.getByRole("button", `Remove the exception for ${title}`).click();
  await expect(first).toContainText("10 repositories");
  await expect(browser.locator(".entry-accepted")).not.toBeVisible();
});

test("open the highest-impact fix from the overview", async ({ app, browser, screen }) => {
  await app.open("/app/");
  await expect(screen.getByRole("heading", "Fix next")).toBeVisible();
  const first = browser.locator("#fix-next li:first-child");
  await expect(first).toContainText("Prevent wasted GitHub Actions runs");
  await expect(first).toContainText("10 repositories");
  await browser.locator("#fix-next li:first-child a").click();
  await expect(browser).toHaveURL(/\/app\/practices\/pr-workflow-efficiency$/);
  await expect(screen.getByRole("heading", "Prevent wasted GitHub Actions runs")).toBeVisible();
});
