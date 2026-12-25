import { BookmarkTab, PageEntry } from "./types";

const STORAGE_KEY = "minimal_3d_diary_entries_v1";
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
    focusItems: [
      "A5 · 148 × 210 mm · 5mm Grid",
      "60 Sheets · 0.12 mm Ivory Paper",
      "Personal Archive & Daily Focus",
    ],
    schedule: [],
    memo: "차분한 기록과 명료한 일정 관리를 위한 미니멀 다이어리.",
  };

  for (let s = 1; s <= 59; s++) {
    const leftPage = 2 * s;
    const rightPage = 2 * s + 1;
    const weekOffset = s - DEFAULT_SPREAD_INDEX;
    const monday = addDays(baseMonday, weekOffset * 7);
    const sunday = addDays(monday, 6);
    const focusDay = addDays(monday, 3); // Thursday of that week (e.g. 12.24 THU for s=14)
    const weekNum = ((51 + weekOffset) % 52 + 52) % 52 + 1;
    const monthHeading = `${MONTHS_EN[focusDay.getMonth()]} ${focusDay.getFullYear()}`;
    const weekLabel = `${focusDay.getFullYear()} · W${String(weekNum).padStart(2, "0")}`;

    if (s >= 49) {
      // Clean 5mm grid note spreads at the back
      pages[leftPage] = {
        pageNumber: leftPage,
        kind: "notes",
        isoDate: formatIso(monday),
        weekLabel: `NOTES · ${String(s - 48).padStart(2, "0")}`,
        heading: "GRID NOTES",
        subheading: "5MM ARCHITECTURAL GRAPH",
        focusItems: [
          "프로젝트 구조 스케치 및 핵심 수치 정리",
          "불필요한 장식 없이 핵심 문장만 기록",
        ],
        schedule: [],
        memo:
          s === 50
            ? "• 종이 질감과 여백의 균형 유지\n• 주간 회고 핵심 3줄 요약\n• 다음 분기 마일스톤 초안 정리"
            : "",
      };
      pages[rightPage] = {
        pageNumber: rightPage,
        kind: "notes",
        isoDate: formatIso(focusDay),
        weekLabel: `NOTES · ${String(s - 48).padStart(2, "0")}`,
        heading: "IDEA & ARCHIVE",
        subheading: "FREEFORM MEMO",
        focusItems: ["읽은 책 핵심 문장 발췌", "회의 결정사항 요약"],
        schedule: [],
        memo:
          s === 50
            ? "1. 단순할수록 오래 지속된다.\n2. 하루 핵심 우선순위는 3개를 넘기지 않는다."
            : "",
      };
      continue;
    }

    const isAnchorSpread = s === DEFAULT_SPREAD_INDEX;
    const isNextSpread = s === DEFAULT_SPREAD_INDEX + 1;

    pages[leftPage] = {
      pageNumber: leftPage,
      kind: "weekly",
      isoDate: formatIso(monday),
      weekLabel,
      heading: monthHeading,
      subheading: `${shortMd(monday)} MON — ${shortMd(sunday)} SUN`,
      focusItems: isAnchorSpread
        ? [
            "연말 스프린트 마감 및 문서 정돈",
            "웹 3D 다이어리 물리 곡률·조명 검수",
            "새해 1분기 로드맵 초안 확정",
          ]
        : isNextSpread
          ? [
              "연간 회고 정리 및 백업 점검",
              "1월 첫째 주 핵심 목표 3건 선정",
            ]
          : [
              "주간 핵심 과제 2건 집중 완료",
              "일일 타임블록 리뷰 (오전 09:00)",
            ],
      schedule: Array.from({ length: 7 }, (_, idx) => {
        const d = addDays(monday, idx);
        const label = `${shortMd(d)} ${WEEKDAYS_EN[d.getDay()]}`;
        let title = "";
        if (isAnchorSpread) {
          const sample = [
            "주간 계획 수립 · 디자인 스펙 확정",
            "코어 아키텍처 리뷰 (10:30)",
            "프로토타입 사용성 점검 · 피드백 반영",
            "집중 개발 블록 · 저녁 팀 싱크",
            "품질 검수 및 릴리즈 노트 정리",
            "개인 독서 및 서재 정리",
            "주간 회고 · 다음 주 일정 브리핑",
          ];
          title = sample[idx];
        } else if (isNextSpread && idx < 4) {
          const sample = [
            "연말 문서 아카이빙",
            "데이터 백업 및 시스템 정리",
            "연간 회고 노트 작성",
            "신년 목표 타임라인 설계",
          ];
          title = sample[idx];
        } else if (idx === 0 || idx === 3) {
          title = idx === 0 ? "주간 목표 점검 미팅" : "집중 작업 블록 (Deep Work)";
        }
        return {
          time: label,
          title,
          done: isAnchorSpread && idx < 3,
        };
      }),
      memo: isAnchorSpread
        ? "이번 주 원칙: 장식을 덜어내고 가독성에 집중."
        : "핵심 우선순위 위주로 간결하게 기록.",
      stickers: isAnchorSpread
        ? [
            {
              id: "seed_stk_p28_0",
              pageNumber: leftPage,
              kind: "check_seal",
              designX: 884,
              designY: 265,
              rotationDeg: -4,
              linkedCellId: "schedule:0",
            },
          ]
        : isNextSpread
          ? [
              {
                id: "seed_stk_p30_0",
                pageNumber: leftPage,
                kind: "check_seal",
                designX: 866,
                designY: 382,
                rotationDeg: -3,
                linkedCellId: "schedule:1",
              },
              {
                id: "seed_stk_p30_1",
                pageNumber: leftPage,
                kind: "done_tab",
                designX: 842,
                designY: 618,
                rotationDeg: 2,
                linkedCellId: "schedule:3",
              },
            ]
          : [],
    };

    pages[rightPage] = {
      pageNumber: rightPage,
      kind: "daily",
      isoDate: formatIso(focusDay),
      weekLabel,
      heading: `${shortMd(focusDay)} ${WEEKDAYS_EN[focusDay.getDay()]}`,
      subheading: `DAILY TIMELINE · ${monthHeading}`,
      focusItems: isAnchorSpread
        ? [
            "A5 물리 치수 및 60장 적층 두께 검증",
            "PBR 미색 종이 질감 · 제본선 음영 튜닝",
            "페이지 넘김 S자 곡률 캡처 확인",
          ]
        : [
            "오전 핵심 집중 블록 (90분)",
            "오후 커뮤니케이션 및 문서 업데이트",
          ],
      schedule: [
        {
          time: "09:00",
          title: isAnchorSpread ? "모닝 브리핑 · 오늘의 우선순위 확정" : "일간 계획 점검",
          done: isAnchorSpread,
        },
        {
          time: "10:30",
          title: isAnchorSpread ? "3D 버텍스 곡률 & 셰이더 구현" : "핵심 과제 집중 세션",
          done: isAnchorSpread,
        },
        {
          time: "13:30",
          title: isAnchorSpread ? "조명 각도 · 소프트 섀도우 튜닝" : "문서 검토 및 피드백",
          done: false,
        },
        {
          time: "15:30",
          title: isAnchorSpread ? "5종 키프레임 캡처 및 품질 비교" : "오후 리뷰 미팅",
          done: false,
        },
        {
          time: "17:30",
          title: isAnchorSpread ? "일일 마감 정리 · 내일 일정 체크" : "마감 로그 작성",
          done: false,
        },
        {
          time: "20:00",
          title: isAnchorSpread ? "독서 40분 · 개인 회고 메모" : "",
          done: false,
        },
      ],
      memo: isAnchorSpread
        ? "MEMO\n• 눈이 편안한 미색 아이보리 종이 톤 유지\n• 중앙 제본선 음영 및 60장 단면 층 확인"
        : "오늘의 핵심 메모를 모눈 위에 기록합니다.",
      stickers: isAnchorSpread
        ? [
            {
              id: "seed_stk_p29_0",
              pageNumber: rightPage,
              kind: "done_tab",
              designX: 846,
              designY: 279,
              rotationDeg: -1.5,
              linkedCellId: "focus:0",
            },
          ]
        : [],
    };
  }

  pages[120] = {
    pageNumber: 120,
    kind: "notes",
    isoDate: "2027-10-31",
    weekLabel: "COLOPHON",
    heading: "ARCHIVE SPECIFICATION",
    subheading: "A5 · 148 × 210 MM · 60 SHEETS",
    focusItems: ["0.12mm Acid-Free Ivory Paper", "Lay-Flat Thread & Hardcover Binding"],
    schedule: [],
    memo: "Designed for clarity, calm focus, and tactile realism.",
  };

  return pages;
}

export function loadDiaryEntries(): Record<number, PageEntry> {
  const seeded = buildSeedPages();
  try {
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
