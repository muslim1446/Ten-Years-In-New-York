import fs from 'node:fs';
import { PDFParse } from 'pdf-parse';
import { PAGE_HEIGHT, PAGE_WIDTH } from './compiler';
import type {
  BookChapter,
  BookManuscript,
  CompileResult,
  FourLayerReport,
  LayerResult,
} from './types';

export const MIN_BODY_WORDS = 300_000;
export const MIN_CHAPTER_WORDS = 2_000;
export const MIN_PART_WORDS = 28_000;
export const MIN_UNIQUE_VOCABULARY = 10_000;
export const MIN_SHINGLE_UNIQUENESS = 0.995;
export const MIN_SENTENCE_UNIQUENESS = 0.995;

export function countWords(text: string): number {
  const matches = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu);
  return matches ? matches.length : 0;
}

export function extractWordsLower(text: string): string[] {
  const matches = text.toLowerCase().match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu);
  return matches ?? [];
}

function hash10Gram(words: string[], startIndex: number): bigint {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < 10; i++) {
    const w = words[startIndex + i];
    for (let c = 0; c < w.length; c++) {
      hash ^= BigInt(w.charCodeAt(c));
      hash = (hash * prime) & mask;
    }
    hash ^= 0x20n;
    hash = (hash * prime) & mask;
  }
  return hash;
}

const isBreak = (p: string) => {
  const t = p.trim();
  return !t || t === '* * *' || t === '* *' || t === '***' || t === '#';
};

export function getChapterText(ch: BookChapter): string {
  return ch.entries
    .flatMap((e) => e.paragraphs)
    .filter((p) => !isBreak(p))
    .join('\n\n');
}

export function getAllBodyParagraphs(manuscript: BookManuscript): string[] {
  const out: string[] = [];
  for (const p of manuscript.prologue.paragraphs) {
    if (!isBreak(p)) out.push(p.trim());
  }
  for (const part of manuscript.parts) {
    for (const ch of part.chapters) {
      for (const entry of ch.entries) {
        for (const p of entry.paragraphs) {
          if (!isBreak(p)) out.push(p.trim());
        }
      }
    }
  }
  for (const p of manuscript.epilogue.paragraphs) {
    if (!isBreak(p)) out.push(p.trim());
  }
  return out;
}

export function verifyLayer1WordCount(manuscript: BookManuscript): LayerResult {
  const failures: string[] = [];
  let prologueWords = countWords(manuscript.prologue.paragraphs.join(' '));
  let epilogueWords = countWords(manuscript.epilogue.paragraphs.join(' '));
  let chaptersTotalWords = 0;
  let minChapterWords = Infinity;
  let minChapterLabel = '';
  let totalChapters = 0;

  for (const part of manuscript.parts) {
    let partWords = 0;
    for (const ch of part.chapters) {
      totalChapters += 1;
      const cw = countWords(getChapterText(ch));
      partWords += cw;
      chaptersTotalWords += cw;
      if (cw < minChapterWords) {
        minChapterWords = cw;
        minChapterLabel = `Chapter ${ch.chapterNumber} (${ch.monthLabel})`;
      }
      if (cw < MIN_CHAPTER_WORDS) {
        failures.push(
          `Chapter ${ch.chapterNumber} (${ch.monthLabel}) has only ${cw} words (minimum ${MIN_CHAPTER_WORDS}).`
        );
      }
    }
    if (partWords < MIN_PART_WORDS) {
      failures.push(
        `Part ${part.roman} has only ${partWords} words (minimum ${MIN_PART_WORDS}).`
      );
    }
  }

  const bodyWords = prologueWords + chaptersTotalWords + epilogueWords;
  const frontBackWords =
    countWords(manuscript.metadata.forewordParagraphs.join(' ')) +
    countWords(manuscript.metadata.aboutAuthor.join(' ')) +
    countWords(manuscript.metadata.backCoverBlurb.join(' '));
  const totalBookWords = bodyWords + frontBackWords;

  if (manuscript.parts.length !== 10) {
    failures.push(`Expected 10 Parts (2016–2026), found ${manuscript.parts.length}.`);
  }
  if (totalChapters !== 120) {
    failures.push(`Expected 120 monthly chapters, found ${totalChapters}.`);
  }
  if (bodyWords < MIN_BODY_WORDS) {
    failures.push(
      `Main narrative body has ${bodyWords} words; strictly required minimum is ${MIN_BODY_WORDS}.`
    );
  }

  return {
    layer: 1,
    name: 'Layer 1: Quantitative Word Count & Volume Gate',
    passed: failures.length === 0,
    metrics: {
      bodyWords,
      totalBookWords,
      prologueWords,
      epilogueWords,
      partsCount: manuscript.parts.length,
      chaptersCount: totalChapters,
      minChapterWords: Number.isFinite(minChapterWords) ? minChapterWords : 0,
      minChapterLabel,
    },
    failures,
  };
}

