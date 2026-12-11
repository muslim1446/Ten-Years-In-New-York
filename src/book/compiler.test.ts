import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileBookToPdf, toRoman } from './compiler';
import { BOOK_METADATA } from './metadata';
import { countWords, verifyLayer3PersonaAndChronology } from './verifier';
import type { BookManuscript } from './types';

test('toRoman formats book front-matter numerals accurately', () => {
  assert.equal(toRoman(1), 'i');
  assert.equal(toRoman(4), 'iv');
  assert.equal(toRoman(9), 'ix');
  assert.equal(toRoman(14), 'xiv');
  assert.equal(toRoman(29), 'xxix');
});

test('countWords accurately counts real lexical words including contractions and hyphens', () => {
  assert.equal(countWords("I didn't know twenty-one streets in New York."), 8);
  assert.equal(countWords('   '), 0);
});

test('compileBookToPdf compiles valid 6x9 PDF with front matter, Roman/Arabic split, and back cover', async () => {
  const sampleManuscript: BookManuscript = {
    metadata: BOOK_METADATA,
    prologue: {
      title: 'The Marble Notebook',
      dateLabel: 'March 9, 2016 — Six',
      paragraphs: [
        'Today I am six years old in New York City. I was born on March 9, 2010, and I am an only child with no siblings.',
        'My mother is a teacher and my father is a teacher too.',
      ],
    },
    parts: [
      {
        partNumber: 1,
        roman: 'I',
        title: 'The Year of Six',
        ageLabel: 'Age Six',
        dateRange: 'March 2016 – February 2017',
        epigraph: '“Start with the kitchen radiator.”',
        chapters: [
          {
            chapterNumber: 1,
            title: 'Snow on the Radiator',
            monthLabel: 'March 2016',
            year: 2016,
            month: 3,
            age: 6,
            entries: [
              {
                dateHeading: 'March 9, 2016',
                paragraphs: [
                  'I sat at the table with three yellow pencils. I am writing from March 9, 2016 until March 9, 2026.',
                  'My classroom is down the street and the subway shakes the floor.',
                ],
              },
            ],
          },
        ],
      },
    ],
    epilogue: {
      title: 'Sixteen Candles on West 96th',
      dateLabel: 'March 9, 2026 — Sixteen',
      paragraphs: [
        'I turned sixteen on March 9, 2026, looking back at ten years of notebooks.',
      ],
    },
  };

  const outPath = path.join(os.tmpdir(), `test-book-${Date.now()}.pdf`);
  const res = await compileBookToPdf(sampleManuscript, outPath);
  assert.ok(fs.existsSync(outPath));
  assert.ok(res.totalPdfPages >= 20);
  assert.ok(res.frontMatterPages >= 10);
  assert.ok(res.bodyMatterPages >= 5);
  assert.equal(res.tocEntries.find((t) => t.kind === 'prologue')?.pageNumber, 1);

  const l3 = verifyLayer3PersonaAndChronology(sampleManuscript);
  assert.equal(l3.metrics.thirdPersonSlips, 0);
  fs.unlinkSync(outPath);
});
