export interface ScheduleBlock {
  time: string;
  title: string;
  done?: boolean;
}

export interface HandwrittenInkRecord {
  id: string;
  text: string;
  startX: number;
  baselineY: number;
  fontSizePx: number;
}

export type StickerKind = "check_seal" | "done_tab" | "amber_ring";

export interface StickerRecord {
  id: string;
  pageNumber: number;
  kind: StickerKind;
  designX: number; // Logical 0..1024 X on page
  designY: number; // Logical 0..1452 Y on page
  rotationDeg?: number;
  linkedCellId?: string;
}

export interface PageEntry {
  pageNumber: number; // 1..120
  kind: "title" | "weekly" | "daily" | "notes";
  isoDate: string;
  weekLabel: string;
  heading: string;
  subheading: string;
  focusItems: string[];
  focusDone?: boolean[];
  schedule: ScheduleBlock[];
  memo: string;
  handwritten?: HandwrittenInkRecord[];
  stickers?: StickerRecord[];
}

export interface ActiveCellOverlayRect {
  pageNumber: number;
  side: "left" | "right";
  cellId: string;
  kind: "schedule" | "focus" | "memo";
  index?: number;
  multiline: boolean;
  label: string;
  placeholder: string;
  penStart: {
    x: number;
    baselineY: number;
    fontSizePx: number;
    maxWidth: number;
    lineHeight: number;
    maxLines: number;
  };
  screenRect: {
    left: number;
    top: number;
    width: number;
    height: number;
    rotationDeg: number;
  };
}

export interface BookmarkTab {
  id: string;
  label: string;
  shortLabel: string;
  spreadIndex: number; // 1..59
  accentHex: string;
}

export type CameraPresetName = "front" | "side" | "closed" | "write";

export type CapturePoseName =
  | "front"
  | "side"
  | "turn_25"
  | "turn_50"
  | "turn_75"
  | "write_25"
  | "write_50"
  | "sticker_50"
  | "sticker_100"
  | "sticker_turn_50"
  | "farm_empty"
  | "farm_mid"
  | "farm_full"
  | "farm_detail";

export interface DiaryCaptureAPI {
  isReady: () => boolean;
  setOpen: (open: boolean, instant?: boolean) => void;
  goToSpread: (spreadIndex: number, instant?: boolean) => void;
  setCameraPreset: (preset: CameraPresetName, instant?: boolean) => void;
  setTurnFreeze: (progress: number | null) => void;
  openCellEditor: (side: "left" | "right", cellId: string) => boolean;
  attachSticker: (
    side: "left" | "right",
    kind: StickerKind,
    designX: number,
    designY: number,
    options?: {
      rotationDeg?: number;
      linkedCellId?: string;
      freezeProgress?: number | null;
      closeupCamera?: boolean;
    },
  ) => StickerRecord | null;
  startPenWriting: (
    text: string,
    options?: {
      side?: "left" | "right";
      freezeProgress?: number | null;
      closeupCamera?: boolean;
      startX?: number;
      baselineY?: number;
      fontSizePx?: number;
    },
  ) => Promise<void>;
  setWriteFreeze: (progress: number | null) => void;
  setGrowthOverride: (level: number | null, instant?: boolean) => void;
  getGrowthState: () => { pageFillRatio: number; currentGrowth: number };
  prepareCapturePose: (pose: CapturePoseName) => Promise<void>;
  getMetrics: () => {
    fps: number;
    spreadIndex: number;
    isOpen: boolean;
    sheetCount: number;
    isWriting: boolean;
    writeProgress: number;
    activeStickerCount: number;
  };
}

declare global {
  interface Window {
    __DIARY_API__?: DiaryCaptureAPI;
  }
}
