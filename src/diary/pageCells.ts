import { DESIGN_PAGE_HEIGHT, DESIGN_PAGE_WIDTH } from "./pageLayoutConstants";
import { PageEntry } from "./types";

export interface PageCellDef {
  id: string;
  kind: "schedule" | "focus" | "memo";
  index?: number;
  multiline: boolean;
  label: string;
  placeholder: string;
  box: { x: number; y: number; w: number; h: number };
  checkbox?: { x: number; y: number; size: number };
  penStart: {
    x: number;
    baselineY: number;
    fontSizePx: number;
    maxWidth: number;
    lineHeight: number;
    maxLines: number;
  };
}

export function readCellTextFromEntry(
  entry: PageEntry | undefined,
  cell: Pick<PageCellDef, "kind" | "index">,
): string {
  if (!entry) return "";
  if (cell.kind === "schedule" && cell.index !== undefined) {
    return entry.schedule[cell.index]?.title || "";
  }
  if (cell.kind === "focus" && cell.index !== undefined) {
    return entry.focusItems[cell.index] || "";
  }
  if (cell.kind === "memo") {
    return entry.memo.replace(/^MEMO\s*\n?/i, "");
  }
  return "";
}

export function getPageMargins(pageNumber: number) {
  const isLeft = pageNumber % 2 === 0;
  const marginLeft = isLeft ? 52 : 70;
  const marginRight = isLeft ? 70 : 52;
  const contentX0 = marginLeft;
  const contentX1 = DESIGN_PAGE_WIDTH - marginRight;
  const contentW = contentX1 - contentX0; // 902
  return { isLeft, contentX0, contentX1, contentW };
}

/**
 * Single source of truth for all divided writable cells & checkboxes on a diary page.
 * Shared by 2D Canvas rendering, 3D raycast hit-testing, screen-space text box projection, and 3D Pen writing!
 */
