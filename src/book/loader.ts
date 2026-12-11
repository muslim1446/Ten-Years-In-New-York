import fs from 'node:fs';
import path from 'node:path';
import { BOOK_METADATA } from './metadata';
import type { BookChapter, BookManuscript, BookPart, ChapterEntry } from './types';

function parseBlockHeaders(lines: string[]): { headers: Record<string, string>; bodyStartIdx: number } {
  const headers: Record<string, string> = {};
  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx].trim();
    if (!line) {
      idx += 1;
      break;
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx > 0) {
      const key = line.slice(0, colonIdx).trim().toUpperCase();
      const val = line.slice(colonIdx + 1).trim();
      headers[key] = val;
      idx += 1;
    } else {
      break;
    }
  }
  return { headers, bodyStartIdx: idx };
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function parseEntries(bodyText: string): ChapterEntry[] {
  const lines = bodyText.split(/\r?\n/);
  const entries: ChapterEntry[] = [];
  let currentHeading: string | undefined;
  let buffer: string[] = [];

  const flush = () => {
    const joined = buffer.join('\n').trim();
    if (joined) {
      const paragraphs = splitParagraphs(joined);
      if (paragraphs.length > 0) {
        entries.push({
          ...(currentHeading ? { dateHeading: currentHeading } : {}),
          paragraphs,
        });
      }
    }
    buffer = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('### ')) {
      flush();
      currentHeading = trimmed.slice(4).trim();
    } else {
      buffer.push(rawLine);
    }
  }
  flush();
  return entries;
}

export function loadManuscriptFromDir(manuscriptDir: string): BookManuscript {
  const files = fs
    .readdirSync(manuscriptDir)
    .filter((f) => f.endsWith('.txt'))
    .sort();

  const combined = files
    .map((f) => fs.readFileSync(path.join(manuscriptDir, f), 'utf8'))
    .join('\n\n');

  let prologue: BookManuscript['prologue'] = {
    title: 'The Marble Notebook',
    dateLabel: 'March 9, 2016 — Six',
    paragraphs: [],
  };
  let epilogue: BookManuscript['epilogue'] = {
    title: 'Sixteen Candles on West 96th',
    dateLabel: 'March 9, 2026 — Sixteen',
    paragraphs: [],
  };

  const partsMap = new Map<number, BookPart>();
  let currentPartNum: number | null = null;

  // Split by top-level markers: === ... === or --- CHAPTER ... ---
  const tokens = combined.split(/^(===\s+[^=]+\s+===|---\s+CHAPTER\s+\d+\s+---)\s*$/gm);

  for (let i = 1; i < tokens.length; i += 2) {
    const marker = tokens[i].trim();
    const content = (tokens[i + 1] ?? '').trim();
    const lines = content.split(/\r?\n/);

    if (marker === '=== PROLOGUE ===') {
      const { headers, bodyStartIdx } = parseBlockHeaders(lines);
      const body = lines.slice(bodyStartIdx).join('\n');
      prologue = {
        title: headers.TITLE ?? 'The Marble Notebook',
        dateLabel: headers.DATE ?? 'March 9, 2016 — Six',
        paragraphs: splitParagraphs(body),
      };
    } else if (marker === '=== EPILOGUE ===') {
      const { headers, bodyStartIdx } = parseBlockHeaders(lines);
      const body = lines.slice(bodyStartIdx).join('\n');
      epilogue = {
        title: headers.TITLE ?? 'Sixteen Candles on West 96th',
        dateLabel: headers.DATE ?? 'March 9, 2026 — Sixteen',
        paragraphs: splitParagraphs(body),
      };
    } else if (marker.startsWith('=== PART ')) {
      const partNum = Number(marker.replace(/[^0-9]/g, ''));
      const { headers } = parseBlockHeaders(lines);
      currentPartNum = partNum;
      if (!partsMap.has(partNum)) {
        partsMap.set(partNum, {
          partNumber: partNum,
          roman: headers.ROMAN ?? String(partNum),
          title: headers.TITLE ?? `Year ${partNum}`,
          ageLabel: headers.AGE ?? `Age ${5 + partNum}`,
          dateRange: headers.DATES ?? '',
          epigraph: headers.EPIGRAPH ?? '',
          chapters: [],
        });
      }
    } else if (marker.startsWith('--- CHAPTER ')) {
      const chNum = Number(marker.replace(/[^0-9]/g, ''));
      const { headers, bodyStartIdx } = parseBlockHeaders(lines);
      const body = lines.slice(bodyStartIdx).join('\n');
      const chapter: BookChapter = {
        chapterNumber: chNum,
        title: headers.TITLE ?? `Chapter ${chNum}`,
        monthLabel: headers.MONTH ?? '',
        year: Number(headers.YEAR ?? 2016),
        month: Number(headers.MONTH_NUM ?? 3),
        age: Number(headers.AGE ?? 6),
        entries: parseEntries(body),
      };
      const partNum = Number(headers.PART ?? currentPartNum ?? Math.ceil(chNum / 12));
      const part = partsMap.get(partNum);
      if (!part) {
        throw new Error(`Chapter ${chNum} references missing Part ${partNum}`);
      }
      part.chapters.push(chapter);
    }
  }

  const parts = Array.from(partsMap.values()).sort((a, b) => a.partNumber - b.partNumber);
  for (const p of parts) {
    p.chapters.sort((a, b) => a.chapterNumber - b.chapterNumber);
  }

  return {
    metadata: BOOK_METADATA,
    prologue,
    parts,
    epilogue,
  };
}
