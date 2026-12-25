import opentype from "opentype.js";
import { getPageCells, getPageMargins } from "./pageCells";
import {
  DESIGN_PAGE_HEIGHT,
  DESIGN_PAGE_WIDTH,
  PAGE_TEX_HEIGHT,
  PAGE_TEX_WIDTH,
  TEX_SUPERSAMPLE,
} from "./pageLayoutConstants";
import {
  buildWritingPlan,
  drawProgressiveInkOnCanvas,
  WritingPlan,
} from "./svgPathWriting";
import { PageEntry } from "./types";

export {
  DESIGN_PAGE_HEIGHT,
  DESIGN_PAGE_WIDTH,
  PAGE_TEX_HEIGHT,
  PAGE_TEX_WIDTH,
  TEX_SUPERSAMPLE,
};

const PAPER_BG = "#FAF5E8";
const PAPER_FIBER_SPECK = "rgba(138, 120, 92, 0.048)";
const GRID_LINE = "rgba(136, 126, 108, 0.16)";
const GRID_MAJOR_LINE = "rgba(116, 106, 90, 0.24)";
const RULE_DARK = "#32302C";
const CELL_BORDER = "rgba(76, 68, 57, 0.34)";
const CELL_HOVER_FILL = "rgba(184, 152, 98, 0.10)";
const CELL_HOVER_STROKE = "rgba(112, 84, 46, 0.62)";
const CELL_EDIT_FILL = "rgba(255, 251, 241, 0.24)";
const CELL_EDIT_STROKE = "rgba(66, 56, 44, 0.58)";
const INK_PRIMARY = "#1D1B18";
const INK_SECONDARY = "#4E4941";
const INK_MUTED = "#766F63";
const INK_PLACEHOLDER = "rgba(118, 110, 96, 0.42)";
const ACCENT_TAG = "#52483C";

const FONT_SANS =
  '"Pretendard", "Malgun Gothic", "Apple SD Gothic Neo", "Segoe UI", sans-serif';
const FONT_MONO =
  '"JetBrains Mono", "Cascadia Mono", "Consolas", "Malgun Gothic", monospace';

export interface ActiveInkOverlay {
  plan: WritingPlan;
  progress: number; // 0.0 .. 1.0
  targetCellId?: string;
  clearBox?: { x: number; y: number; w: number; h: number };
}

export interface PageInteractiveHighlight {
  hoveredCellId?: string | null;
  editingCellId?: string | null;
}

function drawPaperBase(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  pageNumber: number,
) {
  ctx.fillStyle = PAPER_BG;
  ctx.fillRect(0, 0, w, h);

  const isLeftPage = pageNumber % 2 === 0;
  const spineGrad = ctx.createLinearGradient(
    isLeftPage ? w : 0,
    0,
    isLeftPage ? w - 185 : 185,
    0,
  );
  spineGrad.addColorStop(0, "rgba(44, 35, 25, 0.34)");
  spineGrad.addColorStop(0.12, "rgba(56, 46, 34, 0.17)");
  spineGrad.addColorStop(0.38, "rgba(70, 58, 44, 0.055)");
  spineGrad.addColorStop(1, "rgba(74, 63, 49, 0.0)");
  ctx.fillStyle = spineGrad;
  ctx.fillRect(0, 0, w, h);

  const outerGrad = ctx.createLinearGradient(
    isLeftPage ? 0 : w,
    0,
    isLeftPage ? 26 : w - 26,
    0,
  );
  outerGrad.addColorStop(0, "rgba(92, 78, 60, 0.07)");
  outerGrad.addColorStop(1, "rgba(92, 78, 60, 0.0)");
  ctx.fillStyle = outerGrad;
  ctx.fillRect(0, 0, w, h);

  let seed = pageNumber * 9301 + 49297;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  ctx.fillStyle = PAPER_FIBER_SPECK;
  for (let i = 0; i < 820; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const len = 2 + rand() * 8;
    ctx.fillRect(x, y, len, 1);
  }
}

