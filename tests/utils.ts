import { gunzipSync } from "node:zlib";

import {
  type Locator,
  type Page,
  errors,
  expect,
  type Request,
  type Response,
  type TestInfo,
} from "@playwright/test";

import {
  type CategoryKind,
  type SortKind,
  YoutubeDOM,
} from "@/entrypoints/play-all-button.content/youtube-dom";
import { YTD_EVENTS, YTM_EVENTS } from "@/entrypoints/play-all-button.content/youtube-hooks";

import type { EventWatcher, NavigationBaseline } from "./fixture";

export type SearchResultsShape = "target" | "lockup" | "none";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// The continuation token of a /youtubei/v1/browse request body, or null.
// YouTube sends the body gzip-compressed when the client supports it, so sniff
// the gzip magic bytes and decode before parsing (plain bodies pass through).
const browseContinuationOf = (request: Request): string | null => {
  const body = request.postDataBuffer();
  if (!body) return null;
  const raw = body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body) : body;
  try {
    return JSON.parse(raw.toString("utf8")).continuation ?? null;
  } catch {
    return null;
  }
};

// Ordered video ids from a browse response body (unknown shape): walks the
// parsed JSON and collects videoId values in order of appearance, deduped.
const collectVideoIds = (value: unknown, out: string[] = []): string[] => {
  if (!value || typeof value !== "object") return out;
  for (const [key, entry] of Object.entries(value)) {
    if (
      key === "videoId" &&
      typeof entry === "string" &&
      entry.trim().length > 0 &&
      !out.includes(entry)
    ) {
      out.push(entry);
    } else if (typeof entry === "object") {
      collectVideoIds(entry, out);
    }
  }
  return out;
};

// Links that appear in channel video grids across categories and platforms.
const VIDEO_GRID = "ytd-browse[role='main'] #primary #contents,ytm-browse .modern-tabs";
const VIDEO_LINKS = 'a[href*="/watch?"],a[href*="/shorts/"],a[href*="/live/"]';

// How long a click on an SPA anchor or channel tab waits for a start signal
// before concluding the click was swallowed. A navigation that started later
// than this would be re-clicked; observed start latencies are well under a
// second. Shared by the search-anchor and category-tab paths so both honor
// the same bounded no-start observation.
const SWALLOWED_CLICK_START_TIMEOUT_MS = 8_000;

// Search results render in two shapes; see YT-SPEC.md "Search results shapes".
const LOCKUP_VIDEO_ROW = "yt-lockup-view-model:not(ytd-ad-slot-renderer *):has(a[href*='/watch?'])";
const LOCKUP_CHANNEL_ANCHOR =
  'yt-lockup-view-model:not(ytd-ad-slot-renderer *) a[href^="/@"],yt-lockup-view-model:not(ytd-ad-slot-renderer *) a[href^="/channel/UC"]';

const SEARCH_RESULTS_SHAPE_TIMEOUT_MS = 20_000;

export const SEARCH_REDRAW_ATTEMPTS = 3;

export async function attachSearchResultsEvidence(
  testInfo: TestInfo,
  page: Page,
  shape: SearchResultsShape,
): Promise<void> {
  await testInfo.attach("search-results-shape", {
    body: `shape: ${shape}\nurl: ${page.url()}\n`,
    contentType: "text/plain",
  });
  await testInfo.attach("search-results-snapshot", {
    body: await page.locator("body").ariaSnapshot(),
    contentType: "text/yaml",
  });
}

// Audience filter chips of the membership chip bar, in canonical item order:
// Members only, then Public (YT-SPEC.md "Sort dropdown UI"). The :has() gate
// matches the src-side rule (YoutubeDOM.AUDIENCE_CHIP): classic channels
// render their own sort chips as role=tab too, so a membership bar is
// identified by the sort combobox it holds. Never matched by localized text.
const AUDIENCE_CHIP = "chip-bar-view-model:has(button[role='combobox']) button[role='tab']";

// Resolves true once a transition shows a start signal: the navigation-start
// event fired after the baseline, the URL moved away from `urlBefore`, or the
// document was replaced. False on timeout (nothing provably started — the
// click was swallowed). Used to retry only swallowed clicks and never re-click
// a transition that already started, however slowly it proceeds.
const waitForTransitionStart = async (
  page: import("@playwright/test").Page,
  since: NavigationBaseline,
  urlBefore: string,
  timeout: number,
): Promise<boolean> => {
  try {
    await page.waitForFunction(
      (state: { eventName: string; docId: string; count: number; urlBefore: string }) => {
        const w = window as any;
        const sync = w.__ytSync;
        if (w.location.href !== state.urlBefore) return true;
        if (!sync) return false;
        const ev = sync.events[state.eventName];
        if (!ev) return false;
        return sync.docId !== state.docId ? ev.count > 0 : ev.count > state.count;
      },
      { eventName: since.eventName, docId: since.docId, count: since.count, urlBefore },
      { timeout },
    );
    return true;
  } catch {
    return false;
  }
};

// The combobox opens the sort options as a sheet of menuitem buttons
// (desktop: ytd-popup-container, mobile: bottom-sheet-container).
const SORT_SHEET_CONTAINERS = ["ytd-popup-container", "bottom-sheet-container"];
const SORT_SHEET_ITEM = "button[role='menuitem']";
const SORT_SHEET_ITEMS = SORT_SHEET_CONTAINERS.map((root) => `${root} ${SORT_SHEET_ITEM}`).join(
  ",",
);

// The playlist list-id prefixes YouTube assigns to the generated playlists:
// a public playlist per category and sort, and one members-only playlist per category.
export const PLAYLIST_PREFIXES = {
  public: {
    Videos: { Latest: "UULF", Popular: "UULP" },
    Shorts: { Latest: "UUSH", Popular: "UUPS" },
    Streams: { Latest: "UULV", Popular: "UUPV" },
  },
  members: {
    Videos: "UUMF",
    Shorts: "UUMS",
    Streams: "UUMV",
  },
} as const;

// The categories that have a members-only playlist.
export type MembersPlaylistCategory = keyof typeof PLAYLIST_PREFIXES.members;