export function verifyLayer2AntiLaziness(manuscript: BookManuscript): LayerResult {
  const failures: string[] = [];
  const paragraphs = getAllBodyParagraphs(manuscript);
  const fullText = paragraphs.join('\n\n');

  // 1. Placeholder / stub check
  const forbiddenPatterns = [
    /\blorem ipsum\b/i,
    /\bTODO\b/,
    /\bTBD\b/,
    /\[insert[^\]]*\]/i,
    /\band so on\.\.\./i,
    /\bplaceholder\b/i,
  ];
  for (const pat of forbiddenPatterns) {
    if (pat.test(fullText)) {
      failures.push(`Forbidden stub/placeholder pattern matched: ${pat.source}`);
    }
  }

  // 2. Paragraph deduplication (>= 15 words)
  const seenParagraphs = new Set<string>();
  let checkedParagraphs = 0;
  let duplicateParagraphs = 0;
  for (const p of paragraphs) {
    if (countWords(p) < 15) continue;
    checkedParagraphs += 1;
    const norm = p.toLowerCase().replace(/\s+/g, ' ').trim();
    if (seenParagraphs.has(norm)) {
      duplicateParagraphs += 1;
    } else {
      seenParagraphs.add(norm);
    }
  }
  if (duplicateParagraphs > 0) {
    failures.push(`Found ${duplicateParagraphs} duplicate paragraphs (>= 15 words). Zero allowed.`);
  }

  // 3. Sentence deduplication (>= 8 words)
  const sentences = fullText.split(/(?<=[.!?])\s+/);
  const seenSentences = new Set<string>();
  let checkedSentences = 0;
  let duplicateSentences = 0;
  for (const s of sentences) {
    if (countWords(s) < 8) continue;
    checkedSentences += 1;
    const norm = s.toLowerCase().replace(/\s+/g, ' ').trim();
    if (seenSentences.has(norm)) {
      duplicateSentences += 1;
    } else {
      seenSentences.add(norm);
    }
  }
  const sentenceUniqueness =
    checkedSentences > 0 ? (checkedSentences - duplicateSentences) / checkedSentences : 0;
  if (sentenceUniqueness < MIN_SENTENCE_UNIQUENESS) {
    failures.push(
      `Sentence uniqueness ${(sentenceUniqueness * 100).toFixed(2)}% is below ${(MIN_SENTENCE_UNIQUENESS * 100).toFixed(2)}%.`
    );
  }

  // 4. 10-gram shingle uniqueness & vocabulary diversity
  const words = extractWordsLower(fullText);
  const vocab = new Set<string>();
  for (const w of words) vocab.add(w);

  const shingleSet = new Set<bigint>();
  const totalShingles = Math.max(0, words.length - 9);
  for (let i = 0; i < totalShingles; i++) {
    shingleSet.add(hash10Gram(words, i));
  }
  const shingleUniqueness = totalShingles > 0 ? shingleSet.size / totalShingles : 0;

  if (shingleUniqueness < MIN_SHINGLE_UNIQUENESS) {
    failures.push(
      `10-gram shingle uniqueness ${(shingleUniqueness * 100).toFixed(2)}% is below ${(MIN_SHINGLE_UNIQUENESS * 100).toFixed(2)}%.`
    );
  }
  if (vocab.size < MIN_UNIQUE_VOCABULARY) {
    failures.push(
      `Unique vocabulary size ${vocab.size} is below required minimum ${MIN_UNIQUE_VOCABULARY}.`
    );
  }

  return {
    layer: 2,
    name: 'Layer 2: Anti-Laziness, Entropy & Non-Repetition Gate',
    passed: failures.length === 0,
    metrics: {
      checkedParagraphs,
      duplicateParagraphs,
      checkedSentences,
      duplicateSentences,
      sentenceUniquenessPct: Number((sentenceUniqueness * 100).toFixed(3)),
      total10Grams: totalShingles,
      unique10Grams: shingleSet.size,
      shingleUniquenessPct: Number((shingleUniqueness * 100).toFixed(3)),
      uniqueVocabulary: vocab.size,
    },
    failures,
  };
}

