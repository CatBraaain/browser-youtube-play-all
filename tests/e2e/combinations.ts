export type Category = "Videos" | "Shorts" | "Streams";
export type Sort = "Latest" | "Popular" | "Oldest";
export type Audience = "Public" | "Members only";

export type CellRow<S extends Sort = Sort> = { route: "hard"; category: Category; sort: S };
export type MenuEntry = { audience: Audience; category: Category; sort: Sort };

const categories: Category[] = ["Videos", "Shorts", "Streams"];
const allSorts: Sort[] = ["Latest", "Popular", "Oldest"];
const membersSorts: Sort[] = ["Latest", "Oldest"];

function cells<S extends Sort>(sorts: S[]): CellRow<S>[] {
  return categories.flatMap((category) =>
    sorts.map((sort): CellRow<S> => ({ route: "hard", category, sort })),
  );
}

export const publicLatestAndPopularRows = cells(["Latest", "Popular"]);
export const publicOldestRows = cells(["Oldest"]);
export const d02MembersLatestRows = cells(["Latest"]);
export const d02MembersOldestRows = cells(["Oldest"]);
export const d02HiddenRows = cells(["Popular"]);

// Menu entries per channel: the public-only channel lists the 9 public
// entries; the membership channel adds the 6 shown Members-only entries.
export const publicMenuEntries: MenuEntry[] = cells(allSorts).map(({ category, sort }) => ({
  audience: "Public" as const,
  category,
  sort,
}));

export const nasaMenuEntries: MenuEntry[] = [
  ...publicMenuEntries,
  ...cells(membersSorts).map(({ category, sort }) => ({
    audience: "Members only" as const,
    category,
    sort,
  })),
];

export const appleChannel = "@Apple";
export const nasaChannel = "@NASASpaceFlight";