// The href the public Play All button generates for the cell. The Oldest link
// is not a prefix: it generates a watch URL whose list id is the shared
// uploads playlist literal below, asserted as such.
export const PUBLIC_OLDEST_LIST_ID = "UL01234567890";

export const publicPlaylistHref = (category: CategoryKind, sort: SortKind): RegExp =>
  sort === "Oldest"
    ? new RegExp(`^/watch\\?v=[\\w-]{11}&list=${PUBLIC_OLDEST_LIST_ID}$`)
    : new RegExp(
        `^/playlist\\?list=${PLAYLIST_PREFIXES.public[category][sort]}[\\w-]+&playnext=1$`,
      );

// The href the members-only Play All entry generates for the kind and sort.
export const membersPlaylistHref = (
  category: MembersPlaylistCategory,
  sort: "Latest" | "Oldest",
): RegExp =>
  sort === "Oldest"
    ? new RegExp(
        `^/watch\\?v=[\\w-]{11}&list=${PLAYLIST_PREFIXES.members[category]}[\\w-]+&index=\\d+$`,
      )
    : new RegExp(`^/playlist\\?list=${PLAYLIST_PREFIXES.members[category]}[\\w-]+&playnext=1$`);

// Reads the channel id the page itself declares: the canonical link first,
// then the visible browse data model, then ytInitialData. Structural only,
// so it never depends on localized display text.
export function readChannelPageId(page: Page): Promise<string> {
  return page.evaluate(() => {
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? "";
    const canonicalId = new URL(canonical, location.href).pathname.match(
      /^\/channel\/(UC[\w-]+)$/,
    )?.[1];
    const models = Array.from(document.querySelectorAll("ytd-browse,ytm-browse"))
      .filter((element) => element.getBoundingClientRect().height > 0)
      .map((element) => (element as any).data);
    return (
      canonicalId ??
      models.map((model) => model?.metadata?.channelMetadataRenderer?.externalId).find(Boolean) ??
      (window as any).ytInitialData?.metadata?.channelMetadataRenderer?.externalId ??
      ""
    );
  });
}

export class YtPage {
  constructor(
    private page: Page,
    private eventWatcher: EventWatcher,
  ) {}

  public get isMobile() {
    return new URL(this.page.url()).host === "m.youtube.com";
  }

  public get NavigationStartEvent(): string {
    return this.isMobile ? YTM_EVENTS.NAVIGATION_START : YTD_EVENTS.NAVIGATION_START;
  }

  public get NavigationEndEvent(): string {
    return this.isMobile ? YTM_EVENTS.NAVIGATION_END : YTD_EVENTS.NAVIGATION_END;
  }
}

export class YtSearchPage {
  private ytPage: YtPage;

  constructor(
    private page: Page,
    private eventWatcher: EventWatcher,
  ) {
    this.ytPage = new YtPage(this.page, this.eventWatcher);
  }

  public topVideoChannelThumbnailButton(channelName: string | null = null): Locator {
    const thumb = channelName !== null ? `[href="/${channelName}" i]` : `[href*="/@"]`;
    return this.page
      .locator(
        // Mobile serves two search-result DOM variants; the channel card inside
        // ytm-compact-channel-renderer has no .media-channel ancestor
        this.ytPage.isMobile
          ? `.media-channel ${thumb}, ytm-compact-channel-renderer ${thumb}`
          : `#channel-thumbnail:not([hidden])${channelName !== null ? `[href="/${channelName}" i]` : ""}`,
      )
      .first()
      .describe("Search result channel thumbnail"); // [href^="/channel/"] or [href^="link:///"]
  }

  public channelThumbnailButton(channelName: string | null = null): Locator {
    if (this.ytPage.isMobile) return this.topVideoChannelThumbnailButton(channelName);
    const channelHref =
      channelName === null ? '[href*="/@"],[href^="/channel/"]' : `[href="/${channelName}" i]`;
    return this.page
      .locator("ytd-channel-renderer a:has(#avatar)")
      .filter({ has: this.page.locator("yt-img-shadow") })
      .and(this.page.locator(channelHref))
      .first()
      .describe("Search result channel card thumbnail");
  }

  // YouTube sometimes swallows clicks on SPA anchors: it preventDefault()s the
  // anchor's navigation but never starts the SPA navigation (observed on Firefox
  // right after search results render; no /youtubei/v1/browse request follows).
  // Retry the click until the browser actually lands on the channel page, but
  // never re-click once a transition has started (its navigation-start fires
  // or the URL begins to move): then wait for the landing instead.
  public async clickChannelThumbnailButton(
    channelName: string | null = null,
    options: { click?: (locator: Locator) => Promise<void>; card?: boolean } = {},
  ): Promise<void> {
    const since = await this.eventWatcher.captureNavigationBaseline(this.ytPage.NavigationEndEvent);
    // The channel-card avatar anchor keeps the BDD soft1 journey in-document;
    // every other caller keeps the legacy top-video thumbnail contract.
    const button = options.card
      ? this.channelThumbnailButton(channelName)
      : this.topVideoChannelThumbnailButton(channelName);
    const channelUrl =
      channelName !== null
        ? new RegExp(`youtube\\.com/${escapeRegExp(channelName)}/?$`, "i")
        : /youtube\.com\/(@|channel\/)[^/?]*\/?$/i;
    await this.clickUntilLanded(button, channelUrl, options);
    if (options.click)
      await this.eventWatcher.waitForNavigationEnd({ since, expectedUrl: channelUrl });
  }

  public topVideoChannelNameButton(channelName: string | null = null): Locator {
    return (
      this.page
        .locator(
          "#channel-info #channel-name" +
            (channelName !== null ? `:has([href="/${channelName}" i])` : ""),
        )
        // .first() must not resolve a hidden ytd-channel-name (observed 2026-10-29).
        .filter({ visible: true })
        .first()
        .describe("Search result channel name")
    );
  }

  // Its click navigates by full page load, so this is data only, never a soft-route click target.
  public lockupVideoChannelAnchor(): Locator {
    return this.page
      .locator(LOCKUP_CHANNEL_ANCHOR)
      .first()
      .describe("Lockup-shaped search result channel link");
  }

