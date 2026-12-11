import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import type {
  BookChapter,
  BookManuscript,
  BookPart,
  CompileResult,
  TocEntry,
} from './types';

// International 6 x 9 in Trade Format (points: 72 pt = 1 in)
export const PAGE_WIDTH = 432; // 6.00 in
export const PAGE_HEIGHT = 648; // 9.00 in
export const MARGIN_GUTTER = 58; // 0.805 in (inside binding margin)
export const MARGIN_OUTER = 46; // 0.639 in (fore-edge margin)
export const MARGIN_TOP = 58; // 0.805 in (top text start below running header)
export const MARGIN_BOTTOM = 58; // 0.805 in
export const TEXT_WIDTH = PAGE_WIDTH - MARGIN_GUTTER - MARGIN_OUTER; // 328 pt
export const TEXT_BOTTOM_Y = PAGE_HEIGHT - MARGIN_BOTTOM; // 590 pt
export const RUNNING_HEADER_Y = 34;
export const FOOTER_FOLIO_Y = 612;

export const BODY_FONT_SIZE = 10.5;
export const BODY_LINE_HEIGHT = 14.8;
export const PARAGRAPH_INDENT = 18; // 0.25 in

type PdfDoc = InstanceType<typeof PDFDocument>;

interface PageState {
  physicalPage: number; // 1-based physical PDF page
  section: 'cover' | 'front' | 'body' | 'back-cover';
  romanNumber: number; // 1-based Roman count in front matter
  arabicNumber: number; // 1-based Arabic count in body/back matter
  isRecto: boolean; // true = right-hand odd book page
  suppressHeader: boolean;
  suppressFolio: boolean;
  versoHeader: string;
  rectoHeader: string;
}

export function toRoman(num: number): string {
  const map: Array<[number, string]> = [
    [1000, 'm'],
    [900, 'cm'],
    [500, 'd'],
    [400, 'cd'],
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ];
  let n = num;
  let out = '';
  for (const [val, sym] of map) {
    while (n >= val) {
      out += sym;
      n -= val;
    }
  }
  return out;
}

interface WrappedLine {
  text: string;
  isFirstLine: boolean;
  isLastLine: boolean;
}

function wrapParagraph(
  doc: PdfDoc,
  paragraph: string,
  width: number,
  indent: number,
  fontSize = BODY_FONT_SIZE,
  fontName = 'Times-Roman'
): WrappedLine[] {
  doc.font(fontName).fontSize(fontSize);
  const words = paragraph.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const lines: WrappedLine[] = [];
  let currentWords: string[] = [];
  let isFirst = true;

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const maxW = isFirst ? width - indent : width;
    const candidate = currentWords.length > 0 ? `${currentWords.join(' ')} ${word}` : word;
    if (doc.widthOfString(candidate) <= maxW || currentWords.length === 0) {
      currentWords.push(word);
    } else {
      lines.push({
        text: currentWords.join(' '),
        isFirstLine: isFirst,
        isLastLine: false,
      });
      isFirst = false;
      currentWords = [word];
    }
  }

  if (currentWords.length > 0) {
    lines.push({
      text: currentWords.join(' '),
      isFirstLine: isFirst,
      isLastLine: true,
    });
  }

  return lines;
}

function drawJustifiedLine(
  doc: PdfDoc,
  line: WrappedLine,
  xStart: number,
  y: number,
  width: number,
  indent: number,
  fontSize = BODY_FONT_SIZE,
  fontName = 'Times-Roman'
): void {
  doc.font(fontName).fontSize(fontSize).fillColor('#18181B');
  const lineX = line.isFirstLine ? xStart + indent : xStart;
  const lineWidth = line.isFirstLine ? width - indent : width;

  if (line.isLastLine) {
    doc.text(line.text, lineX, y, { lineBreak: false });
    return;
  }

  const words = line.text.split(' ');
  if (words.length <= 1) {
    doc.text(line.text, lineX, y, { lineBreak: false });
    return;
  }

  const wordsWidth = words.reduce((acc, w) => acc + doc.widthOfString(w), 0);
  const totalSpace = lineWidth - wordsWidth;
  const spaceGap = totalSpace / (words.length - 1);

  // Guard against overly stretched lines (e.g., long unbreakable token)
  if (spaceGap > fontSize * 1.4 || spaceGap < 0) {
    doc.text(line.text, lineX, y, { lineBreak: false });
    return;
  }

  let cursorX = lineX;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    doc.text(word, cursorX, y, { lineBreak: false });
    cursorX += doc.widthOfString(word) + spaceGap;
  }
}

class BookLayoutEngine {
  private doc: PdfDoc;
  private dryRun: boolean;
  private physicalPage = 0;
  private romanNumber = 0;
  private arabicNumber = 0;
  private currentSection: PageState['section'] = 'cover';
  private currentY = MARGIN_TOP;
  private currentPageState: PageState | null = null;

  public tocEntries: TocEntry[] = [];
  public frontMatterPages = 0;
  public bodyMatterPages = 0;
  public backMatterPages = 0;

  constructor(doc: PdfDoc, dryRun: boolean) {
    this.doc = doc;
    this.dryRun = dryRun;
  }

  private getTextX(isRecto: boolean): number {
    return isRecto ? MARGIN_GUTTER : MARGIN_OUTER;
  }

