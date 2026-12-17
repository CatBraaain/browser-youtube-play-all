# Test Cases

This specification helps users, developers and agents select tests for the YouTube Play All extension. It defines the test conditions, actions, expected results and screenshots. Other implementation details are left to the developer.

The D01–D03 cases are implemented as E2E tests in `tests/e2e/play-all.test.ts`, driven by the combinations in `tests/e2e/combinations.ts`. A01, E01 and E02 run in `tests/e2e/resolution.test.ts`. A02 runs in `tests/e2e/menu-resolution.test.ts`. S01 runs in `tests/e2e/ui-sync.test.ts`.

## Scope and notation

### Navigation routes

On hard routes, load the target URL directly with a full page load, without going through search.

| Case | Page to load directly |
| --- | --- |
| D01, D02 | Target category, including Popular for Members only |
| D03 | Channel home |
| A01, E01, E02 | First category under test |
| A02 | Channel home with fixed test responses |

On soft1 and soft2, go from the first channel to search results, then to another channel's home and its category without reloading the page. The routes differ in which link to follow in the search results:

- soft1: channel thumbnail
- soft2: channel name

A sort selection or audience filter activation is not a navigation.

### Test devices

Check each case with the following combinations.

| Case and route | Chrome desktop | Chrome mobile | Firefox desktop |
| --- | --- | --- | --- |
| D01–D03, A01, E01, E02 (hard) | Included | Included | Included |
| A02 (hard) | Included | Excluded | Excluded |
| S01 (soft1) | Included | Included | Included |
| S01 (soft2) | Included | Excluded | Included |

### Button display combinations

Each cell shows whether the Play All button appears for that category, sort, and audience. Read rows as categories and columns as sorts.

| Category | Audience | Latest | Popular | Oldest |
| --- | --- | --- | --- | --- |
| Videos | Public | shown | shown | shown |
| Shorts | Public | shown | shown | shown |
| Streams | Public | shown | shown | shown |
| Videos | Members only | shown | hidden | shown |
| Shorts | Members only | shown | hidden | shown |
| Streams | Members only | shown | hidden | shown |

## Case list

D01–D03 include automated checks and review screenshots. All other cases use automated checks only.

| ID | Group | Target page | Category | Sort | Audience | Navigation |
| --- | --- | --- | --- | --- | --- | --- |
| D01 | Display / Destination | Category of the membership-free channel @Apple | Videos / Shorts / Streams | Latest / Popular / Oldest | Public | hard |
| D02 | Display / Destination | Category of the channel with membership perks @NASASpaceFlight | Videos / Shorts / Streams | Latest / Popular / Oldest | Public / Members only | hard |
| D03 | Display | Home of each channel in D01 and D02 | — | — | Public / Members only | hard |
| A01 | Async | Channel category | Videos | Oldest → Latest → Popular | Public / Members only | hard |
| A02 | Async | Home of a channel with membership perks | — | — | Public / Members only | hard |
| E01 | Error | Channel category | Videos | Oldest → Popular | Public | hard |
| E02 | Error | Channel category | Videos / Shorts / Streams | Latest / Oldest | Members only | hard |
| S01 | Channel change | Category of another channel | Videos | Latest | Public | soft1 / soft2 |

### A01: delayed Oldest resolution

While the public Videos / Oldest link is delayed, the Play All menu shows the public Latest and Popular links in their usual order. When the link resolves, it appears immediately after the public Videos / Popular link.

While resolving Videos / Oldest is delayed, the viewer selects Oldest, then Latest, then Popular; Oldest finishes resolving. The button remains "Play All (Popular)", and the selection stays on Popular. With Members only, the toggle also keeps the selection and the delayed resolution never overwrites it.

### A02: links available during delayed resolution

Hold only the public Videos / Oldest resolution. While it is held, the resolved public Shorts / Oldest, Streams / Oldest, and Members-only entries appear as working links to their playlists. The visible entries follow the D03 menu order. Follow the Shorts / Oldest link, then reopen the channel menu with the hold still in place. Release the hold and verify that the public Videos / Oldest link is added in its D03 position.

