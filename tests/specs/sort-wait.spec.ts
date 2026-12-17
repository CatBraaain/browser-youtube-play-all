import { errors, expect, type Page, type Route } from "@playwright/test";

import { ytTest } from "../fixture";
import { PlayAllJourney } from "../helpers/play-all-journey";
import { YtChannelPage } from "../utils";

// Synthetic channel pages served under https://synthetic.test — no live
// YouTube. Chip clicks mimic YouTube's sort flow (YT-SPEC.md): the chip carries
// a continuation token (chip-view-model data), the click issues one real
// /youtubei/v1/browse POST whose body carries that token, and the grid
// re-renders from the response's videos. Responses are served by a Playwright
// route so the helper observes actual network traffic.
type ChipScript = {
  token: string | null;
  unrelatedResponse?: { continuation: string; atMs: number };
  preResponseRerender?: { atMs: number; videoIds: string[]; reuseLinks?: boolean };
  matchedResponse?: {
    atMs: number;
    renderIds?: string[] | null;
    reuseLinks?: boolean;
    duringWindowCapture?: boolean;
  };
};

// Chips sit inside chip-view-model hosts whose data carries the tap command,
// like the real sort chip bar.
const chipsHtml = ["Latest", "Popular", "Oldest"]
  .map(
    (label, i) =>
      `<chip-view-model><button aria-selected="${i === 0}" style="display:inline-block;padding:8px 16px">${label}</button></chip-view-model>`,
  )
  .join("");

const sortPage = (
  scripts: Record<number, ChipScript>,
  chips = chipsHtml,
  initialIds = ["AAAAAAAAAAA"],
) => `<!doctype html><html><body style="margin:0">
<ytd-browse page-subtype="channels" role="main">
  <div id="primary">
    <div id="sort">${chips}</div>
    <div id="contents">${initialIds.map((id) => `<a href="/watch?v=${id}">Original</a>`).join("")}</div>
  </div>
</ytd-browse>
<script>
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const renderGrid = (ids, reuseLinks) => {
    const grid = document.querySelector("#contents");
    if (reuseLinks) {
      grid.querySelectorAll("a").forEach((link, i) => {
        link.setAttribute("href", \`/watch?v=\${ids[i]}\`);
      });
      performance.mark("grid-links-updated");
    } else {
      grid.innerHTML = ids.map((id) => \`<a href="/watch?v=\${id}">Sorted \${id}</a>\`).join("");
    }
  };
  const browse = (continuation) =>
    fetch("/youtubei/v1/browse", {
      method: "POST",
      body: JSON.stringify({ continuation }),
    }).then((res) => res.json());

  document.querySelectorAll("#sort > chip-view-model button, #sort > button").forEach((button, index) => {
    const script = ${JSON.stringify(scripts)}[String(index)] ?? {};
    // The chip's tap command with its continuation token, on the
    // chip-view-model host like the real chip bar.
    const host = button.closest("chip-view-model");
    if (host) {
      host.data = script.token === null
        ? { tapCommand: { innertubeCommand: {} } }
        : { tapCommand: { innertubeCommand: { continuationCommand: { token: script.token } } } };
    }
    const duringWindowCapture = script.matchedResponse?.duringWindowCapture === true;
    const clickTarget = duringWindowCapture ? window : button;
    clickTarget.addEventListener("click", (event) => {
      if (duringWindowCapture && !event.composedPath().includes(button)) return;
      if (script.unrelatedResponse) {
        sleep(script.unrelatedResponse.atMs).then(() =>
          browse(script.unrelatedResponse.continuation),
        );
      }
      if (script.preResponseRerender) {
        sleep(script.preResponseRerender.atMs).then(() =>
          renderGrid(script.preResponseRerender.videoIds, script.preResponseRerender.reuseLinks),
        );
      }
      if (script.matchedResponse) {
        const m = script.matchedResponse;
        const response = m.atMs === 0 ? browse(script.token) : sleep(m.atMs).then(() => browse(script.token));
        response.then((json) => {
          if (m.renderIds !== null) {
            renderGrid(m.renderIds ?? json.videos.map((v) => v.videoId), m.reuseLinks);
          }
        });
      }
    }, duringWindowCapture);
  });
</script>
</body></html>`;