function draw5mmGrid(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const step = 34.6;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, x1 - x0, y1 - y0);
  ctx.clip();

  let idx = 0;
  for (let x = x0; x <= x1 + 0.5; x += step) {
    ctx.strokeStyle = idx % 4 === 0 ? GRID_MAJOR_LINE : GRID_LINE;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, y0);
    ctx.lineTo(Math.round(x) + 0.5, y1);
    ctx.stroke();
    idx++;
  }
  idx = 0;
  for (let y = y0; y <= y1 + 0.5; y += step) {
    ctx.strokeStyle = idx % 4 === 0 ? GRID_MAJOR_LINE : GRID_LINE;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(x0, Math.round(y) + 0.5);
    ctx.lineTo(x1, Math.round(y) + 0.5);
    ctx.stroke();
    idx++;
  }
  ctx.restore();
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines: number,
): number {
  const paragraphs = text.split("\n");
  let lineCount = 0;
  let curY = y;

  for (const para of paragraphs) {
    if (lineCount >= maxLines) break;
    if (!para.trim()) {
      curY += lineHeight * 0.65;
      lineCount++;
      continue;
    }
    let line = "";
    for (const ch of para) {
      const test = line + ch;
      if (ctx.measureText(test).width > maxWidth && line.length > 0) {
        if (lineCount === maxLines - 1) {
          ctx.fillText(line + "…", x, curY, maxWidth);
          line = "";
          curY += lineHeight;
          lineCount++;
          break;
        }
        ctx.fillText(line, x, curY, maxWidth);
        line = ch;
        curY += lineHeight;
        lineCount++;
        if (lineCount >= maxLines) break;
      } else {
        line = test;
      }
    }
    if (line && lineCount < maxLines) {
      ctx.fillText(line, x, curY, maxWidth);
      curY += lineHeight;
      lineCount++;
    }
  }
  return curY;
}

export function clearCellAreaFromBaseCanvas(
  targetCanvas: HTMLCanvasElement,
  baseCanvas: HTMLCanvasElement,
  box: { x: number; y: number; w: number; h: number },
): void {
  const ctx = targetCanvas.getContext("2d");
  if (!ctx) return;
  const pad = 16;
  const x0 = Math.max(0, Math.floor((box.x - pad) * TEX_SUPERSAMPLE));
  const y0 = Math.max(0, Math.floor((box.y - pad) * TEX_SUPERSAMPLE));
  const x1 = Math.min(
    PAGE_TEX_WIDTH,
    Math.ceil((box.x + box.w + pad) * TEX_SUPERSAMPLE),
  );
  const y1 = Math.min(
    PAGE_TEX_HEIGHT,
    Math.ceil((box.y + box.h + pad) * TEX_SUPERSAMPLE),
  );
  const sw = Math.max(1, x1 - x0);
  const sh = Math.max(1, y1 - y0);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(baseCanvas, x0, y0, sw, sh, x0, y0, sw, sh);
  ctx.restore();
}