### E01: Oldest resolution failure

Videos / Oldest alone cannot be resolved. Select Oldest and press the shown "Play All (Oldest) (error)". The error button has no working playlist link, and pressing it leaves the viewer on the same page. Verify these two behaviors separately from that error state:

- Open the extension menu and follow Videos / Popular. Its playlist opens and displays a video.
- On the original category page, select Popular with YouTube's sort control. A working "Play All (Popular)" button appears without leaving the category page.

### E02: members-only playlist resolution failure

The Members only filter is selected, and that category's members-only playlist alone cannot be resolved. The button shows "Play All (Latest) (error)" or "Play All (Oldest) (error)", following the selected sort, instead of a working playlist link.

### S01: selectors and UI updates after a channel change

Run the following checks together in one test per supported route and device combination (five tests in total).

1. Load Videos / Public / Latest on channel A directly and check the Play All button link.
2. Search for channel B. Follow the specified route to B's home and open Videos. Verify that each transition after loading A keeps the same document.
3. Use the same selectors as on hard routes to find the selected Latest sort, the Play All button and the menu.
4. Verify that there is exactly one button and one menu. The button reads "Play All (Latest)" and its link changes from A's to B's Videos / Latest playlist. Open the menu and check all nine public entries. For each category, Latest and Popular point to the matching playlists for B. Each Oldest entry links to a watch page with a video ID and a playlist ID.

## Review operation

The E2E tests verify the cases in this specification. The D01–D03 tests capture review screenshots during the same execution as their assertions. Each screenshot has structured metadata for its case, channel, category, sort, audience, route and stage.

Check D03 once per channel on each supported device. Run the check in the Videos / Public / Latest test before loading the category URL directly. On the channel home, open and close the menu with the toggle. Verify the exact entries from the button display table in menu order, the link for each entry, and that all buttons are visible on screen at the same time. The menu lists public entries first and Members-only entries after them. Within each group, the category order is Videos, Shorts, Streams. Within a category, the sort order is Latest, Popular, Oldest, omitting unavailable entries. Capture the closed and open states and verify that clicking outside closes the menu.

In D01 and D02, check the button state and capture the category page. If the button appears, check its link, press it, verify the destination and capture the playlist.

Capture full-viewport screenshots in the same run as the assertions. Screenshots are attached in operation order. Traces for screenshot-bearing tests are retained for successful runs as well as failed runs. Other tests retain traces only on failure (`trace: "retain-on-failure"`). Mobile keeps the Pixel 5 portrait viewport.

For Public Latest and Popular in D01 and D02, verify that the playlist ID in the button link exactly matches the ID for the target channel, category and selected sort. Press the button and verify that the playlist opens with the same ID and that its panel shows at least one video.

For Public Oldest, exclude videos that YouTube marks as unplayable. Verify that the first video in the selected category's Oldest grid matches the starting video of the playlist opened with the button.

The E2E gallery (`e2e-gallery.html`) displays screenshots from the same E2E execution. The Playwright HTML report provides the screenshots and traces. The owner judges the observed behavior from the screenshots. Assertion status stays with the runner's pass/fail, not with how the screenshots look.

### Running and viewing a review

`bun run test` builds the extension and runs all spec and E2E projects across Chrome desktop, Chrome mobile and Firefox desktop. Chrome mobile skips the soft2 routes (they are desktop-only). The gallery uses the screenshots attached by this run.

`bun run review` starts Vite and serves the gallery without running tests. Run `bun run test` first. View it at `e2e-gallery.html` under the URL Vite prints, normally `http://127.0.0.1:5173/e2e-gallery.html`.

Play All buttons keep the extension's normal, hover and focus background colors in preference to ordinary inline background colors. In trace snapshots, Play All buttons keep these colors and suppress the viewer's target outline. Other targets' highlights and click-position markers remain visible.