const routePage = (body: string) => async (route: Route) => {
  await route.fulfill({ contentType: "text/html", body });
};

// Serves /youtubei/v1/browse POSTs with the requested videos. Register after
// the /** page route: the most recently registered route wins.
const browseRoute =
  (responses: Record<string, { videoIds: string[]; delayMs?: number }> = {}) =>
  async (route: Route) => {
    const body = route.request().postDataJSON() as { continuation: string };
    const response = responses[body.continuation] ?? { videoIds: ["XXXXXXXXXXX"] };
    if (response.delayMs) await new Promise((r) => setTimeout(r, response.delayMs));
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ videos: response.videoIds.map((videoId) => ({ videoId })) }),
    });
  };

// Playwright's Page keeps an internal event-listener registry; listenerCount
// reads it (playwright-core uses it itself) but it is absent from the public
// types, hence the narrow cast.
const responseListenerCount = (page: Page) =>
  (page as unknown as { listenerCount(event: string): number }).listenerCount("response");

const latestOnly =
  '<button aria-selected="true" style="display:inline-block;padding:8px 16px">Latest</button>';

ytTest(
  "waits for the first video to be replaced, not an unrelated link insertion",
  async ({ page, eventWatcher }) => {
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage({
          2: {
            token: "sort-oldest",
            preResponseRerender: { atMs: 100, videoIds: ["AAAAAAAAAAA"] },
            matchedResponse: { atMs: 0 },
          },
        }),
      ),
    );
    await page.route(
      "https://synthetic.test/youtubei/v1/browse",
      browseRoute({ "sort-oldest": { videoIds: ["BBBBBBBBBBB"], delayMs: 2_000 } }),
    );
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    let completed = false;
    const sorting = channel.navigateToSort("Oldest").then(() => {
      completed = true;
    });
    await page.waitForTimeout(1_500);
    expect(completed).toBe(false);
    await sorting;
    await expect(page.locator("#contents a").first()).toHaveAttribute(
      "href",
      "/watch?v=BBBBBBBBBBB",
    );
  },
);

ytTest(
  "the journey keeps an already selected sort without clicking it again",
  async ({ page, eventWatcher }, testInfo) => {
    await page.route(
      "https://synthetic.test/**",
      routePage(sortPage({ 0: { token: "sort-latest" } })),
    );
    await page.goto("https://synthetic.test/@example/videos");
    const journey = new PlayAllJourney(page, eventWatcher, testInfo);
    await journey.selectSort("Latest");
    await journey.expectSort("Latest");
  },
);

ytTest(
  "waits for a re-click to replace the video node even when its href is unchanged",
  async ({ page, eventWatcher }) => {
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage({
          0: { token: "sort-latest", matchedResponse: { atMs: 20 } },
        }),
      ),
    );
    await page.route(
      "https://synthetic.test/youtubei/v1/browse",
      browseRoute({ "sort-latest": { videoIds: ["AAAAAAAAAAA"] } }),
    );
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    await channel.navigateToSort("Latest");
    await expect(page.locator("#contents a").first()).toHaveText("Sorted AAAAAAAAAAA");
  },
);

