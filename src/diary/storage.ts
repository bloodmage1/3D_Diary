import { BookmarkTab, PageEntry } from "./types";

const LEGACY_STORAGE_KEY = "minimal_3d_diary_entries_v1";
const STORAGE_KEY = "minimal_3d_diary_entries_v2";
const STATE_STORAGE_KEY = "minimal_3d_diary_ui_state_v1";

export const TOTAL_SHEETS = 60;
export const TOTAL_PAGES = TOTAL_SHEETS * 2; // 120 pages

// Spread index s in [1..59]:
// Left page number = 2 * s, Right page number = 2 * s + 1
// Spread 0: Front endpaper (left) + Page 1 Title leaf (right)
// Spread 60: Page 120 Final leaf (left) + Back endpaper (right)
export const DEFAULT_SPREAD_INDEX = 14; // 14 sheets left, 46 sheets right (2026-12-21 / 2026-12-24 week)

export const BOOKMARK_TABS: BookmarkTab[] = [
  {
    id: "index",
    label: "표지 · 인덱스",
    shortLabel: "IDX",
    spreadIndex: 1,
    accentHex: "#5A626A",
  },
  {
    id: "oct",
    label: "10월 · Q4 시작",
    shortLabel: "OCT",
    spreadIndex: 4,
    accentHex: "#495867",
  },
  {
    id: "nov",
    label: "11월 · 주간",
    shortLabel: "NOV",
    spreadIndex: 9,
    accentHex: "#5C6B5E",
  },
  {
    id: "dec",
    label: "12월 · 이번 주",
    shortLabel: "DEC",
    spreadIndex: 14,
    accentHex: "#7A5C47",
  },
  {
    id: "jan",
    label: "2027 · 1월",
    shortLabel: "JAN",
    spreadIndex: 22,
    accentHex: "#4A5D6E",
  },
  {
    id: "feb",
    label: "2027 · 2월",
    shortLabel: "FEB",
    spreadIndex: 34,
    accentHex: "#625B70",
  },
  {
    id: "notes",
    label: "모눈 노트",
    shortLabel: "NOTE",
    spreadIndex: 50,
    accentHex: "#6D685F",
  },
];

const WEEKDAYS_EN = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MONTHS_EN = [
  "JANUARY",
  "FEBRUARY",
  "MARCH",
  "APRIL",
  "MAY",
  "JUNE",
  "JULY",
  "AUGUST",
  "SEPTEMBER",
  "OCTOBER",
  "NOVEMBER",
  "DECEMBER",
];

function formatIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDays(base: Date, days: number): Date {
  const d = new Date(base.getTime());
  d.setDate(d.getDate() + days);
  return d;
}