  // Returns which shape the results offer: the target, lockup rows only, or neither. Waits
  // resolve on visible elements only — hidden lockup templates can precede everything else.
  public async waitForChannelTarget(
    channelTarget: Locator,
    timeoutMs: number = SEARCH_RESULTS_SHAPE_TIMEOUT_MS,
  ): Promise<SearchResultsShape> {
    const lockupRows = this.page.locator(LOCKUP_VIDEO_ROW).describe("Lockup-shaped search results");
    const visibleTarget = channelTarget
      .filter({ visible: true })
      .first()
      .describe("Visible search result channel target");
    const visibleLockupRow = lockupRows
      .filter({ visible: true })
      .first()
      .describe("Visible lockup-shaped search result");
    const targetWait = visibleTarget
      .waitFor({ state: "visible", timeout: timeoutMs })
      .then(() => "target" as const);
    const lockupWait = visibleLockupRow
      .waitFor({ state: "visible", timeout: timeoutMs })
      .then(() => "lockup" as const);
    // Swallow the losing wait: its rejection only means "this shape never appeared".
    targetWait.catch(() => {});
    lockupWait.catch(() => {});
    try {
      await Promise.race([targetWait, lockupWait]);
    } catch {
      return "none";
    }
    // Prefer the legacy target when both shapes rendered.
    return (await visibleTarget.count()) > 0 ? "target" : "lockup";
  }

  // Mobile keeps the search box hidden behind the header's search button
  public async openSearchForm(): Promise<void> {
    if (this.ytPage.isMobile) {
      await this.page
        .locator('button[aria-label="Search YouTube"]')
        .describe("Open YouTube search")
        .click();
    }
  }

  // Typing key-by-key leaves the search listbox unhighlighted. fill() fires one
  // bulk input event, which makes YouTube auto-highlight a suggestion
  // (aria-activedescendant) once the listbox appears; Enter then submits that
  // suggestion instead of the typed query.
  public async submitQuery(searchWord: string): Promise<void> {
    const searchBox = this.page
      .locator("input.yt-searchbox-input")
      .describe("YouTube search input");
    await searchBox.pressSequentially(searchWord);
    await searchBox.press("Enter");
  }

  public async search(searchWord: string, navigation: "soft" | "hard"): Promise<void> {
    // Match the parsed URL, not a raw pattern: the results URL can carry
    // extra query parameters in any order (a preserved mobile trace showed
    // /results?sp=mAEA&search_query=%40Apple), so "search_query first" must
    // not be assumed. The decoded value is compared, so encoded queries
    // (e.g. %40Apple) match their plain form.
    const resultsUrl = { pathname: "/results", searchParams: { search_query: searchWord } };
    switch (navigation) {
      case "soft": {
        const loadSince = await this.eventWatcher.captureNavigationBaseline(
          this.ytPage.NavigationEndEvent,
        );
        await this.page.goto("https://www.youtube.com", {
          waitUntil: "domcontentloaded",
        });
        await this.eventWatcher.waitForNavigationEnd({ since: loadSince });
        if (this.ytPage.isMobile) {
          // A hash-only goto on m.youtube.com stays in the same document and
          // fires no navigation event (observed 2026-10-01, YT-SPEC.md), so
          // there is nothing to wait for here.
          await this.page.goto("https://m.youtube.com/#searching", {
            waitUntil: "domcontentloaded",
          });
        }
        // The baseline is captured after the load above: only the search
        // transition's end event satisfies this wait.
        const submitSince = await this.eventWatcher.captureNavigationBaseline(
          this.ytPage.NavigationEndEvent,
        );
        await this.submitQuery(searchWord);
        await this.eventWatcher.waitForNavigationEnd({
          since: submitSince,
          expectedUrl: resultsUrl,
        });
        break;
      }
      case "hard": {
        const since = await this.eventWatcher.captureNavigationBaseline(
          this.ytPage.NavigationEndEvent,
        );
        await this.page.goto(`https://www.youtube.com/results?search_query=${searchWord}`, {
          waitUntil: "domcontentloaded",
        });
        await this.eventWatcher.waitForNavigationEnd({ since, expectedUrl: resultsUrl });
        break;
      }
    }
  }

  public async navigateToChannel(
    channelName: string | null,
    navigation: "soft1" | "soft2" | "hard",
    options: {
      click?: (locator: Locator) => Promise<void>;
      card?: boolean;
      since?: NavigationBaseline;
    } = {},
  ) {
    // Search-result cards link channels either by handle (/@name) or by
    // legacy channel id (/channel/UC...), depending on the result.
    const channelUrl =
      channelName !== null
        ? new RegExp(`youtube\\.com/${escapeRegExp(channelName)}/?$`, "i")
        : /youtube\.com\/(@|channel\/)[^/?]*\/?$/i;
    const since = options.since ?? (await this.eventWatcher.captureNavigationBaseline());
    switch (navigation) {
      case "soft1":
      case "soft2": {
        const button =
          navigation === "soft2"
            ? this.topVideoChannelNameButton(channelName)
            : options.card
              ? this.channelThumbnailButton(channelName)
              : this.topVideoChannelThumbnailButton(channelName);
        await this.expectSoftChannelTarget(button);
        await this.clickUntilLanded(button, channelUrl, options);
        break;
      }
      case "hard": {
        let relUrl = channelName === null ? null : `/${channelName}`;
        if (relUrl === null) {
          const channelButton = this.topVideoChannelThumbnailButton();
          const shape = await this.waitForChannelTarget(channelButton);
          if (shape === "lockup") {
            relUrl = await this.lockupVideoChannelAnchor().getAttribute("href");
          } else if (shape === "target") {
            await channelButton.waitFor({ state: "visible", timeout: 5_000 });
            relUrl = await channelButton.getAttribute("href");
          }
          if (relUrl === null) {
            const reason =
              shape === "none"
                ? "no channel target or lockup rows appeared"
                : "the rendered target carried no href";
            throw new Error(
              `The search results rendered no channel URL to navigate to (${reason}). Results URL: ${this.page.url()}`,
            );
          }
        }
        await this.page.goto(`https://www.youtube.com${relUrl}`, {
          waitUntil: "domcontentloaded",
        });
        break;
      }
    }
    await this.eventWatcher.waitForNavigationEnd({ since, expectedUrl: channelUrl });
  }