export function blitActiveInkFromBaseCanvas(
  targetCanvas: HTMLCanvasElement,
  baseCanvas: HTMLCanvasElement,
  activeInk: ActiveInkOverlay,
): void {
  const ctx = targetCanvas.getContext("2d");
  if (!ctx) return;

  const pad = 28;
  const rawMinX = activeInk.clearBox
    ? Math.min(activeInk.plan.bounds.minX, activeInk.clearBox.x)
    : activeInk.plan.bounds.minX;
  const rawMinY = activeInk.clearBox
    ? Math.min(activeInk.plan.bounds.minY, activeInk.clearBox.y)
    : activeInk.plan.bounds.minY;
  const rawMaxX = activeInk.clearBox
    ? Math.max(
        activeInk.plan.bounds.maxX,
        activeInk.clearBox.x + activeInk.clearBox.w,
      )
    : activeInk.plan.bounds.maxX;
  const rawMaxY = activeInk.clearBox
    ? Math.max(
        activeInk.plan.bounds.maxY,
        activeInk.clearBox.y + activeInk.clearBox.h,
      )
    : activeInk.plan.bounds.maxY;

  const x0 = Math.max(0, Math.floor((rawMinX - pad) * TEX_SUPERSAMPLE));
  const y0 = Math.max(0, Math.floor((rawMinY - pad) * TEX_SUPERSAMPLE));
  const x1 = Math.min(
    PAGE_TEX_WIDTH,
    Math.ceil((rawMaxX + pad) * TEX_SUPERSAMPLE),
  );
  const y1 = Math.min(
    PAGE_TEX_HEIGHT,
    Math.ceil((rawMaxY + pad) * TEX_SUPERSAMPLE),
  );
  const sw = Math.max(1, x1 - x0);
  const sh = Math.max(1, y1 - y0);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(baseCanvas, x0, y0, sw, sh, x0, y0, sw, sh);
  ctx.setTransform(TEX_SUPERSAMPLE, 0, 0, TEX_SUPERSAMPLE, 0, 0);
  drawProgressiveInkOnCanvas(ctx, activeInk.plan, activeInk.progress);
  ctx.restore();
}

const savedPlanCache = new Map<string, WritingPlan>();

function drawCellHighlightFrame(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; w: number; h: number },
  mode: "hover" | "edit",
) {
  ctx.save();
  ctx.fillStyle = mode === "edit" ? CELL_EDIT_FILL : CELL_HOVER_FILL;
  ctx.strokeStyle = mode === "edit" ? CELL_EDIT_STROKE : CELL_HOVER_STROKE;
  ctx.lineWidth = mode === "edit" ? 2.4 : 1.8;
  if (mode === "hover") {
    ctx.setLineDash([6, 4]);
  }
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.w, box.h, 6);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