function shortMd(d: Date): string {
  return `${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
}

function buildSeedPages(): Record<number, PageEntry> {
  const pages: Record<number, PageEntry> = {};
  // Anchor Spread 14 (Pages 28 & 29) to Week of 2026-12-21 (Mon) and 2026-12-24 (Thu)
  const baseMonday = new Date(2026, 11, 21, 12, 0, 0); // 2026-12-21

  pages[1] = {
    pageNumber: 1,
    kind: "title",
    isoDate: "2026-09-21",
    weekLabel: "ATELIER A5",
    heading: "2026 — 2027 SCHEDULER",
    subheading: "MINIMALIST WEEKLY & DAILY GRID",
    focusItems: [],
    schedule: [],
    memo: "",
  };

  for (let s = 1; s <= 59; s++) {
    const leftPage = 2 * s;
    const rightPage = 2 * s + 1;
    const weekOffset = s - DEFAULT_SPREAD_INDEX;
    const monday = addDays(baseMonday, weekOffset * 7);
    const sunday = addDays(monday, 6);
    const focusDay = addDays(monday, 3); // Thursday of that week (e.g. 12.24 THU for s=14)
    const weekNum = (((51 + weekOffset) % 52) + 52) % 52 + 1;
    const monthHeading = `${MONTHS_EN[focusDay.getMonth()]} ${focusDay.getFullYear()}`;
    const weekLabel = `${focusDay.getFullYear()} · W${String(weekNum).padStart(2, "0")}`;

    if (s >= 49) {
      // Clean empty 5mm grid note spreads at the back
      pages[leftPage] = {
        pageNumber: leftPage,
        kind: "notes",
        isoDate: formatIso(monday),
        weekLabel: `NOTES · ${String(s - 48).padStart(2, "0")}`,
        heading: "GRID NOTES",
        subheading: "5MM ARCHITECTURAL GRAPH",
        focusItems: ["", ""],
        focusDone: [false, false],
        schedule: [],
        memo: "",
        stickers: [],
        handwritten: [],
      };
      pages[rightPage] = {
        pageNumber: rightPage,
        kind: "notes",
        isoDate: formatIso(focusDay),
        weekLabel: `NOTES · ${String(s - 48).padStart(2, "0")}`,
        heading: "IDEA & ARCHIVE",
        subheading: "FREEFORM MEMO",
        focusItems: ["", ""],
        focusDone: [false, false],
        schedule: [],
        memo: "",
        stickers: [],
        handwritten: [],
      };
      continue;
    }

    pages[leftPage] = {
      pageNumber: leftPage,
      kind: "weekly",
      isoDate: formatIso(monday),
      weekLabel,
      heading: monthHeading,
      subheading: `${shortMd(monday)} MON — ${shortMd(sunday)} SUN`,
      focusItems: ["", "", ""],
      focusDone: [false, false, false],
      schedule: Array.from({ length: 7 }, (_, idx) => {
        const d = addDays(monday, idx);
        const label = `${shortMd(d)} ${WEEKDAYS_EN[d.getDay()]}`;
        return {
          time: label,
          title: "",
          done: false,
        };
      }),
      memo: "",
      stickers: [],
      handwritten: [],
    };

    pages[rightPage] = {
      pageNumber: rightPage,
      kind: "daily",
      isoDate: formatIso(focusDay),
      weekLabel,
      heading: `${shortMd(focusDay)} ${WEEKDAYS_EN[focusDay.getDay()]}`,
      subheading: `DAILY TIMELINE · ${monthHeading}`,
      focusItems: ["", "", ""],
      focusDone: [false, false, false],
      schedule: [
        { time: "09:00", title: "", done: false },
        { time: "10:30", title: "", done: false },
        { time: "13:30", title: "", done: false },
        { time: "15:30", title: "", done: false },
        { time: "17:30", title: "", done: false },
        { time: "20:00", title: "", done: false },
      ],
      memo: "",
      stickers: [],
      handwritten: [],
    };
  }

  pages[120] = {
    pageNumber: 120,
    kind: "notes",
    isoDate: "2027-10-31",
    weekLabel: "NOTES · 12",
    heading: "GRID NOTES",
    subheading: "A5 · 148 × 210 MM · 60 SHEETS",
    focusItems: ["", ""],
    focusDone: [false, false],
    schedule: [],
    memo: "",
    stickers: [],
    handwritten: [],
  };

  return pages;
}

export function loadDiaryEntries(): Record<number, PageEntry> {
  const seeded = buildSeedPages();
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return seeded;
    const parsed = JSON.parse(raw) as Record<string, Partial<PageEntry>>;
    for (const [key, patch] of Object.entries(parsed)) {
      const num = Number(key);
      if (seeded[num] && patch) {
        seeded[num] = {
          ...seeded[num],
          ...patch,
          pageNumber: num,
        };
      }
    }
  } catch {
    // Fallback cleanly to seeded pages if storage is unavailable
  }
  return seeded;
}

export function saveDiaryEntries(entries: Record<number, PageEntry>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore quota errors
  }
}

export function loadSavedSpreadIndex(): number {
  try {
    const raw = localStorage.getItem(STATE_STORAGE_KEY);
    if (!raw) return DEFAULT_SPREAD_INDEX;
    const parsed = JSON.parse(raw) as { spreadIndex?: number };
    if (
      typeof parsed.spreadIndex === "number" &&
      parsed.spreadIndex >= 1 &&
      parsed.spreadIndex <= 59
    ) {
      return Math.floor(parsed.spreadIndex);
    }
  } catch {
    // Ignore
  }
  return DEFAULT_SPREAD_INDEX;
}

export function saveSpreadIndex(spreadIndex: number): void {
  try {
    localStorage.setItem(STATE_STORAGE_KEY, JSON.stringify({ spreadIndex }));
  } catch {
    // Ignore
  }
}

export function findSpreadByIsoDate(
  entries: Record<number, PageEntry>,
  targetIso: string,
): number {
  let bestSpread = DEFAULT_SPREAD_INDEX;
  let bestDiff = Number.POSITIVE_INFINITY;
  const targetMs = new Date(`${targetIso}T12:00:00`).getTime();
  if (Number.isNaN(targetMs)) return DEFAULT_SPREAD_INDEX;

  for (let s = 1; s <= 59; s++) {
    const left = entries[2 * s];
    const right = entries[2 * s + 1];
    for (const p of [left, right]) {
      if (!p) continue;
      const ms = new Date(`${p.isoDate}T12:00:00`).getTime();
      const diff = Math.abs(ms - targetMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestSpread = s;
      }
    }
  }
  return bestSpread;
}