  // A soft navigation is impossible on lockup-shaped results; fail fast instead of
  // burning the test timeout on the click's auto-wait (YT-SPEC.md "Search results shapes").
  private async expectSoftChannelTarget(button: Locator): Promise<void> {
    const shape = await this.waitForChannelTarget(button);
    if (shape === "target") return;
    const reason =
      shape === "lockup"
        ? "rendered only lockup rows, whose channel links navigate by full page load (YT-SPEC.md)"
        : "rendered no channel target or lockup rows";
    throw new Error(
      `A soft navigation to the channel is impossible: the search results ${reason}. Redraw the search or skip with evidence. Results URL: ${this.page.url()}`,
    );
  }

  // YouTube sometimes swallows clicks on SPA anchors: it preventDefault()s the
  // anchor's navigation but never starts the SPA navigation (observed on Firefox
  // right after search results render; no /youtubei/v1/browse request follows).
  // Clicks are retried only while no transition has provably started; once a
  // start signal appears (navigation-start event, URL movement, or a document
  // replacement) the anchor is never clicked again — the wait for the landing
  // takes over, so a slow in-flight transition is never re-clicked.
  private async clickUntilLanded(
    button: Locator,
    expectedUrl: RegExp,
    options: { click?: (locator: Locator) => Promise<void> } = {},
  ): Promise<void> {
    const since = await this.eventWatcher.captureNavigationBaseline(
      this.ytPage.NavigationStartEvent,
    );
    for (let attempt = 0; attempt < 6; attempt++) {
      if (expectedUrl.test(this.page.url())) return;
      const urlBefore = this.page.url();
      if (options.click) await options.click(button);
      else await button.click();
      if (await this.waitForTransitionStart(since, urlBefore, SWALLOWED_CLICK_START_TIMEOUT_MS)) {
        await expect(this.page).toHaveURL(expectedUrl, { timeout: 30_000 });
        return;
      }
      // No start signal: a swallowed click. Retry the same anchor.
    }
    throw new Error(`Clicking never landed on ${expectedUrl}`);
  }

  // Resolves true once the transition shows a start signal (see
  // waitForTransitionStart).
  private async waitForTransitionStart(
    since: NavigationBaseline,
    urlBefore: string,
    timeout: number,
  ): Promise<boolean> {
    return waitForTransitionStart(this.page, since, urlBefore, timeout);
  }
}

export class YtVideoPage {
  constructor(private page: Page) {}

  public get channelThumbnailButton(): Locator {
    return this.page.locator("#owner [href]").first().describe("Video owner channel thumbnail");
  }
  public get channelNameButton(): Locator {
    return this.page.locator("#upload-info [href]").first().describe("Video owner channel name");
  }

  public async getPlaylistVideoIds(n: number): Promise<string[]> {
    return await this.page
      .locator("#playlist #thumbnail[href*='/watch?'],.YtmCompactMediaItemImage[href*='/watch']")
      .describe("Playlist video thumbnails")
      .evaluateAll(
        (links, n) =>
          links.slice(0, n).map((link) => {
            const url = new URL(link.getAttribute("href")!, location.href);
            return url.searchParams.get("v")!;
          }),
        n,
      );
  }

  public async getPlaylistSelectedVideoId(): Promise<string | null> {
    return await this.page
      .locator(
        "#playlist-items[selected] #thumbnail[href*='/watch?'],.ytmPlaylistPanelVideoRendererV2Selected [href*='/watch?']",
      )
      .describe("Selected playlist video")
      .evaluateAll((links) =>
        links.length === 0
          ? null
          : new URL(`https://www.youtube.com${links[0]!.getAttribute("href")!}`).searchParams.get(
              "v",
            ),
      );
  }
}

export class YtChannelPage {
  private ytPage: YtPage;

  constructor(
    private channelName: string,
    private page: Page,
    private eventWatcher: EventWatcher,
  ) {
    this.ytPage = new YtPage(this.page, this.eventWatcher);
  }

  public async navigateToCategory(
    category: CategoryKind,
    navigation: "soft" | "hard",
    wait = true,
    options: { click?: (locator: Locator) => Promise<void>; since?: NavigationBaseline } = {},
  ) {
    // Match by path so the pattern holds on www and m hosts alike. Channel
    // tabs expose no href (YT-SPEC.md); their identity is the endpoint URL in
    // the page's tab data model, and the landing URL is the causal check for
    // the category route.
    const expectedUrl = new RegExp(
      `/${escapeRegExp(this.channelName)}/${category.toLowerCase()}/?$`,
      "i",
    );
    const since = options.since ?? (await this.eventWatcher.captureNavigationBaseline());
    if (navigation === "hard") {
      // A hard navigation always re-commits the document, even when the URL
      // already matches: the URL alone does not prove the route is ready
      // (the initial load's navigation-end may still be pending).
      await this.page.goto(
        `https://www.youtube.com/${this.channelName}/${category.toLowerCase()}`,
        {
          waitUntil: "domcontentloaded",
        },
      );
    } else if (expectedUrl.test(this.page.url())) {
      // Already routed there. Do not click any tab; verify the route settled:
      // either the pending load's navigation-end arrives, or a previous firing
      // already ended on this route and nothing is in flight.
      if (wait) {
        await this.eventWatcher.waitForNavigationEnd({
          since,
          expectedUrl,
          requireNewFiring: false,
        });
      }
      return;
    } else {
      await this.clickCategoryTab(category, expectedUrl, options.click);
    }
    if (wait) {
      await this.eventWatcher.waitForNavigationEnd({ since, expectedUrl });
    }
  }

