import { expect } from "@playwright/test";

import { YoutubeDOM } from "@/entrypoints/play-all-button.content/youtube-dom";

import { attachEventWatcher, ytxTest } from "../fixture";
import { PlayAllJourney, type Route } from "../helpers/play-all-journey";
import {
  SEARCH_REDRAW_ATTEMPTS,
  YtChannelPage,
  YtPage,
  YtSearchPage,
  attachSearchResultsEvidence,
} from "../utils";
import { publicMenuEntries } from "./combinations";

const firstChannel = "@Microsoft";
const secondChannel = "@YouTube";

// The dropdown resolves nine playlists, including three network-backed Oldest links.
ytxTest.setTimeout(120_000);

ytxTest(
  "shows one button and dropdown on a channel and closes the dropdown on outside click",
  async ({ page, eventWatcher }) => {
    const channel = new YtChannelPage(firstChannel, page, eventWatcher);
    await channel.navigateToCategory("Videos", "hard", false);

    const playAllButton = page.locator(".play-all-btn").describe("Play All button");
    const dropdown = page.locator(".play-all-btns").describe("Play All dropdown");
    const menu = dropdown.locator(":scope > div").describe("Play All menu");
    await expect(playAllButton).toHaveCount(1, { timeout: 30_000 });
    await expect(playAllButton).toHaveText("Play All (Latest)");
    await expect(dropdown).toHaveCount(1, { timeout: 30_000 });
    await expect(dropdown.locator("button").describe("Play All menu toggle")).toBeVisible();
    await expect(menu).toBeHidden();

    await dropdown.locator("button").describe("Play All menu toggle").click();
    await expect(menu).toBeVisible();
    await dropdown.locator("button").describe("Play All menu toggle").click();
    await expect(menu).toBeHidden();
    await dropdown.locator("button").describe("Play All menu toggle").click();
    await expect(menu).toBeVisible();
    await page.mouse.click(1, 1);
    await expect(menu).toBeHidden();
    // A click that YouTube stops from bubbling (the search box) must still
    // close the menu, and the dropdown must stay in the DOM so the hidden
    // check cannot pass vacuously. On mobile the search button click already
    // closes the menu through a normal bubbling click, so this step is
    // desktop-only.
    if (!new YtPage(page, eventWatcher).isMobile) {
      await dropdown.locator("button").describe("Play All menu toggle").click();
      await expect(menu).toBeVisible();
      await page.locator("input.yt-searchbox-input").describe("YouTube search input").click();
      await expect(menu).toBeHidden();
      await expect(dropdown).toHaveCount(1);
    }
  },
);

ytxTest("follows the selected sort", async ({ page, eventWatcher }) => {
  const channel = new YtChannelPage(firstChannel, page, eventWatcher);
  await channel.navigateToCategory("Videos", "hard", false);
  await expect(page.locator(".play-all-btn.latest").describe("Play All Latest button")).toBeVisible(
    {
      timeout: 30_000,
    },
  );

  await channel.navigateToSort("Popular");
  await expect(
    page.locator(YoutubeDOM.SORT_BUTTON).nth(1).describe("Popular sort chip"),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.locator(".play-all-btn.popular").describe("Play All Popular button"),
  ).toHaveText("Play All (Popular)");
});

for (const route of ["soft1", "soft2"] as const) {
  ytxTest(
    `S01: replaces the previous channel's UI without reloading via ${route}`,
    async ({ context, isMobile }, testInfo) => {
      ytxTest.skip(isMobile && route === "soft2", "The channel name route is desktop-only");
      const missedShapes = [];
      for (let attempt = 0; attempt < SEARCH_REDRAW_ATTEMPTS; attempt++) {
        const page = await context.newPage();
        try {
          const journey = new PlayAllJourney(page, await attachEventWatcher(page), testInfo);
          const shape = await verifyChannelChange(journey, route);
          if (shape === "target") return;
          missedShapes.push(shape);
        } finally {
          await page.close();
        }
      }
      testInfo.skip(
        missedShapes.every((shape) => shape === "lockup"),
        "YouTube served only lockup results, whose channel links reload the page",
      );
      throw new Error(
        `No ${route} target for ${secondChannel} after repeated searches: ${missedShapes.join(", ")}`,
      );
    },
  );
}