export function verifyLayer3PersonaAndChronology(manuscript: BookManuscript): LayerResult {
  const failures: string[] = [];
  const paragraphs = getAllBodyParagraphs(manuscript);
  const fullText = paragraphs.join('\n\n');
  const words = extractWordsLower(fullText);

  // 1. First-person voice verification
  const firstPersonWords = new Set(['i', 'my', 'me', 'mine', 'myself', 'we', 'our', 'us']);
  let firstPersonCount = 0;
  for (const w of words) {
    if (firstPersonWords.has(w)) firstPersonCount += 1;
  }
  const firstPersonRatio = words.length > 0 ? firstPersonCount / words.length : 0;
  if (firstPersonRatio < 0.03) {
    failures.push(
      `First-person pronoun density ${(firstPersonRatio * 100).toFixed(2)}% is unexpectedly low (< 3.0%).`
    );
  }

  // Catch third-person narrator slips referring to Alex as a character from outside
  const thirdPersonSlipPattern =
    /\bAlex (woke|walked|thought|felt|decided|remembered|looked|sat|stood|ran|wondered|noticed|wrote|opened|closed|entered|left|stared|sighed|smiled|cried)\b/g;
  const slips = fullText.match(thirdPersonSlipPattern) ?? [];
  if (slips.length > 0) {
    failures.push(
      `Detected ${slips.length} third-person narrator slip(s), e.g. "${slips[0]}". Alex must narrate strictly in first person.`
    );
  }

  // 2. Chronology verification (March 2016 -> February 2026 across 120 consecutive chapters)
  const expectedMonths = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  let expectedYear = 2016;
  let expectedMonth = 3; // March 2016
  let expectedChapterNum = 1;

  for (const part of manuscript.parts) {
    for (const ch of part.chapters) {
      if (ch.chapterNumber !== expectedChapterNum) {
        failures.push(
          `Chapter numbering mismatch: expected ${expectedChapterNum}, got ${ch.chapterNumber}.`
        );
      }
      if (ch.year !== expectedYear || ch.month !== expectedMonth) {
        failures.push(
          `Chronology mismatch at Chapter ${ch.chapterNumber}: expected ${expectedYear}-${String(expectedMonth).padStart(2, '0')}, got ${ch.year}-${String(ch.month).padStart(2, '0')}.`
        );
      }
      const expectedAge = expectedMonth >= 3 ? expectedYear - 2010 : expectedYear - 2011;
      if (ch.age !== expectedAge) {
        failures.push(
          `Age mismatch at Chapter ${ch.chapterNumber} (${ch.monthLabel}): expected age ${expectedAge}, got ${ch.age}.`
        );
      }
      const expectedMonthName = `${expectedMonths[expectedMonth - 1]} ${expectedYear}`;
      if (ch.monthLabel !== expectedMonthName) {
        failures.push(
          `Month label mismatch at Chapter ${ch.chapterNumber}: expected "${expectedMonthName}", got "${ch.monthLabel}".`
        );
      }

      expectedChapterNum += 1;
      expectedMonth += 1;
      if (expectedMonth > 12) {
        expectedMonth = 1;
        expectedYear += 1;
      }
    }
  }

  // 3. Canon facts check
  const canonChecks: Array<[string, RegExp]> = [
    ['March 9, 2010 birth date', /March 9,\s*2010/i],
    ['March 9, 2016 start date', /March 9,\s*2016/i],
    ['March 9, 2026 end date', /March 9,\s*2026/i],
    ['New York setting', /\b(New York|Manhattan|Central Park|subway|Broadway)\b/i],
    ['Only child / no siblings', /\b(only child|no siblings|no brothers|no sisters)\b/i],
    ['Mother & Father are teachers', /\bteacher\b/i],
  ];
  for (const [label, regex] of canonChecks) {
    if (!regex.test(fullText)) {
      failures.push(`Missing core canon requirement in narrative body: ${label}`);
    }
  }

  // 4. Voice progression check (early childhood vs teenage years)
  const earlyText = manuscript.parts
    .slice(0, 2)
    .flatMap((p) => p.chapters.map(getChapterText))
    .join(' ');
  const lateText = manuscript.parts
    .slice(7, 10)
    .flatMap((p) => p.chapters.map(getChapterText))
    .join(' ');
  const earlySentences = earlyText.split(/[.!?]+/).filter((s) => s.trim().length > 0);
  const lateSentences = lateText.split(/[.!?]+/).filter((s) => s.trim().length > 0);
  const earlyAvgLen =
    earlySentences.length > 0 ? countWords(earlyText) / earlySentences.length : 0;
  const lateAvgLen =
    lateSentences.length > 0 ? countWords(lateText) / lateSentences.length : 0;

  if (lateAvgLen <= earlyAvgLen) {
    failures.push(
      `Voice progression failed: late teen average sentence length (${lateAvgLen.toFixed(1)}) should exceed early childhood (${earlyAvgLen.toFixed(1)}).`
    );
  }

  return {
    layer: 3,
    name: 'Layer 3: Narrative Persona, Canon & Chronology Gate',
    passed: failures.length === 0,
    metrics: {
      firstPersonRatioPct: Number((firstPersonRatio * 100).toFixed(2)),
      thirdPersonSlips: slips.length,
      chronologicalChaptersVerified: expectedChapterNum - 1,
      earlyAvgSentenceWords: Number(earlyAvgLen.toFixed(2)),
      lateAvgSentenceWords: Number(lateAvgLen.toFixed(2)),
    },
    failures,
  };
}