for (const beforeResponse of [false, true]) {
  ytTest(
    `settles after video IDs change in place ${beforeResponse ? "before" : "after"} the matched response`,
    async ({ page, eventWatcher }) => {
      const oldIds = ["AAAAAAAAAAA", "BBBBBBBBBBB", "CCCCCCCCCCC"];
      const videoIds = [...oldIds].reverse();
      await page.route(
        "https://synthetic.test/**",
        routePage(
          sortPage(
            {
              2: {
                token: "sort-oldest",
                ...(beforeResponse && {
                  preResponseRerender: { atMs: 1_000, videoIds, reuseLinks: true },
                }),
                matchedResponse: {
                  atMs: 0,
                  renderIds: beforeResponse ? null : videoIds,
                  reuseLinks: true,
                },
              },
            },
            chipsHtml,
            oldIds,
          ),
        ),
      );
      await page.route(
        "https://synthetic.test/youtubei/v1/browse",
        browseRoute({ "sort-oldest": { videoIds, delayMs: 1_300 } }),
      );
      await page.goto("https://synthetic.test/@example/videos");

      const channel = new YtChannelPage("@example", page, eventWatcher);
      const first = page.locator("#contents a").first();
      await first.evaluate((node) => node.setAttribute("data-original-first", ""));
      await channel.navigateToSort("Oldest", { timeout: 4_000 });
      const msSinceUpdate = await page.evaluate(
        () => performance.now() - performance.getEntriesByName("grid-links-updated")[0]!.startTime,
      );
      expect(msSinceUpdate).toBeGreaterThanOrEqual(800);
      await expect(first).toHaveAttribute("data-original-first", "");
      expect(
        await page
          .locator("#contents a")
          .evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
      ).toEqual(videoIds.map((id) => `/watch?v=${id}`));
    },
  );
}

for (const beforeClick of [true, false]) {
  ytTest(
    `rejects a matching grid when ${beforeClick ? "the only update is before the click" : "only a non-first link changes"}`,
    async ({ page, eventWatcher }) => {
      const videoIds = beforeClick
        ? ["CCCCCCCCCCC", "BBBBBBBBBBB"]
        : ["AAAAAAAAAAA", "CCCCCCCCCCC"];
      await page.route(
        "https://synthetic.test/**",
        routePage(
          sortPage(
            {
              2: {
                token: "sort-oldest",
                matchedResponse: {
                  atMs: 0,
                  renderIds: beforeClick ? null : videoIds,
                  reuseLinks: true,
                },
              },
            },
            chipsHtml,
            ["AAAAAAAAAAA", "BBBBBBBBBBB"],
          ),
        ),
      );
      await page.route(
        "https://synthetic.test/youtubei/v1/browse",
        browseRoute({ "sort-oldest": { videoIds } }),
      );
      await page.goto("https://synthetic.test/@example/videos");

      const channel = new YtChannelPage("@example", page, eventWatcher);
      await expect(
        channel.navigateToSort("Oldest", {
          timeout: 2_200,
          click: async (chip) => {
            if (beforeClick) {
              await page
                .locator("#contents a")
                .first()
                .evaluate((link) => {
                  link.setAttribute("href", "/watch?v=CCCCCCCCCCC");
                });
            }
            await chip.click();
          },
        }),
      ).rejects.toThrow(/waitForGridSwap breakdown/);
      expect(
        await page
          .locator("#contents a")
          .evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
      ).toEqual(videoIds.map((id) => `/watch?v=${id}`));
    },
  );
}