  // Channel tabs are yt-tab-shape elements with a localized tab-title and no
  // href (YT-SPEC.md); their identity is the endpoint URL in the page's tab
  // data model (see resolveCategoryTabIndex). Resolve the target tab from
  // that model and click it directly — never walk arbitrary candidate tabs.
  private async clickCategoryTab(
    category: CategoryKind,
    expectedUrl: RegExp,
    click?: (locator: Locator) => Promise<void>,
  ): Promise<void> {
    const tabIndex = await this.resolveCategoryTabIndex(expectedUrl);
    const tabs = this.page.locator("yt-tab-shape");
    for (let attempt = 0; ; attempt++) {
      const startSince = await this.eventWatcher.captureNavigationBaseline(
        this.ytPage.NavigationStartEvent,
      );
      const urlBefore = this.page.url();
      if (click) await click(tabs.nth(tabIndex).describe(`Channel ${category} tab`));
      else await tabs.nth(tabIndex).describe(`Channel ${category} tab`).click({ timeout: 5_000 });
      // Retry only a provably swallowed click: no navigation-start, no URL
      // movement, no document replacement within the start window. A slow
      // transition that did start is never re-clicked.
      if (
        await waitForTransitionStart(
          this.page,
          startSince,
          urlBefore,
          SWALLOWED_CLICK_START_TIMEOUT_MS,
        )
      ) {
        return; // navigateToCategory waits for the navigation-end
      }
      if (attempt >= 2) {
        throw new Error(
          `Clicking the ${category} channel tab (yt-tab-shape #${tabIndex}) never started a navigation after ${attempt + 1} clicks; ` +
            `the click is being swallowed (YT-SPEC.md router drop window)`,
        );
      }
    }
  }

  // Locates the index of the category tab from a tab data model that
  // belongs to the CURRENT routed page. After a soft arrival the document can
  // hold several browse elements at once — stale hidden ones from previously
  // routed pages plus the current one — and ytInitialData keeps the initial
  // hard load's model (observed on live YouTube, YT-SPEC.md), so a
  // first-match read resolves a foreign page's model. The model is therefore
  // located by its content: poll until any browse element's data (or
  // ytInitialData) exposes a tab endpoint matching the expected category
  // route. A stale foreign model never matches, so the gate keeps waiting for
  // the current page's model, however late it attaches; on genuine absence
  // it fails closed with the observed models as diagnostics.
  private async resolveCategoryTabIndex(expectedUrl: RegExp): Promise<number> {
    try {
      const indexHandle = await this.page.waitForFunction(
        (expectedUrl: RegExp) => {
          const tabUrlsOf = (contents: any) => {
            const tabs =
              contents?.twoColumnBrowseResultsRenderer?.tabs ??
              contents?.singleColumnBrowseResultsRenderer?.tabs;
            return (tabs ?? []).map((tab: any) => {
              const renderer = tab?.tabRenderer ?? tab;
              return renderer?.endpoint?.commandMetadata?.webCommandMetadata?.url ?? null;
            });
          };
          const sources: unknown[] = [(window as any).ytInitialData?.contents];
          document.querySelectorAll("ytd-browse, ytm-browse").forEach((element) => {
            sources.push((element as any).data?.contents);
          });
          for (const urls of sources.map(tabUrlsOf)) {
            const index = urls.findIndex(
              (url: string | null) => url !== null && expectedUrl.test(url),
            );
            // A truthy container, not the bare index: waitForFunction
            // resolves only on truthy returns, and a matching tab at index 0
            // would read as "not ready" and fail closed.
            if (index !== -1) return { index };
          }
          return false;
        },
        expectedUrl,
        { timeout: 10_000 },
      );
      try {
        // The poll resolved on the truthy container, never on false.
        const { index } = (await indexHandle.jsonValue()) as { index: number };
        return index;
      } finally {
        await indexHandle.dispose();
      }
    } catch {
      const observed = await this.page.evaluate(() => {
        const tabUrlsOf = (contents: any) =>
          (
            contents?.twoColumnBrowseResultsRenderer?.tabs ??
            contents?.singleColumnBrowseResultsRenderer?.tabs ??
            []
          ).map((tab: any) => {
            const renderer = tab?.tabRenderer ?? tab;
            return renderer?.endpoint?.commandMetadata?.webCommandMetadata?.url ?? null;
          });
        const models: { source: string; urls: (string | null)[] }[] = [];
        document.querySelectorAll("ytd-browse, ytm-browse").forEach((element, i) => {
          models.push({
            source: `${element.tagName.toLowerCase()}[${i}]`,
            urls: tabUrlsOf((element as any).data?.contents),
          });
        });
        models.push({
          source: "ytInitialData",
          urls: tabUrlsOf((window as any).ytInitialData?.contents),
        });
        return models;
      });
      throw new Error(
        `No channel tab data model of the current page exposes an endpoint matching ${expectedUrl} within 10s; ` +
          `observed models: ${JSON.stringify(observed)}`,
      );
    }
  }