async function verifyChannelChange(journey: PlayAllJourney, route: Exclude<Route, "hard">) {
  const { page, watcher, testInfo } = journey;
  const firstListId = await ytxTest.step(
    `Load ${firstChannel} Videos directly and verify Latest`,
    async () => {
      await journey.openDirectCategory(firstChannel, "Videos");
      await journey.expectSelectedSortChip("Latest");
      return journey.expectPublicPlaylistLink("Latest");
    },
  );
  const { docId } = await watcher.captureNavigationBaseline();
  expect(docId).not.toBe("");

  const search = new YtSearchPage(page, watcher);
  const shape = await ytxTest.step(`Search for ${secondChannel} without reloading`, async () => {
    await search.openSearchForm();
    const since = await watcher.captureNavigationBaseline();
    await search.submitQuery(secondChannel);
    await watcher.waitForNavigationEnd({
      since,
      expectedUrl: { pathname: "/results", searchParams: { search_query: secondChannel } },
    });
    expect((await watcher.captureNavigationBaseline()).docId).toBe(docId);
    const target =
      route === "soft1"
        ? search.channelThumbnailButton(secondChannel)
        : search.topVideoChannelNameButton(secondChannel);
    return search.waitForChannelTarget(target);
  });
  if (shape !== "target") {
    await attachSearchResultsEvidence(testInfo, page, shape);
    return shape;
  }

  await ytxTest.step(
    `Open ${secondChannel} via the channel ${route === "soft1" ? "thumbnail" : "name"}`,
    async () => {
      await journey.openHome(secondChannel, route);
      expect((await watcher.captureNavigationBaseline()).docId).toBe(docId);
    },
  );
  await ytxTest.step("Open Videos and verify the new Latest playlist", async () => {
    await journey.openCategory("Videos", route);
    expect((await watcher.captureNavigationBaseline()).docId).toBe(docId);
    await journey.expectCategory(secondChannel, "Videos");
    await journey.expectSelectedSortChip("Latest");
    const secondListId = await journey.expectPublicPlaylistLink("Latest");
    expect(secondListId).not.toBe(firstListId);
  });
  await ytxTest.step("Open the menu and verify all nine public links", async () => {
    const dropdown = page.locator(".play-all-btns").describe("Play All dropdown");
    await expect(dropdown).toHaveCount(1, { timeout: 30_000 });
    await expect(journey.menu).toHaveCount(1);
    await journey.toggle.click();
    await expect(journey.menu).toBeVisible();
    await expect(dropdown.locator("a")).toHaveCount(publicMenuEntries.length, { timeout: 30_000 });
    await journey.expectMenuEntries(publicMenuEntries);
  });
  return shape;
}

ytxTest("does not show extension UI on a watch page", async ({ page, eventWatcher }) => {
  const channel = new YtChannelPage(firstChannel, page, eventWatcher);
  await channel.navigateToCategory("Videos", "hard", false);
  await expect(page.locator(".play-all-btn.latest").describe("Play All Latest button")).toBeVisible(
    { timeout: 30_000 },
  );
  const [videoId] = await channel.getTopVideoIds(1);
  expect(videoId).toBeTruthy();

  await page.goto(`https://www.youtube.com/watch?v=${videoId}`, {
    waitUntil: "domcontentloaded",
  });
  // Mobile watch pages use ytm-watch instead of the desktop ytd-watch-flexy
  await expect(page.locator("ytd-watch-flexy, ytm-watch")).toBeAttached({ timeout: 30_000 });
  await expect(page.locator(".play-all-btn, .play-all-btns").describe("Play All UI")).toHaveCount(
    0,
  );
});
