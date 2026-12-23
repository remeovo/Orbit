import { expect } from "vitest";

/** 两个真实页面从相同修订编辑，随后放弃草稿并重用版本号。 */
export async function verifyOrganizationSkillDraftBrowser({ baseURL, alice, enterSkills, upload, expectCenteredButton, expectNoHorizontalScroll }) {
  const version = "6.0.0";
  const draft = await upload(version, "ORBIT_DRAFT_ORIGINAL_TEXT");
  const path = `/api/organization-skills/${encodeURIComponent(draft.reference)}/draft`;
  const watch = (page, method) => page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === method);
  const stale = await alice.context.newPage();
  stale.setDefaultTimeout(15_000);
  try {
    await stale.goto(`${baseURL}/studio`);
    await enterSkills(stale);
    const original = page => page.getByRole("button", { name: /Browser guide.*6\.0\.0/ });
    await original(stale).click();
    const edit = async page => {
      const button = page.getByRole("button", { name: "编辑草稿", exact: true });
      await expect.poll(() => button.isEnabled()).toBe(true);
      await expectCenteredButton(button);
      await button.click();
      return page.getByRole("form", { name: "编辑组织草稿", exact: true });
    };
    const first = await edit(alice.page), second = await edit(stale);
    expect(await first.getByLabel("版本", { exact: true }).inputValue()).toBe(version);
    expect(await first.getByLabel("版本", { exact: true }).getAttribute("readonly")).not.toBeNull();
    const text = form => form.getByLabel("编辑 SKILL.md", { exact: true });
    const setText = async (form, marker) => text(form).fill((await text(form).inputValue()).replace("ORBIT_DRAFT_ORIGINAL_TEXT", marker));
    await setText(first, "ORBIT_DRAFT_SAVED_TEXT");
    await setText(second, "ORBIT_DRAFT_UNSAVED_TEXT");
    const save = form => form.getByRole("button", { name: "保存草稿修改", exact: true });
    await expectCenteredButton(save(first));
    const [updated] = await Promise.all([watch(alice.page, "PUT"), save(first).click()]);
    expect(updated.status(), await updated.text()).toBe(200);
    expect((await updated.json()).data).toMatchObject({ reference: draft.reference, version, revision: 1 });
    await first.waitFor({ state: "hidden" });
    await alice.page.getByText(/ORBIT_DRAFT_SAVED_TEXT/).waitFor();
    const [conflict] = await Promise.all([watch(stale, "PUT"), save(second).click()]);
    expect(conflict.status()).toBe(409);
    await second.getByRole("alert").getByText(/当前输入仍保留/).waitFor();
    expect(await text(second).inputValue()).toContain("ORBIT_DRAFT_UNSAVED_TEXT");
    expect(await save(second).isDisabled()).toBe(true);
    await second.getByRole("button", { name: "关闭", exact: true }).click();
    await stale.getByText(/ORBIT_DRAFT_SAVED_TEXT/).waitFor();
    const viewport = alice.page.viewportSize();
    await alice.page.setViewportSize({ width: 390, height: 844 });
    const mobile = await edit(alice.page);
    await expectNoHorizontalScroll(alice.page);
    await mobile.getByRole("button", { name: "关闭", exact: true }).click();
    await alice.page.setViewportSize(viewport);
    const discard = alice.page.getByRole("button", { name: "放弃草稿", exact: true });
    alice.page.once("dialog", dialog => dialog.dismiss());
    await discard.click();
    expect(await original(alice.page).count()).toBe(1);
    alice.page.once("dialog", dialog => dialog.accept());
    const [discarded] = await Promise.all([watch(alice.page, "DELETE"), discard.click()]);
    expect(discarded.status(), await discarded.text()).toBe(200);
    await original(alice.page).waitFor({ state: "hidden" });
    const replacement = await upload(version, "ORBIT_DRAFT_REPLACEMENT_TEXT");
    expect(replacement.reference).not.toBe(draft.reference);
    expect(replacement).toMatchObject({ version, revision: 0, published: false });
  } finally { await stale.close(); }
}