export function getPageCells(
  entry: PageEntry | undefined,
  pageNumber: number,
): PageCellDef[] {
  if (!entry || entry.kind === "title") return [];
  const { contentX0, contentW } = getPageMargins(pageNumber);
  const h = DESIGN_PAGE_HEIGHT;
  const cells: PageCellDef[] = [];

  if (entry.kind === "weekly") {
    const tableTop = 206;
    const rowH = 118;
    const tableBottom = tableTop + rowH * 7; // 1032

    // 7 Divided Weekday Schedule Cells (MON..SUN)
    for (let i = 0; i < 7; i++) {
      const rowY = tableTop + i * rowH;
      const dayLabel = entry.schedule[i]?.time || `DAY ${i + 1}`;
      cells.push({
        id: `schedule:${i}`,
        kind: "schedule",
        index: i,
        multiline: false,
        label: dayLabel,
        placeholder: `${dayLabel} 일정을 입력하세요`,
        box: {
          x: contentX0 + 206,
          y: rowY + 6,
          w: contentW - 212,
          h: rowH - 12,
        },
        checkbox: {
          x: contentX0 + 164,
          y: rowY + 24,
          size: 30,
        },
        penStart: {
          x: contentX0 + 214,
          baselineY: rowY + 54,
          fontSizePx: 44,
          maxWidth: contentW - 224,
          lineHeight: 50,
          maxLines: 2,
        },
      });
    }

    // 3 Divided Weekly Focus Cells at bottom
    const focusHeaderBottom = tableBottom + 54;
    const focusRowH = 62;
    for (let i = 0; i < 3; i++) {
      const fy = focusHeaderBottom + i * focusRowH;
      cells.push({
        id: `focus:${i}`,
        kind: "focus",
        index: i,
        multiline: false,
        label: `주간 핵심 ${i + 1}`,
        placeholder: `주간 우선순위 ${i + 1} 입력...`,
        box: {
          x: contentX0 + 36,
          y: fy + 4,
          w: contentW - 42,
          h: focusRowH - 8,
        },
        penStart: {
          x: contentX0 + 44,
          baselineY: fy + 45,
          fontSizePx: 41,
          maxWidth: contentW - 54,
          lineHeight: 46,
          maxLines: 1,
        },
      });
    }

    // Bottom Weekly Note Cell
    const memoY = focusHeaderBottom + 3 * focusRowH + 8;
    cells.push({
      id: "memo",
      kind: "memo",
      multiline: false,
      label: "주간 한 줄 원칙",
      placeholder: "이번 주 메모 입력...",
      box: {
        x: contentX0 + 4,
        y: memoY,
        w: contentW - 8,
        h: h - 82 - memoY,
      },
      penStart: {
        x: contentX0 + 12,
        baselineY: memoY + 48,
        fontSizePx: 38,
        maxWidth: contentW - 24,
        lineHeight: 46,
        maxLines: 2,
      },
    });
  } else if (entry.kind === "daily") {
    // 3 Divided Key Priority Cells
    const prioStart = 250;
    const prioH = 58;
    for (let i = 0; i < 3; i++) {
      const ry = prioStart + i * prioH;
      cells.push({
        id: `focus:${i}`,
        kind: "focus",
        index: i,
        multiline: false,
        label: `우선순위 ${i + 1}`,
        placeholder: `오늘의 핵심 과제 ${i + 1} 입력...`,
        box: {
          x: contentX0 + 48,
          y: ry + 4,
          w: contentW - 54,
          h: prioH - 8,
        },
        checkbox: {
          x: contentX0 + 8,
          y: ry + 14,
          size: 30,
        },
        penStart: {
          x: contentX0 + 54,
          baselineY: ry + 43,
          fontSizePx: 41,
          maxWidth: contentW - 64,
          lineHeight: 46,
          maxLines: 1,
        },
      });
    }

    // 5 Divided Hourly Timeline Cells (09:00 .. 17:30)
    const timelineTop = 434;
    const rowStart = timelineTop + 48;
    const rowH = 86;
    for (let i = 0; i < 5; i++) {
      const ry = rowStart + i * rowH;
      const tLabel = entry.schedule[i]?.time || "";
      cells.push({
        id: `schedule:${i}`,
        kind: "schedule",
        index: i,
        multiline: false,
        label: `${tLabel} 일정`,
        placeholder: `${tLabel} 일정을 입력하세요`,
        box: {
          x: contentX0 + 140,
          y: ry + 6,
          w: contentW - 146,
          h: rowH - 12,
        },
        penStart: {
          x: contentX0 + 148,
          baselineY: ry + 56,
          fontSizePx: 43,
          maxWidth: contentW - 158,
          lineHeight: 50,
          maxLines: 1,
        },
      });
    }

    // Divided Bottom Grid Memo Box Cell
    const memoBoxTop = rowStart + 5 * rowH + 54; // ~966
    cells.push({
      id: "memo",
      kind: "memo",
      multiline: true,
      label: "일간 모눈 메모",
      placeholder: "노트 칸에 자유롭게 메모를 적으세요...",
      box: {
        x: contentX0 + 4,
        y: memoBoxTop,
        w: contentW - 8,
        h: h - 84 - memoBoxTop,
      },
      penStart: {
        x: contentX0 + 14,
        baselineY: memoBoxTop + 54,
        fontSizePx: 42,
        maxWidth: contentW - 28,
        lineHeight: 56,
        maxLines: 4,
      },
    });
  } else {
    // Notes Spread: 2 Topic Cells + 1 Large Grid Memo Cell
    for (let i = 0; i < 2; i++) {
      const ry = 220 + i * 74;
      cells.push({
        id: `focus:${i}`,
        kind: "focus",
        index: i,
        multiline: false,
        label: `노트 주제 ${i + 1}`,
        placeholder: `핵심 주제 ${i + 1} 입력...`,
        box: {
          x: contentX0 + 36,
          y: ry + 6,
          w: contentW - 42,
          h: 62,
        },
        penStart: {
          x: contentX0 + 42,
          baselineY: ry + 50,
          fontSizePx: 44,
          maxWidth: contentW - 54,
          lineHeight: 50,
          maxLines: 1,
        },
      });
    }

    cells.push({
      id: "memo",
      kind: "memo",
      multiline: true,
      label: "모눈 노트",
      placeholder: "모눈 위에 자유롭게 기록하세요...",
      box: {
        x: contentX0 + 4,
        y: 388,
        w: contentW - 8,
        h: h - 84 - 388,
      },
      penStart: {
        x: contentX0 + 16,
        baselineY: 448,
        fontSizePx: 44,
        maxWidth: contentW - 32,
        lineHeight: 62,
        maxLines: 12,
      },
    });
  }

  return cells;
}

export function hitTestPageCell(
  cells: PageCellDef[],
  designX: number,
  designY: number,
):
  | { type: "checkbox"; cell: PageCellDef }
  | { type: "cell"; cell: PageCellDef }
  | null {
  for (const cell of cells) {
    if (cell.checkbox) {
      const pad = 10;
      const { x, y, size } = cell.checkbox;
      if (
        designX >= x - pad &&
        designX <= x + size + pad &&
        designY >= y - pad &&
        designY <= y + size + pad
      ) {
        return { type: "checkbox", cell };
      }
    }
  }

  for (const cell of cells) {
    const { x, y, w, h } = cell.box;
    if (designX >= x && designX <= x + w && designY >= y && designY <= y + h) {
      return { type: "cell", cell };
    }
  }
  return null;
}