ytTest(
  "a dropdown with shadow DOM options may hide the grid until it is replaced",
  async ({ page, eventWatcher }) => {
    const chips = `<chip-bar-view-model><chip-view-model><button role="combobox">Sort</button></chip-view-model></chip-bar-view-model>
  <ytd-popup-container hidden></ytd-popup-container>`;
    await page.route("https://synthetic.test/**", routePage(sortPage({}, chips)));
    await page.route(
      "https://synthetic.test/youtubei/v1/browse",
      browseRoute({ "sort-oldest": { videoIds: ["BBBBBBBBBBB"] } }),
    );
    await page.goto("https://synthetic.test/@example/videos");
    await page.evaluate(() => {
      const host = document.querySelector("chip-view-model") as Element & { data: unknown };
      const item = (token: string) => ({
        listItemViewModel: {
          rendererContext: {
            commandContext: {
              onTap: {
                innertubeCommand: {
                  commandExecutorCommand: { commands: [{ continuationCommand: { token } }] },
                },
              },
            },
          },
        },
      });
      host.data = {
        tapCommand: {
          innertubeCommand: {
            showSheetCommand: {
              panelLoadingStrategy: {
                inlineContent: {
                  sheetViewModel: {
                    content: {
                      listViewModel: {
                        listItems: [item("sort-latest"), item("sort-popular"), item("sort-oldest")],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      };
      const grid = document.querySelector<HTMLElement>("#contents")!;
      const popup = document.querySelector<HTMLElement>("ytd-popup-container")!;
      const options = popup.attachShadow({ mode: "open" });
      options.innerHTML = [0, 1, 2]
        .map((index) => `<button role="menuitem">Option ${index}</button>`)
        .join("");
      host.querySelector("button")!.addEventListener("click", () => {
        grid.hidden = true;
        popup.hidden = false;
      });
      options.querySelectorAll("button")[2]!.addEventListener("click", async () => {
        popup.hidden = true;
        const response = await fetch("/youtubei/v1/browse", {
          method: "POST",
          body: JSON.stringify({ continuation: "sort-oldest" }),
        });
        const { videos } = await response.json();
        const replacement = grid.cloneNode() as HTMLElement;
        replacement.innerHTML = `<a href="/watch?v=${videos[0].videoId}">Sorted</a>`;
        grid.replaceWith(replacement);
        requestAnimationFrame(() => {
          replacement.hidden = false;
        });
      });
    });

    const channel = new YtChannelPage("@example", page, eventWatcher);
    await channel.navigateToSort("Oldest", { timeout: 3_000 });
    await expect(page.locator("#contents a").first()).toHaveAttribute(
      "href",
      "/watch?v=BBBBBBBBBBB",
    );
  },
);

ytTest(
  "a transient visibility change and an unrelated insertion do not replace the first link",
  async ({ page, eventWatcher }) => {
    const videoIds = ["AAAAAAAAAAA", "BBBBBBBBBBB"];
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage(
          {
            2: { token: "sort-oldest", matchedResponse: { atMs: 0, renderIds: null } },
          },
          chipsHtml,
          videoIds,
        ),
      ),
    );
    await page.route(
      "https://synthetic.test/youtubei/v1/browse",
      browseRoute({ "sort-oldest": { videoIds } }),
    );
    await page.goto("https://synthetic.test/@example/videos");
    await page.evaluate(() => {
      document.querySelectorAll("#sort button")[2]!.addEventListener("click", () => {
        const first = document.querySelector<HTMLAnchorElement>("#contents a")!;
        const unrelated = document.createElement("a");
        unrelated.href = "/watch?v=CCCCCCCCCCC";
        first.hidden = true;
        first.after(unrelated);
        requestAnimationFrame(() => {
          unrelated.remove();
          first.hidden = false;
        });
      });
    });

    const channel = new YtChannelPage("@example", page, eventWatcher);
    await expect(channel.navigateToSort("Oldest", { timeout: 2_200 })).rejects.toThrow(
      /waitForGridSwap breakdown/,
    );
    await expect(page.locator("#contents a").first()).toBeVisible();
  },
);

ytTest(
  "rejects a reused first link when the rest of the leading order differs",
  async ({ page, eventWatcher }) => {
    const videoIds = ["DDDDDDDDDDD", "BBBBBBBBBBB", "CCCCCCCCCCC"];
    const renderedIds = [videoIds[0]!, videoIds[2]!, videoIds[1]!];
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage(
          {
            2: {
              token: "sort-oldest",
              matchedResponse: { atMs: 0, renderIds: renderedIds, reuseLinks: true },
            },
          },
          chipsHtml,
          ["AAAAAAAAAAA", "BBBBBBBBBBB", "CCCCCCCCCCC"],
        ),
      ),
    );
    await page.route(
      "https://synthetic.test/youtubei/v1/browse",
      browseRoute({ "sort-oldest": { videoIds } }),
    );
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    await expect(channel.navigateToSort("Oldest", { timeout: 2_200 })).rejects.toThrow(
      /waitForGridSwap breakdown/,
    );
    expect(
      await page
        .locator("#contents a")
        .evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
    ).toEqual(renderedIds.map((id) => `/watch?v=${id}`));
  },
);

ytTest(
  "an unrelated browse response plus an old-grid re-render does not complete the sort",
  async ({ page, eventWatcher }) => {
    // The M2 hole: an unrelated /youtubei/v1/browse response (different
    // continuation) resolves while the OLD sort's grid re-renders. Only the
    // click's own response (matched by the chip's continuation token) may
    // complete the wait.
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage({
          2: {
            token: "sort-oldest",
            unrelatedResponse: { continuation: "unrelated", atMs: 200 },
            preResponseRerender: { atMs: 400, videoIds: ["AAAAAAAAAAA"] },
            matchedResponse: { atMs: 0 },
          },
        }),
      ),
    );
    await page.route(
      "https://synthetic.test/youtubei/v1/browse",
      browseRoute({
        unrelated: { videoIds: ["CCCCCCCCCCC"] },
        "sort-oldest": { videoIds: ["BBBBBBBBBBB"], delayMs: 3_000 },
      }),
    );
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    let completed = false;
    const sorting = channel.navigateToSort("Oldest", { timeout: 10_000 }).then(() => {
      completed = true;
    });
    await page.waitForTimeout(1_600);
    expect(completed).toBe(false);
    await sorting;
    await expect(page.locator("#contents a").first()).toHaveAttribute(
      "href",
      "/watch?v=BBBBBBBBBBB",
    );
  },
);

for (const clickIssuesRequest of [false, true]) {
  ytTest(
    clickIssuesRequest
      ? "uses the sort click's response after an earlier same-token request responds"
      : "rejects a response to a same-token request sent before the sort click",
    async ({ page, eventWatcher }) => {
      const videoIds = ["BBBBBBBBBBB"];
      await page.route(
        "https://synthetic.test/**",
        routePage(
          sortPage({
            2: {
              token: "sort-oldest",
              ...(clickIssuesRequest
                ? { matchedResponse: { atMs: 0, duringWindowCapture: true } }
                : { preResponseRerender: { atMs: 0, videoIds } }),
            },
          }),
        ),
      );
      let releaseEarlierResponse!: () => void;
      const holdEarlierResponse = new Promise<void>((resolve) => {
        releaseEarlierResponse = resolve;
      });
      let releaseClickResponse!: () => void;
      const holdClickResponse = new Promise<void>((resolve) => {
        releaseClickResponse = resolve;
      });
      const browseUrl = "https://synthetic.test/youtubei/v1/browse";
      await page.route(browseUrl, async (route) => {
        await holdClickResponse;
        await browseRoute({ "sort-oldest": { videoIds } })(route);
      });
      await page.route(
        browseUrl,
        async (route) => {
          await holdEarlierResponse;
          await browseRoute({
            "sort-oldest": { videoIds: clickIssuesRequest ? ["CCCCCCCCCCC"] : videoIds },
          })(route);
        },
        { times: 1 },
      );
      await page.goto("https://synthetic.test/@example/videos");

      const channel = new YtChannelPage("@example", page, eventWatcher);
      const firstVideo = page.locator("#contents a").first().describe("First visible video");
      const expectedHref = `/watch?v=${videoIds[0]}`;
      await ytTest.step(
        "Click the sort chip while an earlier same-token request is pending",
        async () => {
          const sorting = channel.navigateToSort("Oldest", {
            timeout: clickIssuesRequest ? 4_000 : 2_200,
            click: async (control) => {
              try {
                const earlierRequest = page.waitForRequest(browseUrl);
                await page.evaluate(() => {
                  void fetch("/youtubei/v1/browse", {
                    method: "POST",
                    body: JSON.stringify({ continuation: "sort-oldest" }),
                  });
                });
                const request = await earlierRequest;
                await control.click({ timeout: 2_000 });
                const earlierResponse = page.waitForResponse(
                  (response) => response.request() === request,
                );
                releaseEarlierResponse();
                await earlierResponse;
                releaseClickResponse();
                if (clickIssuesRequest)
                  await expect(firstVideo).toHaveAttribute("href", expectedHref);
              } finally {
                releaseEarlierResponse();
                releaseClickResponse();
              }
            },
          });
          if (clickIssuesRequest) await sorting;
          else await expect(sorting).rejects.toThrow(/No \/youtubei\/v1\/browse response matched/);
          await expect(firstVideo).toHaveAttribute("href", expectedHref);
        },
      );
    },
  );
}

ytTest(
  "fails closed when no browse response matches the chip's continuation token",
  async ({ page, eventWatcher }) => {
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage({
          2: {
            token: "sort-oldest",
            unrelatedResponse: { continuation: "unrelated", atMs: 100 },
            preResponseRerender: { atMs: 300, videoIds: ["AAAAAAAAAAA"] },
          },
        }),
      ),
    );
    await page.route(
      "https://synthetic.test/youtubei/v1/browse",
      browseRoute({ unrelated: { videoIds: ["CCCCCCCCCCC"] } }),
    );
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    await expect(channel.navigateToSort("Oldest", { timeout: 1_200 })).rejects.toThrow(
      /continuation token|sort/i,
    );
  },
);