  private addNewPage(opts: {
    section: PageState['section'];
    isRecto?: boolean;
    suppressHeader?: boolean;
    suppressFolio?: boolean;
    versoHeader?: string;
    rectoHeader?: string;
    resetArabic?: boolean;
    incrementRoman?: boolean;
    incrementArabic?: boolean;
    background?: string;
  }): PageState {
    if (!this.dryRun) {
      this.doc.addPage({ size: [PAGE_WIDTH, PAGE_HEIGHT], margin: 0 });
      if (opts.background) {
        this.doc.rect(0, 0, PAGE_WIDTH, PAGE_HEIGHT).fill(opts.background);
      }
    }

    this.physicalPage += 1;
    this.currentSection = opts.section;

    if (opts.resetArabic) {
      this.arabicNumber = 0;
    }
    if (opts.incrementRoman) {
      this.romanNumber += 1;
    }
    if (opts.incrementArabic) {
      this.arabicNumber += 1;
    }

    const isRecto =
      opts.isRecto !== undefined
        ? opts.isRecto
        : opts.section === 'front'
          ? this.romanNumber % 2 === 1
          : opts.section === 'body'
            ? this.arabicNumber % 2 === 1
            : this.physicalPage % 2 === 1;

    const state: PageState = {
      physicalPage: this.physicalPage,
      section: opts.section,
      romanNumber: this.romanNumber,
      arabicNumber: this.arabicNumber,
      isRecto,
      suppressHeader: opts.suppressHeader ?? false,
      suppressFolio: opts.suppressFolio ?? false,
      versoHeader: opts.versoHeader ?? '',
      rectoHeader: opts.rectoHeader ?? '',
    };

    this.currentPageState = state;
    this.currentY = MARGIN_TOP;

    if (!this.dryRun) {
      this.renderPageChrome(state);
    }

    return state;
  }

  private renderPageChrome(state: PageState): void {
    const x = this.getTextX(state.isRecto);

    if (!state.suppressHeader) {
      this.doc.font('Times-Italic').fontSize(8.5).fillColor('#52525B');
      if (state.isRecto) {
        if (state.rectoHeader) {
          this.doc.text(state.rectoHeader, x, RUNNING_HEADER_Y, {
            width: TEXT_WIDTH,
            align: 'center',
            lineBreak: false,
          });
        }
      } else {
        if (state.versoHeader) {
          this.doc.font('Times-Roman').fontSize(8).fillColor('#52525B');
          this.doc.text(state.versoHeader.toUpperCase(), x, RUNNING_HEADER_Y, {
            width: TEXT_WIDTH,
            align: 'center',
            characterSpacing: 1.2,
            lineBreak: false,
          });
        }
      }
    }

    if (!state.suppressFolio) {
      const folio =
        state.section === 'front' ? toRoman(state.romanNumber) : String(state.arabicNumber);
      this.doc.font('Times-Roman').fontSize(9).fillColor('#3F3F46');
      this.doc.text(folio, x, FOOTER_FOLIO_Y, {
        width: TEXT_WIDTH,
        align: 'center',
        lineBreak: false,
      });
    }
  }

  private ensureFrontRecto(versoHeader: string, rectoHeader: string): void {
    // Next roman page will be romanNumber + 1. If it's even (verso), insert a blank verso first.
    if ((this.romanNumber + 1) % 2 === 0) {
      this.addNewPage({
        section: 'front',
        incrementRoman: true,
        suppressHeader: true,
        suppressFolio: true,
        versoHeader,
        rectoHeader,
      });
    }
  }

  private ensureBodyRecto(versoHeader: string, rectoHeader: string): void {
    // Next arabic page will be arabicNumber + 1. If it's even (verso), insert a blank verso first.
    if ((this.arabicNumber + 1) % 2 === 0) {
      this.addNewPage({
        section: 'body',
        incrementArabic: true,
        suppressHeader: true,
        suppressFolio: true,
        versoHeader,
        rectoHeader,
      });
    }
  }

