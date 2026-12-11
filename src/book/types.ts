export interface ChapterEntry {
  dateHeading?: string;
  paragraphs: string[];
}

export interface BookChapter {
  chapterNumber: number;
  title: string;
  monthLabel: string; // e.g., "March 2016"
  year: number;
  month: number; // 1..12
  age: number; // 6..16
  entries: ChapterEntry[];
}

export interface BookPart {
  partNumber: number;
  roman: string; // I..X
  title: string;
  ageLabel: string;
  dateRange: string;
  epigraph: string;
  chapters: BookChapter[];
}

export interface BookMetadata {
  title: string;
  subtitle: string;
  author: string;
  birthDate: string;
  writingStartDate: string;
  writingEndDate: string;
  city: string;
  isbn13: string;
  edition: string;
  publisher: string;
  publisherLocation: string;
  copyrightYear: number;
  cipSummary: string;
  dedication: string;
  epigraph: string;
  epigraphAttribution: string;
  forewordTitle: string;
  forewordParagraphs: string[];
  aboutAuthor: string[];
  colophon: string[];
  backCoverBlurb: string[];
}

export interface BookManuscript {
  metadata: BookMetadata;
  prologue: {
    title: string;
    dateLabel: string;
    paragraphs: string[];
  };
  parts: BookPart[];
  epilogue: {
    title: string;
    dateLabel: string;
    paragraphs: string[];
  };
}

export interface TocEntry {
  kind: 'front' | 'prologue' | 'part' | 'chapter' | 'epilogue' | 'appendix';
  label: string;
  subLabel?: string;
  pageNumber: number;
  isRoman?: boolean;
}

export interface CompileResult {
  outputPath: string;
  totalPdfPages: number;
  frontMatterPages: number;
  bodyMatterPages: number;
  backMatterPages: number;
  tocEntries: TocEntry[];
}

export interface LayerResult {
  layer: 1 | 2 | 3 | 4;
  name: string;
  passed: boolean;
  metrics: Record<string, number | string | boolean>;
  failures: string[];
}

export interface FourLayerReport {
  passed: boolean;
  layers: LayerResult[];
  timestamp: string;
}