ytTest(
  "fails closed when the sort chip exposes no continuation token",
  async ({ page, eventWatcher }) => {
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage({
          1: { token: null, matchedResponse: { atMs: 20 } },
        }),
      ),
    );
    await page.route("https://synthetic.test/youtubei/v1/browse", browseRoute());
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    await expect(channel.navigateToSort("Popular", { timeout: 2_000 })).rejects.toThrow(
      /no continuation token|token/i,
    );
    expect(await page.evaluate(() => (window as any).__gridSwapWatch)).toBeUndefined();
  },
);

ytTest(
  "rejects a matching sort response with invalid JSON after an old-grid replacement",
  async ({ page, eventWatcher }) => {
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage({
          2: {
            token: "sort-oldest",
            preResponseRerender: { atMs: 100, videoIds: ["AAAAAAAAAAA"] },
            matchedResponse: { atMs: 0, renderIds: ["AAAAAAAAAAA"] },
          },
        }),
      ),
    );
    await page.route("https://synthetic.test/youtubei/v1/browse", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: "{" });
    });
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    const baseline = responseListenerCount(page);
    await expect(channel.navigateToSort("Oldest")).rejects.toThrow(
      /sort.*invalid|invalid.*sort|sort.*unreadable|unreadable.*sort/i,
    );
    expect(responseListenerCount(page)).toBe(baseline);
    expect(await page.evaluate(() => (window as any).__gridSwapWatch)).toBeUndefined();
  },
);