  private renderParagraphs(
    paragraphs: string[],
    opts: {
      firstFlushLeft: boolean;
      versoHeader: string;
      rectoHeader: string;
      section: 'front' | 'body';
    }
  ): void {
    for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
      const para = paragraphs[pIdx].trim();
      if (!para) continue;

      if (para === '* * *' || para === '* *' || para === '***' || para === '#') {
        if (this.currentY + BODY_LINE_HEIGHT * 2 > TEXT_BOTTOM_Y) {
          this.addNewPage({
            section: opts.section,
            incrementRoman: opts.section === 'front',
            incrementArabic: opts.section === 'body',
            versoHeader: opts.versoHeader,
            rectoHeader: opts.rectoHeader,
          });
        } else {
          this.currentY += BODY_LINE_HEIGHT * 0.6;
        }
        if (!this.dryRun && this.currentPageState) {
          const x = this.getTextX(this.currentPageState.isRecto);
          this.doc.font('Times-Roman').fontSize(10).fillColor('#52525B');
          this.doc.text('*   *   *', x, this.currentY, {
            width: TEXT_WIDTH,
            align: 'center',
            lineBreak: false,
          });
        }
        this.currentY += BODY_LINE_HEIGHT * 1.4;
        continue;
      }

      const indent = pIdx === 0 && opts.firstFlushLeft ? 0 : PARAGRAPH_INDENT;
      const lines = wrapParagraph(this.doc, para, TEXT_WIDTH, indent);
      if (lines.length === 0) continue;

      let lineIdx = 0;
      while (lineIdx < lines.length) {
        const remainingLines = Math.floor((TEXT_BOTTOM_Y - this.currentY) / BODY_LINE_HEIGHT);

        // Orphan prevention: if < 2 lines fit on current page and paragraph has >= 2 lines, break page first
        if (remainingLines < 1 || (remainingLines === 1 && lines.length - lineIdx >= 2)) {
          this.addNewPage({
            section: opts.section,
            incrementRoman: opts.section === 'front',
            incrementArabic: opts.section === 'body',
            versoHeader: opts.versoHeader,
            rectoHeader: opts.rectoHeader,
          });
          continue;
        }

        // Widow prevention: if the paragraph will finish with 1 lonely widow line on the next page,
        // pull one extra line onto the next page when >= 3 lines remain here.
        let linesToDraw = Math.min(remainingLines, lines.length - lineIdx);
        if (lines.length - lineIdx - linesToDraw === 1 && linesToDraw >= 2) {
          linesToDraw -= 1;
        }

        for (let k = 0; k < linesToDraw; k++) {
          if (!this.dryRun && this.currentPageState) {
            const x = this.getTextX(this.currentPageState.isRecto);
            drawJustifiedLine(
              this.doc,
              lines[lineIdx + k],
              x,
              this.currentY,
              TEXT_WIDTH,
              indent
            );
          }
          this.currentY += BODY_LINE_HEIGHT;
        }
        lineIdx += linesToDraw;

        if (lineIdx < lines.length) {
          this.addNewPage({
            section: opts.section,
            incrementRoman: opts.section === 'front',
            incrementArabic: opts.section === 'body',
            versoHeader: opts.versoHeader,
            rectoHeader: opts.rectoHeader,
          });
        }
      }
    }
  }

  public compile(manuscript: BookManuscript, knownToc?: TocEntry[]): CompileResult {
    const meta = manuscript.metadata;

    // 1. FRONT COVER (Physical Page 1)
    this.addNewPage({
      section: 'cover',
      isRecto: true,
      suppressHeader: true,
      suppressFolio: true,
      background: '#131D2E',
    });
    if (!this.dryRun) {
      // Gold architectural book border
      this.doc
        .lineWidth(1.2)
        .strokeColor('#C8A96A')
        .rect(24, 24, PAGE_WIDTH - 48, PAGE_HEIGHT - 48)
        .stroke();
      this.doc
        .lineWidth(0.5)
        .strokeColor('#8D7444')
        .rect(30, 30, PAGE_WIDTH - 60, PAGE_HEIGHT - 60)
        .stroke();

      this.doc
        .font('Times-Roman')
        .fontSize(8.5)
        .fillColor('#D6BE8A')
        .text('INTERNATIONAL UNABRIDGED EDITION', 48, 72, {
          width: PAGE_WIDTH - 96,
          align: 'center',
          characterSpacing: 2.2,
        });

      this.doc
        .font('Times-Bold')
        .fontSize(28)
        .fillColor('#F9F5EC')
        .text('TEN YEARS', 48, 178, {
          width: PAGE_WIDTH - 96,
          align: 'center',
          characterSpacing: 2,
        });
      this.doc
        .font('Times-Bold')
        .fontSize(28)
        .fillColor('#F9F5EC')
        .text('IN NEW YORK', 48, 214, {
          width: PAGE_WIDTH - 96,
          align: 'center',
          characterSpacing: 2,
        });

      this.doc
        .moveTo(156, 266)
        .lineTo(PAGE_WIDTH - 156, 266)
        .lineWidth(0.9)
        .strokeColor('#C8A96A')
        .stroke();

      this.doc
        .font('Times-Italic')
        .fontSize(12)
        .fillColor('#DFD6C5')
        .text(meta.subtitle, 64, 286, {
          width: PAGE_WIDTH - 128,
          align: 'center',
          lineGap: 4,
        });

      this.doc
        .font('Times-Roman')
        .fontSize(10)
        .fillColor('#C8A96A')
        .text('MARCH 9, 2016  —  MARCH 9, 2026', 48, 412, {
          width: PAGE_WIDTH - 96,
          align: 'center',
          characterSpacing: 1.5,
        });

      this.doc
        .font('Times-Roman')
        .fontSize(15)
        .fillColor('#F9F5EC')
        .text('A L E X', 48, 502, {
          width: PAGE_WIDTH - 96,
          align: 'center',
          characterSpacing: 3,
        });

      this.doc
        .font('Times-Roman')
        .fontSize(8)
        .fillColor('#9AA5B8')
        .text(meta.publisher.toUpperCase(), 48, 582, {
          width: PAGE_WIDTH - 96,
          align: 'center',
          characterSpacing: 1.8,
        });
    }

    // 2. INSIDE FRONT COVER / ENDPAPER (Physical Page 2)
    this.addNewPage({
      section: 'cover',
      isRecto: false,
      suppressHeader: true,
      suppressFolio: true,
      background: '#FAF8F4',
    });

    // 3. FRONT MATTER (Roman numerals i, ii, iii...)
    // i (Recto): Half-Title Page
    this.addNewPage({
      section: 'front',
      incrementRoman: true,
      suppressHeader: true,
      suppressFolio: true,
    });
    if (!this.dryRun) {
      const x = this.getTextX(true);
      this.doc.font('Times-Roman').fontSize(16).fillColor('#18181B');
      this.doc.text(meta.title.toUpperCase(), x, 210, {
        width: TEXT_WIDTH,
        align: 'center',
        characterSpacing: 1.8,
      });
    }

    // ii (Verso): Blank / Frontispiece Note
    this.addNewPage({
      section: 'front',
      incrementRoman: true,
      suppressHeader: true,
      suppressFolio: true,
    });

    // iii (Recto): Full Title Page
    this.addNewPage({
      section: 'front',
      incrementRoman: true,
      suppressHeader: true,
      suppressFolio: true,
    });
    if (!this.dryRun) {
      const x = this.getTextX(true);
      this.doc.font('Times-Bold').fontSize(22).fillColor('#18181B');
      this.doc.text(meta.title.toUpperCase(), x, 148, {
        width: TEXT_WIDTH,
        align: 'center',
        characterSpacing: 1.5,
      });
      this.doc
        .moveTo(x + 96, 194)
        .lineTo(x + TEXT_WIDTH - 96, 194)
        .lineWidth(0.75)
        .strokeColor('#52525B')
        .stroke();
      this.doc.font('Times-Italic').fontSize(11.5).fillColor('#3F3F46');
      this.doc.text(meta.subtitle, x + 16, 212, {
        width: TEXT_WIDTH - 32,
        align: 'center',
        lineGap: 4,
      });
      this.doc.font('Times-Roman').fontSize(14).fillColor('#18181B');
      this.doc.text(meta.author.toUpperCase(), x, 356, {
        width: TEXT_WIDTH,
        align: 'center',
        characterSpacing: 2.8,
      });
      this.doc.font('Times-Roman').fontSize(9.5).fillColor('#3F3F46');
      this.doc.text(meta.publisher.toUpperCase(), x, 514, {
        width: TEXT_WIDTH,
        align: 'center',
        characterSpacing: 1.4,
      });
      this.doc.font('Times-Italic').fontSize(9).fillColor('#52525B');
      this.doc.text(`${meta.publisherLocation} · ${meta.copyrightYear}`, x, 532, {
        width: TEXT_WIDTH,
        align: 'center',
      });
    }

    // iv (Verso): Copyright & Cataloging-in-Publication Page
    this.addNewPage({
      section: 'front',
      incrementRoman: true,
      suppressHeader: true,
      suppressFolio: true,
    });
    if (!this.dryRun) {
      const x = this.getTextX(false);
      let cy = 220;
      const copyrightLines = [
        `${meta.title}`,
        `Copyright © ${meta.copyrightYear} by ${meta.author}`,
        '',
        'All rights reserved. Published in accordance with international trade book formatting, pagination, and archival standards.',
        '',
        `${meta.edition} — March 9, 2026`,
        `Published by ${meta.publisher}, ${meta.publisherLocation}`,
        '',
        `ISBN-13: ${meta.isbn13}`,
        '',
        meta.cipSummary,
        '',
        'Author Birth Record: March 9, 2010, New York City',
        'Composition Span: March 9, 2016 – March 9, 2026 (Ten Years)',
        'Format: 6 × 9 in. International Trade Edition · 10.5/14.8 pt Book Serif',
      ];
      this.doc.font('Times-Roman').fontSize(8.5).fillColor('#3F3F46');
      for (const line of copyrightLines) {
        if (!line) {
          cy += 8;
          continue;
        }
        this.doc.text(line, x, cy, { width: TEXT_WIDTH, lineGap: 2 });
        cy += this.doc.heightOfString(line, { width: TEXT_WIDTH, lineGap: 2 }) + 3;
      }
    }

    // v (Recto): Dedication Page
    this.addNewPage({
      section: 'front',
      incrementRoman: true,
      suppressHeader: true,
      suppressFolio: true,
    });
    if (!this.dryRun) {
      const x = this.getTextX(true);
      this.doc.font('Times-Italic').fontSize(11).fillColor('#18181B');
      this.doc.text(meta.dedication, x + 28, 224, {
        width: TEXT_WIDTH - 56,
        align: 'center',
        lineGap: 5,
      });
    }

    // vi (Verso): Blank
    this.addNewPage({
      section: 'front',
      incrementRoman: true,
      suppressHeader: true,
      suppressFolio: true,
    });

    // vii (Recto): Epigraph
    this.addNewPage({
      section: 'front',
      incrementRoman: true,
      suppressHeader: true,
      suppressFolio: true,
    });
    if (!this.dryRun) {
      const x = this.getTextX(true);
      this.doc.font('Times-Italic').fontSize(11).fillColor('#18181B');
      this.doc.text(meta.epigraph, x + 28, 210, {
        width: TEXT_WIDTH - 56,
        align: 'center',
        lineGap: 5,
      });
      this.doc.font('Times-Roman').fontSize(9.5).fillColor('#52525B');
      this.doc.text(meta.epigraphAttribution, x + 28, 286, {
        width: TEXT_WIDTH - 56,
        align: 'center',
      });
    }

    // viii (Verso): Blank
    this.addNewPage({
      section: 'front',
      incrementRoman: true,
      suppressHeader: true,
      suppressFolio: true,
    });

    // ix+ (Recto): Table of Contents
    this.ensureFrontRecto(meta.title, 'Table of Contents');
    const tocStartState = this.addNewPage({
      section: 'front',
      incrementRoman: true,
      suppressHeader: true,
      suppressFolio: false,
      versoHeader: meta.title,
      rectoHeader: 'Table of Contents',
    });
    if (!this.dryRun && this.currentPageState) {
      const x = this.getTextX(this.currentPageState.isRecto);
      this.doc.font('Times-Roman').fontSize(16).fillColor('#18181B');
      this.doc.text('CONTENTS', x, 86, {
        width: TEXT_WIDTH,
        align: 'center',
        characterSpacing: 2,
      });
      this.doc
        .moveTo(x + 114, 114)
        .lineTo(x + TEXT_WIDTH - 114, 114)
        .lineWidth(0.6)
        .strokeColor('#71717A')
        .stroke();
    }
    this.currentY = 136;

    const tocToRender: TocEntry[] = knownToc ?? [
      { kind: 'front', label: meta.forewordTitle, pageNumber: tocStartState.romanNumber + 2, isRoman: true },
      { kind: 'prologue', label: `Prologue: ${manuscript.prologue.title}`, pageNumber: 1 },
      ...manuscript.parts.flatMap((p) => [
        {
          kind: 'part' as const,
          label: `Part ${p.roman}: ${p.title}`,
          subLabel: `${p.ageLabel} (${p.dateRange})`,
          pageNumber: 0,
        },
        ...p.chapters.map((c) => ({
          kind: 'chapter' as const,
          label: `Chapter ${c.chapterNumber}. ${c.title}`,
          subLabel: c.monthLabel,
          pageNumber: 0,
        })),
      ]),
      { kind: 'epilogue', label: `Epilogue: ${manuscript.epilogue.title}`, pageNumber: 0 },
      { kind: 'appendix', label: 'Appendix: Ten-Year Chronological Index', pageNumber: 0 },
      { kind: 'appendix', label: 'About the Author & Colophon', pageNumber: 0 },
    ];

    for (const item of tocToRender) {
      const rowHeight = item.kind === 'part' ? 22 : 13.5;
      if (this.currentY + rowHeight > TEXT_BOTTOM_Y) {
        this.addNewPage({
          section: 'front',
          incrementRoman: true,
          suppressHeader: false,
          suppressFolio: false,
          versoHeader: meta.title,
          rectoHeader: 'Table of Contents',
        });
      }
      if (!this.dryRun && this.currentPageState) {
        const x = this.getTextX(this.currentPageState.isRecto);
        const pgText = item.isRoman ? toRoman(item.pageNumber) : String(item.pageNumber);
        if (item.kind === 'part') {
          this.currentY += 6;
          this.doc.font('Times-Bold').fontSize(9.5).fillColor('#18181B');
          this.doc.text(item.label, x, this.currentY, { width: TEXT_WIDTH - 36, lineBreak: false });
          this.doc.font('Times-Roman').fontSize(9.5).fillColor('#18181B');
          this.doc.text(pgText, x, this.currentY, {
            width: TEXT_WIDTH,
            align: 'right',
            lineBreak: false,
          });
          this.currentY += 16;
        } else if (item.kind === 'chapter') {
          this.doc.font('Times-Roman').fontSize(8.5).fillColor('#27272A');
          const labelWithMonth = `${item.label} (${item.subLabel ?? ''})`;
          this.doc.text(labelWithMonth, x + 12, this.currentY, {
            width: TEXT_WIDTH - 48,
            lineBreak: false,
            ellipsis: true,
          });
          this.doc.text(pgText, x, this.currentY, {
            width: TEXT_WIDTH,
            align: 'right',
            lineBreak: false,
          });
          this.currentY += 13.5;
        } else {
          this.doc.font('Times-Italic').fontSize(9).fillColor('#18181B');
          this.doc.text(item.label, x, this.currentY, { width: TEXT_WIDTH - 36, lineBreak: false });
          this.doc.font('Times-Roman').fontSize(9).fillColor('#18181B');
          this.doc.text(pgText, x, this.currentY, {
            width: TEXT_WIDTH,
            align: 'right',
            lineBreak: false,
          });
          this.currentY += 14.5;
        }
      } else {
        this.currentY += rowHeight;
      }
    }

    // Author's Note / Foreword (Recto)
    this.ensureFrontRecto(meta.title, meta.forewordTitle);
    const forewordState = this.addNewPage({
      section: 'front',
      incrementRoman: true,
      suppressHeader: true,
      suppressFolio: false,
      versoHeader: meta.title,
      rectoHeader: meta.forewordTitle,
    });
    this.tocEntries.push({
      kind: 'front',
      label: meta.forewordTitle,
      pageNumber: forewordState.romanNumber,
      isRoman: true,
    });
    if (!this.dryRun) {
      const x = this.getTextX(forewordState.isRecto);
      this.doc.font('Times-Roman').fontSize(15).fillColor('#18181B');
      this.doc.text(meta.forewordTitle.toUpperCase(), x, 102, {
        width: TEXT_WIDTH,
        align: 'center',
        characterSpacing: 1.6,
      });
    }
    this.currentY = 148;
    this.renderParagraphs(meta.forewordParagraphs, {
      firstFlushLeft: true,
      versoHeader: meta.title,
      rectoHeader: meta.forewordTitle,
      section: 'front',
    });

    // Ensure Front Matter ends on an even Roman page so Body Matter Page 1 starts on Recto!
    if (this.romanNumber % 2 === 1) {
      this.addNewPage({
        section: 'front',
        incrementRoman: true,
        suppressHeader: true,
        suppressFolio: true,
      });
    }
    this.frontMatterPages = this.romanNumber;

    // 4. BODY MATTER (Arabic 1, 2, 3...)
    // Prologue starts on Page 1 (Recto)
    const prologueState = this.addNewPage({
      section: 'body',
      resetArabic: true,
      incrementArabic: true,
      isRecto: true,
      suppressHeader: true,
      suppressFolio: false,
      versoHeader: meta.title,
      rectoHeader: manuscript.prologue.title,
    });
    this.tocEntries.push({
      kind: 'prologue',
      label: `Prologue: ${manuscript.prologue.title}`,
      subLabel: manuscript.prologue.dateLabel,
      pageNumber: prologueState.arabicNumber,
    });
    this.renderOpenerHeading(
      'PROLOGUE',
      manuscript.prologue.title,
      manuscript.prologue.dateLabel,
      prologueState.isRecto
    );
    this.renderParagraphs(manuscript.prologue.paragraphs, {
      firstFlushLeft: true,
      versoHeader: meta.title,
      rectoHeader: manuscript.prologue.title,
      section: 'body',
    });

    // Parts I..X & Chapters 1..120
    for (const part of manuscript.parts) {
      this.renderPart(part, meta.title);
    }

    // 5. EPILOGUE (starts Recto)
    this.ensureBodyRecto(meta.title, manuscript.epilogue.title);
    const epilogueState = this.addNewPage({
      section: 'body',
      incrementArabic: true,
      suppressHeader: true,
      suppressFolio: false,
      versoHeader: meta.title,
      rectoHeader: manuscript.epilogue.title,
    });
    this.tocEntries.push({
      kind: 'epilogue',
      label: `Epilogue: ${manuscript.epilogue.title}`,
      subLabel: manuscript.epilogue.dateLabel,
      pageNumber: epilogueState.arabicNumber,
    });
    this.renderOpenerHeading(
      'EPILOGUE',
      manuscript.epilogue.title,
      manuscript.epilogue.dateLabel,
      epilogueState.isRecto
    );
    this.renderParagraphs(manuscript.epilogue.paragraphs, {
      firstFlushLeft: true,
      versoHeader: meta.title,
      rectoHeader: manuscript.epilogue.title,
      section: 'body',
    });

    const endOfMainBodyArabic = this.arabicNumber;
    this.bodyMatterPages = endOfMainBodyArabic;

    // 6. BACK MATTER: Appendix Chronological Index (starts Recto)
    this.ensureBodyRecto(meta.title, 'Ten-Year Chronological Index');
    const appState = this.addNewPage({
      section: 'body',
      incrementArabic: true,
      suppressHeader: true,
      suppressFolio: false,
      versoHeader: meta.title,
      rectoHeader: 'Ten-Year Chronological Index',
    });
    this.tocEntries.push({
      kind: 'appendix',
      label: 'Appendix: Ten-Year Chronological Index',
      pageNumber: appState.arabicNumber,
    });
    this.renderOpenerHeading(
      'APPENDIX',
      'Ten-Year Chronological Index',
      'March 9, 2016 — March 9, 2026',
      appState.isRecto
    );

    const chapterEntries = (knownToc ?? this.tocEntries).filter((e) => e.kind === 'chapter');
    for (const ch of chapterEntries) {
      if (this.currentY + 14 > TEXT_BOTTOM_Y) {
        this.addNewPage({
          section: 'body',
          incrementArabic: true,
          suppressHeader: false,
          suppressFolio: false,
          versoHeader: meta.title,
          rectoHeader: 'Ten-Year Chronological Index',
        });
      }
      if (!this.dryRun && this.currentPageState) {
        const x = this.getTextX(this.currentPageState.isRecto);
        this.doc.font('Times-Roman').fontSize(8.5).fillColor('#27272A');
        this.doc.text(`${ch.subLabel ?? ''} — ${ch.label}`, x, this.currentY, {
          width: TEXT_WIDTH - 40,
          lineBreak: false,
          ellipsis: true,
        });
        this.doc.text(String(ch.pageNumber), x, this.currentY, {
          width: TEXT_WIDTH,
          align: 'right',
          lineBreak: false,
        });
      }
      this.currentY += 13;
    }

    // About the Author & Colophon (Recto)
    this.ensureBodyRecto(meta.title, 'About the Author & Colophon');
    const colState = this.addNewPage({
      section: 'body',
      incrementArabic: true,
      suppressHeader: true,
      suppressFolio: false,
      versoHeader: meta.title,
      rectoHeader: 'About the Author & Colophon',
    });
    this.tocEntries.push({
      kind: 'appendix',
      label: 'About the Author & Colophon',
      pageNumber: colState.arabicNumber,
    });
    if (!this.dryRun) {
      const x = this.getTextX(colState.isRecto);
      this.doc.font('Times-Roman').fontSize(13).fillColor('#18181B');
      this.doc.text('ABOUT THE AUTHOR', x, 118, {
        width: TEXT_WIDTH,
        align: 'center',
        characterSpacing: 1.6,
      });
    }
    this.currentY = 152;
    this.renderParagraphs(meta.aboutAuthor, {
      firstFlushLeft: true,
      versoHeader: meta.title,
      rectoHeader: 'About the Author & Colophon',
      section: 'body',
    });
    this.currentY += 24;
    if (!this.dryRun && this.currentPageState) {
      const x = this.getTextX(this.currentPageState.isRecto);
      this.doc.font('Times-Roman').fontSize(12).fillColor('#18181B');
      this.doc.text('COLOPHON', x, this.currentY, {
        width: TEXT_WIDTH,
        align: 'center',
        characterSpacing: 1.6,
      });
    }
    this.currentY += 28;
    this.renderParagraphs(meta.colophon, {
      firstFlushLeft: true,
      versoHeader: meta.title,
      rectoHeader: 'About the Author & Colophon',
      section: 'body',
    });

    this.backMatterPages = this.arabicNumber - endOfMainBodyArabic;

    // 7. INSIDE BACK COVER & BACK COVER
    this.addNewPage({
      section: 'back-cover',
      isRecto: false,
      suppressHeader: true,
      suppressFolio: true,
      background: '#FAF8F4',
    });

    this.addNewPage({
      section: 'back-cover',
      isRecto: true,
      suppressHeader: true,
      suppressFolio: true,
      background: '#131D2E',
    });
    if (!this.dryRun) {
      this.doc
        .lineWidth(1.2)
        .strokeColor('#C8A96A')
        .rect(24, 24, PAGE_WIDTH - 48, PAGE_HEIGHT - 48)
        .stroke();

      this.doc
        .font('Times-Roman')
        .fontSize(9)
        .fillColor('#D6BE8A')
        .text('MEMOIR · NEW YORK CITY · 2016–2026', 54, 72, {
          width: PAGE_WIDTH - 108,
          align: 'center',
          characterSpacing: 1.8,
        });

      let by = 132;
      this.doc.font('Times-Roman').fontSize(10.5).fillColor('#EAE5DB');
      for (const p of meta.backCoverBlurb) {
        this.doc.text(p, 58, by, {
          width: PAGE_WIDTH - 116,
          align: 'justify',
          lineGap: 4,
        });
        by += this.doc.heightOfString(p, { width: PAGE_WIDTH - 116, lineGap: 4 }) + 14;
      }

      // Vector ISBN-13 Barcode Block
      const bx = PAGE_WIDTH - 168;
      const byBox = 510;
      this.doc.rect(bx, byBox, 118, 72).fill('#FFFFFF');
      this.doc.font('Helvetica').fontSize(7.5).fillColor('#111827');
      this.doc.text(`ISBN ${meta.isbn13}`, bx + 8, byBox + 7, { lineBreak: false });
      let barX = bx + 10;
      const bars = [2, 1, 1, 3, 1, 2, 1, 1, 2, 2, 1, 3, 1, 1, 2, 1, 2, 3, 1, 1, 2, 1, 1, 2, 2, 1];
      for (let i = 0; i < bars.length; i++) {
        if (i % 2 === 0) {
          this.doc.rect(barX, byBox + 20, bars[i] * 1.6, 36).fill('#111827');
        }
        barX += bars[i] * 1.6 + 1.2;
      }
      this.doc.font('Helvetica').fontSize(7).fillColor('#111827');
      this.doc.text('9  781964  821108', bx + 12, byBox + 59, { lineBreak: false });

      this.doc
        .font('Times-Roman')
        .fontSize(8)
        .fillColor('#9AA5B8')
        .text(`${meta.publisher.toUpperCase()} · ${meta.publisherLocation.toUpperCase()}`, 54, 594, {
          width: PAGE_WIDTH - 108,
          align: 'left',
          characterSpacing: 1.1,
        });
    }

    return {
      outputPath: '',
      totalPdfPages: this.physicalPage,
      frontMatterPages: this.frontMatterPages,
      bodyMatterPages: this.bodyMatterPages,
      backMatterPages: this.backMatterPages,
      tocEntries: this.tocEntries,
    };
  }

  private renderOpenerHeading(
    kicker: string,
    title: string,
    subLabel: string,
    isRecto: boolean
  ): void {
    const x = this.getTextX(isRecto);
    if (!this.dryRun) {
      this.doc.font('Times-Roman').fontSize(9.5).fillColor('#52525B');
      this.doc.text(kicker.toUpperCase(), x, 114, {
        width: TEXT_WIDTH,
        align: 'center',
        characterSpacing: 0.7,
      });
      this.doc.font('Times-Bold').fontSize(16).fillColor('#18181B');
      this.doc.text(title, x, 134, {
        width: TEXT_WIDTH,
        align: 'center',
      });
      this.doc.font('Times-Italic').fontSize(10).fillColor('#52525B');
      this.doc.text(subLabel, x, 160, {
        width: TEXT_WIDTH,
        align: 'center',
      });
      this.doc
        .moveTo(x + 118, 184)
        .lineTo(x + TEXT_WIDTH - 118, 184)
        .lineWidth(0.5)
        .strokeColor('#A1A1AA')
        .stroke();
    }
    this.currentY = 206;
  }

  private renderPart(part: BookPart, bookTitle: string): void {
    this.ensureBodyRecto(bookTitle, `Part ${part.roman}: ${part.title}`);
    const partState = this.addNewPage({
      section: 'body',
      incrementArabic: true,
      suppressHeader: true,
      suppressFolio: true,
      versoHeader: bookTitle,
      rectoHeader: `Part ${part.roman}: ${part.title}`,
    });

    this.tocEntries.push({
      kind: 'part',
      label: `Part ${part.roman}: ${part.title}`,
      subLabel: `${part.ageLabel} (${part.dateRange})`,
      pageNumber: partState.arabicNumber,
    });

    if (!this.dryRun) {
      const x = this.getTextX(partState.isRecto);
      this.doc.font('Times-Roman').fontSize(11).fillColor('#52525B');
      this.doc.text(`PART ${part.roman}`, x, 176, {
        width: TEXT_WIDTH,
        align: 'center',
        characterSpacing: 0.7,
      });
      this.doc
        .moveTo(x + 124, 200)
        .lineTo(x + TEXT_WIDTH - 124, 200)
        .lineWidth(0.6)
        .strokeColor('#71717A')
        .stroke();
      this.doc.font('Times-Bold').fontSize(19).fillColor('#18181B');
      this.doc.text(part.title, x, 218, {
        width: TEXT_WIDTH,
        align: 'center',
      });
      this.doc.font('Times-Italic').fontSize(11).fillColor('#3F3F46');
      this.doc.text(`${part.ageLabel} · ${part.dateRange}`, x, 252, {
        width: TEXT_WIDTH,
        align: 'center',
      });
      this.doc.font('Times-Italic').fontSize(10).fillColor('#52525B');
      this.doc.text(part.epigraph, x + 28, 306, {
        width: TEXT_WIDTH - 56,
        align: 'center',
        lineGap: 4,
      });
    }

    // Blank Verso after Part Half-Title so first chapter of Part starts on Recto
    this.addNewPage({
      section: 'body',
      incrementArabic: true,
      suppressHeader: true,
      suppressFolio: true,
    });

    for (const chapter of part.chapters) {
      this.renderChapter(chapter, part, bookTitle);
    }
  }

  private renderChapter(chapter: BookChapter, part: BookPart, bookTitle: string): void {
    const rectoHeader = `Chapter ${chapter.chapterNumber} · ${chapter.monthLabel}`;
    const chState = this.addNewPage({
      section: 'body',
      incrementArabic: true,
      suppressHeader: true,
      suppressFolio: false,
      versoHeader: bookTitle,
      rectoHeader,
    });

    this.tocEntries.push({
      kind: 'chapter',
      label: `Chapter ${chapter.chapterNumber}. ${chapter.title}`,
      subLabel: chapter.monthLabel,
      pageNumber: chState.arabicNumber,
    });

    this.renderOpenerHeading(
      `CHAPTER ${chapter.chapterNumber} · PART ${part.roman}`,
      chapter.title,
      `${chapter.monthLabel} — Age ${chapter.age}`,
      chState.isRecto
    );

    for (let eIdx = 0; eIdx < chapter.entries.length; eIdx++) {
      const entry = chapter.entries[eIdx];
      if (entry.dateHeading) {
        const needed = BODY_LINE_HEIGHT * 3.5;
        if (this.currentY + needed > TEXT_BOTTOM_Y) {
          this.addNewPage({
            section: 'body',
            incrementArabic: true,
            versoHeader: bookTitle,
            rectoHeader,
          });
        } else if (eIdx > 0) {
          this.currentY += BODY_LINE_HEIGHT * 0.7;
        }
        if (!this.dryRun && this.currentPageState) {
          const x = this.getTextX(this.currentPageState.isRecto);
          this.doc.font('Times-BoldItalic').fontSize(10.5).fillColor('#27272A');
          this.doc.text(entry.dateHeading, x, this.currentY, {
            width: TEXT_WIDTH,
            lineBreak: false,
          });
        }
        this.currentY += BODY_LINE_HEIGHT * 1.25;
      } else if (eIdx > 0) {
        this.renderParagraphs(['* * *'], {
          firstFlushLeft: true,
          versoHeader: bookTitle,
          rectoHeader,
          section: 'body',
        });
      }

      this.renderParagraphs(entry.paragraphs, {
        firstFlushLeft: true,
        versoHeader: bookTitle,
        rectoHeader,
        section: 'body',
      });
    }
  }
}

