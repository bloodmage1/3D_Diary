declare module "opentype.js" {
  namespace opentype {
    interface PathCommand {
      type: "M" | "L" | "C" | "Q" | "Z";
      x?: number;
      y?: number;
      x1?: number;
      y1?: number;
      x2?: number;
      y2?: number;
    }

    class Path {
      commands: PathCommand[];
      toPathData(decimalPlaces?: number): string;
    }

    class Glyph {
      name: string;
      unicode?: number;
      advanceWidth?: number;
      getPath(x?: number, y?: number, fontSize?: number): Path;
    }

    class Font {
      unitsPerEm: number;
      ascender: number;
      descender: number;
      getPath(text: string, x: number, y: number, fontSize: number): Path;
      stringToGlyphs(text: string): Glyph[];
    }

    function parse(buffer: ArrayBuffer): Font;
  }

  export = opentype;
}