export function renderPageToCanvas(
  canvas: HTMLCanvasElement,
  entry: PageEntry | undefined,
  pageNumber: number,
  activeInk?: ActiveInkOverlay | null,
  loadedFont?: opentype.Font | null,
  highlight?: PageInteractiveHighlight,
): void {
  if (canvas.width !== PAGE_TEX_WIDTH || canvas.height !== PAGE_TEX_HEIGHT) {
    canvas.width = PAGE_TEX_WIDTH;
    canvas.height = PAGE_TEX_HEIGHT;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.setTransform(TEX_SUPERSAMPLE, 0, 0, TEX_SUPERSAMPLE, 0, 0);

  const w = DESIGN_PAGE_WIDTH;
  const h = DESIGN_PAGE_HEIGHT;
  drawPaperBase(ctx, w, h, pageNumber);

  const { isLeft, contentX0, contentX1, contentW } = getPageMargins(pageNumber);

  if (!entry) {
    draw5mmGrid(ctx, contentX0, 96, contentX1, h - 96);
    ctx.restore();
    return;
  }

  if (entry.kind === "title") {
    draw5mmGrid(ctx, contentX0, 130, contentX1, h - 130);
    ctx.strokeStyle = RULE_DARK;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(contentX0, 310);
    ctx.lineTo(contentX1, 310);
    ctx.stroke();

    ctx.fillStyle = INK_MUTED;
    ctx.font = `700 40px ${FONT_MONO}`;
    ctx.fillText(entry.weekLabel, contentX0, 275, contentW);

    ctx.fillStyle = INK_PRIMARY;
    ctx.font = `700 76px ${FONT_SANS}`;
    ctx.fillText(entry.heading, contentX0, 405, contentW);

    ctx.fillStyle = INK_SECONDARY;
    ctx.font = `600 40px ${FONT_MONO}`;
    ctx.fillText(entry.subheading, contentX0, 472, contentW);

    let y = 610;
    ctx.font = `600 46px ${FONT_SANS}`;
    for (const item of entry.focusItems) {
      ctx.fillStyle = INK_PRIMARY;
      ctx.fillText(`— ${item}`, contentX0 + 4, y, contentW - 8);
      y += 84;
    }

    ctx.fillStyle = INK_SECONDARY;
    ctx.font = `500 44px ${FONT_SANS}`;
    drawWrappedText(ctx, entry.memo, contentX0, h - 320, contentW, 64, 3);
    ctx.restore();
    return;
  }

  const cells = getPageCells(entry, pageNumber);
  // Suppress static text inside a cell while the user is typing in it OR while the 3D pen is actively writing that cell!
  const hiddenCellId =
    highlight?.editingCellId ||
    (activeInk && activeInk.plan.pageNumber === pageNumber
      ? activeInk.targetCellId
      : null);

  // Header Bar
  ctx.fillStyle = INK_MUTED;
  ctx.font = `700 34px ${FONT_MONO}`;
  ctx.textAlign = "left";
  ctx.fillText(entry.weekLabel, contentX0, 66, contentW * 0.48);

  ctx.textAlign = "right";
  ctx.fillText(entry.isoDate, contentX1, 66, contentW * 0.48);
  ctx.textAlign = "left";

  ctx.fillStyle = INK_PRIMARY;
  ctx.font = `700 68px ${FONT_SANS}`;
  ctx.fillText(entry.heading, contentX0, 136, contentW);

  ctx.fillStyle = INK_SECONDARY;
  ctx.font = `600 34px ${FONT_MONO}`;
  ctx.fillText(entry.subheading, contentX0, 178, contentW);

  ctx.strokeStyle = RULE_DARK;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(contentX0, 198);
  ctx.lineTo(contentX1, 198);
  ctx.stroke();

  // Draw hover / active editing cell highlight on paper before text
  for (const cell of cells) {
    if (highlight?.editingCellId === cell.id) {
      drawCellHighlightFrame(ctx, cell.box, "edit");
    } else if (highlight?.hoveredCellId === cell.id) {
      drawCellHighlightFrame(ctx, cell.box, "hover");
    }
  }

  if (entry.kind === "weekly") {
    const tableTop = 206;
    const rowH = 118;
    const tableBottom = tableTop + rowH * 7; // 1032

    draw5mmGrid(ctx, contentX0, tableTop, contentX1, h - 78);

    // Outer table box + vertical column dividers so every cell ("칸") is crisply structured on the notebook
    ctx.strokeStyle = CELL_BORDER;
    ctx.lineWidth = 1.7;
    ctx.strokeRect(contentX0, tableTop, contentW, rowH * 7);

    ctx.beginPath();
    ctx.moveTo(contentX0 + 150, tableTop);
    ctx.lineTo(contentX0 + 150, tableBottom);
    ctx.moveTo(contentX0 + 204, tableTop);
    ctx.lineTo(contentX0 + 204, tableBottom);
    ctx.stroke();

    for (let i = 0; i < 7; i++) {
      const rowY = tableTop + i * rowH;
      const item = entry.schedule[i];
      const cellId = `schedule:${i}`;

      if (i > 0) {
        ctx.strokeStyle = CELL_BORDER;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(contentX0, rowY);
        ctx.lineTo(contentX1, rowY);
        ctx.stroke();
      }

      if (item) {
        const parts = item.time.split(" ");
        const datePart = parts[0] || item.time;
        const dayPart = parts[1] || "";
        const isSun = dayPart === "SUN";

        ctx.fillStyle = isSun ? "#7D4E44" : ACCENT_TAG;
        ctx.font = `700 35px ${FONT_MONO}`;
        ctx.fillText(datePart, contentX0 + 10, rowY + 50, 134);
        if (dayPart) {
          ctx.font = `700 29px ${FONT_MONO}`;
          ctx.fillText(dayPart, contentX0 + 10, rowY + 90, 134);
        }

        const boxX = contentX0 + 164;
        const boxY = rowY + 24;
        ctx.strokeStyle = INK_SECONDARY;
        ctx.lineWidth = 2.4;
        ctx.strokeRect(boxX, boxY, 30, 30);
        if (item.done) {
          ctx.fillStyle = INK_PRIMARY;
          ctx.fillRect(boxX + 6, boxY + 6, 18, 18);
        }

        if (hiddenCellId !== cellId) {
          if (item.title) {
            ctx.fillStyle = item.done ? INK_SECONDARY : INK_PRIMARY;
            ctx.font = `600 44px ${FONT_SANS}`;
            drawWrappedText(
              ctx,
              item.title,
              contentX0 + 214,
              rowY + 54,
              contentW - 224,
              50,
              2,
            );
          } else if (highlight?.hoveredCellId === cellId) {
            ctx.fillStyle = INK_PLACEHOLDER;
            ctx.font = `500 36px ${FONT_SANS}`;
            ctx.fillText("+ 클릭하여 일정 적기", contentX0 + 216, rowY + 68, contentW - 226);
          }
        }
      }
    }

    // Bottom divided Weekly Focus & Note cells
    const focusTop = tableBottom + 16;
    ctx.fillStyle = INK_MUTED;
    ctx.font = `700 30px ${FONT_MONO}`;
    ctx.fillText("WEEKLY FOCUS & MEMO", contentX0 + 4, focusTop + 26, contentW);

    const focusHeaderBottom = tableBottom + 54;
    const focusRowH = 62;
    ctx.strokeStyle = CELL_BORDER;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(contentX0, focusHeaderBottom, contentW, focusRowH * 3);

    for (let i = 0; i < 3; i++) {
      const fy = focusHeaderBottom + i * focusRowH;
      const cellId = `focus:${i}`;
      if (i > 0) {
        ctx.strokeStyle = CELL_BORDER;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(contentX0, fy);
        ctx.lineTo(contentX1, fy);
        ctx.stroke();
      }
      ctx.fillStyle = INK_MUTED;
      ctx.font = `700 32px ${FONT_MONO}`;
      ctx.fillText(String(i + 1), contentX0 + 12, fy + 43);

      if (hiddenCellId !== cellId) {
        const text = entry.focusItems[i] || "";
        if (text) {
          ctx.fillStyle = INK_PRIMARY;
          ctx.font = `600 41px ${FONT_SANS}`;
          ctx.fillText(text, contentX0 + 44, fy + 45, contentW - 54);
        } else if (highlight?.hoveredCellId === cellId) {
          ctx.fillStyle = INK_PLACEHOLDER;
          ctx.font = `500 35px ${FONT_SANS}`;
          ctx.fillText("+ 우선순위 입력", contentX0 + 44, fy + 44, contentW - 54);
        }
      }
    }

    const memoY = focusHeaderBottom + 3 * focusRowH + 8;
    const memoH = h - 82 - memoY;
    ctx.strokeStyle = CELL_BORDER;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(contentX0, memoY, contentW, memoH);

    if (hiddenCellId !== "memo") {
      if (entry.memo) {
        ctx.fillStyle = INK_SECONDARY;
        ctx.font = `500 38px ${FONT_SANS}`;
        drawWrappedText(ctx, entry.memo, contentX0 + 12, memoY + 48, contentW - 24, 46, 2);
      } else if (highlight?.hoveredCellId === "memo") {
        ctx.fillStyle = INK_PLACEHOLDER;
        ctx.font = `500 35px ${FONT_SANS}`;
        ctx.fillText("+ 주간 메모 적기", contentX0 + 12, memoY + 48, contentW - 24);
      }
    }
  } else if (entry.kind === "daily") {
    draw5mmGrid(ctx, contentX0, 206, contentX1, h - 78);

    // KEY PRIORITIES Divided Cells
    ctx.fillStyle = INK_MUTED;
    ctx.font = `700 30px ${FONT_MONO}`;
    ctx.fillText("KEY PRIORITIES", contentX0 + 4, 238, contentW);

    const prioStart = 250;
    const prioH = 58;
    ctx.strokeStyle = CELL_BORDER;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(contentX0, prioStart, contentW, prioH * 3);

    for (let i = 0; i < 3; i++) {
      const ry = prioStart + i * prioH;
      const cellId = `focus:${i}`;
      if (i > 0) {
        ctx.strokeStyle = CELL_BORDER;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(contentX0, ry);
        ctx.lineTo(contentX1, ry);
        ctx.stroke();
      }

      const isChecked =
        entry.focusDone !== undefined ? Boolean(entry.focusDone[i]) : i === 0;
      ctx.strokeStyle = INK_SECONDARY;
      ctx.lineWidth = 2.4;
      ctx.strokeRect(contentX0 + 10, ry + 14, 30, 30);
      if (isChecked) {
        ctx.fillStyle = INK_PRIMARY;
        ctx.fillRect(contentX0 + 16, ry + 20, 18, 18);
      }

      if (hiddenCellId !== cellId) {
        const f = entry.focusItems[i] || "";
        if (f) {
          ctx.fillStyle = isChecked ? INK_SECONDARY : INK_PRIMARY;
          ctx.font = `600 41px ${FONT_SANS}`;
          ctx.fillText(f, contentX0 + 54, ry + 43, contentW - 64);
        } else if (highlight?.hoveredCellId === cellId) {
          ctx.fillStyle = INK_PLACEHOLDER;
          ctx.font = `500 35px ${FONT_SANS}`;
          ctx.fillText("+ 핵심 과제 입력", contentX0 + 54, ry + 42, contentW - 64);
        }
      }
    }

    // TIMELINE Divided Cells
    const timelineTop = 434;
    ctx.fillStyle = INK_MUTED;
    ctx.font = `700 30px ${FONT_MONO}`;
    ctx.fillText("TIMELINE", contentX0 + 4, timelineTop + 34, contentW);

    const rowStart = timelineTop + 48;
    const rowH = 86;
    ctx.strokeStyle = CELL_BORDER;
    ctx.lineWidth = 1.7;
    ctx.strokeRect(contentX0, rowStart, contentW, rowH * 5);

    ctx.beginPath();
    ctx.moveTo(contentX0 + 136, rowStart);
    ctx.lineTo(contentX0 + 136, rowStart + rowH * 5);
    ctx.stroke();

    for (let i = 0; i < 5; i++) {
      const ry = rowStart + i * rowH;
      const block = entry.schedule[i];
      const cellId = `schedule:${i}`;

      if (i > 0) {
        ctx.strokeStyle = CELL_BORDER;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(contentX0, ry);
        ctx.lineTo(contentX1, ry);
        ctx.stroke();
      }

      if (block) {
        ctx.fillStyle = INK_MUTED;
        ctx.font = `700 36px ${FONT_MONO}`;
        ctx.fillText(block.time, contentX0 + 10, ry + 55, 118);

        if (hiddenCellId !== cellId) {
          if (block.title) {
            ctx.fillStyle = block.done ? INK_SECONDARY : INK_PRIMARY;
            ctx.font = `600 43px ${FONT_SANS}`;
            ctx.fillText(block.title, contentX0 + 148, ry + 56, contentW - 158);
          } else if (highlight?.hoveredCellId === cellId) {
            ctx.fillStyle = INK_PLACEHOLDER;
            ctx.font = `500 36px ${FONT_SANS}`;
            ctx.fillText("+ 클릭하여 일정 적기", contentX0 + 148, ry + 55, contentW - 158);
          }
        }
      }
    }

    // Divided Bottom MEMO Box Cell
    const memoHeaderY = rowStart + 5 * rowH + 38;
    ctx.fillStyle = INK_MUTED;
    ctx.font = `700 30px ${FONT_MONO}`;
    ctx.fillText("GRID MEMO", contentX0 + 4, memoHeaderY, contentW);

    const memoBoxTop = rowStart + 5 * rowH + 54;
    const memoBoxH = h - 84 - memoBoxTop;
    ctx.strokeStyle = CELL_BORDER;
    ctx.lineWidth = 1.7;
    ctx.strokeRect(contentX0, memoBoxTop, contentW, memoBoxH);

    if (hiddenCellId !== "memo") {
      const cleanedMemo = entry.memo.replace(/^MEMO\s*\n?/i, "");
      if (cleanedMemo.trim()) {
        ctx.fillStyle = INK_PRIMARY;
        ctx.font = `500 42px ${FONT_SANS}`;
        drawWrappedText(
          ctx,
          cleanedMemo,
          contentX0 + 14,
          memoBoxTop + 54,
          contentW - 28,
          56,
          4,
        );
      } else if (highlight?.hoveredCellId === "memo") {
        ctx.fillStyle = INK_PLACEHOLDER;
        ctx.font = `500 36px ${FONT_SANS}`;
        ctx.fillText(
          "+ 클릭하여 노트에 바로 메모 적기",
          contentX0 + 16,
          memoBoxTop + 56,
          contentW - 32,
        );
      }
    }
  } else {
    // Notes Spread Divided Cells
    draw5mmGrid(ctx, contentX0, 206, contentX1, h - 78);

    ctx.strokeStyle = CELL_BORDER;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(contentX0, 220, contentW, 148);
    ctx.beginPath();
    ctx.moveTo(contentX0, 294);
    ctx.lineTo(contentX1, 294);
    ctx.stroke();

    for (let i = 0; i < 2; i++) {
      const ry = 220 + i * 74;
      const cellId = `focus:${i}`;
      ctx.fillStyle = INK_MUTED;
      ctx.font = `700 32px ${FONT_MONO}`;
      ctx.fillText(`•`, contentX0 + 14, ry + 48);
      if (hiddenCellId !== cellId) {
        const f = entry.focusItems[i] || "";
        if (f) {
          ctx.fillStyle = INK_PRIMARY;
          ctx.font = `600 44px ${FONT_SANS}`;
          ctx.fillText(f, contentX0 + 42, ry + 50, contentW - 54);
        }
      }
    }

    ctx.strokeStyle = CELL_BORDER;
    ctx.lineWidth = 1.7;
    ctx.strokeRect(contentX0, 388, contentW, h - 84 - 388);
    if (hiddenCellId !== "memo" && entry.memo) {
      ctx.fillStyle = INK_SECONDARY;
      ctx.font = `500 44px ${FONT_SANS}`;
      drawWrappedText(ctx, entry.memo, contentX0 + 16, 448, contentW - 32, 62, 12);
    }
  }

  // Persisted handwritten 3D pen ink entries
  if (entry.handwritten && entry.handwritten.length > 0 && loadedFont) {
    for (const item of entry.handwritten) {
      const cacheKey = `${pageNumber}_${item.id}_${item.text}_${item.fontSizePx}`;
      let plan = savedPlanCache.get(cacheKey);
      if (!plan) {
        plan = buildWritingPlan(loadedFont, {
          pageNumber,
          side: isLeft ? "left" : "right",
          text: item.text,
          startX: item.startX,
          baselineY: item.baselineY,
          fontSizePx: item.fontSizePx,
        });
        savedPlanCache.set(cacheKey, plan);
      }
      drawProgressiveInkOnCanvas(ctx, plan, 1.0);
    }
  }

  // Active 1:1 progressive 3D pen ink
  if (activeInk && activeInk.plan.pageNumber === pageNumber) {
    drawProgressiveInkOnCanvas(ctx, activeInk.plan, activeInk.progress);
  }

  // Bottom folio
  ctx.fillStyle = INK_MUTED;
  ctx.font = `700 36px ${FONT_MONO}`;
  ctx.textAlign = isLeft ? "left" : "right";
  ctx.fillText(
    String(pageNumber).padStart(3, "0"),
    isLeft ? contentX0 : contentX1,
    h - 34,
  );
  ctx.textAlign = "left";

  ctx.restore();
}
