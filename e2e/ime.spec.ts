import { expect, test } from "@playwright/test";
import { openSeededPullRequest } from "./helpers";

// FORM-01: while an IME is composing text (Japanese, Chinese, Korean), Enter confirms the composition and must not also pick a person in the
// @mention list. Chrome's DevTools protocol can drive a real composition (Input.imeSetComposition), so this is the browser's own IME path, not a
// synthetic flag. It is still not a real input method (no OS IME, no candidate window): that stays a manual check.
test("Enter while an IME is composing does not pick a mention; Enter afterwards does", async ({ page }) => {
  await openSeededPullRequest(page);
  const area = page.locator("textarea").first();
  await expect(area).toBeVisible(); // the conversation streams in after the URL changes
  await area.click();
  await page.keyboard.type("hello @");
  const list = page.getByRole("listbox", { name: "People to mention" });

  const cdp = await page.context().newCDPSession(page);
  // A pinyin-style IME shows the latin letters it is converting inside the textarea while composing, so the picker sees "@zed" and offers Zed.
  await cdp.send("Input.imeSetComposition", { text: "zed", selectionStart: 3, selectionEnd: 3 });
  await expect(list).toBeVisible();
  // the key that confirms a conversion: Chrome reports keyCode 229 / isComposing while an IME is active
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await expect(list).toBeVisible(); // the mention list was not consumed by the IME's Enter
  expect(await area.inputValue()).not.toContain("@Zed Reviewer "); // and nothing was picked

  await cdp.send("Input.insertText", { text: "zed" }); // the composition is committed as plain text
  await page.keyboard.press("Enter"); // a plain Enter now picks the highlighted person
  await expect.poll(() => area.inputValue()).toContain("@Zed Reviewer ");
});