ytTest(
  "rejects a matching sort response without video IDs after an old-grid replacement",
  async ({ page, eventWatcher }) => {
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage({
          2: {
            token: "sort-oldest",
            preResponseRerender: { atMs: 100, videoIds: ["AAAAAAAAAAA"] },
            matchedResponse: { atMs: 0, renderIds: ["AAAAAAAAAAA"] },
          },
        }),
      ),
    );
    await page.route("https://synthetic.test/youtubei/v1/browse", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ videos: [] }),
      });
    });
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    const baseline = responseListenerCount(page);
    await expect(channel.navigateToSort("Oldest")).rejects.toThrow(/sort.*missing video IDs/i);
    expect(responseListenerCount(page)).toBe(baseline);
    expect(await page.evaluate(() => (window as any).__gridSwapWatch)).toBeUndefined();
  },
);

for (const videoId of ["", " \t "]) {
  ytTest(
    `rejects a matching sort response with unusable video ID ${JSON.stringify(videoId)}`,
    async ({ page, eventWatcher }) => {
      await page.route(
        "https://synthetic.test/**",
        routePage(
          sortPage({
            2: { token: "sort-oldest", matchedResponse: { atMs: 0 } },
          }),
        ),
      );
      await page.route("https://synthetic.test/youtubei/v1/browse", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ videos: [{ videoId }] }),
        });
      });
      await page.goto("https://synthetic.test/@example/videos");

      const channel = new YtChannelPage("@example", page, eventWatcher);
      const baseline = responseListenerCount(page);
      await expect(channel.navigateToSort("Oldest")).rejects.toThrow(/sort.*missing video IDs/i);
      expect(responseListenerCount(page)).toBe(baseline);
      expect(await page.evaluate(() => (window as any).__gridSwapWatch)).toBeUndefined();
    },
  );
}

