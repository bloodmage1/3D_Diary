import React, { useEffect, useMemo, useRef, useState } from "react";
import { DiarySceneController } from "./diaryScene";
import { PageCellDef } from "./pageCells";
import {
  BOOKMARK_TABS,
  findSpreadByIsoDate,
  loadDiaryEntries,
  loadSavedSpreadIndex,
  saveDiaryEntries,
  saveSpreadIndex,
  TOTAL_SHEETS,
} from "./storage";
import {
  ActiveCellOverlayRect,
  CameraPresetName,
  HandwrittenInkRecord,
  PageEntry,
  StickerKind,
  StickerRecord,
} from "./types";
import { readCellTextFromEntry } from "./pageCells";

export default function DiaryApp() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<DiarySceneController | null>(null);
  const entriesRef = useRef<Record<number, PageEntry>>({});
  const activeInputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  const isCaptureQuery = useMemo(
    () => new URLSearchParams(window.location.search).get("capture") === "1",
    [],
  );

  const initialGrowthQuery = useMemo(() => {
    const raw = new URLSearchParams(window.location.search).get("growth");
    if (raw === null || raw.trim() === "") return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : null;
  }, []);

  const [entries, setEntries] = useState<Record<number, PageEntry>>(() => {
    const loaded = loadDiaryEntries();
    entriesRef.current = loaded;
    return loaded;
  });
  const [spreadIndex, setSpreadIndex] = useState<number>(() =>
    loadSavedSpreadIndex(),
  );
  const [isOpen, setIsOpen] = useState<boolean>(true);
  const [activeCell, setActiveCell] = useState<ActiveCellOverlayRect | null>(null);
  const [draftText, setDraftText] = useState<string>("");

  const openedCellKeyRef = useRef<string>("");
  const lastKeyWasDeleteRef = useRef<boolean>(false);

  const leftPageNum = 2 * spreadIndex;
  const rightPageNum = 2 * spreadIndex + 1;
  const currentIsoDate =
    entries[rightPageNum]?.isoDate || entries[leftPageNum]?.isoDate || "2026-12-24";

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const controller = new DiarySceneController(el, entriesRef.current, spreadIndex, {
      onSpreadChange: (nextSpread) => {
        setSpreadIndex(nextSpread);
        saveSpreadIndex(nextSpread);
      },
      onOpenChange: (open) => {
        setIsOpen(open);
      },
      onCellCheckboxToggle: (pageNumber: number, cell: PageCellDef) => {
        const side: "left" | "right" = pageNumber % 2 === 0 ? "left" : "right";
        let nowChecked = false;

        setEntries((prev) => {
          const cur = prev[pageNumber];
          if (!cur) return prev;
          let patched: PageEntry = cur;
          if (cell.kind === "schedule" && cell.index !== undefined) {
            const nextVal = !cur.schedule[cell.index]?.done;
            nowChecked = nextVal;
            const nextSched = cur.schedule.map((row, idx) =>
              idx === cell.index ? { ...row, done: nextVal } : row,
            );
            patched = { ...cur, schedule: nextSched };
          } else if (cell.kind === "focus" && cell.index !== undefined) {
            const baseDone =
              cur.focusDone ?? cur.focusItems.map(() => false);
            const nextDone = [...baseDone];
            nextDone[cell.index] = !nextDone[cell.index];
            nowChecked = nextDone[cell.index];
            patched = { ...cur, focusDone: nextDone };
          }
          const updated = { ...prev, [pageNumber]: patched };
          entriesRef.current = updated;
          saveDiaryEntries(updated);
          controller.updateEntries(updated);
          return updated;
        });

        // Attach 3D curl-to-flat completion sticker when checked, or remove when unchecked!
        window.setTimeout(() => {
          if (nowChecked) {
            const kind: StickerKind =
              cell.kind === "focus" ? "done_tab" : "check_seal";
            const stkX = cell.box.x + cell.box.w - (kind === "done_tab" ? 84 : 54);
            const stkY = cell.box.y + cell.box.h * 0.5;
            controller.attachSticker(side, kind, stkX, stkY, {
              linkedCellId: cell.id,
              rotationDeg: (Math.random() - 0.5) * 6,
            });
          } else {
            controller.removeStickerByLinkedCell(pageNumber, cell.id);
          }
        }, 0);
      },
      onStickersChange: (pageNumber: number, stickers: StickerRecord[]) => {
        setEntries((prev) => {
          const cur = prev[pageNumber];
          if (!cur) return prev;
          const updated = {
            ...prev,
            [pageNumber]: { ...cur, stickers },
          };
          entriesRef.current = updated;
          saveDiaryEntries(updated);
          return updated;
        });
      },
      onActiveCellChange: (overlay) => {
        if (!overlay) {
          openedCellKeyRef.current = "";
          setActiveCell(null);
          return;
        }
        const cellKey = `${overlay.pageNumber}_${overlay.cellId}`;
        if (openedCellKeyRef.current !== cellKey) {
          openedCellKeyRef.current = cellKey;
          const existing = readCellTextFromEntry(
            entriesRef.current[overlay.pageNumber],
            overlay,
          );
          setDraftText(existing);
          window.setTimeout(() => {
            const input = activeInputRef.current;
            if (input) {
              input.focus();
              const len = input.value.length;
              input.setSelectionRange(len, len);
            }
          }, 15);
        }
        setActiveCell(overlay);
      },
      onHandwrittenCommit: (pageNumber: number, record: HandwrittenInkRecord) => {
        setEntries((prev) => {
          const cur = prev[pageNumber];
          if (!cur) return prev;
          const prevList = cur.handwritten ?? [];
          const updated: Record<number, PageEntry> = {
            ...prev,
            [pageNumber]: {
              ...cur,
              handwritten: [...prevList, record],
            },
          };
          entriesRef.current = updated;
          saveDiaryEntries(updated);
          controller.updateEntries(updated);
          return updated;
        });
      },
    });
    sceneRef.current = controller;
    if (initialGrowthQuery !== null) {
      controller.setGrowthOverride(initialGrowthQuery, true);
    }

    window.__DIARY_API__ = {
      isReady: () => controller.isReady(),
      setOpen: (open, instant) => controller.setOpen(open, instant),
      goToSpread: (sp, instant) => controller.goToSpread(sp, instant),
      setCameraPreset: (preset: CameraPresetName, instant?: boolean) => {
        controller.setCameraPreset(preset, instant);
      },
      setTurnFreeze: (progress) => controller.setTurnFreeze(progress),
      openCellEditor: (side, cellId) => controller.openCellEditor(side, cellId),
      attachSticker: (side, kind, dx, dy, opts) =>
        controller.attachSticker(side, kind, dx, dy, opts),
      startPenWriting: (text, opts) => controller.startPenWriting(text, opts),
      setWriteFreeze: (progress) => controller.setWriteFreeze(progress),
      setGrowthOverride: (level, instant) =>
        controller.setGrowthOverride(level, instant),
      getGrowthState: () => controller.getGrowthState(),
      prepareCapturePose: (pose) => controller.prepareCapturePose(pose),
      getMetrics: () => controller.getMetrics(),
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "ArrowRight") controller.turnNext();
      else if (e.key === "ArrowLeft") controller.turnPrev();
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      delete window.__DIARY_API__;
      controller.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLiveCellInputChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    const nextVal = e.target.value;
    setDraftText(nextVal);
    if (!activeCell) return;

    const nativeEv = e.nativeEvent as InputEvent | undefined;
    const isDelete =
      lastKeyWasDeleteRef.current ||
      Boolean(nativeEv?.inputType && nativeEv.inputType.startsWith("delete"));
    lastKeyWasDeleteRef.current = false;

    const targetCell = activeCell;
    setEntries((prev) => {
      const cur = prev[targetCell.pageNumber];
      if (!cur) return prev;
      let patched: PageEntry = cur;

      if (targetCell.kind === "schedule" && targetCell.index !== undefined) {
        const nextSched = cur.schedule.map((row, idx) =>
          idx === targetCell.index ? { ...row, title: nextVal } : row,
        );
        patched = { ...cur, schedule: nextSched };
      } else if (targetCell.kind === "focus" && targetCell.index !== undefined) {
        const nextFocus = [...cur.focusItems];
        while (nextFocus.length <= targetCell.index) nextFocus.push("");
        nextFocus[targetCell.index] = nextVal;
        patched = { ...cur, focusItems: nextFocus };
      } else if (targetCell.kind === "memo") {
        patched = { ...cur, memo: nextVal };
      }

      const updated = { ...prev, [targetCell.pageNumber]: patched };
      entriesRef.current = updated;
      saveDiaryEntries(updated);
      sceneRef.current?.setEntriesSilent(updated);
      return updated;
    });

    sceneRef.current?.syncLiveCellText(nextVal, isDelete);
  };

  const finishActiveCellEditing = () => {
    if (!activeCell) return;
    sceneRef.current?.closeCellEditor();
  };

  const handleDateJump = (iso: string) => {
    if (!iso) return;
    const target = findSpreadByIsoDate(entries, iso);
    setSpreadIndex(target);
    saveSpreadIndex(target);
    sceneRef.current?.goToSpread(target);
  };

  const handleBookmarkClick = (targetSpread: number) => {
    setSpreadIndex(targetSpread);
    saveSpreadIndex(targetSpread);
    sceneRef.current?.goToSpread(targetSpread);
  };

  // Scale inline cell font size dynamically to match the 3D-projected cell height on screen!
  const dynamicCellFontPx = activeCell
    ? Math.max(
        14,
        Math.min(
          28,
          Math.round(
            (activeCell.screenRect.width / 690) *
              (activeCell.penStart.fontSizePx * 0.44),
          ),
        ),
      )
    : 18;

  return (
    <div className={`diary-shell ${isCaptureQuery ? "capture-clean" : ""}`}>
      <div
        ref={mountRef}
        className="diary-canvas-stage"
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(e) => {
          e.preventDefault();
          const kind = e.dataTransfer.getData("text/sticker-kind") as StickerKind;
          if (
            kind === "check_seal" ||
            kind === "done_tab" ||
            kind === "amber_ring"
          ) {
            sceneRef.current?.handleDropStickerAtClientPos(
              kind,
              e.clientX,
              e.clientY,
            );
          }
        }}
      />

      {/* Transparent Direct On-Page Cell Input: captures every Jamo keystroke while the 3D pen writes live onto the curved paper! */}
      {activeCell && (
        <div
          className="onpage-cell-editor-anchor"
          style={{
            left: `${activeCell.screenRect.left}px`,
            top: `${activeCell.screenRect.top}px`,
            width: `${activeCell.screenRect.width}px`,
            height: `${activeCell.screenRect.height}px`,
            transform: `rotate(${activeCell.screenRect.rotationDeg}deg)`,
          }}
        >
          {activeCell.multiline ? (
            <textarea
              ref={(el) => {
                activeInputRef.current = el;
              }}
              className="onpage-cell-input multiline"
              style={{ fontSize: `${dynamicCellFontPx}px` }}
              aria-label={`${activeCell.label} 노트 입력칸`}
              value={draftText}
              spellCheck={false}
              onChange={handleLiveCellInputChange}
              onBlur={finishActiveCellEditing}
              onKeyDown={(e) => {
                lastKeyWasDeleteRef.current =
                  e.code === "Backspace" ||
                  e.code === "Delete" ||
                  e.key === "Backspace" ||
                  e.key === "Delete";
                if (e.key === "Escape") {
                  e.preventDefault();
                  finishActiveCellEditing();
                } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  finishActiveCellEditing();
                }
              }}
            />
          ) : (
            <input
              ref={(el) => {
                activeInputRef.current = el;
              }}
              type="text"
              className="onpage-cell-input"
              style={{ fontSize: `${dynamicCellFontPx}px` }}
              aria-label={`${activeCell.label} 노트 입력칸`}
              value={draftText}
              spellCheck={false}
              onChange={handleLiveCellInputChange}
              onBlur={finishActiveCellEditing}
              onKeyDown={(e) => {
                lastKeyWasDeleteRef.current =
                  e.code === "Backspace" ||
                  e.code === "Delete" ||
                  e.key === "Backspace" ||
                  e.key === "Delete";
                if (e.key === "Escape" || e.key === "Enter") {
                  e.preventDefault();
                  finishActiveCellEditing();
                }
              }}
            />
          )}
        </div>
      )}

      {!isCaptureQuery && (
        <>
          <header className="diary-topbar" aria-label="다이어리 상단 바">
            <div className="diary-brand">
              <span className="brand-dot" />
              <strong>ATELIER A5</strong>
            </div>

            <div className="diary-page-status">
              <button
                type="button"
                className="page-arrow-btn"
                disabled={!isOpen || spreadIndex <= 1}
                onClick={() => sceneRef.current?.turnPrev()}
                aria-label="이전 페이지"
                title="이전 페이지 (←)"
              >
                ‹
              </button>
              <span className="page-indicator">
                P.{String(leftPageNum).padStart(2, "0")}–
                {String(rightPageNum).padStart(2, "0")} / {TOTAL_SHEETS * 2}
              </span>
              <button
                type="button"
                className="page-arrow-btn"
                disabled={!isOpen || spreadIndex >= 59}
                onClick={() => sceneRef.current?.turnNext()}
                aria-label="다음 페이지"
                title="다음 페이지 (→)"
              >
                ›
              </button>
            </div>

            <label className="date-jump-label" aria-label="날짜">
              <input
                type="date"
                value={currentIsoDate}
                onChange={(e) => handleDateJump(e.target.value)}
              />
            </label>
          </header>

          <nav className="bookmark-rail" aria-label="북마크 탭">
            {BOOKMARK_TABS.map((tab) => {
              const isCurrent = Math.abs(spreadIndex - tab.spreadIndex) <= 1;
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`bookmark-pill ${isCurrent ? "current" : ""}`}
                  onClick={() => handleBookmarkClick(tab.spreadIndex)}
                  title={tab.label}
                >
                  <span
                    className="bookmark-swatch"
                    style={{ backgroundColor: tab.accentHex }}
                  />
                  <span>{tab.shortLabel}</span>
                </button>
              );
            })}
          </nav>
        </>
      )}
    </div>
  );
}