  // A sort click is not a SPA navigation: no navigation-end fires and the URL
  // stays unchanged, so there is no event to wait for (see YT-SPEC.md). The
  // click issues one /youtubei/v1/browse request whose body carries the
  // control's continuation token — the chip-view-model data on classic
  // channels, the combobox chip's sheet model item on membership channels
  // (YT-SPEC.md "Sort dropdown UI"). Completion requires network and grid evidence:
  // 1. the token is read before the click (fail closed when absent);
  // 2. the /youtubei/v1/browse response must belong to a request started at
  //    or after the target click and carrying that exact token;
  // 3. after the click, the first video link is replaced or the same visible
  //    first link shows a new video ID; the leading visible IDs must match the response;
  // 4. an 800 ms quiet window lets the grid settle (test heuristic, not a
  //    YouTube guarantee). The response and render can arrive in either order.
  public async navigateToSort(
    sort: SortKind,
    options: {
      timeout?: number;
      click?: (locator: Locator) => Promise<void>;
      onAlreadySelected?: (label: string) => void;
    } = {},
  ) {
    const { timeout = 30_000 } = options;
    // One overall budget: every stage below derives its own deadline from the
    // same timeout, so the whole operation is bounded by it rather than by
    // the sum of several stage timeouts.
    const deadline = Date.now() + timeout;
    const remaining = () => Math.max(1, deadline - Date.now());
    const index = YoutubeDOM.sorts.indexOf(sort);
    // The sheet items expose the same canonical order as the classic chips
    // (YoutubeDOM.sorts), which is what index-based selection relies on.
    const viaDropdown = (await this.page.locator(YoutubeDOM.SORT_COMBOBOX).count()) > 0;
    // The tap-command data can attach after the chip renders (mobile), so
    // poll for the token instead of reading it once.
    let controlState: { token: string; selectedLabel?: string } | null;
    try {
      const handle = await this.page.waitForFunction(
        ({ viaDropdown, index, sortButtonSelector, comboboxSelector }) => {
          if (viaDropdown) {
            const combo = document.querySelector<HTMLElement>(comboboxSelector);
            const sheet = (combo?.closest("chip-view-model") as any)?.data?.tapCommand
              ?.innertubeCommand?.showSheetCommand?.panelLoadingStrategy?.inlineContent
              ?.sheetViewModel?.content?.listViewModel?.listItems;
            const item = sheet?.[index]?.listItemViewModel;
            const commands =
              item?.rendererContext?.commandContext?.onTap?.innertubeCommand?.commandExecutorCommand
                ?.commands ?? [];
            const token = commands
              .map((command: any) => command?.continuationCommand?.token)
              .find(Boolean);
            const label = item?.title?.content?.trim();
            const selectedLabel =
              item?.isSelected && combo?.innerText.trim() === label ? label : undefined;
            return token ? { token, selectedLabel } : null;
          }
          const chip = document.querySelectorAll<HTMLElement>(sortButtonSelector)[index];
          const token = (chip?.closest("chip-view-model") as any)?.data?.tapCommand
            ?.innertubeCommand?.continuationCommand?.token;
          const selectedLabel =
            chip?.getAttribute("aria-selected") === "true" ? chip.innerText.trim() : undefined;
          return token ? { token, selectedLabel } : null;
        },
        {
          viaDropdown,
          index,
          sortButtonSelector: YoutubeDOM.SORT_BUTTON,
          comboboxSelector: YoutubeDOM.SORT_COMBOBOX,
        },
        { timeout: Math.min(10_000, remaining()) },
      );
      controlState = await handle.jsonValue();
    } catch {
      controlState = null;
    }
    if (!controlState) {
      throw new Error(
        `The ${sort} sort control exposes no continuation token; its browse response cannot be identified (fail closed)`,
      );
    }
    const { token, selectedLabel } = controlState;
    if (selectedLabel && options.onAlreadySelected) {
      options.onAlreadySelected(selectedLabel);
      return;
    }
    // The response watcher is owned by this invocation: one listener and one
    // timer, both removed in the finally below on every exit. page.waitForResponse
    // instead keeps its listener armed until the deadline even when the click
    // already failed or the page closed. The wait promise only resolves — it
    // never rejects — so an abandoned wait can never surface later as an
    // unhandled rejection attributed to an arbitrary point.
    let resolveResponse!: (response: Response | null) => void;
    const responsePromise = new Promise<Response | null>((resolve) => {
      resolveResponse = resolve;
    });
    let resolveClickTime!: (clickedAt: number | null) => void;
    const clickTime = new Promise<number | null>((resolve) => {
      resolveClickTime = resolve;
    });
    function responseListener(response: Response) {
      const request = response.request();
      if (!response.url().includes("/youtubei/v1/browse")) return;
      if (browseContinuationOf(request) !== token) return;
      const requestStartedAt = request.timing().startTime;
      void clickTime.then((clickedAt) => {
        if (clickedAt !== null && requestStartedAt >= clickedAt) resolveResponse(response);
      });
    }
    const selector = viaDropdown ? SORT_SHEET_ITEMS : YoutubeDOM.SORT_BUTTON;
    let responseTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await this.armGridSwapWatch({ selector, index, viaDropdown });
      // Armed before the click so the click's own response is never missed.
      responseTimer = setTimeout(() => resolveResponse(null), remaining());
      this.page.on("response", responseListener);
      if (viaDropdown) {
        await this.page
          .locator(YoutubeDOM.SORT_COMBOBOX)
          .describe("Sort dropdown chip")
          .click({ timeout: remaining() });
      }
      const control = this.page
        .locator(selector)
        .nth(index)
        .describe(`Channel ${sort} sort ${viaDropdown ? "sheet item" : "chip"}`);
      if (options.click) await options.click(control);
      else await control.click({ timeout: remaining() });
      const clickedAt = await this.page
        .evaluate((): number | null => (window as any).__gridSwapWatch?.sortClickedAt ?? null)
        .catch((error: unknown) => {
          if (!this.page.isClosed()) throw error;
          return null;
        });
      resolveClickTime(clickedAt);
      const response = await responsePromise;
      if (response === null) {
        throw new errors.TimeoutError(
          `No /youtubei/v1/browse response matched the ${sort} chip's continuation token within ${timeout}ms; ` +
            "the click may have been swallowed, or YouTube degraded (a sort click can flip aria-selected without issuing any request)",
        );
      }
      let responseBody: unknown;
      try {
        responseBody = await response.json();
      } catch (cause) {
        throw new Error(`The ${sort} sort response has invalid or unreadable response content`, {
          cause,
        });
      }
      const responseIds = collectVideoIds(responseBody);
      if (responseIds.length === 0) {
        throw new Error(`The ${sort} sort response is missing video IDs`);
      }
      await this.waitForGridSwap(remaining(), { expectedIds: responseIds.slice(0, 3) });
    } finally {
      this.page.off("response", responseListener);
      if (responseTimer !== undefined) clearTimeout(responseTimer);
      // Settle waits abandoned by an early exit (they only ever resolve).
      resolveClickTime(null);
      resolveResponse(null);
      // Never leave an armed document-wide observer behind, whether the sort
      // completed, timed out, or the click itself failed. A closed page is
      // itself one of the exit causes and its observer dies with the
      // document: skip only then, so the original close/action error is not
      // replaced by a dispose failure; disposal errors on any other path
      // surface normally and are never swallowed.
      if (!this.page.isClosed()) {
        await this.disposeGridSwapWatch();
      }
    }
  }

  // An audience filter chip click is not a navigation: like a sort pick, the
  // chip bar and the grid re-render asynchronously while the URL stays put
  // (YT-SPEC.md "Sort dropdown UI"). The click is never replayed: the first
  // click takes effect and the wait below observes it.
  public async selectAudienceFilter(
    filter: "MembersOnly" | "Public",
    options: { timeout?: number; click?: (locator: Locator) => Promise<void> } = {},
  ) {
    const { timeout = 30_000 } = options;
    const deadline = Date.now() + timeout;
    const remaining = () => Math.max(1, deadline - Date.now());
    const index = filter === "MembersOnly" ? 0 : 1;
    const chip = this.page
      .locator(AUDIENCE_CHIP)
      .nth(index)
      .describe(`${filter} audience filter chip`);
    await this.armGridSwapWatch();
    try {
      if (options.click) await options.click(chip);
      else await chip.click({ timeout: remaining() });
      // A filter toggle's grid outcome is not contractual: the filtered grid
      // can swap, empty out (a category with no members-only videos), or
      // stay as-is, so unlike a sort pick there is no replacement to wait
      // for. Completion is a settled grid instead: at least 1.5s after the
      // click (a floor for YouTube to start the swap it is going to make)
      // and then 800ms without grid mutations.
      await this.page.evaluate(() => {
        (window as any).__gridSwapWatch.armTime = performance.now();
      });
      await this.page.waitForFunction(
        () => {
          const state = (window as any).__gridSwapWatch;
          if (!state) return false;
          const now = performance.now();
          return now - state.armTime >= 1_500 && now - state.lastMutation >= 800;
        },
        undefined,
        { timeout: remaining() },
      );
    } finally {
      if (!this.page.isClosed()) {
        await this.disposeGridSwapWatch();
      }
    }
  }

  private async armGridSwapWatch(sortControl?: {
    selector: string;
    index: number;
    viaDropdown: boolean;
  }) {
    await this.page.evaluate(
      ({ grid, links, sortControl, sheetContainers, sheetItem }) => {
        const w = window as any;
        // Keep replacement based on DOM order, even while the sheet hides the grid.
        const firstVideoInDom = () =>
          Array.from(document.querySelectorAll(grid))
            .map((root) => root.querySelector(links))
            .find((link) => link !== null);
        let currentFirstLink = firstVideoInDom();
        if (!currentFirstLink)
          throw new Error("Cannot observe the channel video grid before sorting");
        w.__gridSwapWatch?.dispose();

        const videoId = (href: string | null) =>
          href?.includes("/watch?")
            ? new URL(href, location.href).searchParams.get("v")
            : (href?.match(/\/(?:shorts|live)\/([^/?]+)/)?.[1] ?? null);
        const leadingVideos = (limit: number) => {
          const videos = new Map<string, Element>();
          for (const root of document.querySelectorAll(grid)) {
            for (const link of root.querySelectorAll(links)) {
              const id = videoId(link.getAttribute("href"));
              if (!id || videos.has(id) || !link.checkVisibility({ visibilityProperty: true })) {
                continue;
              }
              videos.set(id, link);
              if (videos.size === limit) return videos;
            }
          }
          return videos;
        };
        let clickedFirstId: string | undefined;
        let clickedFirstLink: Element | undefined;
        let reusedVideoId: string | null = null;
        const state = {
          leadingVideos,
          sortClickedAt: null as number | null,
          replacementAt: null as number | null,
          reusedLinkChangedAt: null as number | null,
          lastMutation: performance.now(),
          hasReuseEvidence: (link: Element | undefined, id: string) =>
            link === clickedFirstLink && id === reusedVideoId && id !== clickedFirstId,
          dispose: () => {
            observer.disconnect();
            document.removeEventListener("click", beforeSortClick, true);
          },
        };
        const isGridRecord = (record: MutationRecord) => {
          const changed = [...record.addedNodes, ...record.removedNodes].filter(
            (node): node is Element => node instanceof Element,
          );
          const touchesGrid =
            (record.target instanceof Element && record.target.closest(grid) !== null) ||
            changed.some((node) => node.matches(grid) || node.querySelector(grid) !== null);
          return (
            touchesGrid &&
            changed.some((node) => node.matches(links) || node.querySelector(links) !== null)
          );
        };
        const observer = new MutationObserver((records) => {
          const now = performance.now();
          if (records.some((record) => record.type === "childList" && isGridRecord(record))) {
            state.lastMutation = now;
            if (state.sortClickedAt !== null) {
              const first = firstVideoInDom();
              if (first && first !== currentFirstLink) {
                currentFirstLink = first;
                state.replacementAt = now;
              }
            }
          }
          if (clickedFirstLink && records.some((record) => record.type === "attributes")) {
            const id = videoId(clickedFirstLink.getAttribute("href"));
            if (
              records.some(
                (record) => record.type === "attributes" && videoId(record.oldValue) !== id,
              )
            ) {
              reusedVideoId = id;
              state.reusedLinkChangedAt = now;
              state.lastMutation = now;
            }
          }
        });

        function isShadowSheetClick(path: EventTarget[], index: number) {
          const item = path.find((node) => node instanceof Element && node.matches(sheetItem));
          if (!(item instanceof Element)) return false;
          // Playwright can click inside an open shadow root. The document's
          // selector cannot see the item, but the composed event path can.
          const root = item.getRootNode();
          return (
            root instanceof ShadowRoot &&
            path.some((node) => node instanceof Element && node.matches(sheetContainers)) &&
            root.querySelectorAll(sheetItem)[index] === item
          );
        }

        // A dropdown can open or Playwright can wait for actionability before
        // the sort click. Only the target click captures the baseline.
        function beforeSortClick(event: MouseEvent) {
          if (!sortControl || !event.isTrusted) return;
          const path = event.composedPath();
          const control = document.querySelectorAll(sortControl.selector)[sortControl.index];
          if (
            !(control && path.includes(control)) &&
            !(sortControl.viaDropdown && isShadowSheetClick(path, sortControl.index))
          )
            return;
          document.removeEventListener("click", beforeSortClick, true);
          observer.takeRecords();
          state.sortClickedAt = performance.timeOrigin + event.timeStamp;
          currentFirstLink = firstVideoInDom() ?? currentFirstLink;
          const first = leadingVideos(1).entries().next().value;
          if (!first) return;
          [clickedFirstId, clickedFirstLink] = first;
          observer.observe(clickedFirstLink, {
            attributes: true,
            attributeFilter: ["href"],
            attributeOldValue: true,
          });
        }
        w.__gridSwapWatch = state;
        observer.observe(document, { subtree: true, childList: true });
        if (sortControl) document.addEventListener("click", beforeSortClick, true);
      },
      {
        grid: VIDEO_GRID,
        links: VIDEO_LINKS,
        sortControl,
        sheetContainers: SORT_SHEET_CONTAINERS.join(","),
        sheetItem: SORT_SHEET_ITEM,
      },
    );
  }

  private async waitForGridSwap(timeout: number, options: { expectedIds: string[] }) {
    // The 800 ms quiet window is a heuristic settle delay, not a YouTube
    // guarantee. Grid replacements and video ID changes on the reused first
    // link both restart it.
    try {
      await this.page.waitForFunction(
        (expectedIds: string[]) => {
          const w = window as any;
          const state = w.__gridSwapWatch;
          if (!state || performance.now() - state.lastMutation < 800) return false;
          const current = state.leadingVideos(expectedIds.length) as Map<string, Element>;
          const firstId = expectedIds[0]!;
          return (
            (state.replacementAt !== null ||
              state.hasReuseEvidence(current.get(firstId), firstId)) &&
            JSON.stringify([...current.keys()]) === JSON.stringify(expectedIds)
          );
        },
        options.expectedIds,
        { timeout },
      );
    } catch (cause) {
      if (cause instanceof errors.TimeoutError) {
        throw await this.describeGridSwapState(options.expectedIds, cause);
      }
      throw cause;
    }
  }

  // Diagnostic aid: on a wait timeout, report which swap condition never
  // became true. Read-only; the wait contract itself is unchanged.
  private async describeGridSwapState(
    expectedIds: string[],
    cause: errors.TimeoutError,
  ): Promise<errors.TimeoutError> {
    let breakdown: string;
    try {
      const state = await this.page.evaluate(
        ({ expectedIds, grid }) => {
          const w = window as any;
          const s = w.__gridSwapWatch;
          if (!s) return null;
          const now = performance.now();
          return {
            msSinceReplacement: s.replacementAt === null ? null : Math.round(now - s.replacementAt),
            msSinceReusedLinkChange:
              s.reusedLinkChangedAt === null ? null : Math.round(now - s.reusedLinkChangedAt),
            msSinceLastMutation: Math.round(now - s.lastMutation),
            gridRoots: document.querySelectorAll(grid).length,
            currentIds: [...s.leadingVideos(10).keys()],
            expectedIds,
            selectedChipLabels: Array.from(
              document.querySelectorAll(
                "ytd-browse[page-subtype='channels'] [aria-selected='true'], ytm-browse [aria-selected='true']",
              ),
            ).map((el) => (el.textContent ?? "").trim()),
            url: location.href,
          };
        },
        { expectedIds, grid: VIDEO_GRID },
      );
      breakdown = state === null ? "grid swap watch state missing" : JSON.stringify(state);
    } catch (diagnosticCause) {
      breakdown = `unavailable: ${
        diagnosticCause instanceof Error ? diagnosticCause.message : String(diagnosticCause)
      }`;
    }
    return new errors.TimeoutError(`${cause.message}\nwaitForGridSwap breakdown: ${breakdown}`, {
      cause,
    });
  }

  private async disposeGridSwapWatch(): Promise<void> {
    await this.page.evaluate(() => {
      const w = window as any;
      const state = w.__gridSwapWatch;
      if (!state) return;
      state.dispose();
      delete w.__gridSwapWatch;
    });
  }

  public async getTopVideoIds(n: number = 3): Promise<string[]> {
    if (this.page.url().includes("shorts")) {
      return await this.page
        .locator(
          "ytd-browse[role='main'] #primary #contents [href*='/shorts'],ytm-browse .modern-tabs [href*='/shorts']",
        )
        .describe("Channel Shorts grid video links")
        .evaluateAll((links, n) => {
          const videoIds = links.map((link) => link.getAttribute("href")!.split("/").at(-1)!);
          return [...new Set(videoIds)].slice(0, n);
        }, n);
    } else {
      return await this.page
        .locator(
          "ytd-browse[role='main'] #primary #contents [href*='/watch'],ytm-browse .modern-tabs [href*='/watch']",
        )
        .describe("Channel video grid watch links")
        .evaluateAll((links, n) => {
          // Playwright serializes only this callback source into the page, so
          // module-scope helpers are undefined in the browser; extract the
          // "v" query inline, same shape as the Shorts branch above.
          const videoIds = links.map((link) => {
            const url = new URL(`https://www.youtube.com${link.getAttribute("href")!}`);
            return url.searchParams.get("v")!;
          });
          return [...new Set(videoIds)].slice(0, n);
        }, n);
    }
  }

  /** Visible title texts of the grid's first n videos (test aid). */
  public async getTopVideoTitles(n: number = 3): Promise<string[]> {
    return await this.page
      .locator(
        "ytd-browse[role='main'] #primary #contents > ytd-rich-item-renderer,ytm-browse .modern-tabs ytm-video-with-context-renderer",
      )
      .describe("Channel video grid items")
      .evaluateAll((rows, n) => {
        const titles: string[] = [];
        for (const row of rows) {
          const heading = row.querySelector("h3, [role='heading']");
          const title = (heading?.textContent ?? "").trim();
          if (title) titles.push(title);
          if (titles.length === n) break;
        }
        return titles;
      }, n);
  }

  public async getPlayAllUrl(category: CategoryKind, sort: SortKind): Promise<string> {
    const href = await this.page
      .locator(`.play-all-btn.${category.toLowerCase()}.${sort.toLowerCase()}`)
      .describe(`Play All ${category} ${sort} button`)
      .getAttribute("href");
    return `https://www.youtube.com${href}`;
  }

  // SPEC.md D02 display step: no Play All button is offered for the cell.
  public async expectNoPlayAllButton(): Promise<void> {
    await expect(this.page.locator(".play-all-btn").describe("Play All button")).toHaveCount(0);
  }
}