ytTest(
  "a matched response whose videos are not rendered does not complete the sort",
  async ({ page, eventWatcher }) => {
    // Response identity alone is not enough: if the grid never comes to show
    // the matched response's videos (here it re-renders the OLD ids instead),
    // the applied state is unproven and the wait must fail closed.
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage({
          1: { token: "sort-popular", matchedResponse: { atMs: 100, renderIds: ["AAAAAAAAAAA"] } },
        }),
      ),
    );
    await page.route(
      "https://synthetic.test/youtubei/v1/browse",
      browseRoute({ "sort-popular": { videoIds: ["BBBBBBBBBBB"] } }),
    );
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    await expect(channel.navigateToSort("Popular", { timeout: 1_800 })).rejects.toBeInstanceOf(
      errors.TimeoutError,
    );
  },
);

ytTest("disposes the grid watch after a completed sort", async ({ page, eventWatcher }) => {
  await page.route(
    "https://synthetic.test/**",
    routePage(
      sortPage({
        1: { token: "sort-popular", matchedResponse: { atMs: 20 } },
      }),
    ),
  );
  await page.route(
    "https://synthetic.test/youtubei/v1/browse",
    browseRoute({ "sort-popular": { videoIds: ["BBBBBBBBBBB"] } }),
  );
  await page.goto("https://synthetic.test/@example/videos");

  const channel = new YtChannelPage("@example", page, eventWatcher);
  await channel.navigateToSort("Popular");
  expect(await page.evaluate(() => (window as any).__gridSwapWatch)).toBeUndefined();
});

ytTest("disposes the grid watch when the sort chip is missing", async ({ page, eventWatcher }) => {
  // Only the Latest chip exists, so the Popular click fails before any wait.
  await page.route(
    "https://synthetic.test/**",
    routePage(
      sortPage(
        {
          0: { token: "sort-latest", matchedResponse: { atMs: 20 } },
        },
        latestOnly,
      ),
    ),
  );
  await page.route("https://synthetic.test/youtubei/v1/browse", browseRoute());
  await page.goto("https://synthetic.test/@example/videos");

  const channel = new YtChannelPage("@example", page, eventWatcher);
  await expect(channel.navigateToSort("Popular", { timeout: 500 })).rejects.toThrow();
  expect(await page.evaluate(() => (window as any).__gridSwapWatch)).toBeUndefined();
});

ytTest(
  "no armed response listener or unhandled rejection leaks when the click fails before the response wait",
  async ({ page, eventWatcher }) => {
    // F4: the response wait is armed before the click; a failing click must
    // not leave it behind — neither as a listener that stays armed until its
    // own deadline nor as a later unhandled rejection attributed to an
    // arbitrary point.
    const chipsWithHiddenPopular = ["Latest", "Popular", "Oldest"]
      .map(
        (label, i) =>
          `<chip-view-model><button aria-selected="${i === 0}" style="display:${
            label === "Popular" ? "none" : "inline-block"
          };padding:8px 16px">${label}</button></chip-view-model>`,
      )
      .join("");
    await page.route(
      "https://synthetic.test/**",
      routePage(
        sortPage(
          { 1: { token: "sort-popular", matchedResponse: { atMs: 20 } } },
          chipsWithHiddenPopular,
        ),
      ),
    );
    await page.route("https://synthetic.test/youtubei/v1/browse", browseRoute());
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    const baseline = responseListenerCount(page);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      await expect(channel.navigateToSort("Popular", { timeout: 600 })).rejects.toThrow();
      // The invocation's own response listener is gone at exit, not left
      // armed until the deadline.
      expect(responseListenerCount(page)).toBe(baseline);
      // Wait past the armed response wait's own deadline: with the leak, its
      // rejection would surface here as an unhandled rejection.
      await page.waitForTimeout(1_500);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    expect(await page.evaluate(() => (window as any).__gridSwapWatch)).toBeUndefined();
  },
);