export async function verifyLayer4CompiledPdf(
  pdfPath: string,
  compileResult?: CompileResult
): Promise<LayerResult> {
  const failures: string[] = [];

  if (!fs.existsSync(pdfPath)) {
    return {
      layer: 4,
      name: 'Layer 4: International Book Standards & Compiled PDF Integrity Gate',
      passed: false,
      metrics: { exists: false },
      failures: [`Compiled PDF not found at ${pdfPath}`],
    };
  }

  const buffer = fs.readFileSync(pdfPath);
  const head = buffer.subarray(0, 8).toString('latin1');
  const tail = buffer.subarray(Math.max(0, buffer.length - 64)).toString('latin1');
  if (!head.startsWith('%PDF-')) {
    failures.push('Compiled file does not start with a valid %PDF- header.');
  }
  if (!tail.includes('%%EOF')) {
    failures.push('Compiled PDF is missing %%EOF trailer.');
  }

  const parser = new PDFParse({ data: buffer });
  try {
    const info = await parser.getInfo({ parsePageInfo: true });
    const textResult = await parser.getText();
    const extractedWords = countWords(textResult.text);
    const totalPages = info.total;

    if (totalPages < 800) {
      failures.push(
        `Compiled PDF has only ${totalPages} pages; expected >= 800 pages for an unabridged 300,000+ word 6x9 trade book.`
      );
    }

    if (extractedWords < MIN_BODY_WORDS) {
      failures.push(
        `Text extracted from compiled PDF contains only ${extractedWords} words (minimum ${MIN_BODY_WORDS}).`
      );
    }

    // Verify 6x9 trim size from first/body pages if exposed
    const samplePage = info.pages?.[0];
    if (samplePage && samplePage.width && samplePage.height) {
      if (
        Math.abs(samplePage.width - PAGE_WIDTH) > 2 ||
        Math.abs(samplePage.height - PAGE_HEIGHT) > 2
      ) {
        failures.push(
          `Trim size mismatch: expected ${PAGE_WIDTH}x${PAGE_HEIGHT} pt (6x9 in), got ${samplePage.width}x${samplePage.height} pt.`
        );
      }
    }

    // Verify international book structural sections in rendered PDF text
    const compactText = textResult.text.replace(/\s+/g, '');
    const requiredSections: Array<[string, RegExp]> = [
      ['Front Cover / Title', /TENYEARSINNEWYORK/i],
      ['ISBN-13 Copyright Block', /978-1-964821-10-8/],
      ['Table of Contents', /CONTENTS/],
      ['Author’s Note / Foreword', /AUTHOR’SNOTE|AUTHORSNOTE/i],
      ['Prologue', /PROLOGUE/],
      ['Part I', /PARTI[^I]/],
      ['Part X', /PARTX/],
      ['Epilogue', /EPILOGUE/],
      ['Chronological Index Appendix', /TEN-YEARCHRONOLOGICALINDEX/i],
      ['About the Author', /ABOUTTHEAUTHOR/],
      ['Colophon', /COLOPHON/],
    ];
    for (const [name, pat] of requiredSections) {
      if (!pat.test(compactText)) {
        failures.push(`Missing international book section in compiled PDF: ${name}`);
      }
    }

    // Verify TOC entries match exact page count bounds if compileResult supplied
    if (compileResult) {
      if (compileResult.totalPdfPages !== totalPages) {
        failures.push(
          `Compiler reported ${compileResult.totalPdfPages} pages, but parsed PDF has ${totalPages} pages.`
        );
      }
      const chapterTocs = compileResult.tocEntries.filter((e) => e.kind === 'chapter');
      if (chapterTocs.length !== 120) {
        failures.push(`TOC contains ${chapterTocs.length} chapters; expected 120.`);
      }
      for (let i = 1; i < chapterTocs.length; i++) {
        if (chapterTocs[i].pageNumber <= chapterTocs[i - 1].pageNumber) {
          failures.push(
            `TOC page order error between ${chapterTocs[i - 1].label} (p.${chapterTocs[i - 1].pageNumber}) and ${chapterTocs[i].label} (p.${chapterTocs[i].pageNumber}).`
          );
        }
      }
    }

    return {
      layer: 4,
      name: 'Layer 4: International Book Standards & Compiled PDF Integrity Gate',
      passed: failures.length === 0,
      metrics: {
        fileSizeBytes: buffer.length,
        totalPdfPages: totalPages,
        extractedPdfWords: extractedWords,
        trimWidthPt: samplePage?.width ?? PAGE_WIDTH,
        trimHeightPt: samplePage?.height ?? PAGE_HEIGHT,
      },
      failures,
    };
  } finally {
    await parser.destroy();
  }
}

export async function runFourLayerVerification(
  manuscript: BookManuscript,
  pdfPath: string,
  compileResult?: CompileResult
): Promise<FourLayerReport> {
  const l1 = verifyLayer1WordCount(manuscript);
  const l2 = verifyLayer2AntiLaziness(manuscript);
  const l3 = verifyLayer3PersonaAndChronology(manuscript);
  const l4 = await verifyLayer4CompiledPdf(pdfPath, compileResult);

  const layers = [l1, l2, l3, l4];
  return {
    passed: layers.every((l) => l.passed),
    layers,
    timestamp: new Date().toISOString(),
  };
}
