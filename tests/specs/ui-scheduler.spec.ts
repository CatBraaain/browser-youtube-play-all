import { expect, test } from "@playwright/test";

import {
  advancePageEpoch,
  advanceUiEpoch,
  currentPageEpoch,
  isPageStale,
  isUiStale,
  scheduleUiTask,
} from "@/entrypoints/play-all-button.content/ui-scheduler";

test("a page change invalidates a pending button render after one sort change", async () => {
  advancePageEpoch();
  advanceUiEpoch();

  let wasStale: boolean | undefined;
  const render = scheduleUiTask(async (epoch) => {
    await Promise.resolve();
    wasStale = isUiStale(epoch);
  });
  advancePageEpoch();
  await render;

  expect(wasStale).toBe(true);
});

test("a sort change invalidates button work but keeps menu work current", () => {
  const menuEpoch = currentPageEpoch();
  const buttonEpoch = advanceUiEpoch();

  advanceUiEpoch();

  expect(isUiStale(buttonEpoch)).toBe(true);
  expect(isPageStale(menuEpoch)).toBe(false);
});