ytTest(
  "navigateToSort cleans up its response watcher when the page closes mid-sort",
  async ({ page, eventWatcher }) => {
    // Page close is one of the exits: the response watcher must not outlive
    // the invocation, nothing may reject late, and the surfaced error must
    // come from the sort operation, never from disposing the grid watch on
    // the closed page.
    let releaseBrowseRoute!: () => void;
    const holdBrowseRoute = new Promise<void>((resolve) => {
      releaseBrowseRoute = resolve;
    });
    await page.route(
      "https://synthetic.test/**",
      routePage(sortPage({ 1: { token: "sort-popular", matchedResponse: { atMs: 0 } } })),
    );
    await page.route("https://synthetic.test/youtubei/v1/browse", async (route) => {
      const requestBody = route.request().postDataJSON() as { continuation: string };
      if (requestBody.continuation !== "sort-popular") {
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({ videos: [{ videoId: "XXXXXXXXXXX" }] }),
        });
        return;
      }
      await holdBrowseRoute;
      // Closing the page may dispose the route before this abort runs.
      await route.abort().catch(() => {});
    });
    await page.goto("https://synthetic.test/@example/videos");

    const channel = new YtChannelPage("@example", page, eventWatcher);
    const baseline = responseListenerCount(page);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const matchingBrowseRequest = page.waitForRequest(
      (request) =>
        request.url() === "https://synthetic.test/youtubei/v1/browse" &&
        request.method() === "POST" &&
        (request.postDataJSON() as { continuation: string }).continuation === "sort-popular",
    );
    // Request dispatch and Playwright's click acknowledgement can interleave.
    // Preserve the operation's rejection rather than assuming which one wins.
    const sorting = channel.navigateToSort("Popular", { timeout: 1_500 }).then(
      () => null,
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );
    try {
      // The matching request proves the click handler dispatched its browse.
      await matchingBrowseRequest;
      await page.close();
      releaseBrowseRoute();

      const sortError = await sorting;
      if (!(sortError instanceof Error)) {
        throw new Error("Expected the sort operation to reject after page close");
      }
      if (sortError instanceof errors.TimeoutError) {
        expect(sortError.message).toMatch(
          /No \/youtubei\/v1\/browse response matched.*continuation token/i,
        );
      } else {
        expect(sortError.message).toMatch(/^locator\.click:/i);
        expect(sortError.message).toMatch(/closed/i);
        expect(sortError.message).not.toMatch(/page\.evaluate|disposeGridSwapWatch/i);
      }
      expect(responseListenerCount(page)).toBe(baseline);
      // Past the abandoned deadline nothing rejects late.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(unhandled).toEqual([]);
    } finally {
      releaseBrowseRoute();
      if (!page.isClosed()) await page.close();
      process.off("unhandledRejection", onUnhandled);
    }
  },
);

ytTest("disposes the grid watch when the swap wait times out", async ({ page, eventWatcher }) => {
  await page.route(
    "https://synthetic.test/**",
    routePage(sortPage({ 2: { token: "sort-oldest" } })),
  );
  await page.route(
    "https://synthetic.test/youtubei/v1/browse",
    browseRoute({ "sort-oldest": { videoIds: ["BBBBBBBBBBB"] } }),
  );
  await page.goto("https://synthetic.test/@example/videos");

  const channel = new YtChannelPage("@example", page, eventWatcher);
  await expect(channel.navigateToSort("Oldest", { timeout: 800 })).rejects.toBeInstanceOf(
    errors.TimeoutError,
  );
  expect(await page.evaluate(() => (window as any).__gridSwapWatch)).toBeUndefined();
});