export async function compileBookToPdf(
  manuscript: BookManuscript,
  outputPath: string
): Promise<CompileResult> {
  // Pass 1: Exact layout dry-run to compute verified Roman & Arabic page numbers for TOC and Index
  const dryDoc = new PDFDocument({
    size: [PAGE_WIDTH, PAGE_HEIGHT],
    margin: 0,
    autoFirstPage: false,
  });
  const pass1 = new BookLayoutEngine(dryDoc, true);
  const pass1Result = pass1.compile(manuscript);

  // Pass 2: Full PDF render with exact TOC & Index page numbers injected
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const doc = new PDFDocument({
    size: [PAGE_WIDTH, PAGE_HEIGHT],
    margin: 0,
    autoFirstPage: false,
    info: {
      Title: manuscript.metadata.title,
      Author: manuscript.metadata.author,
      Subject: manuscript.metadata.subtitle,
      Keywords: `New York City, Memoir, Only Child, 2016-2026, ${manuscript.metadata.isbn13}`,
      Creator: manuscript.metadata.publisher,
    },
  });

  const stream = fs.createWriteStream(outputPath);
  doc.pipe(stream);

  const pass2 = new BookLayoutEngine(doc, false);
  const pass2Result = pass2.compile(manuscript, pass1Result.tocEntries);

  doc.end();

  await new Promise<void>((resolve, reject) => {
    stream.on('finish', () => resolve());
    stream.on('error', reject);
  });

  return {
    ...pass2Result,
    outputPath,
  };
}
